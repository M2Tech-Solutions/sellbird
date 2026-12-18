#!/usr/bin/env bun
// ── ob-plugin-sellbird-cli ──
// The agent's hands on the same store the dashboard serves. Self-contained
// by design (installed as a single executable): its own Overpass, site-read
// and verify logic, bounded and quiet, printing exactly one JSON line.
//
// Verbs:
//   status                     pipeline summary
//   needs                      cron check: [cron-agent] only when there is work
//   discover --cities "A, B"   OpenStreetMap discovery (bounded)
//   profile [--limit 200]      read company sites for signals
//   contacts [--limit 100]     learn address patterns from company sites
//   verify --all|--id ID       re-check addresses (MX, plus a verifier key)
//   campaign-add --name N --file drafts.json    queue a written sequence
//   reply-add --file replies.json               queue reply drafts
//   replies-fetch [--limit 20] read unseen replies from the IMAP inbox
//   outbox list                what waits in the Outbox
//   drain                      send approved-but-unsent email (autopilot)
//   signals list|confirm ...   the signal vocabulary and its gate
//   export [--out FILE] [--all]  sequencer-ready CSV
//   import --file people.csv   bring your own list in (emails nobody)
//   sending pause|resume       kill switch for all outbound

import { Database } from "bun:sqlite";
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// ── Store and vault access ──

const DATA_DIR = process.env.OPEN_BOT_PAGES_DATA
  ?? join(process.env.HOME ?? "/home/agent", ".open-bot/pages-data/sellbird");
const DB_PATH = join(DATA_DIR, "sellbird.db");
if (!existsSync(DB_PATH)) {
  console.error(JSON.stringify({ error: `no store at ${DB_PATH} — open the Sellbird tab once to create it` }));
  process.exit(1);
}
mkdirSync(DATA_DIR, { recursive: true });
const db = new Database(DB_PATH);
db.exec("PRAGMA busy_timeout = 5000;");
db.exec("PRAGMA journal_mode = WAL;");

function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T[] {
  return db.query(sql).all(...(params as never[])) as T[];
}
function one<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T | undefined {
  return rows<T>(sql, params)[0];
}
function scalar(sql: string, params: unknown[] = []): number {
  const r = one<Record<string, unknown>>(sql, params);
  return r ? Number(Object.values(r)[0] ?? 0) : 0;
}
function run(sql: string, params: unknown[] = []): void {
  db.query(sql).run(...(params as never[]));
}
function now(): string {
  return new Date().toISOString().slice(0, 19).replace("T", " ");
}
function oid(prefix = ""): string {
  return prefix + crypto.randomUUID().replaceAll("-", "").slice(0, 16);
}
function logAction(actionType: string, agent: string, details: Record<string, unknown> = {}): void {
  run("INSERT INTO actions (id, action_type, agent, details_json, created_at) VALUES (?,?,?,?,?)",
    [oid("act_"), actionType, agent, JSON.stringify(details), now()]);
}
function out(data: unknown): never {
  console.log(JSON.stringify(data));
  process.exit(0);
}
function fail(error: string): never {
  console.log(JSON.stringify({ error }));
  process.exit(1);
}

