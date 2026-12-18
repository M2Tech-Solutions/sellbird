// ── The dashboard API, part 1: setup, settings, company, offer, engine,
// stats, today, signals, discovery, live status ──

import {
  rows, one, scalar, id, nowStr, daysAgoStr, getSetting, setSetting, deleteSetting, logAction, run,
} from "./db.ts";
import {
  loadConfig, saveCompanySection, companyView, offerView, complianceView, bookingPrefix,
  MAX_OFFER_CHARS, PROPOSED_KEY, saveConfig, type SellbirdConfig,
} from "./config.ts";
import { SIGNAL_CATALOG, CATEGORY_META, CATEGORY_ORDER, RECOMMENDED, DISCOVERY_PROVIDERS, OSM_TAG_MAP } from "./catalog.ts";
import { engineRunning, engineState, runDiscovery, runProfile, runContacts, countCompaniesNeedingProfile, countCompaniesNeedingContacts } from "./engine.ts";
import { smtpConfigured, imapConfigured, imapHealth, sendMail } from "./mail.ts";
import { getSecret, setSecretViaVault } from "./secrets.ts";

export const FINDING_CHOICE_KEY = "finding_sources_choice";

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status, headers: { "content-type": "application/json" },
  });
}
export function refuse(message: string, code = 409): Response {
  return json({ success: false, message }, code);
}

export function engineWorkerLog(agent: string, details: Record<string, unknown>): void {
  logAction(agent, agent, details);
}

// ── Setup status ──

const SETUP_FIX: Record<string, { fix: string; field?: string; fix_label: string }> = {
  venv: { fix: "help", fix_label: "How to install" },
  env_file: { fix: "settings", fix_label: "Open Sending and keys" },
  email_provider: { fix: "settings", fix_label: "Connect your email" },
  verifier: { fix: "settings", field: "reoon-key", fix_label: "Add a key" },
  config: { fix: "company", field: "co-p-name", fix_label: "Open Your company" },
  product_trained: { fix: "company", fix_label: "Open Your company" },
  linkedin: { fix: "settings", fix_label: "Open Sending and keys" },
  cloudflare: { fix: "settings", fix_label: "Open Sending and keys" },
  warmup_service: { fix: "inboxes", fix_label: "Open Inboxes" },
  find_sources: { fix: "discover", fix_label: "Open Find businesses" },
  signals: { fix: "signals", fix_label: "Review signals" },
};

function buildChecks(): Array<Record<string, unknown>> {
  const cfg = loadConfig();
  const smtp = smtpConfigured();
  const verifier = Boolean(getSecret("reoon_api_key") || getSecret("zerobounce_api_key") || getSecret("hunter_api_key"));
  const imap = imapConfigured();
  const codeCounts = rows<{ status: string; n: number }>("SELECT status, COUNT(*) AS n FROM signal_codes GROUP BY status");
  const by = Object.fromEntries(codeCounts.map((r) => [r.status, r.n])) as Record<string, number>;

  const checks = [
    {
      id: "venv", label: "Install Sellbird", done: true, required: true,
      help: "Sellbird runs as an open-bot plugin — installed already.",
    },
    {
      id: "env_file", label: "Add your keys", done: smtp || verifier || imap, required: true,
      help: "Your email and address-checking keys stay on this computer. Add them in Sending and keys.",
    },
    {
      id: "email_provider", label: "Connect your email", done: smtp, required: true,
      help: "Enter your SMTP host, username, and password in Sending and keys.",
    },
    {
      id: "verifier", label: "Add a key for checking addresses", done: verifier, required: true,
      help: "Add a Reoon (free 600/mo), ZeroBounce, or Hunter key in Sending and keys. Without one, found emails stay 'guess' and are never sent.",
      recommend: RECOMMENDED.jobs.verify, disclosure: RECOMMENDED.disclosure,
    },
    {
      id: "config", label: "Tell Sellbird about your company",
      done: cfg.persona.company !== "Your Company" && cfg.product.name !== "Your Product", required: true,
      help: "What you sell and who you sell to. Fill in Your company, or ask your agent to train Sellbird on your website.",
    },
    {
      id: "product_trained", label: "Teach Sellbird your product", done: Boolean(cfg.knowledge), required: true,
      help: 'Sellbird reads your website to learn what you sell. Ask your agent: "Train Sellbird on my website."',
    },
    {
      id: "linkedin", label: "Connect LinkedIn", done: true, required: false,
      help: "Not part of the open-bot plugin: your agent does people-finding from company sites.",
    },
    {
      id: "cloudflare", label: "Read sites that need JavaScript", done: true, required: false,
      help: "Not needed here: sites are read as plain HTML, which covers most company pages.",
    },
    {
      id: "warmup_service",
      label: (getSetting("trulyinbox_choice") === "connected" ? "Warmup: TrulyInbox connected"
        : getSetting("trulyinbox_choice") === "other" ? "Warmup: your own warmup service"
        : "Warm up your mailbox"),
      done: Boolean(getSetting("trulyinbox_choice")), required: false, shown: true,
      help: "A new mailbox needs 2-4 weeks of warmup before cold email, and warmup keeps it out of spam after that. We recommend TrulyInbox: connect it and Sellbird shows whether your mailbox is warmed.",
      link: "https://trulyinbox.com",
    },
    {
      id: "find_sources", label: "Choose how to find businesses and people",
      done: Boolean(getSetting(FINDING_CHOICE_KEY)) || Boolean(getSecret("dataforseo_password") || getSecret("hunter_api_key")),
      required: false, shown: true,
      help: "Sellbird finds both for free: businesses from OpenStreetMap, people from each company's own site. When the free list runs thin, these are the ones we recommend.",
      recommend: [RECOMMENDED.jobs.businesses, RECOMMENDED.jobs.people], disclosure: RECOMMENDED.disclosure,
    },
    {
      id: "signals", label: "Choose who to look for",
      done: (by.confirmed ?? 0) > 0, required: false, shown: true,
      help: "Your agent suggests signals from what you sell. You confirm which ones count.",
      proposed: by.proposed ?? 0, confirmed: by.confirmed ?? 0,
    },
  ];
  for (const c of checks) Object.assign(c, SETUP_FIX[c.id] ?? {});
  return checks;
}


// ── French dashboard: server-composed strings follow the frame language ──
// The dashboard proxy tells the server the frame language via
// x-open-bot-language (or ?lang=). Only the surfaces a person actually reads
// are translated; keys are stable ids, never English prose.

const LANG_CACHE: Record<string, string | undefined> = {};

