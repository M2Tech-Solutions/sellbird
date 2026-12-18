// ── The pipeline engine: discover, profile, contacts, verify ──
// The free path only, like the original's default: businesses from
// OpenStreetMap's Overpass API, facts from each company's own site (plain
// HTTP, no model calls), addresses learned from the site's own mailto links,
// and an honest email status (guess/risky/invalid without a verifier key —
// a verifier key from the vault upgrades guesses to verified/invalid).

import {
  run, rows, one, scalar, id, nowStr, getSetting, setSetting, logAction,
} from "./db.ts";
import { loadConfig } from "./config.ts";
import { OSM_TAG_MAP } from "./catalog.ts";
import { getSecret } from "./secrets.ts";

const UA = "Sellbird-openbot/0.1 (+local research tool; contact via settings)";
const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];

type Runs = {
  running: null | { stage: string; provider: string; started_at: string; id: string };
  kind: string;
  report: Record<string, unknown> | null;
  stopRequested: boolean;
};
export const engineState: Runs = { running: null, kind: "discover", report: null, stopRequested: false };

export function engineRunning(): boolean {
  return engineState.running !== null;
}

async function fetchText(url: string, timeoutMs = 15000): Promise<{ ok: boolean; status: number; text: string; url: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal, redirect: "follow",
      headers: { "user-agent": UA, "accept-language": "en,fr" },
    });
    const text = await res.text();
    return { ok: res.ok, status: res.status, text: text.slice(0, 900_000), url: res.url || url };
  } catch (e) {
    return { ok: false, status: 0, text: "", url };
  } finally {
    clearTimeout(timer);
  }
}

function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; }
}

function isPublicIp(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return false;
  if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0 || parts[0] >= 224) return false;
  if (parts[0] === 192 && parts[1] === 168) return false;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return false;
  if (parts[0] === 169 && parts[1] === 254) return false;
  return true;
}

function isPublicHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return false;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return isPublicIp(host);
    return true;
  } catch {
    return false;
  }
}

/** Every resolved address must be public: a discovered hostname that resolves
 * to a private, link-local or reserved address (DNS rebinding, metadata
 * endpoints) is refused before any fetch, matching cli.ts's fetchPage. */
async function hostResolvesPublic(hostname: string): Promise<boolean> {
  try {
    const { lookup } = await import("node:dns/promises");
    const results = await lookup(hostname, { all: true });
    return results.length > 0 && results.every((r) => isPublicIp(r.address));
  } catch {
    return false;
  }
}

/** Fetch a page from the company's own host only: links scraped from pages
 * may never point the fetcher at internal targets, and the final URL after
 * redirects must still be the same host. */
async function fetchSameHost(url: string, baseHost: string, timeoutMs = 12000): Promise<{ ok: boolean; text: string; url: string }> {
  if (!isPublicHttpUrl(url)) return { ok: false, text: "", url };
  if (!(await hostResolvesPublic(new URL(url).hostname))) return { ok: false, text: "", url };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal, redirect: "follow",
      headers: { "user-agent": UA, "accept-language": "en,fr" },
    });
    const finalUrl = res.url || url;
    if (hostOf(finalUrl) !== baseHost) return { ok: false, text: "", url: finalUrl };
    const text = res.ok ? (await res.text()).slice(0, 900_000) : "";
    return { ok: res.ok, text, url: finalUrl };
  } catch {
    return { ok: false, text: "", url };
  } finally {
    clearTimeout(timer);
  }
}

// ── Discovery: OpenStreetMap via Overpass ──

async function geocode(city: string): Promise<{ lat: number; lon: number } | null> {
  const cacheKey = "geocode:" + city.toLowerCase();
  const cached = getSetting(cacheKey);
  if (cached) {
    try { return JSON.parse(cached) as { lat: number; lon: number }; } catch { /* refetch */ }
  }
  const res = await fetchText(
    `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(city)}&format=json&limit=1`,
    15000,
  );
  if (!res.ok) return null;
  try {
    const arr = JSON.parse(res.text) as Array<{ lat: string; lon: string }>;
    if (!arr?.length) return null;
    const point = { lat: parseFloat(arr[0].lat), lon: parseFloat(arr[0].lon) };
    setSetting(cacheKey, JSON.stringify(point));
    return point;
  } catch {
    return null;
  }
}