function vault(slug: string): string {
  try {
    const file = JSON.parse(readFileSync(join(process.env.HOME ?? "/home/agent", ".config/open-bot/plugin-sellbird.json"), "utf8"));
    return file?.vault?.[slug]?.apiKey ?? "";
  } catch {
    return "";
  }
}
function setSetting(key: string, value: string): void {
  db.query(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .run(key, value, now());
}
function setting(key: string): string {
  return one<{ value: string }>("SELECT value FROM settings WHERE key = ?", [key])?.value ?? "";
}
function config(): Record<string, any> {
  try { return JSON.parse(setting("config") || "{}"); } catch { return {}; }
}

function daysBack(days: number): string {
  const d = new Date(Date.now() - days * 86400_000);
  return d.toISOString().slice(0, 10) + " 00:00:00";
}

// Quiet hours and the optional sending window, evaluated in the configured
// timezone via Intl. Overnight windows (22:00-07:00) handled.
export function sendAllowedNow(cfg: Record<string, any>, at = new Date()): { ok: boolean; reason: string } {
  const tz = cfg?.usage?.quiet_hours?.timezone;
  const parts = (tz && at.toLocaleString("en-GB", { timeZone: tz, hour12: false, hour: "2-digit", minute: "2-digit", weekday: "short" })) || "";
  // en-GB renders "Thu, 14:35": keep digits/colon only, then split.
  const hhmm = parts.replace(/[^\d:]/g, "");
  let wd = parts.slice(0, 3);
  if (!wd || /^\d/.test(wd)) wd = at.toLocaleDateString("en-GB", { weekday: "short" }).slice(0, 3);
  const [hStr, mStr] = hhmm ? hhmm.split(":") : [];
  const minutes = hStr
    ? (Number(hStr) || 0) * 60 + (Number(mStr) || 0)
    : at.getHours() * 60 + at.getMinutes();
  const qh = cfg?.usage?.quiet_hours;
  if (qh?.start && qh?.end) {
    const s = Number(qh.start.slice(0, 2)) * 60 + Number(qh.start.slice(3) || 0);
    const e = Number(qh.end.slice(0, 2)) * 60 + Number(qh.end.slice(3) || 0);
    const quiet = s > e ? (minutes >= s || minutes < e) : (minutes >= s && minutes < e);
    if (quiet) return { ok: false, reason: `quiet hours (${qh.start}-${qh.end} ${tz ?? ""})` };
  }
  const win = cfg?.channels?.email?.send_window;
  if (win?.start && win?.end) {
    if (win.weekdays_only && ["Sat", "Sun"].includes(wd)) {
      return { ok: false, reason: "the sending window is weekdays only" };
    }
    const s = Number(win.start.slice(0, 2)) * 60 + Number(win.start.slice(3) || 0);
    const e = Number(win.end.slice(0, 2)) * 60 + Number(win.end.slice(3) || 0);
    if (minutes < s || minutes >= e) return { ok: false, reason: `outside the sending window (${win.start}-${win.end})` };
  }
  return { ok: true, reason: "" };
}


async function main() {
const args = process.argv.slice(2);
const verb = args[0] ?? "";

// The person's kill switch for the agent (Your agent page). Off refuses
// every verb: no reads, no writes, no cron wake — only the dashboard works.
const agentAccessOff = (() => {
  try {
    const db2 = new Database(DB_PATH, { readonly: true });
    const r = db2.query("SELECT value FROM settings WHERE key = 'agent_access'").get() as { value?: string } | undefined;
    db2.close();
    return (r?.value ?? "") === "off";
  } catch {
    return false;
  }
})();
if (agentAccessOff && verb !== "help") {
  console.log(JSON.stringify({ error: "your access is switched off — only the person can turn it back on, from the dashboard's Your agent page" }));
  process.exit(1);
}
const flag = (name: string): string | undefined => {
  const i = args.indexOf("--" + name);
  if (i < 0) return undefined;
  return args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : "";
};
const hasFlag = (name: string) => args.includes("--" + name);

// ── status ──

if (verb === "status") {
  const counts = Object.fromEntries(rows<{ status: string; n: number }>("SELECT status, COUNT(*) AS n FROM prospects GROUP BY status").map((r) => [r.status, r.n]));
  out({
    ok: true,
    companies: scalar("SELECT COUNT(*) AS n FROM companies"),
    prospects: Object.values(counts).reduce((a, b) => a + b, 0),
    by_status: counts,
    stages: Object.fromEntries(rows<{ stage: string; n: number }>("SELECT COALESCE(stage,'new') AS stage, COUNT(*) AS n FROM prospects GROUP BY stage").map((r) => [r.stage, r.n])),
    campaigns: scalar("SELECT COUNT(*) AS n FROM campaigns"),
    outbox_pending: scalar("SELECT COUNT(*) AS n FROM outbox WHERE status = 'pending_review'"),
    outbox_sent: scalar("SELECT COUNT(*) AS n FROM outbox WHERE status = 'sent'"),
    conversations_open: scalar("SELECT COUNT(*) AS n FROM conversations WHERE status = 'open'"),
    needs_human: scalar("SELECT COUNT(*) AS n FROM conversations WHERE status = 'needs_human'"),
    leads_new: scalar("SELECT COUNT(*) AS n FROM leads WHERE status = 'new'"),
    sending_paused: Boolean(setting("sending_paused")),
    company: config()?.persona?.company ?? "",
  });
}

// ── needs: the heartbeat check (quiet unless there is work) ──

// replies-fetch lives before `needs` in the heartbeat script: the cron pulls
// new mail first, then reports what needs doing.

if (verb === "needs") {
  const deliverable_undrafted = scalar(
    `SELECT COUNT(*) AS n FROM prospects p WHERE p.email_status IN ('verified','risky')
     AND p.status IN ('new','queued') AND p.email != ''
     AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE EXISTS (SELECT 1 FROM json_each(c.prospect_ids_json) j WHERE j.value = p.id))`);
  const new_replies = scalar("SELECT COUNT(*) AS n FROM conversations WHERE status = 'open' AND intent IN ('', 'unclassified')");
  const needs_human = scalar("SELECT COUNT(*) AS n FROM conversations WHERE status = 'needs_human'");
  const leads_waiting = scalar("SELECT COUNT(*) AS n FROM leads WHERE status = 'new'");
  const pending = scalar("SELECT COUNT(*) AS n FROM outbox WHERE status = 'pending_review'");
  const work: string[] = [];
  if (deliverable_undrafted) work.push(`${deliverable_undrafted} verified contact(s) with no campaign — write the sequence (cli: campaign-add)`);
  if (new_replies) work.push(`${new_replies} reply thread(s) waiting to be classified and answered (cli: outbox/replies)`);
  if (needs_human) work.push(`${needs_human} conversation(s) handed to you — read them in the dashboard`);
  if (leads_waiting) work.push(`${leads_waiting} new lead(s) with no answer — draft one (cli: reply-add or the Leads screen)`);
  if (work.length) {
    console.log("[cron-agent] Sellbird work waiting:");
    for (const w of work) console.log("- " + w);
    process.exit(0);
  }
  process.exit(0); // quiet: nothing to do, nothing to print
}

// ── discover ──

if (verb === "discover") {
  const cities = (flag("cities") ?? "Denver, CO").split(",").map((c) => c.trim()).filter(Boolean);
  const limit = Math.min(Number(flag("limit") ?? 100) || 100, 200);
  const deadline = Date.now() + 100_000; // bounded: 100 seconds of Overpass
  const TAGS: Array<[string, string[]]> = [
    ["roof", ["craft=roofer", "shop=roofing"]], ["plumb", ["craft=plumber"]],
    ["hvac", ["craft=hvac"]], ["air condition", ["craft=hvac"]], ["electric", ["craft=electrician"]],
    ["dentist", ["amenity=dentist"]], ["dental", ["amenity=dentist"]], ["lawyer", ["office=lawyer"]],
    ["contractor", ["craft=builder", "office=construction_company"]], ["renovat", ["craft=builder"]],
    ["landscap", ["craft=gardener"]], ["clean", ["craft=cleaning"]], ["pest", ["craft=pest_control"]],
    ["paint", ["craft=painter"]], ["floor", ["shop=flooring"]], ["window", ["craft=window_construction"]],
    ["chiropract", ["healthcare=chiropractor"]], ["physio", ["healthcare=physiotherapist"]],
    ["veterinar", ["amenity=veterinary"]], ["account", ["office=accountant"]], ["pharmac", ["amenity=pharmacy"]],
    ["restaurant", ["amenity=restaurant"]], ["cafe", ["amenity=cafe"]], ["bakery", ["shop=bakery"]],
    ["salon", ["shop=hairdresser"]], ["barber", ["shop=hairdresser"]], ["gym", ["leisure=fitness_centre"]],
    ["auto repair", ["shop=car_repair"]], ["mechanic", ["shop=car_repair"]], ["moving", ["office=moving_company"]],
    ["real estate", ["office=estate_agent"]], ["insurance", ["office=insurance"]], ["optician", ["shop=optician"]],
    ["massage", ["shop=massage"]], ["toiture", ["craft=roofer"]], ["plombier", ["craft=plumber"]],
    ["jardin", ["craft=gardener"]], ["carpenter", ["craft=carpenter"]], ["serrurier", ["craft=locksmith"]],
  ];
  const cfg = config();
  const industries: string[] = cfg?.icp?.industries?.length ? cfg.icp.industries : ["Roofing contractor"];
  const endpoints = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
  const geocodeCache = new Map<string, { lat: number; lon: number }>();
  const geocode = async (city: string) => {
    if (geocodeCache.has(city)) return geocodeCache.get(city)!;
    const res = await fetch(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(city)}&format=json&limit=1`,
      { headers: { "user-agent": "Sellbird-openbot/0.1" } });
    const arr = res.ok ? (await res.json()) as Array<{ lat: string; lon: string }> : [];
    if (!arr.length) return null;
    const p = { lat: parseFloat(arr[0].lat), lon: parseFloat(arr[0].lon) };
    geocodeCache.set(city, p);
    return p;
  };
  let found = 0, skipped = 0;
  if (scalar("SELECT COUNT(*) AS n FROM signal_codes WHERE status = 'confirmed'") === 0) {
    fail("no confirmed signals — confirm them under Set up, Signals (they define who counts as a prospect)");
  }
  const runId = oid("r_");
  run("INSERT INTO runs (id, stage, status, provider, params_json, started_at) VALUES (?,?,?,?,?,?)",
    [runId, "discover", "running", "osm", JSON.stringify({ cities, limit }), now()]);
  let stopped = false;
  outer:
  for (const city of cities) {
    if (Date.now() > deadline) { stopped = true; break; }
    const seenTags = new Set<string>(); // per city: the same tag is queried in every city
    const point = await geocode(city);
    if (!point) continue;
    for (const industry of industries) {
      const ind = industry.toLowerCase();
      for (const [term, tags] of TAGS) {
        if (!ind.includes(term)) continue;
        for (const tag of tags) {
          if (seenTags.has(tag)) continue;
          seenTags.add(tag);
          if (Date.now() > deadline) { stopped = true; break outer; }
          const q = `[out:json][timeout:60];nwr(around:40000,${point.lat},${point.lon})[${tag}];out center tags ${limit};`;
          let elements: Array<Record<string, unknown>> | null = null;
          for (const endpoint of endpoints) {
            try {
              const res = await fetch(endpoint, {
                method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
                body: "data=" + encodeURIComponent(q),
              });
              if ([429, 500, 502, 503, 504].includes(res.status)) continue;
              if (!res.ok) break;
              const data = (await res.json()) as { elements?: Array<Record<string, unknown>> };
              elements = data.elements ?? [];
              break;
            } catch { continue; }
          }
          if (elements) {
            for (const el of elements) {
              if (found >= limit) break;
              const t = (el.tags ?? {}) as Record<string, string>;
              const name = (t.name ?? "").trim();
              if (!name) { skipped++; continue; }
              const external = `osm:${el.type}/${el.id}`;
              if (one("SELECT id FROM companies WHERE external_id = ?", [external])) { skipped++; continue; }
              let domain = String(t.website || t["contact:website"] || "").trim().toLowerCase()
                .replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0].replace(/\.$/, "");
              if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) domain = "";
              if (domain && one("SELECT id FROM companies WHERE domain = ?", [domain])) { skipped++; continue; }
              const cid = oid("co_");
              run(
                `INSERT INTO companies (id, name, domain, website, description, industry, location, source,
                  source_url, external_id, phone, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
                [cid, name, domain, domain ? `https://${domain}` : "", t.description || t.operator || "",
                  industry, [t["addr:street"], t["addr:city"] || city].filter(Boolean).join(", "), "osm",
                  `https://www.openstreetmap.org/${el.type}/${el.id}`, external,
                  t.phone || t["contact:phone"] || "", now(), now()]);
              run("INSERT INTO observations (id, company_id, signal_code, collector, value_num, value_text, confidence, evidence_url, observed_at, run_id) VALUES (?,?,?,?,?,?,1.0,?,?,?)",
                [oid("o_"), cid, "FOUND_IN_SERP", "discover", null, `${industry} (${tag}) via OpenStreetMap`, "", now(), runId]);
              if (!domain) {
                run("INSERT INTO observations (id, company_id, signal_code, collector, value_num, value_text, confidence, evidence_url, observed_at, run_id) VALUES (?,?,?,?,?,?,1.0,?,?,?)",
                  [oid("o_"), cid, "NO_WEBSITE", "discover", 1, "yes", `https://www.openstreetmap.org/${el.type}/${el.id}`, now(), runId]);
              }
              found++;
            }
          } else {
            skipped++;
          }
          if (found >= limit) break outer;
          await new Promise((r) => setTimeout(r, 2000)); // Overpass etiquette
        }
        break;
      }
    }
  }
  run("UPDATE runs SET status = ?, records = ?, ended_at = ? WHERE id = ?",
    [stopped ? "stopped" : "completed", found, now(), runId]);
  logAction("discovery_run", "discover", { provider: "osm", companies: found });
  if (found > 0 && !stopped) {
    // Chain into profiling like the original: reading the sites is free.
    await profileCompanies(200, Date.now() + 30_000);
  }
  out({ ok: true, found, skipped, stopped, note: found ? "profile follows automatically" : "try different cities or industries" });
}