function frameLanguage(req: Request): "fr" | "en" {
  const header = (req.headers.get("x-open-bot-language") ?? "").toLowerCase();
  if (header.startsWith("fr")) return "fr";
  const q = new URL(req.url).searchParams.get("lang") ?? "";
  if (q.toLowerCase().startsWith("fr")) return "fr";
  return "en";
}
const FR_CHECK_LABELS: Record<string, string> = {
  venv: "Installer Sellbird",
  env_file: "Ajouter vos clés",
  email_provider: "Connecter votre email",
  verifier: "Ajouter une clé de vérification d'adresses",
  config: "Dire à Sellbird votre entreprise",
  product_trained: "Apprendre votre produit à Sellbird",
  linkedin: "Connecter LinkedIn",
  cloudflare: "Lire les sites qui demandent JavaScript",
  warmup_service: "Faire chauffer votre boîte",
  find_sources: "Choisir comment trouver entreprises et personnes",
  signals: "Choisir qui chercher",
};
const FR_CHECK_HELP: Record<string, string> = {
  env_file: "Vos clés d'email et de vérification restent sur ce ordinateur. Ajoutez-les dans Envoi et clés.",
  email_provider: "Entrez l'hôte SMTP, le username et le mot de passe dans Envoi et clés.",
  verifier: "Ajoutez une clé Reoon (600 gratuites/mois), ZeroBounce ou Hunter dans Envoi et clés. Sans clé, les adresses trouvées restent « à deviner » et ne sont jamais envoyées.",
  config: "Ce que vous vendez et à qui. Remplissez Votre entreprise, ou demandez à votre agent d'entraîner Sellbird sur votre site.",
  product_trained: "Sellbird lit votre site pour apprendre ce que vous vendez. Demandez à votre agent : « Entraîne Sellbird sur mon site ».",
  warmup_service: "Une nouvelle boîte a besoin de 2 à 4 semaines de chauffe avant le cold email. Nous recommandons TrulyInbox : connectez-la et Sellbird vous dit si votre boîte est prête.",
  find_sources: "Sellbird trouve les deux gratuitement : entreprises via OpenStreetMap, personnes via le site de chaque entreprise. Quand la liste gratuite s'épuise, voici les services recommandés.",
  signals: "Votre agent propose des signaux selon ce que vous vendez. Vous confirmez lesquels comptent.",
  venv: "Sellbird fonctionne comme plugin open-bot — déjà installé.",
  email_provider2: "",
};

function frCheck(req: Request, c: Record<string, unknown>): Record<string, unknown> {
  if (frameLanguage(req) !== "fr") return c;
  const id = String(c.id ?? "");
  if (FR_CHECK_LABELS[id]) c.label = FR_CHECK_LABELS[id];
  if (FR_CHECK_HELP[id]) c.help = FR_CHECK_HELP[id];
  return c;
}

export async function setupStatus(req?: Request): Promise<Record<string, unknown>> {
  const checks = (buildChecks() as Array<Record<string, unknown>>).map((c) => req ? frCheck(req, c) : c);
  const required = checks.filter((c) => c.required);
  const completed = required.filter((c) => c.done).length;
  return {
    checks, completed, total_required: required.length,
    percent: required.length ? Math.round((completed / required.length) * 100) : 100,
  };
}

// ── Suite (Everything Sellbird does) ──

export function suite(): Record<string, unknown> {
  const cfg = loadConfig();
  const count = (sql: string, p: unknown[] = []) => scalar(sql, p);
  const setup = setupStatusSync();
  const sendingReady = setup.percent === 100;
  const warmup = Boolean(getSetting("trulyinbox_choice"));
  const companies = count("SELECT COUNT(*) AS n FROM companies");
  const campaigns = count("SELECT COUNT(*) AS n FROM campaigns");
  const codes = rows<{ status: string }>("SELECT status FROM signal_codes");
  const confirmed = codes.filter((c) => c.status === "confirmed").length;
  const proposed = codes.filter((c) => c.status === "proposed").length;
  const socialOn = rows("SELECT key FROM social_playbooks WHERE active = 1").length;
  const leads = count("SELECT COUNT(*) AS n FROM leads");
  const watches = count("SELECT COUNT(*) AS n FROM mention_watches WHERE active = 1");
  const hooks = cfg.webhooks.length;
  const agentOff = getSetting("agent_access") === "off";
  const meetings = count("SELECT COUNT(*) AS n FROM meetings");

  const part = (name: string, what: string, st: string, screen: string, detail = "") =>
    ({ name, what, state: st, label: { on: "On", set: "Needs setting up", off: "Off", hosted: "Coming with hosted Sellbird" }[st], screen, detail });

  const groups = [
    { name: "Sending", parts: [
      part("Sending from your inboxes", "Your own Gmail, Microsoft 365 or SMTP mailbox. Every email waits for your yes.",
        sendingReady ? "on" : "set", "settings", sendingReady ? "" : "Finish the steps on Today"),
      part("Warmup", "Keeps your mailbox out of spam, and tells you when it is ready.", warmup ? "on" : "set", "today"),
    ] },
    { name: "Outbound", parts: [
      part("Find customers", "Searches for businesses that fit, free from OpenStreetMap or from a paid source.",
        companies ? "on" : "set", "discover", companies ? `${companies} found` : ""),
      part("Signals", "What makes a business worth writing to now. Nothing is collected until you confirm it.",
        confirmed && !proposed ? "on" : "set", "signals", proposed ? `${proposed} to confirm` : `${confirmed} on`),
      part("Campaigns and follow-ups", "Writes every email and follow-up. Nothing sends without your yes.",
        campaigns ? "on" : "set", "campaigns", campaigns ? `${campaigns} so far` : ""),
      part("Social posts", "Your agent drafts posts from your playbooks, for you to approve and post.",
        socialOn ? "on" : "off", "social", socialOn ? `${socialOn} playbooks on` : ""),
    ] },
    { name: "Inbound", parts: [
      part("Leads from your forms", "Your form's emails become leads, each with a first answer drafted.",
        cfg.inbound.form_senders.length || leads ? "on" : "set", "leads", leads ? `${leads} so far` : "List your form's sender address"),
      part("Texts", "Texts through your own Twilio number, only to people who said yes.",
        cfg.texting.enabled ? "set" : "off", "texting"),
      part("Brand mentions", "Finds where people ask about you, a competitor or what you sell.",
        watches ? "on" : "off", "mentionsetup", watches ? `${watches} watched` : ""),
      part("Phone line", "Answers calls and books visits. Needs an address the internet can reach.", "hosted", ""),
      part("Hosted forms", "A form Sellbird hosts on your own address.", "hosted", ""),
    ] },
    { name: "Meetings and pipeline", parts: [
      part("Your booking link", "Replies offer your own booking link, and a booking stops follow-ups.",
        bookingPrefix(cfg) ? "on" : "set", "company", meetings ? `${meetings} booked` : ""),
      part("Stages and deals", "Everyone by stage, with deal value, next step and history.", "on", "prospects"),
      part("Events and webhooks", "Send every reply, lead, booking and stage change to your other tools.",
        hooks ? "on" : "off", "events"),
      part("Your agent", "Your coding agent reads Sellbird and drafts for you. Never sends on its own.",
        agentOff ? "off" : "on", "agent"),
    ] },
  ];
  const local = groups.flatMap((g) => g.parts).filter((p) => p.state !== "hosted");
  return { groups, on: local.filter((p) => p.state === "on").length, total: local.length };
}

function setupStatusSync(): { percent: number } {
  // The same checks, computed synchronously for the suite view.
  const checks = buildChecks() as Array<Record<string, unknown>>;
  const required = checks.filter((c) => c.required);
  const done = required.filter((c) => c.done).length;
  return { percent: required.length ? Math.round((done / required.length) * 100) : 100 };
}

// ── Settings (presence flags only for secrets) ──

