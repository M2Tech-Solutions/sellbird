// ── The Sellbird data store ──
// One SQLite file under the plugin's pages-data folder, carrying the same
// schema (tables, columns, unique indexes) as the original Sellbird database,
// so every dashboard endpoint reads the familiar rows. A fresh install seeds
// the invented demo (Bookwell-style, .example domains) so every screen shows
// the full experience, exactly as the project's demo screenshots do.

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { seedDemo } from "./seed.ts";

export const DATA_DIR =
  process.env.OPEN_BOT_PAGES_DATA ?? join(process.env.HOME ?? "/home/agent", ".open-bot/pages-data/sellbird");
export const DB_PATH = join(DATA_DIR, "sellbird.db");

mkdirSync(DATA_DIR, { recursive: true });

export const db = new Database(DB_PATH);
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA busy_timeout = 5000;");

// ── Time helpers: the store keeps naive UTC 'YYYY-MM-DD HH:MM:SS' strings ──
export function nowStr(): string {
  return new Date().toISOString().slice(0, 19).replace("T", " ");
}
export function daysAgoStr(days: number, hourUtc = 12): string {
  const d = new Date(Date.now() - days * 86400_000);
  const iso = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hourUtc, 7, 0));
  return iso.toISOString().slice(0, 19).replace("T", " ");
}
export function dateShiftLocal(dateStr: string, tzMinutes: number): string {
  // date('x', '+N minutes') equivalent: shift a stored UTC timestamp by tz.
  const t = new Date(dateStr.replace(" ", "T") + "Z").getTime() + tzMinutes * 60_000;
  return new Date(t).toISOString().slice(0, 10);
}
export function id(prefix = ""): string {
  return prefix + crypto.randomUUID().replaceAll("-", "").slice(0, 16);
}

export function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T[] {
  try {
    return db.query(sql).all(...(params as never[])) as T[];
  } catch {
    return [];
  }
}
export function one<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T | undefined {
  return rows<T>(sql, params)[0];
}
export function scalar(sql: string, params: unknown[] = []): number {
  const r = rows(sql, params as never[])[0] as Record<string, unknown> | undefined;
  if (!r) return 0;
  return Number(Object.values(r)[0] ?? 0);
}
export function run(sql: string, params: unknown[] = []): void {
  db.query(sql).run(...(params as never[]));
}
/** run() that returns the number of changed rows (shared by api2/api3/cli). */
export function runChanges(sql: string, params: unknown[] = []): number {
  return Number(db.query(sql).run(...(params as never[]))?.changes ?? 0);
}