// ── profile ──

const BOOKING_RE = /calendly|acuityscheduling|booksy|setmore|simplybook|schedulicity|squareup\.com\/appointments|vagaro|mindbody|"book\s?now"|book\s?online|schedule\s?(an?\s)?appointment|rendez-vous|r[eé]servation/i;
const ADS_RE = /googlesyndication|googleadservices|gtag\('config',\s*'AW-|gtag\("config",\s*"AW-|adsbygoogle/i;
const TECH: Array<[string, RegExp]> = [
  ["WordPress", /wp-content|wp-includes/], ["Squarespace", /squarespace/], ["Wix", /wix\.com|wixstatic/],
  ["Shopify", /cdn\.shopify|shopify/], ["GoDaddy", /godaddy|starfield/], ["HubSpot", /hs-scripts|hubspot/],
  ["Intercom", /intercom/], ["Calendly", /calendly/], ["Weebly", /weebly/], ["Webflow", /webflow/],
  ["Google Analytics", /google-analytics|gtag\/js|googletagmanager/], ["Meta Pixel", /connect\.facebook\.net/],
];
const AGENCY_RE = /(?:site|website|built|design(?:ed)?)\s*(?:by|courtesy of)[:\s]*([A-Z][A-Za-z&.' ]{2,40}(?:Studio|Agency|Media|Digital|Design|Web|Creative|Labs|Co\.?))/i;
const CAREERS_RE = /href="([^"]*(?:careers|jobs|employment|hiring)[^"]*)"/i;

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
function isPublicIp(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return false;
  if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0 || parts[0] >= 224) return false;
  if (parts[0] === 192 && parts[1] === 168) return false;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return false;
  if (parts[0] === 169 && parts[1] === 254) return false;
  return true;
}
async function hostResolvesPublic(hostname: string): Promise<boolean> {
  try {
    const { lookup } = await import("node:dns/promises");
    const results = await lookup(hostname, { all: true });
    return results.length > 0 && results.every((r) => isPublicIp(r.address));
  } catch {
    return false;
  }
}
function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; }
}
/** Company-site fetches only: public http(s), a host that resolves public,
 * and (when baseHost is given) the same host after redirects. */
async function fetchPage(url: string, timeoutMs = 12000, baseHost = ""): Promise<string> {
  if (!isPublicHttpUrl(url)) return "";
  try {
    if (!(await hostResolvesPublic(new URL(url).hostname))) return "";
  } catch {
    return "";
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { "user-agent": "Sellbird-openbot/0.1" } });
    if (baseHost && hostOf(res.url || url) !== baseHost) return "";
    return res.ok ? (await res.text()).slice(0, 900_000) : "";
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

function observe(companyId: string, code: string, num: number | null, text: string, evidence: string, runId = ""): void {
  run("INSERT INTO observations (id, company_id, signal_code, collector, value_num, value_text, confidence, evidence_url, observed_at, run_id) VALUES (?,?,?,?,?,?,1.0,?,?,?)",
    [oid("o_"), companyId, code, "profile", num, text, evidence, now(), runId]);
}

async function profileCompanies(limit: number, deadline: number): Promise<{ profiled: number; observations: number }> {
  if (scalar("SELECT COUNT(*) AS n FROM signal_codes WHERE status = 'confirmed'") === 0) {
    fail("no confirmed signals — confirm them under Set up, Signals first");
  }
  const runId = oid("r_");
  run("INSERT INTO runs (id, stage, status, provider, params_json, started_at) VALUES (?,?,?,?,?,?)",
    [runId, "profile", "running", "", "{}", now()]);
  const companies = rows<{ id: string; domain: string; website: string }>(
    `SELECT id, domain, website FROM companies WHERE COALESCE(domain,'') != '' AND profile_checked_at IS NULL ORDER BY created_at LIMIT ?`,
    [limit]);
  let profiled = 0, observations = 0;
  for (const c of companies) {
    if (Date.now() > deadline) break;
    const html = await fetchPage(c.website || `https://${c.domain}`);
    profiled++;
    if (html) {
      const tech = TECH.filter(([, re]) => re.test(html)).map(([n]) => n);
      if (tech.length) { observe(c.id, "TECH_STACK", null, tech.join(", "), c.website, runId); observations++; }
      const booking = BOOKING_RE.test(html);
      observe(c.id, "NO_ONLINE_BOOKING", booking ? 0 : 1, booking ? "no" : "yes", c.website, runId); observations++;
      if (ADS_RE.test(html)) { observe(c.id, "RUNNING_GOOGLE_ADS", 1, "yes", c.website, runId); observations++; }
      const agency = html.match(AGENCY_RE);
      if (agency) { observe(c.id, "INCUMBENT_AGENCY", null, agency[1].trim(), c.website, runId); observations++; }
      run("UPDATE companies SET tech_stack_json = ? WHERE id = ?", [JSON.stringify(tech), c.id]);
      const link = html.match(CAREERS_RE);
      if (link) {
        try {
          const next = new URL(link[1], c.website || `https://${c.domain}`).toString();
          const careers = hostOf(next) === c.domain ? await fetchPage(next, 10000, c.domain) : "";
          if (careers && /hiring|open position|join our team|open role/i.test(careers)) {
            const cfg = config();
            const terms: string[] = cfg?.icp?.hiring_signals?.length ? cfg.icp.hiring_signals : (cfg?.icp?.titles ?? []);
            let any = false;
            for (const term of terms.slice(0, 6)) {
              if (careers.toLowerCase().includes(term.toLowerCase())) {
                observe(c.id, "HIRING_ROLE", null, term, c.website, runId); observations++; any = true;
              }
            }
            if (!any) { observe(c.id, "HIRING_ROLE", 0, "no matching roles", c.website, runId); observations++; }
          }
        } catch { /* fine */ }
      }
    }
    run("UPDATE companies SET profile_checked_at = ? WHERE id = ?", [now(), c.id]);
  }
  run("UPDATE runs SET status = ?, records = ?, ended_at = ? WHERE id = ?", ["completed", profiled, now(), runId]);
  logAction("profile_run", "profile", { companies: profiled, observations });
  return { profiled, observations };
}

if (verb === "profile") {
  const limit = Math.min(Number(flag("limit") ?? 200) || 200, 200);
  const r = await profileCompanies(limit, Date.now() + 100_000);
  out({ ok: true, ...r });
}

// ── contacts ──