export function settings(): Record<string, unknown> {
  const cfg = loadConfig();
  const set = (k: string) => Boolean((getSetting(k) || "").trim());
  return {
    provider: cfg.channels.email.provider,
    instantly_api_key_set: false,
    linkedin_email: "",
    linkedin_password_set: false,
    cloudflare_account_id: "",
    cloudflare_api_token_set: false,
    gmail_client_id: "",
    gmail_client_secret_set: false,
    gmail_authorized: false,
    smtp_host: getSetting("SMTP_HOST") ?? "",
    smtp_port: getSetting("SMTP_PORT") ?? "",
    smtp_username: getSetting("SMTP_USERNAME") ?? "",
    smtp_password_set: Boolean(getSecret("smtp_password")),
    imap_host: getSetting("IMAP_HOST") ?? "",
    imap_port: getSetting("IMAP_PORT") ?? "",
    imap_username: getSetting("IMAP_USERNAME") ?? "",
    imap_password_set: Boolean(getSecret("imap_password")),
    m365_client_id: "",
    m365_tenant_id: "",
    m365_authorized: false,
    reoon_api_key_set: Boolean(getSecret("reoon_api_key")),
    zerobounce_api_key_set: Boolean(getSecret("zerobounce_api_key")),
    hunter_api_key_set: Boolean(getSecret("hunter_api_key")),
    cf_relay_url: getSetting("CF_RELAY_URL") ?? "",
    cf_relay_token_set: Boolean(getSecret("cf_relay_token")),
  };
}

const SECRET_FIELDS: Record<string, string> = {
  SMTP_PASSWORD: "smtp_password", IMAP_PASSWORD: "imap_password",
  REOON_API_KEY: "reoon_api_key", ZEROBOUNCE_API_KEY: "zerobounce_api_key", HUNTER_API_KEY: "hunter_api_key",
  CF_RELAY_TOKEN: "cf_relay_token",
};
const PLAIN_FIELDS = ["SMTP_HOST", "SMTP_PORT", "SMTP_USERNAME", "IMAP_HOST", "IMAP_PORT", "IMAP_USERNAME", "MAIL_INSECURE_TLS", "WEBHOOK_SECRET", "CF_RELAY_URL"];

export function saveEnvSettings(body: Record<string, unknown>): Response {
  const allowed = new Set([...PLAIN_FIELDS, ...Object.keys(SECRET_FIELDS)]);
  const unknown = Object.keys(body).filter((k) => !allowed.has(k));
  if (unknown.length) {
    // Keys this build does not carry (OAuth clients, Instantly) are refused
    // instead of being swallowed: a save that reports success while storing
    // nothing would leave the person chasing a sign-in that cannot work.
    return json({
      success: false,
      message: `This plugin sends over SMTP only; it has nowhere to store: ${unknown.join(", ")}. ` +
        "Fill SMTP host, username and the app password instead — or Add inbox → SMTP.",
    }, 400);
  }
  const updates: Record<string, string> = {};
  for (const key of [...PLAIN_FIELDS, ...Object.keys(SECRET_FIELDS)]) {
    if (!(key in body) || body[key] === null || body[key] === undefined) continue;
    const value = String(body[key]);
    if (key.endsWith("_PORT") && value.trim() && !/^\d+$/.test(value.trim())) {
      return json({ success: false, message: `${key} must be a number.` }, 400);
    }
    const cleaned = value.replace(/\n/g, " ").replace(/\r/g, " ").trim();
    if (cleaned.length > 4096) return json({ success: false, message: `${key} is invalid.` }, 400);
    updates[key] = cleaned;
  }
  for (const [key, value] of Object.entries(updates)) {
    const slug = SECRET_FIELDS[key];
    if (slug) {
      if (!value) continue;
      const r = setSecretViaVault(slug, value);
      if (!r.ok) return json({ success: false, message: `Could not save ${key}: ${r.error}` }, 500);
    } else {
      setSetting(key, value);
    }
  }
  return json({ success: true });
}

// ── Your company / offer ──

export function company(): Response {
  return json(companyView(loadConfig()));
}

export function offer(): Response {
  return json(offerView(loadConfig()));
}

export function saveOffer(body: { entry?: string; ideas?: string[] }): Response {
  const cfg = loadConfig();
  const entry = String(body.entry ?? "").trim().slice(0, MAX_OFFER_CHARS);
  cfg.product.offer.entry = entry;
  saveConfig(cfg);
  deleteSetting(PROPOSED_KEY);
  return json({ success: true, entry, message: entry ? "Saved. Every new first email ends with this offer." : "Saved. With no offer, first emails end with a question." });
}

export function proposeOffer(body: { entry?: string; why?: string }): Response {
  const entry = String(body.entry ?? "").trim().slice(0, MAX_OFFER_CHARS);
  if (!entry) return json({ ok: false, message: "An offer is required." }, 400);
  const why = String(body.why ?? "").trim().slice(0, 500);
  setSetting(PROPOSED_KEY, JSON.stringify({ entry, why, at: new Date().toISOString() }));
  return json({ ok: true, message: "Proposed. The user confirms it on the Your company tab (dashboard → Your company → Your offer → Use this offer)." });
}

export function dismissProposedOffer(): Response {
  deleteSetting(PROPOSED_KEY);
  return json({ success: true });
}

// The agent's offer ideas and preview: honest deterministic drafts (no model
// here — the open-bot agent is the model, and the preview shows the shape).
export function suggestOffers(): Response {
  const cfg = loadConfig();
  const ideas = [
    { offer: `a free two-week setup of ${cfg.product.name} on their own site, with no card`, finding: "no online booking on the site", why: "The offer is useful on its own and costs the prospect nothing to accept." },
    { offer: `a written one-page review of how their customers book today, with the two fastest fixes`, finding: "the site takes bookings by phone only", why: "Specific, quick to deliver this week, and it shows the gap instead of claiming it." },
    { offer: `one live booking calendar for a single service, free for two weeks`, finding: "evening or after-hours requests have nowhere to land", why: "Small scope, real value, easy yes." },
  ];
  return json({ ideas });
}

export async function previewOffer(body: { entry?: string }): Promise<Response> {
  const entry = String(body.entry ?? "").trim().slice(0, MAX_OFFER_CHARS);
  if (!entry) return json({ ok: false, message: "Write an offer first." }, 400);
  const cfg = loadConfig();
  const p = one<{ first_name: string; company: string; id: string; company_id: string }>(
    `SELECT p.first_name, p.company, p.id, p.company_id FROM prospects p
     WHERE p.company_id != '' AND p.status IN ('new','queued','contacted')
       AND EXISTS (SELECT 1 FROM companies c WHERE c.id = p.company_id AND (c.description != '' OR c.id IN (SELECT company_id FROM observations)))
     ORDER BY p.score DESC LIMIT 1`);
  const finding = p
    ? (one<{ t: string }>(
        `SELECT COALESCE(NULLIF(MAX(CASE WHEN signal_code = 'INCUMBENT_AGENCY' THEN value_text END), ''), '') ||
                COALESCE(NULLIF(MAX(CASE WHEN signal_code = 'HIRING_ROLE' THEN value_text END), ''), '') ||
                MAX(CASE WHEN signal_code = 'NO_ONLINE_BOOKING' AND value_num = 1 THEN 'no online booking' ELSE '' END) AS t
         FROM observations WHERE company_id = ?`, [p.company_id])?.t ?? "")
    : "";
  const firstLine = finding
    ? `I saw ${finding} on ${p?.company ?? "your site"}.`
    : `I look at how ${cfg.icp.industries[0] ?? "businesses"} like ${p?.company ?? "yours"} take bookings.`;
  const email = `Hi ${p?.first_name ?? "there"},\n\n${firstLine}\n\n${cfg.product.description} ${entry.charAt(0).toUpperCase() + entry.slice(1)}.\n\nWorth a look?\n\n${cfg.persona.name}`;
  return json({
    ok: true,
    to: p?.first_name ? `${p.first_name} at ${p.company}` : "an example prospect",
    subject: cfg.product.offer.entry ? "The offer, on a real example" : "A first email with this offer",
    body: email,
  });
}