async function overpass(query: string): Promise<Array<Record<string, unknown>> | null> {
  for (const endpoint of OVERPASS_ENDPOINTS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 120_000);
    try {
      const res = await fetch(endpoint, {
        method: "POST", signal: ctrl.signal,
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "data=" + encodeURIComponent(query),
      });
      if ([429, 500, 502, 503, 504].includes(res.status)) continue;
      if (!res.ok) return null;
      const data = (await res.json()) as { elements?: Array<Record<string, unknown>> };
      return data.elements ?? [];
    } catch {
      continue;
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

function normalizeDomain(raw: string): string {
  let d = String(raw || "").trim().toLowerCase();
  d = d.replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0];
  d = d.replace(/\.$/, "");
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d) ? d : "";
}

export function buildQueries(icpIndustries: string[], cities: string[], radiusKm: number, limit: number) {
  const out: Array<{ city: string; tag: string; keyword: string }> = [];
  for (const city of cities) {
    const used = new Set<string>();
    for (const industry of icpIndustries) {
      const ind = industry.toLowerCase();
      for (const [term, tags] of OSM_TAG_MAP) {
        if (!ind.includes(term)) continue;
        for (const tag of tags) {
          if (used.has(tag)) continue;
          used.add(tag);
          out.push({ city, tag, keyword: industry });
          break;
        }
        break;
      }
    }
  }
  return out.slice(0, limit);
}