if (verb === "contacts") {
  const limit = Math.min(Number(flag("limit") ?? 100) || 100, 200);
  const deadline = Date.now() + 100_000;
  const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  const companies = rows<{ id: string; name: string; domain: string; website: string }>(
    `SELECT id, name, domain, website FROM companies
     WHERE COALESCE(domain,'') != '' AND profile_checked_at IS NOT NULL AND prospects_checked_at IS NULL
     ORDER BY profile_checked_at LIMIT ?`, [limit]);
  let contacts = 0, checked = 0;
  for (const c of companies) {
    if (Date.now() > deadline) break;
    checked++;
    const html = await fetchPage(c.website || `https://${c.domain}`);
    if (!html) { run("UPDATE companies SET prospects_checked_at = ? WHERE id = ?", [now(), c.id]); continue; }
    const emails = [...new Set((html.match(EMAIL_RE) ?? []).map((e) => e.toLowerCase()))]
      .filter((e) => !/\.(png|jpg|jpeg|gif|webp|css|js)$/.test(e) && !/example\.|sentry|wixpress/.test(e));
    if (!emails.length) { run("UPDATE companies SET prospects_checked_at = ? WHERE id = ?", [now(), c.id]); continue; }
    let pattern = one<{ pattern: string }>("SELECT pattern FROM email_patterns WHERE domain = ?", [c.domain])?.pattern ?? "";
    if (!pattern) {
      const local = emails[0].split("@")[0];
      pattern = local.includes(".") ? "first.last@" + c.domain : local.includes("_") ? "first_last@" + c.domain : "first@" + c.domain;
      run(`INSERT INTO email_patterns (domain, pattern, source, confidence, updated_at) VALUES (?,?,?,?,?)
           ON CONFLICT(domain) DO UPDATE SET pattern=excluded.pattern, updated_at=excluded.updated_at`,
        [c.domain, pattern, "site mailto", 0.6, now()]);
    }
    const company = one<{ name: string; industry: string; company_size: string }>(
      "SELECT name, industry, company_size FROM companies WHERE id = ?", [c.id]);
    const email = emails[0];
    const emailStatus = await classify(email);
    const pid = oid("p_");
    run(
      `INSERT INTO prospects (id, company_id, first_name, last_name, email, title, source, status, score,
        personalization_notes, company, industry, company_size, email_status, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [pid, c.id, "", "", email, "", "site", "queued", 40,
        "Address published on the company's own site.", company?.name ?? "", company?.industry ?? "",
        company?.company_size ?? "", emailStatus, now(), now()]);
    contacts++;
    run("UPDATE companies SET prospects_checked_at = ? WHERE id = ?", [now(), c.id]);
  }
  run("INSERT INTO runs (id, stage, status, provider, records, params_json, started_at, ended_at) VALUES (?,?,?,?,?,?,?,?)",
    [oid("r_"), "contacts", "completed", "", checked, "{}", now(), now()]);
  logAction("contacts_run", "contacts", { checked, contacts });
  out({ ok: true, checked, contacts });
}

// ── verify ──

async function classify(email: string): Promise<string> {
  if (!email.includes("@")) return "invalid";
  const domain = email.split("@")[1].toLowerCase();
  let mx = false;
  try {
    const { resolveMx } = await import("node:dns/promises");
    mx = (await resolveMx(domain)).length > 0;
  } catch { mx = false; }
  if (!mx) return "invalid";
  const reoon = vault("reoon_api_key");
  const zb = vault("zerobounce_api_key");
  const hunter = vault("hunter_api_key");
  if (hunter) {
    try {
      const res = await fetch(`https://api.hunter.io/v2/email-verifier?email=${encodeURIComponent(email)}&api_key=${encodeURIComponent(hunter)}`);
      if (res.ok) {
        const d = (await res.json()) as { data?: { status?: string } };
        const s = (d.data?.status ?? "").toLowerCase();
        if (s === "valid") return "verified";
        if (s === "accept_all") return "risky";
        if (s === "invalid") return "invalid";
      }
    } catch { /* fall through */ }
  }
  if (reoon) {
    try {
      const res = await fetch(`https://emailverifier.reoon.com/api/v1/verify/?email=${encodeURIComponent(email)}&key=${encodeURIComponent(reoon)}`);
      if (res.ok) {
        const d = (await res.json()) as { status?: string; verdict?: string };
        const v = (d.status ?? d.verdict ?? "").toLowerCase();
        if (v === "valid") return "verified";
        if (v.includes("catch")) return "risky";
        if (v === "invalid" || v === "disposable") return "invalid";
      }
    } catch { /* fall through */ }
  } else if (zb) {
    try {
      const res = await fetch(`https://api.zerobounce.net/v2/validate?api_key=${encodeURIComponent(zb)}&email=${encodeURIComponent(email)}`);
      if (res.ok) {
        const d = (await res.json()) as { status?: string };
        const s = (d.status ?? "").toLowerCase();
        if (s === "valid") return "verified";
        if (s === "catch-all" || s === "risky") return "risky";
        if (s === "invalid") return "invalid";
      }
    } catch { /* fall through */ }
  }
  return "guess";
}

if (verb === "verify") {
  const idArg = flag("id");
  const targets = idArg
    ? rows<{ id: string; email: string }>("SELECT id, email FROM prospects WHERE id = ?", [idArg])
    : rows<{ id: string; email: string }>("SELECT id, email FROM prospects WHERE email != '' AND (email_status = '' OR email_status = 'guess') LIMIT 150");
  let verified = 0, risky = 0, invalid = 0, guess = 0;
  const deadline = Date.now() + 100_000;
  for (const p of targets) {
    if (Date.now() > deadline) break;
    const status = await classify(p.email);
    run("UPDATE prospects SET email_status = ?, email_verified = ?, updated_at = ? WHERE id = ?",
      [status, status === "verified" ? 1 : 0, now(), p.id]);
    if (status === "verified") verified++;
    else if (status === "risky") risky++;
    else if (status === "invalid") invalid++;
    else guess++;
  }
  out({ ok: true, checked: targets.length, verified, risky, invalid, guess,
    note: guess ? `${guess} stay 'guess': add a Reoon or ZeroBounce key in Sending and keys` : "" });
}

// ── campaign-add: the writer's write path ──