// ── Recommended / finding choice ──

export function recommended(): Response {
  return json(RECOMMENDED);
}

// ── Sellbird controls ──

export function sellbirdStatus(): Record<string, unknown> {
  return { running: engineRunning(), pid: null, started_at: engineRunning() ? nowStr() : null,
    sending_paused: getSetting("sending_paused") ?? "" };
}

export function sellbirdStart(): Response {
  return refuse("Sellbird's heartbeat is the open-bot agent here, not a subprocess. " +
    "Start it with the cron heartbeat (Set up → Engine), or ask your agent to run a cycle.", 409);
}

export function sellbirdStop(): Response {
  if (!engineRunning()) return refuse("Sellbird is not running.", 409);
  return json({ success: false, message: "The current run stops itself at the next batch boundary. The open-bot agent runs the rest." }, 409);
}

export function sellbirdLogs(): Record<string, unknown> {
  const r = rows<{ created_at: string; action_type: string; agent: string }>(
    "SELECT created_at, action_type, agent FROM actions ORDER BY created_at DESC LIMIT 100");
  return { lines: r.reverse().map((a) => `${a.created_at}  ${a.agent.padEnd(9)} ${a.action_type}`) };
}

// ── Stats ──

function pipelineBucket(status: string | null, stage: string | null, intent: string | null, emailStatus: string | null): string {
  const s = status || "new";
  if (s === "new" || s === "queued") return "to_write";
  if (s === "contacted") return emailStatus === "invalid" ? "closed_out" : "contacted";
  if (s === "meeting") return "ready_to_meet";
  if (s === "replied" && stage !== "closed_lost") {
    if (stage === "closing") return "ready_to_meet";
    if (intent === "interested" || stage === "presenting" || stage === "negotiating") return "interested";
    return "replied";
  }
  return "closed_out";
}

export function stats(): Record<string, unknown> {
  const byStatus = Object.fromEntries(
    rows<{ status: string; count: number }>("SELECT status, COUNT(*) AS count FROM prospects GROUP BY status").map((r) => [r.status, r.count]));
  const byCampaignStatus = Object.fromEntries(
    rows<{ status: string; count: number }>("SELECT status, COUNT(*) AS count FROM campaigns GROUP BY status").map((r) => [r.status, r.count]));
  const byConvoStatus = Object.fromEntries(
    rows<{ status: string; count: number }>("SELECT status, COUNT(*) AS count FROM conversations GROUP BY status").map((r) => [r.status, r.count]));
  const pipeline: Record<string, number> = fromKeys(
    ["to_write", "contacted", "replied", "interested", "ready_to_meet", "closed_out"], 0);
  for (const r of rows<{ status: string; email_status: string; stage: string; intent: string; count: number }>(
    `SELECT p.status, p.email_status, l.stage, l.intent, COUNT(*) AS count FROM prospects p
     LEFT JOIN (SELECT prospect_id, stage, intent, ROW_NUMBER() OVER (
       PARTITION BY prospect_id ORDER BY updated_at DESC, created_at DESC) AS rn FROM conversations) l
       ON l.prospect_id = p.id AND l.rn = 1
     GROUP BY p.status, p.email_status, l.stage, l.intent`)) {
    pipeline[pipelineBucket(r.status, r.stage, r.intent, r.email_status)] += r.count;
  }
  const cfg = loadConfig();
  return {
    prospects: { total: Object.values(byStatus).reduce((a, b) => a + b, 0), by_status: byStatus },
    campaigns: { total: Object.values(byCampaignStatus).reduce((a, b) => a + b, 0), by_status: byCampaignStatus },
    conversations: { total: Object.values(byConvoStatus).reduce((a, b) => a + b, 0), by_status: byConvoStatus },
    pipeline,
    actions_total: scalar("SELECT COUNT(*) AS n FROM actions"),
    claude_calls_today: 0,
    codex_calls_today: 0,
    brain_provider: "openbot",
    brain_status: {},
    writer_sequence_length: cfg.writer.sequence_length,
  };
}

function fromKeys(keys: string[], v: number): Record<string, number> {
  return Object.fromEntries(keys.map((k) => [k, v]));
}

export function usage(): Record<string, unknown> {
  // The model metering belongs to open-bot here; the Usage tab reads zeros.
  const empty = { calls: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, cost_usd: 0 };
  return {
    provider: "openbot", quota: null, quota_provider: "openbot", quota_status: "unavailable",
    by_provider: [], totals: { today: empty, week: empty, month: empty }, by_day: [], by_agent: [], by_task: [], by_model: [],
  };
}