export async function runDiscovery(opts: {
  cities: string[]; provider: string; maxSpend: number; limit?: number; radiusKm?: number;
}): Promise<void> {
  const cfg = loadConfig();
  const industries = cfg.icp.industries.length ? cfg.icp.industries : ["Roofing contractor"];
  const cities = opts.cities.length ? opts.cities : ["Denver, CO"];
  const radius = Math.round(opts.radiusKm ?? 40) * 1000;
  const limit = Math.min(opts.limit ?? 100, 200);

  if (opts.provider !== "osm") {
    engineState.report = {
      found: 0, errors: [`'${opts.provider}' needs an API key this build does not carry. Use the free OpenStreetMap source, or add the key in Sending and keys.`],
      stopped: "unsupported_provider",
    };
    return;
  }

  // The signal gate: nothing is collected against unconfirmed signals.
  const confirmed = scalar("SELECT COUNT(*) AS n FROM signal_codes WHERE status = 'confirmed'");
  if (confirmed === 0) {
    engineState.report = { found: 0, skipped: 0, errors: ["no confirmed signals — confirm them under Set up, Signals (they define who counts as a prospect)"], stopped: "no_confirmed_signals" };
    return;
  }
  const runId = id("r_");
  run("INSERT INTO runs (id, stage, status, provider, params_json, started_at) VALUES (?,?,?,?,?,?)",
    [runId, "discover", "running", opts.provider, JSON.stringify({ cities, limit }), nowStr()]);
  engineState.running = { stage: "discover", provider: opts.provider, started_at: nowStr(), id: runId };
  engineState.kind = "discover";
  engineState.report = null;
  engineState.stopRequested = false;

  let found = 0, skipped = 0;
  const errors: string[] = [];
  try {
    for (const city of cities) {
      if (engineState.stopRequested) { errors.push("stopped: " + "stopped from the dashboard"); break; }
      const point = await geocode(city);
      if (!point) { errors.push(`couldn't locate "${city}"`); continue; }
      const used = new Set<string>();
      for (const industry of industries) {
        if (engineState.stopRequested) break;
        const ind = industry.toLowerCase();
        for (const [term, tags] of OSM_TAG_MAP) {
          if (!ind.includes(term)) continue;
          for (const tag of tags) {
            if (used.has(tag)) continue;
            used.add(tag);
            const q = `[out:json][timeout:90];nwr(around:${radius},${point.lat},${point.lon})[${tag}];out center tags ${limit};`;
            const elements = await overpass(q);
            if (elements === null) { errors.push(`Overpass failed for ${tag} in ${city}`); continue; }
            for (const el of elements) {
              if (found >= limit) break;
              const t = (el.tags ?? {}) as Record<string, string>;
              const name = (t.name ?? "").trim();
              if (!name) { skipped++; continue; }
              const external = `osm:${el.type}/${el.id}`;
              if (one("SELECT id FROM companies WHERE external_id = ?", [external])) { skipped++; continue; }
              const domain = normalizeDomain(t.website || t["contact:website"] || "");
              const dupDomain = domain && one("SELECT id FROM companies WHERE domain = ?", [domain]);
              if (dupDomain) { skipped++; continue; }
              const cid = id("co_");
              const location = [t["addr:street"], t["addr:city"] || city].filter(Boolean).join(", ");
              run(
                `INSERT INTO companies (id, name, domain, website, description, industry, location, source,
                  source_url, external_id, phone, created_at, updated_at)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
                [cid, name, domain, domain ? `https://${domain}` : "",
                  t.description || t["operator"] || "", industry, location, "osm",
                  `https://www.openstreetmap.org/${el.type}/${el.id}`, external,
                  t.phone || t["contact:phone"] || "", nowStr(), nowStr()],
              );
              found++;
              obs(cid, "FOUND_IN_SERP", null, `${industry} (${tag}) via OpenStreetMap`, 0, "");
              if (!domain) obs(cid, "NO_WEBSITE", 1, "yes", 0, `https://www.openstreetmap.org/${el.type}/${el.id}`);
            }
            // Overpass etiquette: modest volume, no parallelism.
            await new Promise((r) => setTimeout(r, 2000));
            if (found >= limit) break;
          }
          if (found >= limit) break;
        }
        if (found >= limit) break;
      }
      if (found >= limit) break;
    }
  } catch (e) {
    errors.push(String(e));
  } finally {
    const status = engineState.stopRequested ? "stopped" : errors.length ? "failed" : "completed";
    run("UPDATE runs SET status = ?, records = ?, cost_usd = 0, error = ?, ended_at = ? WHERE id = ?",
      [status, found, errors.join("; ").slice(0, 500), nowStr(), runId]);
    engineState.running = null;
    engineState.report = { found, skipped, errors, profiled_companies: 0, profile_observations: 0 };
  }
  if (found > 0) setSetting("demo", ""); // real rows arrived: no longer the demo
  logAction("discovery_run", "discover", { provider: opts.provider, companies: found, cost_usd: 0 });
  // Discovery chains straight into profiling: reading the sites is free.
  if (found > 0 && !engineState.stopRequested) {
    setImmediate(() => void runProfile(200).catch(() => {}));
  }
}

function obs(companyId: string, code: string, num: number | null, text: string, _days: number, evidenceUrl: string, collector = "profile", runId = ""): void {
  run(
    `INSERT INTO observations (id, company_id, signal_code, collector, value_num, value_text, confidence,
      evidence_url, observed_at, run_id) VALUES (?,?,?,?,?,?,1.0,?,?,?)`,
    [id("o_"), companyId, code, collector, num, text, evidenceUrl, nowStr(), runId],
  );
}

// ── Profile: read each company's own site (three requests at most) ──