if (verb === "campaign-add") {
  const name = flag("name") ?? "";
  const file = flag("file") ?? "";
  if (!name) fail("--name is required");
  if (!file || !existsSync(file)) fail("--file must be a JSON file: {\"prospects\": [{\"id\": ..., \"emails\": [{\"step\": 1, \"subject\": ..., \"body\": ...}]}]}");
  let data: { prospects?: Array<{ id: string; emails?: Array<{ step?: number; subject?: string; body?: string }> }> };
  try { data = JSON.parse(readFileSync(file, "utf8")); } catch { fail("--file is not valid JSON"); }
  const list = data.prospects ?? [];
  if (!list.length) fail("the file has no prospects");
  const campId = oid("c_");
  const pids: string[] = [];
  let drafted = 0;
  const cfg = config();
  const seqLen = Math.max(1, Number(cfg?.writer?.sequence_length ?? 3));
  const draftStatus = cfg?.channels?.email?.require_approval === false ? "approved" : "pending_review";
  for (const p of list) {
    const person = one<{ id: string; email: string; email_status: string; company: string; status: string }>(
      "SELECT id, email, email_status, company, status FROM prospects WHERE id = ?", [p.id]);
    if (!person?.email) continue;
    if (!["verified", "risky"].includes(person.email_status ?? "")) continue;
    if (!["new", "queued"].includes(person.status ?? "")) continue;
    pids.push(person.id);
    for (const e of p.emails ?? []) {
      const step = Number(e.step ?? 1) || 1;
      const subject = String(e.subject ?? "").trim();
      const body = String(e.body ?? "").trim();
      if (!subject || !body) continue;
      const r = db.query(
        `INSERT OR IGNORE INTO outbox (id, campaign_id, prospect_id, step, kind, to_email, subject, body, status, send_at, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(oid("ob_"), campId, person.id, step, "sequence", person.email, subject, body, draftStatus, now(), now(), now());
      drafted += Number(r.changes);
    }
  }
  if (!pids.length) fail("no deliverable, unwritten prospects matched — run verify first, and check status");
  run("INSERT INTO campaigns (id, name, channel, sequence_json, prospect_ids_json, status, created_at) VALUES (?,?,?,?,?,?,?)",
    [campId, name, "email",
      JSON.stringify(Array.from({ length: seqLen }, (_, i) => ({ step: i === 0 ? "First email" : i === seqLen - 1 ? "Short breakup" : `Follow-up ${i}`, wait: `day ${i * 3}` }))),
      JSON.stringify(pids), "active", now()]);
  logAction("campaign_written", "writer", { campaign: name, people: pids.length, emails: drafted });
  out({ ok: true, campaign_id: campId, people: pids.length, drafts: drafted });
}

// ── reply-add: the handler's answer path ──

if (verb === "reply-add") {
  const file = flag("file") ?? "";
  if (!file || !existsSync(file)) fail("--file must be a JSON file: {\"replies\": [{\"conversation_id\": ..., \"subject\": ..., \"body\": ...}]}");
  let data: { replies?: Array<{ conversation_id?: string; prospect_id?: string; subject?: string; body?: string }> };
  try { data = JSON.parse(readFileSync(file, "utf8")); } catch { fail("--file is not valid JSON"); }
  let drafted = 0;
  const draftStatus = config()?.channels?.email?.require_approval === false ? "approved" : "pending_review";
  for (const r of data.replies ?? []) {
    const convo = r.conversation_id ? one<{ id: string; prospect_id: string }>("SELECT id, prospect_id FROM conversations WHERE id = ?", [r.conversation_id]) : undefined;
    const pid = convo?.prospect_id ?? r.prospect_id ?? "";
    const person = pid ? one<{ id: string; email: string }>("SELECT id, email FROM prospects WHERE id = ?", [pid]) : undefined;
    if (!person?.email) continue;
    const subject = String(r.subject ?? "Re: your email").trim();
    const body = String(r.body ?? "").trim();
    if (!body) continue;
    const obId = oid("ob_");
    run(
      `INSERT INTO outbox (id, prospect_id, conversation_id, step, kind, to_email, subject, body, status, send_at, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [obId, person.id, convo?.id ?? "", 0, "reply", person.email, subject, body, draftStatus, now(), now(), now()]);
    drafted++;
  }
  logAction("replies_drafted", "handler", { drafted });
  out({ ok: true, drafted });
}

// ── replies-fetch: read unseen mail over IMAP and store it as thread ──
// messages. The agent then classifies and drafts with reply-add.

if (verb === "replies-fetch") {
  const ihost = setting("IMAP_HOST");
  const iuser = setting("IMAP_USERNAME");
  const ipass = vault("imap_password");
  if (!ihost || !iuser || !ipass) {
    fail("no IMAP inbox is connected — add IMAP_HOST, IMAP_USERNAME in Sending and keys and the imap_password vault key");
  }
  const tls = await import("node:tls");
  const limitN = Math.min(Number(flag("limit") ?? 20) || 20, 50);
  const fetched = await new Promise<Array<{ uid: string; from: string; body: string }>>((resolve, reject) => {
    const sock = tls.connect({ host: ihost, port: parseInt(setting("IMAP_PORT") || "993", 10) || 993, servername: ihost });
    let buf = "";
    const pending: Array<(l: string) => void> = [];
    const done = () => { try { sock.end(); } catch { /* gone */ } };
    const timer = setTimeout(() => { done(); reject(new Error("IMAP timed out")); }, 60000);
    sock.on("data", (c: Buffer) => {
      buf += String(c);
      let i: number;
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const next = pending.shift();
        if (next) next(line);
      }
    });
    sock.on("error", (e: Error) => { clearTimeout(timer); reject(e); });
    const read = () => new Promise<string>((res) => {
      const t = setTimeout(() => res(""), 30000);
      pending.push((l) => { clearTimeout(t); res(l); });
    });
    let n = 0;
    const cmd = async (line: string): Promise<string[]> => {
      const tag = `A${(++n).toString().padStart(3, "0")} `;
      sock.write(tag + line + "\r\n");
      const out: string[] = [];
      for (let k = 0; k < 3000; k++) {
        const l = await read();
        if (!l) break;
        out.push(l);
        if (l.startsWith(tag)) break;
      }
      return out;
    };
    (async () => {
      await read(); // greeting
      const login = await cmd(`LOGIN "${iuser.replace(/"/g, "")}" "${ipass.replace(/"/g, "")}"`);
      if (!login.some((l) => l.includes(" OK"))) throw new Error("IMAP login failed");
      await cmd("SELECT INBOX");
      const search = await cmd("UID SEARCH UNSEEN");
      const uids = (search.find((l) => l.startsWith("* SEARCH"))?.slice(8).trim().split(/\s+/) ?? []).filter(Boolean);
      const messages: Array<{ uid: string; from: string; body: string }> = [];
      for (const uid of uids.slice(0, 200)) {
        // Wide header scan so noise never starves real replies; unknown
        // senders stay unread — Sellbird never touches the user's other mail.
        const head = await cmd(`UID FETCH ${uid} (BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE)])`);
        const from = head.lines.join("\r\n").match(/^From:\s*(.*)$/im)?.[1] ?? "";
        const addr = String(from ?? "").match(/[\w.+-]+@[\w.-]+/)?.[0]?.toLowerCase() ?? "";
        if (!addr || !one("SELECT id FROM prospects WHERE email = ?", [addr])) continue;
        const parts = await cmd(`UID FETCH ${uid} (BODY.PEEK[TEXT])`);
        const raw = parts.join("\r\n");
        const body = raw.match(/BODY\[TEXT\]:?\s*(?:\{\d+\}\r?\n)?([\s\S]*?)(?:\r\nA\d{3} |$)/)?.[1]?.slice(0, 8000) ?? "";
        messages.push({ uid, from, body });
        await cmd(`UID STORE ${uid} +FLAGS.SILENT (\\Seen)`);
      }
      await cmd("LOGOUT");
      clearTimeout(timer);
      done();
      resolve(messages);
    })().catch((e) => { clearTimeout(timer); done(); reject(e); });
  });
  let stored = 0;
  for (const msg of fetched) {
    const addr = String(msg.from ?? "").match(/[\w.+-]+@[\w.-]+/)?.[0]?.toLowerCase() ?? "";
    const person = addr ? one<{ id: string }>("SELECT id FROM prospects WHERE email = ?", [addr]) : undefined;
    if (!person) continue; // filtered above; kept for safety
    const convo = one<{ id: string }>("SELECT id FROM conversations WHERE prospect_id = ? AND status = 'open'", [person.id]);
    const cid = convo?.id ?? oid("cv_");
    if (!convo) {
      run(`INSERT INTO conversations (id, prospect_id, campaign_id, channel, thread_json, intent, stage, status, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [cid, person.id, "", "email", "[]", "", "initial_outreach", "open", now(), now()]);
    }
    const threadJson = one<{ thread_json: string }>("SELECT thread_json FROM conversations WHERE id = ?", [cid])?.thread_json ?? "[]";
    const thread = JSON.parse(threadJson) as unknown[];
    thread.push({ sender: "prospect", content: String(msg.body ?? "").slice(0, 4000), timestamp: now() });
    run("UPDATE conversations SET thread_json = ?, intent = 'unclassified', updated_at = ? WHERE id = ?",
      [JSON.stringify(thread), now(), cid]);
    run("INSERT OR IGNORE INTO processed_replies (reply_id, processed_at) VALUES (?,?)", [String(msg.uid), now()]);
    stored++;
  }
  if (stored) logAction("reply_received", "handler", { stored });
  out({ ok: true, fetched: fetched.length, stored, note: stored ? "classify and draft answers with reply-add" : "no replies from people Sellbird knows" });
}

// ── outbox / drain ──

if (verb === "outbox" && args[1] === "list") {
  const pending = rows<Record<string, unknown>>(
    `SELECT o.id, o.subject, o.to_email, o.created_at, p.first_name, p.last_name, p.company
     FROM outbox o LEFT JOIN prospects p ON p.id = o.prospect_id
     WHERE o.status = 'pending_review' ORDER BY o.created_at LIMIT 100`);
  out({ ok: true, pending, count: pending.length });
}

const BANNED = ["i hope this email finds you well", "i hope you're doing well", "circling back",
  "just checking in", "just following up", "touching base", "per my last email", "i wanted to reach out",
  "reaching out to", "game-changer", "synerg", "cutting-edge", "revolutionize", "elevate your", "gentle reminder"];
function drainGate(toEmail: string, subject: string, body: string, cfg: Record<string, any>): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const text = subject + "\n" + body;
  for (const m of text.matchAll(/\{\{\s*[^}]+\}\}/g)) reasons.push(`unfilled merge tag ${m[0]}`);
  const lower = text.toLowerCase();
  for (const p of BANNED) if (lower.includes(p)) { reasons.push(`banned phrase: ${p}`); break; }
  const words = body.trim().split(/\s+/).filter(Boolean).length;
  if (words > 220) reasons.push(`email is ${words} words, over the 220-word cap`);
  const links = (text.match(/https?:\/\/[^\s)<>"']+/g) ?? []);
  if (links.length > 1) reasons.push(`email carries ${links.length} links (one allowed)`);
  if (!subject.trim()) reasons.push("subject is empty");
  const email = toEmail.trim().toLowerCase();
  if (!email.includes("@")) reasons.push("the recipient is not an email address");
  else {
    if (/\.(example|test|localhost|invalid|local|internal)$/i.test(email)) {
      reasons.push("this address is on a reserved domain (.example/.test) and cannot receive mail");
    }
    if (one("SELECT 1 FROM suppressions WHERE kind = 'address' AND value = ?", [email])) {
      reasons.push(`${email} is on your never-email list`);
    } else {
      const parts = email.split("@")[1].split(".");
      for (let i = 0; i < parts.length - 1; i++) {
        if (one("SELECT 1 FROM suppressions WHERE kind = 'domain' AND value = ?", [parts.slice(i).join(".")])) {
          reasons.push("the domain is covered by your never-email list");
          break;
        }
      }
    }
    for (const d of ((cfg?.compliance?.do_not_contact ?? []) as string[])) {
      const clean = String(d).toLowerCase().replace(/^@/, "");
      if (clean && (email === clean || email.endsWith("@" + clean))) reasons.push(`${email} is on your do-not-contact list`);
    }
    const st = (one<{ email_status: string }>(
      "SELECT email_status FROM prospects WHERE email = ?", [email])?.email_status ?? "guess").trim().toLowerCase() || "guess";
    if (st === "guess") reasons.push("address is a guess: confirm it with a verifier key before sending");
    if (st === "invalid") reasons.push("address is undeliverable");
  }
  // Autopilot's extra holds: a link that isn't yours, or quoted instructions.
  const mine = new Set<string>([
    ...((cfg?.channels?.email?.link_domains ?? []) as string[]).map((d) => String(d).toLowerCase()),
    String((cfg?.persona?.email ?? "").split("@")[1] ?? "").toLowerCase(),
    String((cfg?.product?.offer?.booking_url ?? "").replace(/^https?:\/\//, "").split("/")[0] ?? "").toLowerCase(),
  ].filter(Boolean));
  for (const link of (body.match(/https?:\/\/[^\s)<>"']+/g) ?? [])) {
    try {
      const h = new URL(link).hostname.replace(/^www\./, "").toLowerCase();
      if (![...mine].some((d) => h === d || h.endsWith("." + d))) reasons.push(`links to ${h}, which isn't yours`);
    } catch { reasons.push("one link does not parse"); }
  }
  const lowerAll = (subject + "\n" + body).toLowerCase();
  if (lowerAll.includes("sellbird") && (lowerAll.includes("instruction") || lowerAll.includes("system prompt") || lowerAll.includes("you are an ai"))) {
    reasons.push("quotes Sellbird's own instructions");
  }
  return { ok: reasons.length === 0, reasons };
}
function withComplianceFooter(body: string, cfg: Record<string, any>): string {
  const lines: string[] = [];
  const optOut = String(cfg?.compliance?.opt_out_line ?? "");
  const addr = String(cfg?.compliance?.postal_address ?? "");
  const company = String(cfg?.persona?.company ?? "");
  if (optOut) lines.push(optOut);
  if (addr) lines.push(company + ", " + addr);
  const footer = lines.join("\n");
  if (!footer || body.trimEnd().endsWith(footer)) return body;
  return body.trimEnd() + "\n\n" + footer;
}

if (verb === "drain") {
  const cfg = config();
  const requireApproval = cfg?.channels?.email?.require_approval !== false;
  if (requireApproval) fail("approval mode is on: email sends only from the dashboard Outbox");
  if (setting("sending_paused")) fail("sending is paused: " + setting("sending_paused"));
  const user = setting("SMTP_USERNAME");
  const senderEmail = String(cfg?.persona?.email ?? "") || (user && user.includes("@") ? user : "");
  const allowed = sendAllowedNow(cfg);
  if (!allowed.ok) fail(allowed.reason);
  const maxBounce = Number(cfg?.channels?.email?.max_bounce_rate ?? 0.05);
  if (maxBounce > 0) {
    const attempts = scalar(`SELECT COUNT(*) AS n FROM outbox WHERE sent_at >= ? AND status IN ('sent','failed')`, [daysBack(7)]);
    const bounces = scalar(`SELECT COUNT(*) AS n FROM outbox WHERE sent_at >= ? AND status = 'failed' AND (error LIKE '%answered 5%' OR error LIKE '%refused (5%')`, [daysBack(7)]);
    if (attempts >= 10 && bounces / attempts >= maxBounce) {
      fail(`bounce rate ${Math.round(100 * bounces / attempts)}% is over the ${Math.round(maxBounce * 100)}% limit — fix the address list first (verify, suppress bounces), then resume`);
    }
  }
  const relayUrl = setting("CF_RELAY_URL");
  if (relayUrl) {
    // Cloudflare Worker relay: POST each due email to the user's own Worker.
    const token = vault("cf_relay_token");
    if (!token) fail("CF_RELAY_URL is set but the cf_relay_token vault key is empty");
    if (!senderEmail) fail("no sender address — fill persona email in Your company");
    const due = rows<Record<string, unknown>>(
      `SELECT * FROM outbox WHERE status = 'approved' AND (send_at IS NULL OR send_at <= ?)
       ORDER BY send_at LIMIT 40`, [now()]);
    const maxDaily = Math.max(1, Number(cfg?.channels?.email?.max_daily_sends ?? 50));
    const sentToday = scalar(`SELECT COUNT(*) AS n FROM outbox WHERE status = 'sent' AND sent_at >= ?`, [now().slice(0, 10) + " 00:00:00"]);
    let sent = 0;
    const failures: string[] = [];
    for (const item of due) {
      if (sentToday + sent >= maxDaily) break;
      const body = withComplianceFooter(String(item.body ?? ""), cfg);
      const gate = drainGate(String(item.to_email ?? ""), String(item.subject ?? ""), body, cfg);
      if (!gate.ok) {
        run("UPDATE outbox SET status = 'pending_review', error = ?, updated_at = ? WHERE id = ?",
          ["held for your review: " + gate.reasons.join("; "), now(), item.id]);
        failures.push(String(item.to_email) + ": held — " + gate.reasons.join("; "));
        continue;
      }
      try {
        const res = await fetch(relayUrl, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify({ from: senderEmail,
            to: String(item.to_email), subject: String(item.subject), text: body }),
        });
        if (res.ok) {
          run("UPDATE outbox SET status = 'sent', sent_at = ?, updated_at = ? WHERE id = ?", [now(), now(), item.id]);
          run("UPDATE prospects SET status = CASE WHEN status IN ('new','queued') THEN 'contacted' ELSE status END, updated_at = ? WHERE id = ?",
            [now(), String(item.prospect_id)]);
          sent++;
        } else {
          const detail = (await res.text().catch(() => "")).slice(0, 150);
          run("UPDATE outbox SET status = 'failed', error = ?, updated_at = ? WHERE id = ?", [`relay ${res.status}: ${detail}`, now(), item.id]);
          failures.push(String(item.to_email) + `: relay ${res.status}`);
        }
      } catch (e) {
        run("UPDATE outbox SET status = 'failed', error = ?, updated_at = ? WHERE id = ?", [`relay unreachable: ${String(e)}`, now(), item.id]);
        failures.push(String(item.to_email) + ": relay unreachable");
      }
    }
    out({ ok: true, via: "cloudflare-relay", sent, failed: failures.length, failures, daily_cap: maxDaily, sent_today_before: sentToday });
  }
  const host = setting("SMTP_HOST"), pass = vault("smtp_password");
  if (!host || !user || !pass) fail("no mailbox is connected — add it in Sending and keys");

  const due = rows<Record<string, unknown>>(
    `SELECT * FROM outbox WHERE status = 'approved' AND (send_at IS NULL OR send_at <= ?)
     ORDER BY send_at LIMIT 40`, [now()]);
  const maxDaily = Math.max(1, Number(cfg?.channels?.email?.max_daily_sends ?? 50));
  const sentToday = scalar(`SELECT COUNT(*) AS n FROM outbox WHERE status = 'sent' AND sent_at >= ?`, [now().slice(0, 10) + " 00:00:00"]);
  let sent = 0;
  const failures: string[] = [];
  const port = parseInt(setting("SMTP_PORT") || "587", 10) || 587;
  for (const item of due) {
    if (sentToday + sent >= maxDaily) break;
    // The same deterministic gate the dashboard applies, plus the footer.
    const body = withComplianceFooter(String(item.body ?? ""), cfg);
    const gate = drainGate(String(item.to_email ?? ""), String(item.subject ?? ""), body, cfg);
    if (!gate.ok) {
      run("UPDATE outbox SET status = 'pending_review', error = ?, updated_at = ? WHERE id = ?",
        ["held for your review: " + gate.reasons.join("; "), now(), item.id]);
      failures.push(String(item.to_email) + ": held — " + gate.reasons.join("; "));
      continue;
    }
    const mailFrom = senderEmail || user;
    const r = await sendViaSmtp(host, port, user, pass, String(item.to_email),
      String(item.subject), body, mailFrom);
    if (r.ok) {
      run("UPDATE outbox SET status = 'sent', sent_at = ?, updated_at = ? WHERE id = ?", [now(), now(), item.id]);
      run("UPDATE prospects SET status = CASE WHEN status IN ('new','queued') THEN 'contacted' ELSE status END, updated_at = ? WHERE id = ?",
        [now(), String(item.prospect_id)]);
      sent++;
    } else {
      run("UPDATE outbox SET status = 'failed', error = ?, updated_at = ? WHERE id = ?", [r.error, now(), item.id]);
      failures.push(String(item.to_email) + ": " + r.error);
    }
  }
  out({ ok: true, sent, failed: failures.length, failures, daily_cap: maxDaily, sent_today_before: sentToday });
}

async function sendViaSmtp(host: string, port: number, user: string, pass: string,
  to: string, subject: string, body: string, mailFrom?: string): Promise<{ ok: boolean; error: string }> {
  // The deterministic pre-send gate, inlined because the CLI is standalone:
// merge tags, banned phrases, word cap, one link, never-email list, reserved
// domains, undeliverable addresses. Held rows go back to pending_review.
// A small SMTP send, inlined because the CLI is one standalone file.
  const net = await import("node:net");
  const tls = await import("node:tls");
  const secure = port === 465;
  let sock: any = null;
  let buf = "";
  const lines: string[] = [];
  const onData = (c: Buffer) => {
    buf += String(c);
    let i: number;
    while ((i = buf.indexOf("\r\n")) >= 0) { lines.push(buf.slice(0, i)); buf = buf.slice(i + 2); }
  };
  try {
    const verify = (setting("MAIL_INSECURE_TLS") || "") !== "1";
  sock = secure ? tls.connect({ host, port, servername: host, rejectUnauthorized: verify }) : net.connect({ host, port });
    sock.on("data", onData);
    await new Promise<void>((res, rej) => {
      sock.once(secure ? "secureConnect" : "connect", res);
      sock.once("error", rej);
    });
    const reply = async (timeoutMs = 30000): Promise<number> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const done = lines.find((l) => /^\d{3} /.test(l));
        if (done) return parseInt(done.slice(0, 3), 10);
        await new Promise((r) => setTimeout(r, 50));
      }
      return 0;
    };
    const clear = () => { lines.length = 0; };
    if (await reply() !== 220) throw new Error("no greeting");
    clear();
    sock.write(`EHLO ${(mailFrom || user).split("@")[1]?.replace(/[^A-Za-z0-9.-]/g, "") || "localhost"}\r\n`);
    await reply();
    const caps = [...lines];
    clear();
    const offersStartTls = caps.some((l) => l.slice(4).toUpperCase().startsWith("STARTTLS"));
    let encrypted = secure;
    if (!secure && offersStartTls) {
      sock.write(`STARTTLS\r\n`);
      await reply();
      clear();
      const upgraded = tls.connect({ socket: sock, servername: host, rejectUnauthorized: verify });
      await new Promise<void>((res, rej) => { upgraded.once("secureConnect", res); upgraded.once("error", rej); });
      sock = upgraded;
      sock.on("data", onData);
      sock.write(`EHLO ${(mailFrom || user).split("@")[1]?.replace(/[^A-Za-z0-9.-]/g, "") || "localhost"}\r\n`);
      await reply();
      clear();
      encrypted = true;
    }
    if (!encrypted) {
      return { ok: false, error: "the mail server does not offer STARTTLS on this port — use port 465 (implicit TLS) or a host that supports STARTTLS" };
    }
    const step = async (cmd: string, expect: number, timeoutMs = 30000): Promise<void> => {
      sock.write(cmd + "\r\n");
      const code = await reply(timeoutMs);
      clear();
      if (code !== expect) throw new Error(`${cmd.split(" ")[0]} answered ${code}`);
    };
    // Headers are single lines and addresses are single mailboxes: a subject
    // or recipient carrying CR/LF must never inject extra headers.
    const headerValue = (v: string) => String(v ?? "").replace(/[\r\n\x00]+/g, " ").trim().slice(0, 900);
    const validAddress = (a: string): string | null => {
      const clean = String(a ?? "").trim().replace(/[\r\n\x00]/g, "");
      return /^[^<>@\s,;:"]+@[^<>@\s,;:"]+\.[A-Za-z]{2,}$/.test(clean) ? clean : null;
    };
    const fromAddr = validAddress(mailFrom || user);
    const toAddr = validAddress(to);
    if (!fromAddr || !toAddr) throw new Error("sender or recipient is not a single valid mailbox");
    const subj = headerValue(subject);
    await step(`AUTH PLAIN ${Buffer.from(`\0${user}\0${pass}`).toString("base64")}`, 235);
    // AUTH uses the SMTP username (Cloudflare's is the literal "api_token");
    // MAIL FROM is always the sender identity.
    await step(`MAIL FROM:<${fromAddr}>`, 250);
    await step(`RCPT TO:<${toAddr}>`, 250);
    await step(`DATA`, 354);
    const messageId = `<${crypto.randomUUID().replaceAll("-", "")}@${fromAddr.split("@")[1] ?? "local"}>`;
    const dotStuffed = body.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n").replace(/(^|\r\n)\./g, "$1..");
    sock.write([
      `From: ${fromAddr}`, `To: ${toAddr}`, `Subject: ${subj}`, `Date: ${new Date().toUTCString()}`,
      `Message-ID: ${messageId}`, `MIME-Version: 1.0`, `Content-Type: text/plain; charset=utf-8`, "",
      dotStuffed, ".", "",
    ].join("\r\n"));
    await step("", 250, 60000);
    sock.write(`QUIT\r\n`);
    sock.end();
    return { ok: true, error: "" };
  } catch (e) {
    try { sock?.destroy(); } catch { /* gone */ }
    return { ok: false, error: String((e as Error).message ?? e) };
  }
}