// ── Production switch: wipe the invented demo, start for real ──
export function clearDemoData(): Response {
  if ((getSetting("demo") ?? "") !== "1") {
    return json({ success: false, message: "no demo is seeded" });
  }
  const realCompanies = scalar("SELECT COUNT(*) AS n FROM companies WHERE external_id NOT LIKE 'osm:demo/%' AND external_id != ''");
  const realEmails = scalar(`SELECT COUNT(*) AS n FROM prospects WHERE email != ''
    AND email NOT LIKE '%.example' AND email NOT LIKE '%.test'
    AND email NOT LIKE '%@example.com' AND email NOT LIKE '%@example.net' AND email NOT LIKE '%@example.org'`);
  const realLeads = scalar(`SELECT COUNT(*) AS n FROM leads WHERE email != ''
    AND email NOT LIKE '%.example' AND email NOT LIKE '%.test'
    AND email NOT LIKE '%@example.com' AND email NOT LIKE '%@example.net' AND email NOT LIKE '%@example.org'`);
  if (realCompanies > 0 || realEmails > 0 || realLeads > 0) {
    return json({ success: false,
      message: `this store has real data (${realCompanies} companies, ${realEmails} addresses, ${realLeads} leads) — the demo can't be cleared while real rows exist; export first if you need them` });
  }
  for (const t of ["companies", "prospects", "campaigns", "conversations", "outbox", "stage_events",
    "meetings", "observations", "leads", "mention_watches", "mentions", "social_posts",
    "social_playbooks", "events", "event_deliveries", "actions", "runs", "suppressions",
    "email_patterns", "feedback"]) {
    run("DELETE FROM " + t);
  }
  run("DELETE FROM settings WHERE key = 'config'");
  run("INSERT INTO settings (key, value, updated_at) VALUES ('demo_cleared', '1', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    [new Date().toISOString().slice(0, 19).replace("T", " ")]);
  run("INSERT INTO settings (key, value, updated_at) VALUES ('demo', '', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    [new Date().toISOString().slice(0, 19).replace("T", " ")]);
  return json({ success: true, message: "Demo cleared. The store is clean — confirm your signals, connect a mailbox, then run discovery for real." });
}

// ── Today ──

let _frameLang: "fr" | "en" = "en";
export function setFrameLanguage(lang: string): void {
  _frameLang = lang.toLowerCase().startsWith("fr") ? "fr" : "en";
}
function frameLang(): "fr" | "en" {
  return _frameLang;
}

export async function today(): Promise<Record<string, unknown>> {
  const items: Array<Record<string, unknown>> = [];
  const cfg = loadConfig();
  const codes = rows<{ status: string }>("SELECT status FROM signal_codes");
  const proposed = codes.filter((c) => c.status === "proposed");
  const confirmed = codes.filter((c) => c.status === "confirmed");
  const pending = rows("SELECT id FROM outbox WHERE status = 'pending_review' LIMIT 200");
  const approved = rows("SELECT id FROM outbox WHERE status = 'approved' LIMIT 200");
  const paused = getSetting("sending_paused");
  const statusCounts = rows<{ status: string; n: number }>("SELECT status, COUNT(*) AS n FROM prospects GROUP BY status");
  const byStatus = Object.fromEntries(statusCounts.map((r) => [r.status, r.n]));
  const openConvos = scalar("SELECT COUNT(*) AS n FROM conversations WHERE status = 'open'");
  const needsHuman = scalar("SELECT COUNT(*) AS n FROM conversations WHERE status = 'needs_human'");
  const nCompanies = scalar("SELECT COUNT(*) AS n FROM companies");
  const unprofiled = countCompaniesNeedingProfile();
  const leadsWaiting = scalar("SELECT COUNT(*) AS n FROM leads WHERE status = 'new'");
  const postsWaiting = scalar("SELECT COUNT(*) AS n FROM social_posts WHERE status = 'pending_review'");
  const newMentions = scalar("SELECT COUNT(*) AS n FROM mentions WHERE status = 'new'");

  const statsOut = {
    companies: nCompanies,
    prospects: statusCounts.reduce((a, r) => a + r.n, 0),
    signals_confirmed: confirmed.length,
    outbox_pending: pending.length,
    outbox_approved: approved.length,
    open_conversations: openConvos,
    needs_human: needsHuman,
    signals_proposed: proposed.length,
    email_provider: cfg.channels.email.provider,
    unprofiled,
    leads_needing_you: leadsWaiting,
    social_waiting: postsWaiting,
    mentions_new: newMentions,
  };

  if ((getSetting("demo") ?? "") === "1") {
    items.push({
      key: "demo", tone: "good", title: "This is the invented demo", demoClear: true,
      detail: "Every company, person and email here is fictional (.example domains, invented people) so every screen shows the full experience. Clear it below and start for real.",
      action: "Open Find businesses", tab: "discover",
    });
  }
  if (paused) {
    items.push({ key: "paused", tone: "bad", title: "Sending is paused",
      detail: `${paused}. Nothing will go out until you resume it.`, action: "Review and resume", tab: "outbox" });
  }
  const setup = await setupStatus();
  if (setup.percent < 100) {
    const missing = (setup.checks as Array<{ required: boolean; done: boolean; label: string }>)
      .filter((c) => c.required && !c.done).map((c) => c.label);
    items.push({
      key: "setup", tone: "warn", title: "Finish setting Sellbird up",
      detail: missing.slice(0, 3).map((m, i) => (i === 0 ? m : m.charAt(0).toLowerCase() + m.slice(1))).join(", ") || "Some required steps are incomplete.",
      action: "Open setup", tab: "settings",
    });
  }
  if (proposed.length) {
    items.push({
      key: "signals", tone: "warn",
      title: proposed.length === 1 ? "1 signal waiting for your confirmation" : `${proposed.length} signals waiting for your confirmation`,
      detail: "Sellbird won't collect anything you haven't approved. Confirm which signals define a good prospect for you.",
      action: "Review signals", tab: "signals",
    });
  } else if (!confirmed.length) {
    items.push({ key: "signals-none", tone: "warn", title: "No signals confirmed",
      detail: "Every signal is rejected, so prospecting has nothing to collect.", action: "Review signals", tab: "signals" });
  }
  if (!nCompanies && confirmed.length) {
    items.push({ key: "discover", tone: "good", title: "No companies yet",
      detail: "Signals are confirmed but nothing has been collected. Discovery is free to try. No account needed.",
      action: "Find businesses", tab: "discover" });
  }
  if (unprofiled) {
    items.push({ key: "profile", tone: "good", title: `${unprofiled} companies not looked at yet`,
      detail: "Reading their websites is free and it is what makes an email specific: who their agency is, what they are missing, whether they are spending on ads.",
      action: "Read their sites", tab: "discover" });
  }
  const uncontacted = countCompaniesNeedingContacts();
  if (uncontacted) {
    items.push({ key: "contacts", tone: "good", title: `${uncontacted} companies with no contact yet`,
      detail: "Finding the owner and the address pattern reads the site's own pages. Free, no model calls.",
      action: "Find contacts", tab: "controls" });
  }
  if (leadsWaiting) {
    items.push({
      key: "leads", tone: "warn", title: leadsWaiting === 1 ? "1 new lead has no answer yet" : `${leadsWaiting} new leads have no answer yet`,
      detail: "Someone reached out. Sellbird drafts a first answer on its next cycle, or your agent can. A drafted answer waits in the Outbox.",
      action: "Open leads", tab: "leads",
    });
  }
  if (postsWaiting) {
    items.push({
      key: "social", tone: "warn", title: postsWaiting === 1 ? "1 social post drafted" : `${postsWaiting} social posts drafted`,
      detail: "Each waits for your approval. Nothing is posted until you say so, and Sellbird never posts itself.",
      action: "Review", tab: "social",
    });
  }
  if (newMentions) {
    items.push({
      key: "mentions", tone: "good", title: newMentions === 1 ? "1 new mention" : `${newMentions} new mentions`,
      detail: "Someone wrote about you, a competitor or the thing you sell. Make it a lead, copy a reply to post yourself, or skip it.",
      action: "Read them", tab: "mentions",
    });
  }
  if (needsHuman) {
    items.push({
      key: "needs-human", tone: "bad", title: needsHuman === 1 ? "1 conversation needs you" : `${needsHuman} conversations need you`,
      detail: "Sellbird stopped and handed these over: an escalation, or a reply it had no safe answer for. Reply yourself, then close it or hand it back.",
      action: "Read them", tab: "conversations",
    });
  }
  if (pending.length) {
    items.push({
      key: "outbox", tone: "warn", title: pending.length === 1 ? "1 email waiting for approval" : `${pending.length} emails waiting for approval`,
      detail: cfg.channels.email.require_approval
        ? "Nothing sends until you approve it. Read them one at a time."
        : "Autopilot sends the rest on its own; these wait for you. Read them one at a time.",
      action: "Open the decisions desk", tab: "outbox",
    });
  }
  if (openConvos) {
    items.push({
      key: "replies", tone: "good", title: openConvos === 1 ? "1 live conversation" : `${openConvos} live conversations`,
      detail: "People replied. Check how Sellbird is handling them.", action: "Read conversations", tab: "conversations",
    });
  }
  if (frameLang() === "fr") {
    const fr: Record<string, { title: string; detail: string; action: string }> = {
      paused: { title: "L'envoi est en pause", detail: `${paused}. Rien ne part avant la reprise.`, action: "Revoir et reprendre" },
      setup: { title: "Terminez la configuration de Sellbird", detail: "Les étapes requises restantes vous attendent dans Set up.", action: "Ouvrir la configuration" },
      signals: { title: proposed.length === 1 ? "1 signal attend votre confirmation" : `${proposed.length} signaux attendent votre confirmation`,
        detail: "Sellbird ne collecte rien que vous n'avez pas approuvé. Confirmez les signaux qui définissent un bon prospect.", action: "Revoir les signaux" },
      "signals-none": { title: "Aucun signal confirmé", detail: "Tous les signaux sont rejetés : la prospection n'a rien à collecter.", action: "Revoir les signaux" },
      discover: { title: "Aucune entreprise pour l'instant", detail: "Les signaux sont confirmés mais rien n'a été collecté. La découverte est gratuite, sans compte.", action: "Trouver des entreprises" },
      profile: { title: `${unprofiled} entreprises pas encore consultées`, detail: "Lire leur site est gratuit et rend l'email spécifique : leur agence, ce qui leur manque, leurs dépenses publicitaires.", action: "Lire leurs sites" },
      contacts: { title: `${uncontacted} entreprises sans contact`, detail: "Trouver le décideur et le pattern d'adresse lit les pages du site. Gratuit, sans appel de modèle.", action: "Trouver les contacts" },
      leads: { title: leadsWaiting === 1 ? "1 nouveau lead sans réponse" : `${leadsWaiting} nouveaux leads sans réponse`,
        detail: "Quelqu'un a écrit. Sellbird prépare une première réponse au prochain cycle, ou votre agent le fait. Elle attend dans la Boîte d'envoi.", action: "Ouvrir les leads" },
      social: { title: postsWaiting === 1 ? "1 publication rédigée" : `${postsWaiting} publications rédigées`,
        detail: "Chacune attend votre approbation. Rien n'est publié sans vous.", action: "Revoir" },
      mentions: { title: newMentions === 1 ? "1 nouvelle mention" : `${newMentions} nouvelles mentions`,
        detail: "Quelqu'un parle de vous, d'un concurrent ou de ce que vous vendez. En faire un lead, copier une réponse, ou passer.", action: "Les lire" },
      "needs-human": { title: needsHuman === 1 ? "1 conversation vous attend" : `${needsHuman} conversations vous attendent`,
        detail: "Réponses auxquelles Sellbird ne doit pas répondre seul. Répondez vous-même, puis fermez ou rendez-la.", action: "Les lire" },
      outbox: { title: pending.length === 1 ? "1 email attend votre approbation" : `${pending.length} emails attendent votre approbation`,
        detail: "Rien ne part sans votre approbation. Lisez-les un par un.", action: "Ouvrir le bureau des décisions" },
      replies: { title: openConvos === 1 ? "1 conversation active" : `${openConvos} conversations actives`,
        detail: "Des gens ont répondu. Vérifiez comment Sellbird les traite.", action: "Lire les conversations" },
    };
    for (const item of items) {
      const f = fr[String(item.key)];
      if (f) { item.title = f.title; item.detail = f.detail; item.action = f.action; }
    }
  }
  return { items, stats: statsOut };
}

// ── Signals ──

export function signals(): Record<string, unknown> {
  const codes = rows<Record<string, unknown>>("SELECT * FROM signal_codes ORDER BY code");
  const counts = new Map(rows<{ signal_code: string; companies: number; observations: number }>(
    `SELECT signal_code, COUNT(DISTINCT company_id) AS companies, COUNT(*) AS observations
     FROM observations GROUP BY signal_code`).map((r) => [r.signal_code, r]));
  const groups: Array<Record<string, unknown>> = [];
  const summary: Record<string, number> = { proposed: 0, confirmed: 0, rejected: 0 };
  for (const cat of CATEGORY_ORDER) {
    const rs = codes.filter((s) => s.category === cat).map((s) => ({
      ...s, companies: counts.get(String(s.code))?.companies ?? 0, observations: counts.get(String(s.code))?.observations ?? 0,
    }));
    if (!rs.length) continue;
    groups.push({ key: cat, label: CATEGORY_META[cat]?.label ?? cat, blurb: CATEGORY_META[cat]?.blurb ?? "", signals: rs });
  }
  for (const s of codes) summary[String(s.status ?? "proposed")] = (summary[String(s.status ?? "proposed")] ?? 0) + 1;
  return { summary, groups, total: codes.length };
}

export function setSignalsStatus(body: { status?: string; codes?: string[]; code?: string }): Response {
  const status = (body.status ?? "").trim();
  const codes = body.codes ?? (body.code ? [body.code] : []);
  if (!["proposed", "confirmed", "rejected"].includes(status)) return json({ success: false, message: `invalid status: ${status}` }, 400);
  if (!codes.length) return json({ success: false, message: "no signal codes given" }, 400);
  let changed = 0;
  const unknown: string[] = [];
  const known = new Set(SIGNAL_CATALOG.map((s) => s.code));
  for (const code of codes) {
    if (!known.has(code)) { unknown.push(code); continue; }
    run("UPDATE signal_codes SET status = ?, updated_at = ? WHERE code = ?", [status, nowStr(), code]);
    changed++;
  }
  return json({ success: true, changed, status, unknown });
}

// ── Cohort: the query the signal gate makes possible ──

function codesList(raw: unknown): string[] {
  if (raw === null || raw === undefined || raw === "") return [];
  const parts = Array.isArray(raw) ? raw : String(raw).split(",");
  const codes = [...new Set(parts.map((c) => String(c).trim()).filter(Boolean))];
  if (codes.length > 200 || codes.some((c) => c.length > 128)) throw new Error("too many or oversized signal codes");
  return codes;
}

function rangesList(raw: unknown): Array<{ code: string; min: number | null; max: number | null }> {
  if (raw === null || raw === undefined || raw === "" || (Array.isArray(raw) && !raw.length)) return [];
  const items: Array<{ code?: unknown; min?: unknown; max?: unknown }> = Array.isArray(raw)
    ? raw as never
    : String(raw).split(",").map((part) => {
        const p = part.split(":");
        if (p.length !== 3) throw new Error("ranges look like CODE:min:max");
        return { code: p[0], min: p[1], max: p[2] };
      });
  if (items.length > 20) throw new Error("too many ranges");
  const bound = (v: unknown): number | null => {
    if (v === null || v === undefined || v === "") return null;
    const f = Number(v);
    if (!Number.isFinite(f) || Math.abs(f) > 1e12) throw new Error("range bound is out of bounds");
    return f;
  };
  return items.map((r) => {
    const code = String(r.code ?? "").trim();
    if (!code || code.length > 128) throw new Error("each range needs a signal code");
    const min = bound(r.min), max = bound(r.max);
    if (min === null && max === null) throw new Error(`range on ${code} needs a min or a max`);
    if (min !== null && max !== null && min > max) throw new Error(`range on ${code}: min is above max`);
    return { code, min, max };
  });
}

function cohortQuery(require_: string[], exclude: string[], ranges: Array<{ code: string; min: number | null; max: number | null }>) {
  const clauses: string[] = [];
  const args: unknown[] = [];
  for (const code of require_) {
    clauses.push(`EXISTS (SELECT 1 FROM observations o WHERE o.company_id = c.id AND o.signal_code = ?
      AND ((o.value_text != '' AND o.value_text IS NOT NULL) OR (o.value_num IS NOT NULL AND o.value_num != 0)))`);
    args.push(code);
  }
  for (const code of exclude) {
    clauses.push(`NOT EXISTS (SELECT 1 FROM observations o WHERE o.company_id = c.id AND o.signal_code = ?
      AND ((o.value_text != '' AND o.value_text IS NOT NULL) OR (o.value_num IS NOT NULL AND o.value_num != 0)))`);
    args.push(code);
  }
  for (const r of ranges) {
    const numConds: string[] = [];
    const numArgs: unknown[] = [];
    if (r.min !== null) { numConds.push("o.value_num >= ?"); numArgs.push(r.min); }
    if (r.max !== null) { numConds.push("o.value_num <= ?"); numArgs.push(r.max); }
    clauses.push(`EXISTS (SELECT 1 FROM observations o WHERE o.company_id = c.id AND o.signal_code = ? AND o.value_num IS NOT NULL AND ${numConds.join(" AND ")})`);
    args.push(r.code, ...numArgs);
  }
  return { where: clauses.length ? "WHERE " + clauses.join(" AND ") : "", args };
}

export function cohortPreview(body: Record<string, unknown>): Response {
  try {
    const require_ = codesList(body.require);
    const exclude = codesList(body.exclude);
    const ranges = rangesList(body.ranges);
    const offset = Math.max(0, Number(body.offset ?? 0) || 0);
    const limit = Math.min(Math.max(1, Number(body.limit ?? 50) || 50), 200);
    if (!require_.length && !ranges.length) return json({ size: 0, offset: 0, limit, companies: [] });
    const { where, args } = cohortQuery(require_, exclude, ranges);
    const size = scalar(`SELECT COUNT(*) AS n FROM companies c ${where}`, args);
    const companies = rows(
      `SELECT c.id, c.name, c.domain, c.website, c.industry, c.location FROM companies c ${where}
       ORDER BY c.created_at LIMIT ? OFFSET ?`, [...args, limit, offset]);
    return json({ size, offset, limit, companies });
  } catch (e) {
    return json({ error: String((e as Error).message ?? e) }, 400);
  }
}

export function cohortCsv(require_: string, exclude: string, ranges: string): Response {
  const lines = ["name,domain,website,industry,location"];
  try {
    const req = codesList(require_);
    const exc = codesList(exclude);
    const rng = rangesList(ranges);
    if (req.length || rng.length) {
      const { where, args } = cohortQuery(req, exc, rng);
      for (const r of rows<{ name: string; domain: string; website: string; industry: string; location: string }>(
        `SELECT name, domain, website, industry, location FROM companies c ${where} ORDER BY c.created_at`, args)) {
        lines.push([r.name, r.domain, r.website, r.industry, r.location].map(csvCell).join(","));
      }
    }
  } catch (e) {
    return json({ error: String((e as Error).message ?? e) }, 400);
  }
  return csvResponse(lines.join("\n"), "cohort.csv");
}

export function csvCell(value: unknown): string {
  const text = String(value ?? "");
  return /^["=+\-@\t\r]|[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
export function csvResponse(text: string, filename: string): Response {
  return new Response(text, {
    headers: { "content-type": "text/csv", "content-disposition": `attachment; filename="${filename}"` },
  });
}

// ── Discovery endpoints ──

export function discoveryProviders(): Record<string, unknown> {
  return {
    providers: DISCOVERY_PROVIDERS.map((p) => ({
      ...p, configured: p.configured && (!p.needs_key || Boolean(getSecret(p.key === "serper" ? "serper_api_key" : "dataforseo_password"))),
    })),
    default: "osm",
    selected: getSetting("discovery_provider") || "osm",
    paused: getSetting("discovery_paused") ?? "",
    running: engineRunning(),
    running_kind: engineState.kind,
    unprofiled: countCompaniesNeedingProfile(),
    uncontacted: countCompaniesNeedingContacts(),
    last_report: engineState.report,
  };
}

export function discoveryEstimate(body: Record<string, unknown>): Response {
  const provider = String(body.provider ?? "");
  const cfg = loadConfig();
  const cities = (Array.isArray(body.cities) ? body.cities : String(body.cities ?? "").split(",")).map((c) => String(c).trim()).filter(Boolean);
  const queries = buildQueryList(cfg, cities);
  return json({
    provider, queries: queries.map((q) => `${q.keyword} — ${q.city} [${q.tag}]`), query_count: queries.length,
    estimated_cost: provider === "osm" ? 0 : 0.5, free: provider === "osm",
    ...(provider !== "osm" ? { error: `${provider} needs an API key this build does not carry. The free OpenStreetMap source is ready now.` } : {}),
  });
}

function buildQueryList(cfg: SellbirdConfig, cities: string[]): Array<{ city: string; tag: string; keyword: string }> {
  const out: Array<{ city: string; tag: string; keyword: string }> = [];
  for (const city of cities.length ? cities : ["Denver, CO"]) {
    const used = new Set<string>();
    for (const industry of cfg.icp.industries) {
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
  return out;
}

export function discoveryRun(body: Record<string, unknown>): Response {
  if (engineRunning()) return json({ success: false, message: "a run is already going" }, 409);
  const provider = String(body.provider ?? "osm");
  const cities = (Array.isArray(body.cities) ? body.cities : String(body.cities ?? "").split(",")).map((c) => String(c).trim()).filter(Boolean);
  setSetting("discovery_provider", provider);
  setSetting("discovery_paused", "");
  engineState.stopRequested = false;
  void runDiscovery({
    cities, provider,
    maxSpend: Number(body.max_spend ?? 1) || 1,
    limit: Number(body.limit ?? 100) || 100,
    radiusKm: Number(body.radius_km ?? 40) || 40,
  });
  const queries = buildQueryList(loadConfig(), cities);
  return json({ success: true, queries: Math.max(1, queries.length) });
}

export function profileRun(): Response {
  if (engineRunning()) return json({ success: false, message: "a run is already going" }, 409);
  const pending = countCompaniesNeedingProfile();
  if (!pending) return json({ success: true, pending: 0 });
  engineState.stopRequested = false;
  void runProfile(200);
  return json({ success: true, pending });
}

export function contactsRun(): Response {
  if (engineRunning()) return json({ success: false, message: "a run is already going" }, 409);
  const pending = countCompaniesNeedingContacts();
  if (!pending) return json({ success: true, pending: 0 });
  void runContacts(100);
  return json({ success: true, pending });
}

export function discoveryStop(): Response {
  engineState.stopRequested = true;
  setSetting("discovery_paused", "stopped from dashboard");
  return json({ success: true });
}

// ── Live status ──

export function liveStatus(): Record<string, unknown> {
  const companies = scalar("SELECT COUNT(*) AS n FROM companies");
  const withSite = scalar("SELECT COUNT(*) AS n FROM companies WHERE COALESCE(domain,'') != ''");
  const profiled = scalar("SELECT COUNT(*) AS n FROM companies WHERE COALESCE(domain,'') != '' AND profile_checked_at IS NOT NULL");
  const checked = scalar("SELECT COUNT(*) AS n FROM companies WHERE COALESCE(domain,'') != '' AND profile_checked_at IS NOT NULL AND prospects_checked_at IS NOT NULL");
  const prospects = rows<{ id: string; email: string; email_status: string; status: string }>("SELECT id, email, email_status, status FROM prospects WHERE email != ''");
  const byStatus: Record<string, number> = {};
  for (const p of prospects) {
    const k = (p.email_status || "guess").toLowerCase();
    byStatus[k] = (byStatus[k] ?? 0) + 1;
  }
  const deliverable = new Set(prospects.filter((p) => ["verified", "risky"].includes(p.email_status || "")).map((p) => p.id));
  const unconfirmed = Object.entries(byStatus).filter(([k]) => !["verified", "risky", "invalid"].includes(k)).reduce((a, [, n]) => a + n, 0);
  const drafted = new Set<string>();
  for (const r of rows<{ prospect_ids_json: string }>("SELECT prospect_ids_json FROM campaigns")) {
    try { for (const i of JSON.parse(r.prospect_ids_json || "[]") as string[]) if (i) drafted.add(i); } catch { /* ignore */ }
  }
  const sentStatuses = ["contacted", "replied", "meeting", "closed", "lost", "opted_out"];
  const sent = new Set(prospects.filter((p) => sentStatuses.includes(p.status)).map((p) => p.id));
  const replies = prospects.filter((p) => ["replied", "meeting", "closed"].includes(p.status)).length;
  const awaitingReview = scalar("SELECT COUNT(*) AS n FROM outbox WHERE status = 'pending_review'");

  const step = (label: string, done: number, total: number, active: boolean, detail: string, info = false) => {
    const state = active ? "running" : info ? (done ? "done" : "waiting") : total && done >= total ? "done" : done ? "partial" : "waiting";
    return { label, done, total, state, detail };
  };
  const running = engineRunning()
    ? [{ stage: engineState.running?.stage ?? "", provider: engineState.running?.provider ?? "",
         elapsed_min: engineState.running ? Math.round((Date.now() - new Date(engineState.running.started_at.replace(" ", "T") + "Z").getTime()) / 60000 * 10) / 10 : 0,
         eta_min: null, eta_text: "" }]
    : [];

  const steps = [
    step("Find businesses", companies, 0, running[0]?.stage === "discover", `${companies} businesses found`, true),
    step("Read their websites", profiled, withSite, running[0]?.stage === "profile",
      `${profiled} of ${withSite} read`),
    step("Find emails", checked, profiled, false, `${checked} of ${profiled} checked · ${prospects.length} emails found`),
    step("Check emails are real", prospects.length - unconfirmed, prospects.length, false,
      `${byStatus.verified ?? 0} verified · ${byStatus.risky ?? 0} risky · ${unconfirmed} not confirmed`
        + (byStatus.invalid ? ` · ${byStatus.invalid} bad` : "")),
    step("Write first emails", drafted.size, deliverable.size + drafted.size, false, `${drafted.size} written · see Campaigns`),
    step("Sent", [...sent].filter((s) => drafted.has(s)).length, drafted.size, false,
      `${[...sent].filter((s) => drafted.has(s)).length} of ${drafted.size} sent`),
    step("Replies", replies, 0, false, replies ? `${replies} replies` : "No replies yet", true),
  ];

  let nextUp = "", nextTab = "";
  if (running.length) nextUp = "Wait. Sellbird is working. This page updates by itself.";
  else if (awaitingReview) { nextUp = `Review the ${awaitingReview} draft(s) waiting in the Outbox.`; nextTab = "outbox"; }
  else if (profiled > checked) { nextUp = `Find emails for the ${profiled - checked} businesses not checked yet.`; nextTab = "controls"; }
  else if ([...deliverable].some((d) => !drafted.has(d))) { nextUp = `Write first emails for ${[...deliverable].filter((d) => !drafted.has(d)).length} more contact(s).`; nextTab = "controls"; }
  else if (!companies) { nextUp = "Search for businesses to get started."; nextTab = "discover"; }
  else { nextUp = "Search more cities or industries to get more leads."; nextTab = "discover"; }

  return {
    steps, running, stopped: [], next: nextUp, next_tab: nextTab, cost_usd: 0,
    updated_at: new Date().toISOString().replace("T", " ").slice(0, 19) + "Z",
  };
}

// ── Runs log ──

export function runsList(): Response {
  const list = rows<Record<string, unknown>>("SELECT * FROM runs ORDER BY started_at DESC LIMIT 25");
  for (const r of list) {
    if (r.status === "running") {
      const started = new Date(String(r.started_at).replace(" ", "T") + "Z").getTime();
      if (Date.now() - started > 900_000) r.status = "stalled";
    }
  }
  return json(list);
}

// ── Rename notice / instance / finding choice ──

export function renameNotice(): Response { return json({ show: false }); }
export function dismissRenameNotice(): Response { return json({ success: true }); }
export function findingChoice(): Response { setSetting(FINDING_CHOICE_KEY, "free"); return json({ success: true }); }
export function instance(): Response { return json({ instance: "openbot-" + id("") }); }

// ── TrulyInbox stand-ins ──

export function trulyinboxConnect(_body: { key?: string }): Response {
  // The key itself stays in TrulyInbox; here only the choice is recorded,
  // so no fragment of a pasted key is ever stored.
  setSetting("trulyinbox_choice", "connected");
  return json({ success: true, message: "Recorded. Sellbird can't read warmup numbers from here — check your TrulyInbox dashboard for the inbox rate." });
}
export function trulyinboxOther(): Response {
  setSetting("trulyinbox_choice", "other");
  return json({ success: true });
}

// ── A real SMTP test, from the Sending and keys screen ──

export async function testSmtp(): Promise<Response> {
  const cfg = loadConfig();
  const to = cfg.persona.email;
  if (!to || !to.includes("@")) return json({ success: false, message: "Set your own email in Your company first." }, 400);
  const r = await sendMail(getSetting("SMTP_USERNAME") || cfg.persona.email, to,
    "Sellbird connection test", "It worked. This mailbox can send.\n\n— Sellbird");
  return json(r.ok ? { success: true, message: "Connected — a test email is on its way to your own address." }
    : { success: false, message: r.error });
}

export async function testImap(): Promise<Response> {
  const h = await imapHealth();
  return json(h.ok ? { success: true, message: `Connected. ${h.unseen} unread message(s) in INBOX.` }
    : { success: false, message: h.error });
}

// ── Verify: re-check found addresses (bounded), vault keys upgrade them ──

export async function verifyRun(): Promise<Response> {
  const { classifyAddress } = await import("./engine.ts");
  const targets = rows<{ id: string; email: string }>(
    "SELECT id, email FROM prospects WHERE email != '' AND (email_status = '' OR email_status = 'guess') LIMIT 100");
  let verified = 0, risky = 0, invalid = 0, guess = 0;
  const deadline = Date.now() + 90_000;
  for (const p of targets) {
    if (Date.now() > deadline) break;
    const status = await classifyAddress(p.email);
    run("UPDATE prospects SET email_status = ?, email_verified = ?, updated_at = ? WHERE id = ?",
      [status, status === "verified" ? 1 : 0, nowStr(), p.id]);
    if (status === "verified") verified++;
    else if (status === "risky") risky++;
    else if (status === "invalid") invalid++;
    else guess++;
  }
  return json({ success: true, checked: targets.length, verified, risky, invalid, guess,
    note: guess ? `${guess} stay 'guess': add a Reoon or ZeroBounce key in Sending and keys` : "" });
}