// ── Final schema (the original's migrations collapsed to their last state) ──
const SCHEMA = `
CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY, name TEXT DEFAULT '', domain TEXT DEFAULT '', website TEXT DEFAULT '',
  description TEXT DEFAULT '', industry TEXT DEFAULT '', company_size TEXT DEFAULT '',
  location TEXT DEFAULT '', source TEXT DEFAULT '', source_url TEXT DEFAULT '', notes TEXT DEFAULT '',
  tech_stack_json TEXT DEFAULT '[]', signals_json TEXT DEFAULT '[]',
  external_id TEXT DEFAULT '', phone TEXT DEFAULT '',
  prospects_checked_at TIMESTAMP DEFAULT NULL, profile_checked_at TIMESTAMP DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
CREATE UNIQUE INDEX IF NOT EXISTS uq_companies_domain ON companies(domain) WHERE domain != '';
CREATE UNIQUE INDEX IF NOT EXISTS uq_companies_external ON companies(external_id) WHERE external_id != '';

CREATE TABLE IF NOT EXISTS prospects (
  id TEXT PRIMARY KEY, company_id TEXT DEFAULT '', first_name TEXT DEFAULT '', last_name TEXT DEFAULT '',
  email TEXT DEFAULT '', email_verified INTEGER DEFAULT 0, phone TEXT DEFAULT '', phone_verified INTEGER DEFAULT 0,
  linkedin_url TEXT DEFAULT '', title TEXT DEFAULT '', seniority TEXT DEFAULT '', department TEXT DEFAULT '',
  source TEXT DEFAULT '', source_url TEXT DEFAULT '', status TEXT DEFAULT 'new', score INTEGER DEFAULT 0,
  personalization_notes TEXT DEFAULT '', company TEXT DEFAULT '', industry TEXT DEFAULT '', company_size TEXT DEFAULT '',
  email_status TEXT DEFAULT '', timezone TEXT DEFAULT '',
  stage TEXT DEFAULT 'new', stage_changed_at TIMESTAMP, lead_source TEXT DEFAULT 'cold_email',
  deal_value INTEGER DEFAULT 0, next_step TEXT DEFAULT '', deal_notes TEXT DEFAULT '',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
CREATE UNIQUE INDEX IF NOT EXISTS uq_prospects_email ON prospects(email) WHERE email != '';
CREATE INDEX IF NOT EXISTS idx_prospects_stage ON prospects(stage);

CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY, name TEXT DEFAULT '', channel TEXT DEFAULT 'email', instantly_campaign_id TEXT DEFAULT '',
  sequence_json TEXT DEFAULT '[]', prospect_ids_json TEXT DEFAULT '[]', status TEXT DEFAULT 'draft',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY, prospect_id TEXT DEFAULT '', campaign_id TEXT DEFAULT '', channel TEXT DEFAULT 'email',
  thread_json TEXT DEFAULT '[]', intent TEXT DEFAULT '', stage TEXT DEFAULT 'initial_outreach',
  status TEXT DEFAULT 'open', mailbox_id TEXT DEFAULT '',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY, entity_type TEXT DEFAULT '', entity_id TEXT DEFAULT '', comment TEXT DEFAULT '',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS actions (
  id TEXT PRIMARY KEY, action_type TEXT, agent TEXT, details_json TEXT DEFAULT '{}',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_actions_created_at ON actions(created_at);

CREATE TABLE IF NOT EXISTS usage_log (
  id TEXT PRIMARY KEY, date TEXT UNIQUE, claude_calls INTEGER DEFAULT 0, codex_calls INTEGER DEFAULT 0,
  usage_percent REAL DEFAULT 0.0, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS processed_replies (
  reply_id TEXT PRIMARY KEY, processed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS usage_events (
  id TEXT PRIMARY KEY, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, agent TEXT DEFAULT '', task TEXT DEFAULT '',
  session_id TEXT DEFAULT '', request_key TEXT DEFAULT '', model TEXT DEFAULT '', provider TEXT DEFAULT 'claude',
  input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0, cache_read_tokens INTEGER DEFAULT 0,
  cache_creation_tokens INTEGER DEFAULT 0, cost_usd REAL DEFAULT 0.0, duration_ms INTEGER DEFAULT 0,
  num_turns INTEGER DEFAULT 0, is_error INTEGER DEFAULT 0, source TEXT DEFAULT 'result_json');

CREATE TABLE IF NOT EXISTS email_patterns (
  domain TEXT PRIMARY KEY, pattern TEXT DEFAULT '', source TEXT DEFAULT '', confidence REAL DEFAULT 0.0,
  mx_type TEXT DEFAULT '', is_catch_all INTEGER DEFAULT -1, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS outbox (
  id TEXT PRIMARY KEY, campaign_id TEXT DEFAULT '', prospect_id TEXT DEFAULT '', conversation_id TEXT DEFAULT '',
  mailbox_id TEXT DEFAULT '', step INTEGER DEFAULT 1, kind TEXT DEFAULT 'sequence', to_email TEXT DEFAULT '',
  subject TEXT DEFAULT '', body TEXT DEFAULT '', status TEXT DEFAULT 'pending_review',
  send_at TIMESTAMP, sent_at TIMESTAMP, provider TEXT DEFAULT '', message_id TEXT DEFAULT '',
  thread_ref TEXT DEFAULT '', in_reply_to TEXT DEFAULT '', error TEXT DEFAULT '', approved_by TEXT DEFAULT '',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
CREATE UNIQUE INDEX IF NOT EXISTS uq_outbox_campaign_step
  ON outbox(campaign_id, prospect_id, step) WHERE campaign_id != '' AND kind = 'sequence';

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY, value TEXT DEFAULT '', updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS signal_codes (
  code TEXT PRIMARY KEY, label TEXT DEFAULT '', description TEXT DEFAULT '', category TEXT DEFAULT '',
  value_type TEXT DEFAULT 'text', collector TEXT DEFAULT '', cost_note TEXT DEFAULT '',
  status TEXT DEFAULT 'proposed', confidence_floor REAL DEFAULT 0.0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS observations (
  id TEXT PRIMARY KEY, company_id TEXT DEFAULT '', prospect_id TEXT DEFAULT '', signal_code TEXT NOT NULL,
  collector TEXT DEFAULT '', value_num REAL, value_text TEXT DEFAULT '', confidence REAL DEFAULT 1.0,
  evidence_url TEXT DEFAULT '', observed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, run_id TEXT DEFAULT '');
CREATE INDEX IF NOT EXISTS idx_obs_company ON observations(company_id);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, stage TEXT DEFAULT '', status TEXT DEFAULT 'running', provider TEXT DEFAULT '',
  records INTEGER DEFAULT 0, cost_usd REAL DEFAULT 0.0, params_json TEXT DEFAULT '{}', error TEXT DEFAULT '',
  started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, ended_at TIMESTAMP);

CREATE TABLE IF NOT EXISTS suppressions (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, value TEXT NOT NULL, reason TEXT DEFAULT 'manual',
  source TEXT DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
CREATE UNIQUE INDEX IF NOT EXISTS uq_suppressions_kind_value ON suppressions(kind, value);

CREATE TABLE IF NOT EXISTS mailboxes (
  id TEXT PRIMARY KEY, address TEXT NOT NULL UNIQUE, display_name TEXT DEFAULT '', provider TEXT NOT NULL,
  connection TEXT NOT NULL, state TEXT DEFAULT 'active', paused_reason TEXT DEFAULT '', cap_override INTEGER,
  credential_ref TEXT DEFAULT '', settings_json TEXT DEFAULT '{}', warmup_started_at TIMESTAMP,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS campaign_mailboxes (
  campaign_id TEXT NOT NULL, mailbox_id TEXT NOT NULL, PRIMARY KEY (campaign_id, mailbox_id));

CREATE TABLE IF NOT EXISTS stage_events (
  id TEXT PRIMARY KEY, prospect_id TEXT NOT NULL, from_stage TEXT DEFAULT '', to_stage TEXT NOT NULL,
  changed_by TEXT DEFAULT 'sellbird', reason TEXT DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS meetings (
  id TEXT PRIMARY KEY, prospect_id TEXT NOT NULL, starts_at TIMESTAMP, note TEXT DEFAULT '',
  recorded_by TEXT DEFAULT 'you', status TEXT DEFAULT 'booked', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY, type TEXT NOT NULL, payload_json TEXT DEFAULT '{}',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS event_deliveries (
  event_id TEXT NOT NULL, endpoint TEXT NOT NULL, status TEXT DEFAULT 'retrying', attempts INTEGER DEFAULT 0,
  response_status INTEGER DEFAULT 0, error TEXT DEFAULT '', next_attempt_at TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (event_id, endpoint));

CREATE TABLE IF NOT EXISTS consents (
  id TEXT PRIMARY KEY, prospect_id TEXT DEFAULT '', phone TEXT NOT NULL, channel TEXT NOT NULL,
  status TEXT NOT NULL, source TEXT DEFAULT '', evidence TEXT DEFAULT '', recorded_by TEXT DEFAULT 'you',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS phone_blocks (
  phone TEXT PRIMARY KEY, reason TEXT DEFAULT 'manual', source TEXT DEFAULT '',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS texts (
  id TEXT PRIMARY KEY, prospect_id TEXT DEFAULT '', phone TEXT NOT NULL, direction TEXT NOT NULL,
  body TEXT DEFAULT '', status TEXT DEFAULT 'pending_review', error TEXT DEFAULT '', provider_sid TEXT DEFAULT '',
  drafted_by TEXT DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, sent_at TIMESTAMP);

CREATE TABLE IF NOT EXISTS agent_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT, method TEXT NOT NULL, path TEXT NOT NULL, status INTEGER DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY, prospect_id TEXT DEFAULT '', source TEXT DEFAULT 'form', via TEXT DEFAULT '',
  form_name TEXT DEFAULT '', email TEXT DEFAULT '', phone TEXT DEFAULT '', name TEXT DEFAULT '',
  message TEXT DEFAULT '', fields_json TEXT DEFAULT '{}', status TEXT DEFAULT 'new', note TEXT DEFAULT '',
  outbox_id TEXT DEFAULT '', conversation_id TEXT DEFAULT '', mailbox_id TEXT DEFAULT '',
  draft_tries INTEGER DEFAULT 0, dedup_key TEXT DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS mention_watches (
  id TEXT PRIMARY KEY, term TEXT NOT NULL, kind TEXT DEFAULT 'brand', active INTEGER DEFAULT 1,
  added_by TEXT DEFAULT 'you', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS mentions (
  id TEXT PRIMARY KEY, watch_id TEXT DEFAULT '', term TEXT DEFAULT '', watch_kind TEXT DEFAULT 'brand',
  source TEXT NOT NULL, url TEXT NOT NULL, title TEXT DEFAULT '', body TEXT DEFAULT '', author TEXT DEFAULT '',
  posted_at TEXT DEFAULT '', hint TEXT DEFAULT '', kind TEXT DEFAULT '', status TEXT DEFAULT 'new',
  reply TEXT DEFAULT '', reply_by TEXT DEFAULT '', note TEXT DEFAULT '', prospect_id TEXT DEFAULT '',
  found_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS social_playbooks (
  key TEXT PRIMARY KEY, active INTEGER DEFAULT 0, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS social_posts (
  id TEXT PRIMARY KEY, playbook TEXT DEFAULT '', platform TEXT NOT NULL, body TEXT NOT NULL,
  media_note TEXT DEFAULT '', status TEXT DEFAULT 'pending_review', drafted_by TEXT DEFAULT 'you',
  posted_url TEXT DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, approved_at TIMESTAMP,
  posted_at TIMESTAMP);
`;