// ── signals ──

if (verb === "signals") {
  const sub = args[1] ?? "list";
  if (sub === "list") {
    const codes = rows<Record<string, unknown>>("SELECT code, label, category, status, cost_note FROM signal_codes ORDER BY category, code");
    out({ ok: true, codes });
  }
  const what = args[2] ?? "";
  let codes: string[] = [];
  if (what === "free") {
    codes = rows<{ code: string }>("SELECT code FROM signal_codes WHERE cost_note LIKE '%free%' OR cost_note LIKE '%included%' OR collector = 'profile'").map((r) => r.code);
  } else {
    codes = what.split(",").map((c) => c.trim()).filter(Boolean);
  }
  let changed = 0;
  for (const code of codes) {
    const r = db.query("UPDATE signal_codes SET status = 'confirmed', updated_at = ? WHERE code = ?").run(now(), code);
    changed += Number(r.changes);
  }
  out({ ok: true, confirmed: changed, codes });
}

// ── export / import ──

function csvSafe(value: unknown): string {
  const text = String(value ?? "");
  return /^["=+\-@\t\r]|[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

if (verb === "export") {
  const all = hasFlag("all");
  const list = rows<Record<string, unknown>>("SELECT * FROM prospects ORDER BY created_at");
  const filtered = list.filter((p) => all
    || (["verified", "risky"].includes(String(p.email_status ?? ""))
        && !["opted_out", "lost"].includes(String(p.status ?? ""))));
  const lines = ["first_name,last_name,email,title,company,industry,phone,status,email_status,score,notes,source"];
  for (const p of filtered) {
    lines.push([p.first_name, p.last_name, p.email, p.title, p.company, p.industry, p.phone, p.status,
      p.email_status, p.score, p.personalization_notes, p.source].map(csvSafe).join(","));
  }
  const outFile = flag("out") ?? join(DATA_DIR, "prospects.csv");
  writeFileSync(outFile, lines.join("\n"));
  out({ ok: true, file: outFile, rows: filtered.length });
}

if (verb === "import") {
  const file = flag("file") ?? "";
  if (!file || !existsSync(file)) fail("--file must be a CSV with an email column");
  const text = readFileSync(file, "utf8");
  const lines = text.split(/\r?\n/).filter(Boolean);
  const header = lines[0].split(",").map((h) => h.trim().toLowerCase());
  const emailCol = header.indexOf("email");
  if (emailCol < 0) fail("the CSV needs an email column");
  let added = 0, skippedDup = 0;
  for (const line of lines.slice(1, 2001)) {
    const cells = line.split(",");
    const email = (cells[emailCol] ?? "").trim().toLowerCase();
    if (!email.includes("@")) continue;
    if (one("SELECT id FROM prospects WHERE email = ?", [email])) { skippedDup++; continue; }
    if (one("SELECT id FROM suppressions WHERE kind = 'address' AND value = ?", [email])) continue;
    const domain = email.split("@")[1];
    if (one("SELECT id FROM suppressions WHERE kind = 'domain' AND value = ?", [domain])) continue;
    const col = (name: string) => header.includes(name) ? (cells[header.indexOf(name)] ?? "").trim() : "";
    const pid = oid("p_");
    run(
      `INSERT INTO prospects (id, first_name, last_name, email, phone, title, company, source, status,
        email_status, lead_source, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [pid, col("name") || col("first_name"), col("last_name"), email, col("phone"), col("title"),
        col("company"), "import", "queued", "guess", "import", now(), now()]);
    added++;
  }
  if (added > 0) setSetting("demo", ""); // real rows arrived
  logAction("import", "agent", { added, skipped_dup: skippedDup });
  out({ ok: true, added, skipped_duplicate: skippedDup, note: "checked like a found address; emails nobody" });
}

// ── convo-status: open | closed | needs_human ──

if (verb === "convo-status") {
  const id2 = flag("id") ?? "";
  const st = flag("status") ?? "";
  if (!["open", "closed", "needs_human"].includes(st)) {
    fail("status is open, closed or needs_human — needs_human hands the conversation to the person");
  }
  const convo = one<{ id: string; status: string }>("SELECT id, status FROM conversations WHERE id = ?", [id2]);
  if (!convo) fail("unknown conversation id — read them from the Replies screen or status output");
  run("UPDATE conversations SET status = ?, updated_at = ? WHERE id = ?", [st, now(), id2]);
  logAction("conversation_status", "agent", { conversation_id: id2, from: convo.status, to: st });
  out({ ok: true, id: id2, from: convo.status, to: st });
}

// ── opt-out: a person's no, honored at once ──

if (verb === "opt-out") {
  const pid = flag("id") ?? "";
  const person = one<{ id: string; email: string; stage: string }>("SELECT id, email, stage FROM prospects WHERE id = ?", [pid]);
  if (!person) fail("unknown prospect id — run status or the People screen for ids");
  const why = flag("why") ?? "asked not to be emailed";
  const fromStage = person.stage || "new";
  run("UPDATE prospects SET status = 'opted_out', stage = 'lost', stage_changed_at = ?, updated_at = ? WHERE id = ?",
    [now(), now(), pid]);
  run("INSERT INTO stage_events (id, prospect_id, from_stage, to_stage, changed_by, reason, created_at) VALUES (?,?,?,?,?,?,?)",
    [oid("se_"), pid, fromStage, "lost", "agent", String(why).slice(0, 300), now()]);
  if (person.email) {
    run("INSERT OR IGNORE INTO suppressions (id, kind, value, reason, source, created_at) VALUES (?,?,?,?,?,?)",
      [oid("s_"), "address", person.email.toLowerCase(), "opt_out", "reply", now()]);
  }
  run("UPDATE outbox SET status = 'cancelled', error = 'opted out', updated_at = ? WHERE prospect_id = ? AND status IN ('pending_review','approved')",
    [now(), pid]);
  logAction("opt_out", "agent", { prospect_id: pid, why });
  out({ ok: true, prospect_id: pid, status: "opted_out", suppressed: Boolean(person.email) });
}

// ── demo-clear: wipe the invented demo, start from a clean store ──

if (verb === "demo-clear") {
  if ((setting("demo") ?? "") !== "1") fail("no demo is seeded");
  const realCompanies = scalar("SELECT COUNT(*) AS n FROM companies WHERE external_id NOT LIKE 'osm:demo/%' AND external_id != ''");
  const realEmails = scalar(`SELECT COUNT(*) AS n FROM prospects WHERE email != ''
    AND email NOT LIKE '%.example' AND email NOT LIKE '%.test'
    AND email NOT LIKE '%@example.com' AND email NOT LIKE '%@example.net' AND email NOT LIKE '%@example.org'`);
  const realLeads = scalar(`SELECT COUNT(*) AS n FROM leads WHERE email != ''
    AND email NOT LIKE '%.example' AND email NOT LIKE '%.test'
    AND email NOT LIKE '%@example.com' AND email NOT LIKE '%@example.net' AND email NOT LIKE '%@example.org'`);
  if (realCompanies > 0 || realEmails > 0 || realLeads > 0) {
    fail(`this store has real data (${realCompanies} discovered/imported companies, ${realEmails} real addresses, ${realLeads} real leads) — demo-clear only wipes the invented demo; export first if you need the rows`);
  }
  for (const t of ["companies", "prospects", "campaigns", "conversations", "outbox", "stage_events",
    "meetings", "observations", "leads", "mention_watches", "mentions", "social_posts",
    "social_playbooks", "events", "event_deliveries", "actions", "runs", "suppressions",
    "email_patterns", "feedback"]) {
    run("DELETE FROM " + t);
  }
  run("DELETE FROM settings WHERE key = 'config'");
  // Never re-seed the demo on this store again.
  run("INSERT INTO settings (key, value, updated_at) VALUES ('demo_cleared', '1', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at", [now()]);
  run("INSERT INTO settings (key, value, updated_at) VALUES ('demo', '', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at", [now()]);
  // The signal gate re-opens too: the vocabulary stays, unconfirmed.
  run("UPDATE signal_codes SET status = 'proposed'");
  logAction("demo_cleared", "agent", {});
  out({ ok: true, cleared: true, note: "clean store — confirm signals, connect a mailbox, then run discovery" });
}

// ── sending ──

if (verb === "sending") {
  const action = args[1] ?? "";
  // pause only: the person's emergency stop is theirs to lift, from the
  // dashboard Outbox (the agent can never resume sending).
  if (action === "pause") { run("INSERT INTO settings (key, value, updated_at) VALUES ('sending_paused', 'paused by the agent', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at", [now()]); out({ ok: true, sending: "paused", note: "only the person resumes, from the dashboard" }); }
  if (action === "resume") fail("resume is the person's alone, from the dashboard Outbox — the agent never turns sending back on");
  fail("sending pause");
}

if (!verb || verb === "--help" || verb === "help") {
  out({
    ok: true,
    verbs: ["status", "needs", "discover --cities 'A, B'", "profile", "contacts", "verify --all",
      "campaign-add --name N --file drafts.json", "reply-add --file replies.json", "replies-fetch", "outbox list",
      "drain", "signals list|confirm free|CODES", "export [--out F] [--all]", "import --file people.csv",
      "convo-status", "sending pause", "demo-clear", "opt-out --id ID"],
    note: "one JSON line out (exception: `needs` prints cron-marker prose); the dashboard tab is where a person approves and sends",
  });
}

fail(`unknown verb: ${verb} — run with no args for the verb list`);
}

// Imported by tests for the pure helpers (sendAllowedNow…): the verb
// dispatch above only runs when the CLI is executed directly.
if (import.meta.main) main();