const BOOKING_RE = /calendly|acuityscheduling|booksy|setmore|simplybook|schedulicity|squareup\.com\/appointments|vagaro|mindbody|"book\s?now"|book\s?online|schedule\s?(an?\s)?appointment|rendez-vous|r[eé]servation/i;
const ADS_RE = /googlesyndication|googleadservices|gtag\('config',\s*'AW-|gtag\("config",\s*"AW-|adsbygoogle/i;
const TECH_SIGNATURES: Array<[string, RegExp]> = [
  ["WordPress", /wp-content|wp-includes/], ["Squarespace", /squarespace|static1\.squarespace/],
  ["Wix", /wix\.com|wixstatic/], ["Shopify", /cdn\.shopify|shopify/], ["GoDaddy Website Builder", /godaddy|starfield/],
  ["HubSpot", /hs-scripts|hubspot/], ["Intercom", /intercom/], ["Calendly", /calendly/],
  ["Weebly", /weebly/], ["Drupal", /drupal/], ["Joomla", /joomla/], ["Webflow", /webflow/],
  ["Google Analytics", /google-analytics|gtag\/js|googletagmanager/], ["Meta Pixel", /connect\.facebook\.net/],
];
const CAREERS_LINK_RE = /href="([^"]*(?:careers|jobs|employment|hiring|join(-| )?(us|our team))[^"]*)"/i;
const HIRING_RE = /(?:we(?:'re| are) hiring|now hiring|join our team|open positions?|open roles?)/i;
const AGENCY_RE = /(?:site|website|built|design(?:ed)?)\s*(?:by|courtesy of)[:\s]*([A-Z][A-Za-z&.' ]{2,40}(?:Studio|Agency|Media|Digital|Design|Web|Creative|Labs|Co\.?))/i;

export async function runProfile(limit = 200): Promise<{ profiled: number; observations: number }> {
  const cfg = loadConfig();
  const runId = id("r_");
  if (scalar("SELECT COUNT(*) AS n FROM signal_codes WHERE status = 'confirmed'") === 0) {
    engineState.report = { profiled: 0, observations: 0, errors: ["no confirmed signals — confirm them under Set up, Signals"], stopped: "no_confirmed_signals" };
    return { profiled: 0, observations: 0 };
  }
  run("INSERT INTO runs (id, stage, status, provider, params_json, started_at) VALUES (?,?,?,?,?,?)",
    [runId, "profile", "running", "", JSON.stringify({ limit }), nowStr()]);
  engineState.running = { stage: "profile", provider: "", started_at: nowStr(), id: runId };
  engineState.kind = "profile";
  engineState.report = null;
  engineState.stopRequested = false;

  const companies = rows<{ id: string; name: string; domain: string; website: string }>(
    `SELECT id, name, domain, website FROM companies
     WHERE COALESCE(domain,'') != '' AND profile_checked_at IS NULL
     ORDER BY created_at LIMIT ?`, [limit]);
  const errors: string[] = [];
  let profiled = 0, observations = 0;
  const hiringTerms = (cfg.icp.hiring_signals?.length ? cfg.icp.hiring_signals : cfg.icp.titles).map((t) => t.toLowerCase());

  try {
  for (const c of companies) {
    if (engineState.stopRequested) break;
    const base = c.website || `https://${c.domain}`;
    const baseHost = hostOf(base);
    const home = await fetchSameHost(base, baseHost, 12000);
    profiled++;
    if (home.ok && home.text) {
      const html = home.text;
      const evidence = home.url;
      const tech = TECH_SIGNATURES.filter(([, re]) => re.test(html)).map(([n]) => n);
      if (tech.length) { obs(c.id, "TECH_STACK", null, tech.join(", "), 0, evidence, "profile", runId); observations++; }
      const booking = BOOKING_RE.test(html);
      obs(c.id, "NO_ONLINE_BOOKING", booking ? 0 : 1, booking ? "no" : "yes", 0, evidence, "profile", runId); observations++;
      const ads = ADS_RE.test(html);
      if (ads) { obs(c.id, "RUNNING_GOOGLE_ADS", 1, "yes", 0, evidence, "profile", runId); observations++; }
      const agency = html.match(AGENCY_RE);
      if (agency) { obs(c.id, "INCUMBENT_AGENCY", null, agency[1].trim(), 0, evidence, "profile", runId); observations++; }
      run("UPDATE companies SET tech_stack_json = ? WHERE id = ?", [JSON.stringify(tech), c.id]);

      // Careers: one extra request when the site says it's hiring.
      const linkMatch = html.match(CAREERS_LINK_RE);
      const careersUrl = linkMatch ? (() => { try { return new URL(linkMatch[1], base).toString(); } catch { return ""; } })() : "";
      let careers = careersUrl && hostOf(careersUrl) === baseHost ? await fetchSameHost(careersUrl, baseHost, 10000) : null;
      if ((!careers || !careers.ok) && HIRING_RE.test(html)) careers = home;
      if (careers?.ok) {
        const roles: string[] = [];
        for (const term of hiringTerms) {
          const re = new RegExp(`([A-Z][A-Za-z/&,'()-]{2,50}(?:Specialist|Manager|Coordinator|Dispatcher|Assistant|Technician| lead| Lead))[^<]{0,80}`, "gi");
          if (careers.text.toLowerCase().includes(term)) {
            const m = careers.text.match(re);
            if (m?.length) roles.push(...m.slice(0, 3));
            else roles.push(term);
          }
        }
        for (const role of [...new Set(roles)].slice(0, 6)) {
          obs(c.id, "HIRING_ROLE", null, role.trim(), 0, careersUrl || evidence, "profile", runId); observations++;
        }
        if (careers.ok && !roles.length) {
          obs(c.id, "HIRING_ROLE", 0, "no matching roles", 0, careersUrl || evidence, "profile", runId); observations++;
        }
      }
    }
    run("UPDATE companies SET profile_checked_at = ? WHERE id = ?", [nowStr(), c.id]);
  }

  const status = engineState.stopRequested ? "stopped" : "completed";
  } catch (e) {
    errors.push(String(e));
  } finally {
    const status2 = engineState.stopRequested ? "stopped" : errors.length ? "failed" : "completed";
    run("UPDATE runs SET status = ?, records = ?, error = ?, ended_at = ? WHERE id = ?",
      [status2, profiled, errors.join("; ").slice(0, 500), nowStr(), runId]);
    engineState.running = null;
    engineState.report = { profiled_companies: profiled, profile_observations: observations, errors };
    logAction("profile_run", "profile", { companies: profiled, observations });
  }
  return { profiled, observations };
}

// ── Contacts: learn the address pattern from the site's own mailto links ──

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const OWNER_TITLE_RE = /(?:owner|founder|president|principal|partner|managing director|direct(?:eur|rice)|propri[eé]taire|pr[eé]sident(?:e)?)/i;
const NAME_RE = /([A-Z][a-zéèêàçüöä]+)\s+([A-Z][a-zéèêàçüöä'-]+)/;

function guessPattern(email: string, domain: string): string | null {
  const [local] = email.toLowerCase().split("@");
  if (local.includes(".")) return "first.last@" + domain;
  if (local.includes("_")) return "first_last@" + domain;
  return "first@" + domain;
}
function applyPattern(pattern: string, first: string, last: string, domain: string): string {
  const f = first.toLowerCase().normalize("NFD").replace(/[^a-z]/g, "");
  const l = last.toLowerCase().normalize("NFD").replace(/[^a-z]/g, "");
  return pattern.replace("first.last", `${f}.${l}`).replace("first_last", `${f}_${l}`).replace("first", f).replace(/@.*/, "@" + domain).replace(/^([^@]*)@/, (m, loc: string) => `${loc}@${domain}`);
}

export async function runContacts(limit = 100): Promise<{ checked: number; contacts: number }> {
  const runId = id("r_");
  run("INSERT INTO runs (id, stage, status, provider, params_json, started_at) VALUES (?,?,?,?,?,?)",
    [runId, "contacts", "running", "", "{}", nowStr()]);
  engineState.running = { stage: "contacts", provider: "", started_at: nowStr(), id: runId };
  engineState.kind = "contacts";
  const companies = rows<{ id: string; name: string; domain: string; website: string }>(
    `SELECT id, name, domain, website FROM companies
     WHERE COALESCE(domain,'') != '' AND profile_checked_at IS NOT NULL AND prospects_checked_at IS NULL
     ORDER BY profile_checked_at LIMIT ?`, [limit]);
  let checked = 0, contacts = 0;
  const errors: string[] = [];
  try {
  for (const c of companies) {
    const base = c.website || `https://${c.domain}`;
    const baseHost = hostOf(base);
    const home = await fetchSameHost(base, baseHost, 12000);
    checked++;
    if (!home.ok || !home.text) { run("UPDATE companies SET prospects_checked_at = ? WHERE id = ?", [nowStr(), c.id]); continue; }
    const html = home.text;
    // One extra request: the contact page when linked.
    let pages = html;
    const contact = html.match(/href="([^"]*(?:contact|about|equipe|team|a-propos)[^"]*)"/i);
    if (contact) {
      try {
        const next = new URL(contact[1], base).toString();
        if (hostOf(next) === c.domain) {
          const p2 = await fetchSameHost(next, c.domain, 10000);
          if (p2.ok) pages += " " + p2.text;
        }
      } catch { /* fine */ }
    }
    const emails = [...new Set((pages.match(EMAIL_RE) ?? []).map((e) => e.toLowerCase()))]
      .filter((e) => !/\.(png|jpg|jpeg|gif|webp|css|js)$/.test(e) && !e.includes("example.") && !e.includes("sentry") && !e.includes("wixpress"));
    if (!emails.length) { run("UPDATE companies SET prospects_checked_at = ? WHERE id = ?", [nowStr(), c.id]); continue; }
    const domain = c.domain;
    let pattern = one<{ pattern: string }>("SELECT pattern FROM email_patterns WHERE domain = ?", [domain])?.pattern ?? "";
    if (!pattern) {
      const sample = emails[0];
      pattern = guessPattern(sample, domain) ?? "";
      if (pattern) {
        run(`INSERT INTO email_patterns (domain, pattern, source, confidence, updated_at) VALUES (?,?,?,?,?)
             ON CONFLICT(domain) DO UPDATE SET pattern=excluded.pattern, updated_at=excluded.updated_at`,
          [domain, pattern, "site mailto", 0.6, nowStr()]);
      }
    }
    // The owner: a person named near an ownership title on the site's pages.
    const text = pages.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    const names: Array<{ first: string; last: string }> = [];
    for (const m of text.matchAll(new RegExp(OWNER_TITLE_RE.source + "[^a-zA-Z]{0,30}" + NAME_RE.source, "gi"))) {
      names.push({ first: m[1], last: m[2] });
    }
    for (const m of text.matchAll(new RegExp(NAME_RE.source + "[^a-zA-Z.]{0,10}" + OWNER_TITLE_RE.source, "gi"))) {
      names.push({ first: m[1], last: m[2] });
    }
    const seen = new Set<string>();
    for (const n of names.slice(0, 2)) {
      const key = (n.first + " " + n.last).toLowerCase();
      if (seen.has(key) || one("SELECT id FROM prospects WHERE LOWER(first_name||' '||last_name) = ? AND company_id = ?", [key, c.id])) continue;
      seen.add(key);
      const email = pattern ? applyPattern(pattern, n.first, n.last, domain) : emails[0];
      const emailStatus = await classifyAddress(email);
      const pid = id("p_");
      const company = one<{ name: string; industry: string; company_size: string }>("SELECT name, industry, company_size FROM companies WHERE id = ?", [c.id]);
      run(
        `INSERT INTO prospects (id, company_id, first_name, last_name, email, title, source, status, score,
          personalization_notes, company, industry, company_size, email_status, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [pid, c.id, n.first, n.last, email, "Owner", "site", "queued", 50,
          `Named on ${company?.name ?? "the company"}'s own site.`, company?.name ?? "", company?.industry ?? "",
          company?.company_size ?? "", emailStatus, nowStr(), nowStr()],
      );
      contacts++;
    }
    // Nobody named on the site: keep the company's own published address as one contact.
    if (!seen.size && emails.length) {
      const email = emails[0];
      const emailStatus = await classifyAddress(email);
      const company = one<{ name: string; industry: string; company_size: string }>("SELECT name, industry, company_size FROM companies WHERE id = ?", [c.id]);
      run(
        `INSERT INTO prospects (id, company_id, first_name, last_name, email, title, source, status, score,
          personalization_notes, company, industry, company_size, email_status, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [id("p_"), c.id, "", "", email, "", "site", "queued", 40,
          "Address published on the company's own site.", company?.name ?? "", company?.industry ?? "",
          company?.company_size ?? "", emailStatus, nowStr(), nowStr()],
      );
      contacts++;
    }
    run("UPDATE companies SET prospects_checked_at = ? WHERE id = ?", [nowStr(), c.id]);
  }
  } catch (e) {
    errors.push(String(e));
  } finally {
    run("UPDATE runs SET status = ?, records = ?, error = ?, ended_at = ? WHERE id = ?",
      [errors.length ? "failed" : "completed", checked, errors.join("; ").slice(0, 500), nowStr(), runId]);
    engineState.running = null;
    engineState.report = { checked, contacts, errors };
    logAction("contacts_run", "contacts", { checked, contacts });
  }
  return { checked, contacts };
}

// ── Verify: MX-based honesty, upgraded by a verifier key from the vault ──

async function hasMx(domain: string): Promise<boolean> {
  try {
    const { resolveMx } = await import("node:dns/promises");
    const records = await resolveMx(domain);
    return Array.isArray(records) && records.length > 0;
  } catch {
    return false;
  }
}

export async function classifyAddress(email: string): Promise<string> {
  if (!email.includes("@")) return "invalid";
  const domain = email.split("@")[1].toLowerCase();
  const mx = await hasMx(domain);
  if (!mx) return "invalid";
  // Honest default: a domain that accepts mail, pattern not confirmed.
  const reoon = getSecret("reoon_api_key");
  const zb = getSecret("zerobounce_api_key");
  const hunter = getSecret("hunter_api_key");
  if (hunter) {
    // Hunter v2 email-verifier: valid / invalid / accept_all / unknown.
    try {
      const res = await fetch(`https://api.hunter.io/v2/email-verifier?email=${encodeURIComponent(email)}&api_key=${encodeURIComponent(hunter)}`);
      if (res.ok) {
        const d = (await res.json()) as { data?: { status?: string } };
        const s = (d.data?.status ?? "").toLowerCase();
        if (s === "valid") return "verified";
        if (s === "accept_all") return "risky";
        if (s === "invalid") return "invalid";
      }
    } catch { /* fall through to MX-based honesty */ }
  }
  if (reoon) {
    try {
      const res = await fetch(`https://emailverifier.reoon.com/api/v1/verify/?email=${encodeURIComponent(email)}&key=${encodeURIComponent(reoon)}`);
      if (res.ok) {
        const data = (await res.json()) as { status?: string; verdict?: string };
        const verdict = (data.status ?? data.verdict ?? "").toLowerCase();
        if (verdict === "valid") return "verified";
        if (verdict.includes("catch")) return "risky";
        if (verdict === "invalid" || verdict === "disposable") return "invalid";
      }
    } catch { /* fall through to guess */ }
  } else if (zb) {
    try {
      const res = await fetch(`https://api.zerobounce.net/v2/validate?api_key=${encodeURIComponent(zb)}&email=${encodeURIComponent(email)}`);
      if (res.ok) {
        const data = (await res.json()) as { status?: string };
        const s = (data.status ?? "").toLowerCase();
        if (s === "valid") return "verified";
        if (s === "catch-all" || s === "risky") return "risky";
        if (s === "invalid") return "invalid";
      }
    } catch { /* fall through */ }
  }
  return "guess";
}

export async function verifyProspect(prospectId: string): Promise<string> {
  const p = one<{ email: string }>("SELECT email FROM prospects WHERE id = ?", [prospectId]);
  if (!p?.email) return "";
  const status = await classifyAddress(p.email);
  run("UPDATE prospects SET email_status = ?, email_verified = ?, updated_at = ? WHERE id = ?",
    [status, status === "verified" ? 1 : 0, nowStr(), prospectId]);
  return status;
}

export function countCompaniesNeedingProfile(): number {
  return scalar("SELECT COUNT(*) AS n FROM companies WHERE COALESCE(domain,'') != '' AND profile_checked_at IS NULL");
}
export function countCompaniesNeedingContacts(): number {
  return scalar("SELECT COUNT(*) AS n FROM companies WHERE COALESCE(domain,'') != '' AND profile_checked_at IS NOT NULL AND prospects_checked_at IS NULL");
}

// Read one company's site facts as text (the writer's "site facts").
export async function siteFacts(domain: string): Promise<string> {
  if (!domain) return "";
  const res = await fetchSameHost(`https://${domain}`, domain, 12000);
  if (!res.ok) return "";
  const text = res.text.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return text.slice(0, 2500);
}