let initialized = false;
export function initDb(): void {
  if (initialized) return;
  db.exec(SCHEMA);
  seedSignalCatalog();
  seedDemoIfEmpty();
  initialized = true;
}

export function seedSignalCatalog(): void {
  import("./catalog.ts").then(({ SIGNAL_CATALOG }) => {
    const insert = db.query(
      `INSERT INTO signal_codes (code, label, description, category, value_type, collector, cost_note, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'proposed')
       ON CONFLICT(code) DO UPDATE SET label=excluded.label, description=excluded.description,
         category=excluded.category, value_type=excluded.value_type, cost_note=excluded.cost_note`,
    );
    for (const s of SIGNAL_CATALOG)
      insert.run(s.code, s.label, s.description, s.category, s.value_type, s.collector, s.cost_note);
  });
}

function seedDemoIfEmpty(): void {
  // The invented demo seeds exactly once, on a brand-new store: no companies,
  // no trained config, and never after the person cleared the demo.
  if ((getSetting("demo_cleared") ?? "") === "1") return;
  const n = scalar("SELECT COUNT(*) AS n FROM companies");
  if (n > 0) return;
  if ((getSetting("config") ?? "") !== "") return;
  try {
    seedDemo();
  } catch (e) {
    console.error("demo seed failed", e);
  }
}

// ── Small KV helpers over the settings table ──
export function getSetting(key: string): string {
  const r = one<{ value: string }>("SELECT value FROM settings WHERE key = ?", [key]);
  return r?.value ?? "";
}
export function setSetting(key: string, value: string): void {
  run(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [key, value, nowStr()],
  );
}
export function deleteSetting(key: string): void {
  run("DELETE FROM settings WHERE key = ?", [key]);
}
export function logAction(actionType: string, agent: string, details: Record<string, unknown> = {}): void {
  run("INSERT INTO actions (id, action_type, agent, details_json, created_at) VALUES (?, ?, ?, ?, ?)", [
    id("act_"), actionType, agent, JSON.stringify(details), nowStr(),
  ]);
}
