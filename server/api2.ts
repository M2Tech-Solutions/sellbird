// ── The dashboard API, part 2: prospects, campaigns, outbox and sending,
// conversations, the inbound places, events, calendar and numbers ──

import {
  rows, one, scalar, id, nowStr, daysAgoStr, getSetting, setSetting, deleteSetting, logAction, run, db,
  runChanges, dateShiftLocal,
} from "./db.ts";
import {
  loadConfig, complianceView, bookingPrefix, allowedLinkDomains, saveConfig,
} from "./config.ts";
import { STAGES, STAGE_LABELS, SOURCE_LABELS, cleanStage, cleanSource } from "./catalog.ts";
import { preSendCheck, autopilotHold, withFooter, styleProblems } from "./gate.ts";
import { sendMail, smtpConfigured } from "./mail.ts";
import { deliverEvent } from "./events.ts";
import { json, refuse, csvResponse } from "./api.ts";

const SENT_STATUSES = ["contacted", "replied", "meeting", "closed", "lost", "opted_out"];
const REPLY_STATUSES = ["replied", "meeting", "closed"];
const HAND_SENDABLE_STATUSES = ["new", "queued"];
const HAND_SENDABLE_EMAIL = ["verified", "risky"];
const MANUAL_SEND_KEY = "manual_send:";

function who(_req: Request): string {
  // The dashboard's own page token is the person; agent calls arrive through
  // the plugin CLI, which writes the store directly.
  return "you";
}

// ── Prospects ──

export function prospectsList(): Response {
  const list = rows<Record<string, unknown>>("SELECT * FROM prospects ORDER BY created_at DESC LIMIT 200");
  const undone = new Set(rows<{ pid: string }>(
    `SELECT DISTINCT json_extract(details_json, '$.prospect_id') AS pid FROM actions
     WHERE action_type = 'opt_out_undone'`).map((r) => r.pid).filter(Boolean));
  for (const r of list) r.opt_out_undone = undone.has(String(r.id));
  return json(list);
}

export function personRecord(prospectId: string): Response {
  const p = one<Record<string, unknown>>("SELECT * FROM prospects WHERE id = ?", [prospectId]);
  if (!p) return refuse("No such person.", 404);
  const conversations = rows<Record<string, unknown>>(
    "SELECT * FROM conversations WHERE prospect_id = ? ORDER BY updated_at DESC", [prospectId]);
  for (const c of conversations) {
    try { c.thread = JSON.parse(String(c.thread_json ?? "[]")); } catch { c.thread = []; }
    delete c.thread_json;
  }
  const email = String(p.email ?? "").toLowerCase();
  const domain = email.includes("@") ? email.split("@")[1] : "";
  let suppressed = "";
  if (email && one("SELECT 1 FROM suppressions WHERE kind = 'address' AND value = ?", [email])) suppressed = "opted_out";
  else if (domain) {
    const parts = domain.split(".");
    for (let i = 0; i < parts.length - 1 && !suppressed; i++) {
      if (one("SELECT 1 FROM suppressions WHERE kind = 'domain' AND value = ?", [parts.slice(i).join(".")])) suppressed = "domain";
    }
  }
  const blocked = one<{ reason: string }>("SELECT reason FROM phone_blocks WHERE phone = ?", [String(p.phone ?? "")]);
  return json({
    prospect: p,
    suppressed,
    phone_blocked: blocked?.reason ?? "",
    emails: rows<Record<string, unknown>>(
      "SELECT * FROM outbox WHERE prospect_id = ? ORDER BY created_at DESC", [prospectId]),
    texts: rows<Record<string, unknown>>(
      "SELECT * FROM texts WHERE prospect_id = ? ORDER BY created_at DESC", [prospectId]),
    consents: rows<Record<string, unknown>>(
      "SELECT * FROM consents WHERE prospect_id = ? ORDER BY created_at DESC", [prospectId]),
    stage_events: rows<Record<string, unknown>>(
      "SELECT * FROM stage_events WHERE prospect_id = ? ORDER BY created_at DESC", [prospectId]),
    meetings: rows<Record<string, unknown>>(
      "SELECT * FROM meetings WHERE prospect_id = ? ORDER BY created_at DESC", [prospectId]),
    conversations,
  });
}

export function setPersonDeal(prospectId: string, body: Record<string, unknown>): Response {
  let value = body.value;
  if (value !== null && value !== undefined && value !== "") {
    value = Math.round(Number(value));
    if (Number.isNaN(value as number) || (value as number) < 0) return refuse("value must be a number.", 400);
  } else value = null;
  const nextStep = body.next_step === undefined ? null : String(body.next_step).slice(0, 300);
  const notes = body.notes === undefined ? null : String(body.notes).slice(0, 4000);
  if (value === null && nextStep === null && notes === null) return refuse("Give a value, a next_step or notes.", 400);
  const cur = one<{ deal_value: number; next_step: string; deal_notes: string }>(
    "SELECT deal_value, next_step, deal_notes FROM prospects WHERE id = ?", [prospectId]);
  if (!cur) return refuse("No such person.", 404);
  const deal = {
    value: value === null ? cur.deal_value : value,
    next_step: nextStep === null ? cur.next_step : nextStep,
    notes: notes === null ? cur.deal_notes : notes,
  };
  run("UPDATE prospects SET deal_value = ?, next_step = ?, deal_notes = ?, updated_at = ? WHERE id = ?",
    [deal.value, deal.next_step, deal.notes, nowStr(), prospectId]);
  logAction("deal_updated", "you", { prospect_id: prospectId });
  return json({ success: true, deal });
}

export function pipeline(): Response {
  const counts: Record<string, number> = {};
  const sources: Record<string, number> = {};
  for (const r of rows<{ stage: string; n: number }>("SELECT COALESCE(stage,'new') AS stage, COUNT(*) AS n FROM prospects GROUP BY stage"))
    counts[r.stage] = r.n;
  for (const r of rows<{ lead_source: string; n: number }>("SELECT COALESCE(lead_source,'cold_email') AS lead_source, COUNT(*) AS n FROM prospects GROUP BY lead_source"))
    sources[r.lead_source] = r.n;
  const cfg = loadConfig();
  return {
    stages: counts, sources,
    stage_order: [...STAGES], stage_labels: STAGE_LABELS, source_labels: SOURCE_LABELS,
    sequence_length: Math.max(1, cfg.writer.sequence_length),
    stops_on: ["a reply", "a booked meeting", "an opt-out"],
  };
}

export function prospectStage(prospectId: string): Response {
  const p = one<{ stage: string; lead_source: string }>("SELECT stage, lead_source FROM prospects WHERE id = ?", [prospectId]);
  if (!p) return refuse("No such person.", 404);
  return json({
    stage: p.stage || "new", source: p.lead_source || "cold_email",
    history: rows("SELECT * FROM stage_events WHERE prospect_id = ? ORDER BY created_at DESC", [prospectId]),
  });
}

export function setProspectStage(prospectId: string, body: Record<string, unknown>, req: Request): Response {
  const stage = cleanStage(body.stage);
  if (!stage) return refuse("stage must be one of: " + STAGES.join(", "), 400);
  if (!one("SELECT id FROM prospects WHERE id = ?", [prospectId])) return refuse("No such person.", 404);
  const cur = one<{ stage: string }>("SELECT stage FROM prospects WHERE id = ?", [prospectId]);
  const from = cur?.stage || "new";
  const changed = from !== stage;
  if (changed) {
    run("UPDATE prospects SET stage = ?, stage_changed_at = ?, updated_at = ? WHERE id = ?",
      [stage, nowStr(), nowStr(), prospectId]);
    run("INSERT INTO stage_events (id, prospect_id, from_stage, to_stage, changed_by, reason, created_at) VALUES (?,?,?,?,?,?,?)",
      [id("se_"), prospectId, from, stage, who(req), String(body.reason ?? "").slice(0, 300), nowStr()]);
    deliverEvent("stage.changed", { prospect_id: prospectId, from, to: stage });
  }
  return json({ success: true, stage, changed, change: changed ? { from, to: stage } : null });
}

export function recordMeeting(prospectId: string, body: Record<string, unknown>, req: Request): Response {
  const p = one<{ status: string }>("SELECT status FROM prospects WHERE id = ?", [prospectId]);
  if (!p) return refuse("No such person.", 404);
  if (p.status === "opted_out") return refuse("They opted out, so no meeting is recorded for them.", 409);
  let startsAt = String(body.starts_at ?? "").trim();
  if (startsAt) {
    const t = new Date(startsAt);
    if (Number.isNaN(t.getTime())) return refuse("starts_at must be a date and time like 2026-03-10T15:00", 400);
    startsAt = t.toISOString().slice(0, 19).replace("T", " ");
  }
  run("INSERT INTO meetings (id, prospect_id, starts_at, note, recorded_by, status, created_at) VALUES (?,?,?,?,?,?,?)",
    [id("m_"), prospectId, startsAt || null, String(body.note ?? ""), who(req), "booked", nowStr()]);
  const cur = one<{ stage: string }>("SELECT stage FROM prospects WHERE id = ?", [prospectId]);
  if (cur && cur.stage !== "meeting_booked") {
    run("UPDATE prospects SET stage = 'meeting_booked', stage_changed_at = ?, updated_at = ? WHERE id = ?",
      [nowStr(), nowStr(), prospectId]);
    run("INSERT INTO stage_events (id, prospect_id, from_stage, to_stage, changed_by, reason, created_at) VALUES (?,?,?,?,?,?,?)",
      [id("se_"), prospectId, cur.stage, "meeting_booked", who(req), "meeting booked", nowStr()]);
  }
  // Follow-ups stop: their queued emails, and colleagues at their company.
  const company = one<{ company_id: string }>("SELECT company_id FROM prospects WHERE id = ?", [prospectId]);
  const colleagues = company?.company_id
    ? rows<{ id: string }>("SELECT id FROM prospects WHERE company_id = ?", [company.company_id]).map((r) => r.id)
    : [prospectId];
  let cancelled = 0;
  for (const pid of colleagues) {
    cancelled += dbRun(`UPDATE outbox SET status = 'cancelled', error = 'a meeting was booked', updated_at = ?
                      WHERE prospect_id = ? AND status IN ('pending_review','approved') AND kind = 'sequence'`,
      [nowStr(), pid]);
  }
  logAction("meeting_booked", who(req), { prospect_id: prospectId, cancelled });
  deliverEvent("meeting.booked", { prospect_id: prospectId, starts_at: startsAt });
  return json({ success: true, meeting: { prospect_id: prospectId, starts_at: startsAt || null, note: String(body.note ?? "") } });
}

const dbRun = runChanges;

export function recordOptOut(prospectId: string, body: Record<string, unknown>, req: Request): Response {
  const p = one<{ email: string; status: string; company_id: string; stage: string }>(
    "SELECT email, status, company_id, stage FROM prospects WHERE id = ?", [prospectId]);
  if (!p) return refuse("No such person.", 404);
  const why = String(body.why ?? "").slice(0, 300) || "asked not to be emailed";
  const fromStage = p.stage || "new";
  run("UPDATE prospects SET status = 'opted_out', stage = 'lost', stage_changed_at = ?, updated_at = ? WHERE id = ?",
    [nowStr(), nowStr(), prospectId]);
  run("INSERT INTO stage_events (id, prospect_id, from_stage, to_stage, changed_by, reason, created_at) VALUES (?,?,?,?,?,?,?)",
    [id("se_"), prospectId, fromStage, "lost", who(req), why, nowStr()]);
  if (p.email) {
    run("INSERT OR IGNORE INTO suppressions (id, kind, value, reason, source, created_at) VALUES (?,?,?,?,?,?)",
      [id("s_"), "address", p.email.toLowerCase(), "opt_out", "reply", nowStr()]);
  }
  dbRun(`UPDATE outbox SET status = 'cancelled', error = 'opted out', updated_at = ?
         WHERE prospect_id = ? AND status IN ('pending_review','approved')`, [nowStr(), prospectId]);
  if (p.company_id) {
    dbRun(`UPDATE outbox SET status = 'cancelled', error = 'a colleague opted out', updated_at = ?
           WHERE prospect_id IN (SELECT id FROM prospects WHERE company_id = ?) AND kind = 'sequence'
             AND step > 1 AND status IN ('pending_review','approved')`, [nowStr(), p.company_id]);
  }
  logAction("opt_out", who(req), { prospect_id: prospectId, why });
  deliverEvent("stage.changed", { prospect_id: prospectId, from: p.status, to: "lost" });
  return json({ success: true, status: "opted_out" });
}

export function optOutView(prospectId: string): Response {
  const p = one<{ status: string }>("SELECT status FROM prospects WHERE id = ?", [prospectId]);
  if (!p) return refuse("unknown prospect", 404);
  const history = rows("SELECT * FROM actions WHERE prospect_id = ? AND action_type IN ('opt_out','opt_out_undone') ORDER BY created_at", [prospectId]);
  const last = [...history].reverse().find((h) => h.action_type === "opt_out");
  const out: Record<string, unknown> = {
    opted_out: p.status === "opted_out", status: p.status, recorded: Boolean(last),
    at: null, rule: null, matched: "", why: "", message: "", conversation_id: "", history,
  };
  if (last) {
    let details: Record<string, unknown> = {};
    try { details = JSON.parse(String(last.details_json ?? "{}")); } catch { /* ignore */ }
    Object.assign(out, { rule: details.rule, matched: details.matched, why: details.why, message: details.message, conversation_id: details.conversation_id, at: last.created_at });
  } else if (p.status === "opted_out" || history.length) {
    const convos = rows<{ id: string; thread_json: string; updated_at: string }>(
      "SELECT id, thread_json, updated_at FROM conversations WHERE prospect_id = ? ORDER BY updated_at DESC", [prospectId]);
    for (const c of convos) {
      try {
        const thread = JSON.parse(c.thread_json || "[]") as Array<{ sender: string; content: string; timestamp?: string }>;
        const theirs = thread.filter((m) => m.sender === "prospect");
        if (theirs.length) {
          out.message = String(theirs[theirs.length - 1].content ?? "");
          out.conversation_id = c.id;
          out.at = theirs[theirs.length - 1].timestamp ?? c.updated_at;
          break;
        }
      } catch { /* ignore */ }
    }
  }
  return json(out);
}

export function undoOptOut(prospectId: string, body: Record<string, unknown>): Response {
  if (body.confirm !== true) return refuse('expected {"confirm": true}', 400);
  const p = one<{ email: string; status: string }>("SELECT email, status FROM prospects WHERE id = ?", [prospectId]);
  if (!p) return refuse("unknown prospect", 404);
  if (p.status !== "opted_out") return refuse("This person isn't opted out.");
  run("UPDATE prospects SET status = 'replied', updated_at = ? WHERE id = ?", [nowStr(), prospectId]);
  run("DELETE FROM suppressions WHERE kind = 'address' AND value = ?", [p.email.toLowerCase()]);
  logAction("opt_out_undone", "user", { prospect_id: prospectId, prospect_email: p.email });
  return json({ success: true, status: "replied" });
}

export function markProspectSent(prospectId: string, body: Record<string, unknown>): Response {
  if (typeof body.sent !== "boolean") return refuse('expected {"sent": true|false}', 400);
  const sent = body.sent;
  const p = one<{ status: string }>("SELECT status FROM prospects WHERE id = ?", [prospectId]);
  if (!p) return refuse("unknown prospect", 404);
  const current = p.status || "new";
  const key = MANUAL_SEND_KEY + prospectId;
  const marked = Boolean(getSetting(key));
  if (sent) {
    if (marked) return json({ success: true, sent: true, already: true });
    const committed = one(
      "SELECT id FROM outbox WHERE prospect_id = ? AND status IN ('approved','sending','sent') LIMIT 1", [prospectId]);
    if (committed) return refuse("Sellbird has already approved or sent an email to this person. Check the Outbox.");
    if (!HAND_SENDABLE_STATUSES.includes(current)) return json({ success: true, sent: true, status: current });
    setSetting(key, current);
    run("UPDATE prospects SET status = 'contacted', updated_at = ? WHERE id = ?", [nowStr(), prospectId]);
    run(`UPDATE outbox SET status = 'cancelled', error = 'sent by hand', updated_at = ? WHERE prospect_id = ? AND status = 'pending_review'`,
      [nowStr(), prospectId]);
    logAction("manual_send", "user", { prospect_id: prospectId });
    return json({ success: true, sent: true });
  }
  if (!marked) {
    if (HAND_SENDABLE_STATUSES.includes(current)) return json({ success: true, sent: false });
    if (current === "contacted") return refuse("This wasn't marked as sent by hand here, so it stays sent.");
    return json({ success: true, sent: true, status: current });
  }
  if (current !== "contacted") return json({ success: true, sent: true, status: current });
  const previous = getSetting(key) || "queued";
  run("UPDATE prospects SET status = ?, updated_at = ? WHERE id = ?",
    [HAND_SENDABLE_STATUSES.includes(previous) ? previous : "queued", nowStr(), prospectId]);
  deleteSetting(key);
  logAction("manual_send_undone", "user", { prospect_id: prospectId });
  return json({ success: true, sent: false });
}

// ── Campaigns ──

export function campaignsList(): Response {
  const list = rows<Record<string, unknown>>("SELECT * FROM campaigns ORDER BY created_at DESC LIMIT 100");
  const cfg = loadConfig();
  const footer = complianceView().footer;
  const canSend = smtpConfigured();
  const committed = new Set(rows<{ prospect_id: string }>(
    "SELECT DISTINCT prospect_id FROM outbox WHERE status IN ('approved','sending','sent')").map((r) => r.prospect_id));
  const handSent = new Set(rows<{ key: string }>(`SELECT key FROM settings WHERE key LIKE '${MANUAL_SEND_KEY}%'`)
    .map((r) => r.key.slice(MANUAL_SEND_KEY.length)));
  for (const row of list) {
    try { row.sequence = JSON.parse(String(row.sequence_json ?? "[]")); } catch { row.sequence = []; }
    try { row.prospect_ids = JSON.parse(String(row.prospect_ids_json ?? "[]")); } catch { row.prospect_ids = []; }
    delete row.sequence_json;
    delete row.prospect_ids_json;
    const ids = (row.prospect_ids as string[]).filter(Boolean);
    row.recipients = ids.length
      ? rows<Record<string, unknown>>(
          `SELECT id, email, first_name, last_name, company, title, status, email_status, source, personalization_notes
           FROM prospects WHERE id IN (${ids.map(() => "?").join(",")}) AND email != ''`, ids)
      : [];
    row.send_as = canSend ? "" : cfg.persona.email;
    row.footer = footer;
    for (const r of row.recipients as Array<Record<string, unknown>>) {
      const rid = String(r.id);
      r.sent_by_hand = handSent.has(rid);
      r.can_mark_sent = !handSent.has(rid) && !committed.has(rid)
        && HAND_SENDABLE_STATUSES.includes(String(r.status ?? "new"));
      r.can_send_by_hand = r.can_mark_sent && !canSend
        && HAND_SENDABLE_EMAIL.includes(String(r.email_status ?? "guess"));
    }
  }
  return json(list);
}

export function campaignReport(campaignId: string): Response {
  if (campaignId === "latest") {
    const latest = one<{ id: string }>("SELECT id FROM campaigns ORDER BY created_at DESC LIMIT 1");
    if (!latest) return refuse("There are no campaigns yet.", 404);
    campaignId = latest.id;
  }
  const c = one<{ id: string; name: string; status: string; prospect_ids_json: string; created_at: string }>(
    "SELECT id, name, status, prospect_ids_json, created_at FROM campaigns WHERE id = ?", [campaignId]);
  if (!c) return refuse("There is no such campaign.", 404);
  let people: string[] = [];
  try { people = (JSON.parse(c.prospect_ids_json || "[]") as string[]).filter(Boolean); } catch { /* empty */ }
  const marks = people.map(() => "?").join(",") || "''";
  const n = (sql: string, p: unknown[] = []) => scalar(sql, p);
  const sent = n("SELECT COUNT(*) AS n FROM outbox WHERE campaign_id = ? AND status = 'sent'", [campaignId]);
  const waiting = n("SELECT COUNT(*) AS n FROM outbox WHERE campaign_id = ? AND status = 'pending_review'", [campaignId]);
  const scheduled = n("SELECT COUNT(*) AS n FROM outbox WHERE campaign_id = ? AND status = 'approved'", [campaignId]);
  const replied = n(`SELECT COUNT(*) AS n FROM prospects WHERE id IN (${marks}) AND status IN ('replied','interested','accepted_offer','meeting','not_interested')`, people);
  const meetings = n(`SELECT COUNT(DISTINCT prospect_id) AS n FROM meetings WHERE prospect_id IN (${marks})`, people);
  const reached = n("SELECT COUNT(DISTINCT prospect_id) AS n FROM outbox WHERE campaign_id = ? AND status = 'sent'", [campaignId]);
  return json({
    id: c.id, name: c.name, status: c.status, created_at: c.created_at,
    people: people.length, reached, sent, waiting, scheduled, replied, meetings,
    reply_rate: reached ? Math.round((100 * replied) / reached) : 0,
  });
}

// ── Outbox and sending ──

const OUTBOX_CONTEXT_SIGNALS = ["TECH_STACK", "INCUMBENT_AGENCY", "HIRING_ROLE", "RUNNING_GOOGLE_ADS", "NO_ONLINE_BOOKING"];

function withContext(items: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  if (!items.length) return items;
  const pids = [...new Set(items.map((i) => String(i.prospect_id ?? "")).filter(Boolean))].sort();
  const cids = [...new Set(items.map((i) => String(i.campaign_id ?? "")).filter(Boolean))].sort();
  const people = new Map(rows<Record<string, unknown>>(
    `SELECT p.id, p.first_name, p.last_name, p.title, p.source, p.email_status, p.score, p.personalization_notes,
            p.company_id, c.name AS company_name, c.domain, c.website, c.description, c.industry AS found_by
     FROM prospects p LEFT JOIN companies c ON c.id = p.company_id
     WHERE p.id IN (${pids.map(() => "?").join(",") || "''"})`, pids).map((r) => [String(r.id), r]));
  const campaigns = new Map(rows<{ id: string; name: string }>(
    `SELECT id, name FROM campaigns WHERE id IN (${cids.map(() => "?").join(",") || "''"})`, cids).map((r) => [r.id, r.name]));
  const companyIds = [...new Set([...people.values()].map((p) => String(p.company_id ?? "")).filter(Boolean))].sort();
  const signals: Record<string, Record<string, string>> = {};
  if (companyIds.length) {
    const srows = rows<Record<string, unknown>>(
      `SELECT o.company_id, o.signal_code, o.value_num, o.value_text, o.observed_at, o.run_id,
              COALESCE(NULLIF(sc.label, ''), o.signal_code) AS label
       FROM observations o LEFT JOIN signal_codes sc ON sc.code = o.signal_code
       WHERE o.company_id IN (${companyIds.map(() => "?").join(",")})
         AND o.signal_code IN (${OUTBOX_CONTEXT_SIGNALS.map(() => "?").join(",")})
       ORDER BY o.observed_at, o.id`,
      [...companyIds, ...OUTBOX_CONTEXT_SIGNALS]);
    const latest = new Map<string, { seen: string; values: string[] }>();
    for (const r of srows) {
      const value = r.value_text ? String(r.value_text)
        : r.value_num === null || r.value_num === undefined ? "" : Number(r.value_num) ? "yes" : "no";
      const key = `${r.company_id}|${r.label}`;
      const seen = String(r.run_id || r.observed_at || "");
      const prev = latest.get(key);
      if (!prev || prev.seen !== seen) latest.set(key, { seen, values: [] });
      const cur = latest.get(key)!;
      if (value && !cur.values.includes(value)) cur.values.push(value);
    }
    for (const [key, { values }] of latest) {
      const [cid] = key.split("|");
      signals[cid] ??= {};
      signals[cid][key.split("|")[1]] = values.join(", ");
    }
  }
  for (const item of items) {
    const p = people.get(String(item.prospect_id ?? "")) ?? {};
    item.context = {
      campaign: campaigns.get(String(item.campaign_id ?? "")) ?? "",
      company: p.company_name ?? "",
      website: p.website || (p.domain ? `https://${p.domain}` : ""),
      description: p.description ?? "",
      found_by: p.found_by ?? "",
      contact: [p.first_name, p.last_name].filter(Boolean).join(" "),
      contact_title: p.title ?? "",
      contact_source: p.source ?? "",
      email_status: p.email_status ?? "",
      score: p.score,
      notes: p.personalization_notes ?? "",
      signals: signals[String(p.company_id ?? "")] ?? {},
    };
  }
  return items;
}

export function outbox(): Record<string, unknown> {
  const cfg = loadConfig();
  return {
    ...complianceView(),
    paused: getSetting("sending_paused") ?? "",
    pending: withContext(rows<Record<string, unknown>>(
      "SELECT * FROM outbox WHERE status = 'pending_review' ORDER BY created_at DESC LIMIT 100")),
    pending_total: scalar("SELECT COUNT(*) AS n FROM outbox WHERE status = 'pending_review'"),
    approved: [
      ...withContext(rows<Record<string, unknown>>("SELECT * FROM outbox WHERE status = 'sending' LIMIT 10")),
      ...withContext(rows<Record<string, unknown>>("SELECT * FROM outbox WHERE status = 'approved' ORDER BY send_at LIMIT 50")),
    ],
    sent: rows<Record<string, unknown>>("SELECT * FROM outbox WHERE status = 'sent' ORDER BY sent_at DESC LIMIT 25"),
    failed: rows<Record<string, unknown>>(
      "SELECT * FROM outbox WHERE status IN ('failed','rejected','cancelled') ORDER BY updated_at DESC LIMIT 25"),
    can_send: smtpConfigured(),
    provider: cfg.channels.email.provider,
  };
}

async function actuallySend(itemId: string, item: Record<string, unknown>): Promise<{ ok: boolean; error: string }> {
  const cfg = loadConfig();
  const from = getSetting("SMTP_USERNAME") || cfg.persona.email;
  if (!smtpConfigured()) return { ok: false, error: "no mailbox is connected — add it under Set up, Sending and keys" };
  const footer = complianceView().footer;
  let body = String(item.body ?? "");
  if (item.kind === "sequence" && footer && !body.trimEnd().endsWith(footer)) body = body.trimEnd() + "\n\n" + footer;
  const gate = preSendCheck(String(item.to_email ?? ""), String(item.subject ?? ""), body, String(item.to_status ?? "verified"));
  if (!gate.ok) return { ok: false, error: "the pre-send check holds this: " + gate.reasons.join("; ") };
  const r = await sendMail(from, String(item.to_email ?? ""), String(item.subject ?? ""), body);
  return { ok: r.ok, error: r.error };
}

export async function outboxApprove(itemId: string): Promise<Response> {
  const item = one<Record<string, unknown>>("SELECT * FROM outbox WHERE id = ?", [itemId]);
  if (!item) return refuse("There is no such email.", 404);
  if (item.status !== "pending_review") return refuse("That email is not waiting for approval.", 409);
  // The kill switch stops EVERYTHING at once — approval included. Nothing
  // leaves while sending is paused, whatever the desk shows.
  const paused = getSetting("sending_paused");
  if (paused) return refuse(`Sending is paused (${paused}) — nothing sends until you resume it from the Outbox banner.`, 409);
  const p = one<{ email_status: string }>("SELECT email_status FROM prospects WHERE id = ?", [String(item.prospect_id ?? "")]);
  const toStatus = (p?.email_status ?? "guess").trim().toLowerCase() || "guess";
  item.to_status = toStatus;
  const cfg = loadConfig();
  const gate = preSendCheck(String(item.to_email ?? ""), String(item.subject ?? ""), String(item.body ?? ""), toStatus);
  if (!gate.ok) return json({ success: false, message: gate.reasons.join("; ") }, 400);
  run("UPDATE outbox SET status = 'sending', approved_by = 'you', updated_at = ? WHERE id = ?", [nowStr(), itemId]);
  const r = await actuallySend(itemId, item);
  if (r.ok) {
    run("UPDATE outbox SET status = 'sent', sent_at = ?, message_id = ?, updated_at = ? WHERE id = ?",
      [nowStr(), r.messageId || "", itemId]);
    run("UPDATE prospects SET status = CASE WHEN status IN ('new','queued') THEN 'contacted' ELSE status END, updated_at = ? WHERE id = ?",
      [nowStr(), String(item.prospect_id ?? "")]);
    logAction("outbox_approved", "user", { outbox_id: itemId, to_email: item.to_email });
  } else {
    run("UPDATE outbox SET status = 'failed', error = ?, updated_at = ? WHERE id = ?", [r.error, nowStr(), itemId]);
    return json({ success: false, message: r.error }, 502);
  }
  return json({ success: true });
}

export async function outboxApproveAll(): Promise<Response> {
  const items = rows<{ id: string }>("SELECT id FROM outbox WHERE status = 'pending_review' ORDER BY created_at LIMIT 100");
  let approved = 0, failed = 0, held = 0;
  for (const it of items) {
    const row = one<{ error: string }>("SELECT error FROM outbox WHERE id = ?", [it.id]);
    if (row && String(row.error ?? "").startsWith("held for your review: ")) {
      // A possible planted link or quoted instruction: approved one by one.
      held++;
      continue;
    }
    const r = await outboxApprove(it.id);
    if ((await r.json() as { success?: boolean }).success) approved++;
    else failed++;
  }
  return json({ success: true, approved, failed, held });
}

export function outboxEdit(itemId: string, body: Record<string, unknown>): Response {
  const item = one<Record<string, unknown>>("SELECT * FROM outbox WHERE id = ?", [itemId]);
  if (!item || item.status !== "pending_review") {
    return json({ success: false, message: "Only drafts awaiting review can be edited." }, 409);
  }
  let subject = String(body.subject ?? "").trim();
  const text = String(body.body ?? "").trim();
  if (item.kind === "reply") subject = String(item.subject ?? "");
  if (!subject.trim() || !text) return json({ success: false, message: "Subject and body are both required." }, 400);
  const p = one<{ first_name: string; last_name: string; company: string }>(
    "SELECT first_name, last_name, company FROM prospects WHERE id = ?", [String(item.prospect_id ?? "")]);
  const names = [p?.company ?? "", p?.first_name ?? "", p?.last_name ?? ""].filter(Boolean);
  const style = styleProblems(subject, text, { names, kind: item.kind === "reply" ? "reply" : "cold" });
  if (style.length) {
    return json({ success: false, message: "The sender would hold this: the email " + style.join("; ") }, 400);
  }
  run("UPDATE outbox SET subject = ?, body = ?, updated_at = ? WHERE id = ?", [subject, text, nowStr(), itemId]);
  logAction("outbox_edited", "dashboard", { outbox_id: itemId, to_email: item.to_email });
  return json({ success: true });
}

export function outboxReject(itemId: string): Response {
  const item = one<{ status: string }>("SELECT status FROM outbox WHERE id = ?", [itemId]);
  if (!item || !["pending_review", "approved"].includes(item.status)) {
    return refuse("That email is already sending or sent, so it can't be rejected.");
  }
  run("UPDATE outbox SET status = 'rejected', updated_at = ? WHERE id = ?", [nowStr(), itemId]);
  logAction("outbox_rejected", "user", { outbox_id: itemId });
  return json({ success: true });
}

export function sendingMode(): Record<string, unknown> {
  const cfg = loadConfig();
  return {
    mode: cfg.channels.email.require_approval ? "approval" : "autopilot",
    provider: cfg.channels.email.provider,
    file: "the plugin's own store",
    your_domains: allowedLinkDomains(cfg),
    booking_page: bookingPrefix(cfg),
    held: scalar("SELECT COUNT(*) AS n FROM outbox WHERE status = 'pending_review' AND error LIKE 'held:%'"),
  };
}

export function setSendingMode(body: Record<string, unknown>, req: Request): Response {
  const mode = body.mode;
  if (mode !== "approval" && mode !== "autopilot") {
    return refuse('expected {"mode": "approval"} or {"mode": "autopilot", "confirm": "autopilot"}', 400);
  }
  if (mode === "autopilot" && body.confirm !== "autopilot") {
    return refuse('Type "autopilot" to confirm: Sellbird will send email without asking you.', 400);
  }
  const cfg = loadConfig();
  cfg.channels.email.require_approval = mode === "approval";
  saveConfig(cfg);
  let requeued = 0;
  if (mode === "approval") {
    requeued = dbRun(`UPDATE outbox SET status = 'pending_review', updated_at = ? WHERE status = 'approved'`, [nowStr()]);
  }
  logAction("sending_mode", "dashboard", { mode });
  const out: Record<string, unknown> = { success: true, mode };
  if (mode === "approval") out.requeued = requeued;
  return json(out);
}

export function sendingToggle(action: string): Response {
  if (action !== "pause" && action !== "resume") return json({ success: false, message: "unknown action" }, 400);
  if (action === "pause") setSetting("sending_paused", "paused from dashboard");
  else { setSetting("sending_paused", ""); setSetting("bounce_count", "0"); }
  logAction("sending_" + action, "dashboard", {});
  return json({ success: true });
}

export function limits(): Record<string, unknown> {
  const cfg = loadConfig();
  const email = cfg.channels.email;
  const window = email.send_window;
  return {
    file: "the plugin's own store",
    paused: getSetting("sending_paused") ?? "",
    mode: email.require_approval ? "approval" : "autopilot",
    provider: email.provider,
    max_daily_sends: email.max_daily_sends,
    per_inbox_daily_cap: email.max_daily_sends,
    max_bounce_rate: email.max_bounce_rate,
    send_to_risky: email.send_to_risky,
    follow_ups: true,
    sequence_length: cfg.writer.sequence_length,
    quiet_hours: { start: cfg.usage.quiet_hours.start, end: cfg.usage.quiet_hours.end, timezone: cfg.usage.quiet_hours.timezone },
    send_window: window ? { start: window.start, end: window.end, weekdays_only: window.weekdays_only } : null,
    texting: { enabled: cfg.texting.enabled, quiet_start: cfg.texting.quiet_hours.start, quiet_end: cfg.texting.quiet_hours.end, reply_to_inbound: cfg.texting.reply_to_inbound },
  };
}

// ── Conversations ──

export function conversationsList(awaiting: boolean): Response {
  const list = rows<Record<string, unknown>>(
    `SELECT c.*, p.first_name, p.last_name, p.email as prospect_email, p.company, p.status as prospect_status
     FROM conversations c LEFT JOIN prospects p ON c.prospect_id = p.id
     ORDER BY c.updated_at DESC LIMIT 100`);
  const pids = [...new Set(list.map((r) => String(r.prospect_id ?? "")).filter(Boolean))].sort();
  const emailsByProspect = new Map<string, Array<Record<string, unknown>>>();
  if (pids.length) {
    for (const e of rows<Record<string, unknown>>(
      `SELECT prospect_id, campaign_id, step, subject, body, sent_at FROM outbox
       WHERE kind = 'sequence' AND status = 'sent' AND prospect_id IN (${pids.map(() => "?").join(",")})
       ORDER BY sent_at`, pids)) {
      const pid = String(e.prospect_id);
      delete e.prospect_id;
      (emailsByProspect.get(pid) ?? emailsByProspect.set(pid, []).get(pid)!).push(e);
    }
  }
  const cids = list.map((r) => String(r.id));
  const drafts = new Map(rows<Record<string, unknown>>(
    `SELECT id, conversation_id, subject, body, send_at FROM outbox
     WHERE kind = 'reply' AND status = 'pending_review' AND conversation_id IN (${cids.map(() => "?").join(",") || "''"})
     ORDER BY created_at`, cids).map((d) => [String(d.conversation_id), d]));
  for (const row of list) {
    try { row.thread = JSON.parse(String(row.thread_json ?? "[]")); } catch { row.thread = []; }
    delete row.thread_json;
    const camp = String(row.campaign_id ?? "");
    const all = emailsByProspect.get(String(row.prospect_id ?? "")) ?? [];
    row.emails = all.filter((e) => !camp || e.campaign_id === camp).map((e) => { delete e.campaign_id; return e; });
    row.draft = drafts.get(String(row.id)) ?? null;
  }
  if (awaiting) list.push(...awaitingReply());
  return json(list);
}

function awaitingReply(): Array<Record<string, unknown>> {
  const sent = rows<Record<string, unknown>>(
    `SELECT o.prospect_id, o.step, o.subject, o.body, o.sent_at,
            p.first_name, p.last_name, p.email AS prospect_email, p.company, p.status AS prospect_status
     FROM outbox o JOIN prospects p ON p.id = o.prospect_id
     WHERE o.kind = 'sequence' AND o.status = 'sent'
       AND p.status NOT IN ('replied','opted_out','lost','meeting','closed')
       AND COALESCE(p.email_status,'') != 'invalid'
       AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.prospect_id = p.id)
     ORDER BY o.sent_at DESC LIMIT 2000`);
  const waiting = new Map<string, Record<string, unknown>>();
  for (const e of sent) {
    const pid = String(e.prospect_id);
    const row = waiting.get(pid) ?? {
      id: "awaiting-" + pid, prospect_id: pid, campaign_id: "", channel: "email", intent: "", stage: "",
      status: "awaiting_reply", thread: [], draft: null, emails: [],
      first_name: e.first_name, last_name: e.last_name, prospect_email: e.prospect_email,
      company: e.company, prospect_status: e.prospect_status,
    };
    waiting.set(pid, row);
    (row.emails as Array<Record<string, unknown>>).push({ step: e.step, subject: e.subject, body: e.body, sent_at: e.sent_at });
    if (!row.created_at) row.created_at = e.sent_at;
    row.updated_at = e.sent_at;
  }
  return [...waiting.values()].sort((a, b) => String(b.updated_at ?? "").localeCompare(String(a.updated_at ?? "")));
}

export function setConversationStatus(convoId: string, body: Record<string, unknown>): Response {
  const status = body.status;
  if (status !== "open" && status !== "closed" && status !== "needs_human") {
    return json({ success: false, message: "status must be open, closed or needs_human" }, 400);
  }
  const cur = one<{ status: string }>("SELECT status FROM conversations WHERE id = ?", [convoId]);
  if (!cur) return json({ success: false, message: "No such conversation." }, 404);
  run("UPDATE conversations SET status = ?, updated_at = ? WHERE id = ?", [status, nowStr(), convoId]);
  logAction("conversation_status", "dashboard", { conversation_id: convoId, from: cur.status, to: status });
  return json({ success: true, status });
}

// ── Offers accepted ──

export function offersAccepted(): Response {
  const list = rows<Record<string, unknown>>(
    `SELECT c.id AS conversation_id, c.status, c.updated_at, c.prospect_id,
            p.first_name, p.last_name, p.email, p.title, p.company, p.company_id
     FROM conversations c LEFT JOIN prospects p ON c.prospect_id = p.id
     WHERE c.intent = 'accepted_offer' ORDER BY c.updated_at DESC LIMIT 100`);
  for (const row of list) {
    const raw = getSetting("handoff:" + String(row.prospect_id ?? ""));
    try { row.handoff = raw ? JSON.parse(raw) : null; } catch { row.handoff = null; }
  }
  return json({ accepted: list });
}

// ── Trend, numbers, stat pages, calendar ──

function shiftMinutes(tz: number): number {
  return Math.max(-840, Math.min(840, tz));
}
function localDay(storedUtc: string, tz: number): string {
  return dateShiftLocal(String(storedUtc ?? ""), shiftMinutes(tz));
}

export function trend(days: number, tz: number): Record<string, unknown> {
  days = Math.max(1, Math.min(90, days));
  const today = new Date(Date.now() + shiftMinutes(tz) * 60000).toISOString().slice(0, 10);
  const labels: string[] = [];
  for (let n = days - 1; n >= 0; n--) {
    labels.push(new Date(new Date(today + "T00:00:00Z").getTime() - n * 86400000).toISOString().slice(0, 10));
  }
  const countByLocalDay = (sql: string, col: string) => {
    const map = new Map<string, number>();
    for (const r of rows<Record<string, unknown>>(sql)) {
      const d = localDay(String(r[col] ?? ""), tz);
      map.set(d, (map.get(d) ?? 0) + 1);
    }
    return labels.map((l) => map.get(l) ?? 0);
  };
  const found = countByLocalDay("SELECT created_at FROM prospects WHERE created_at IS NOT NULL", "created_at");
  const sent = countByLocalDay("SELECT sent_at FROM outbox WHERE status = 'sent' AND sent_at IS NOT NULL", "sent_at");
  const replies = countByLocalDay("SELECT created_at FROM conversations WHERE created_at IS NOT NULL", "created_at");
  return { days: labels, found, sent, replies };
}

const METRICS: Record<string, { table: string; col: string; where?: string }> = {
  found: { table: "prospects", col: "created_at" },
  sent: { table: "outbox", col: "sent_at", where: "AND status = 'sent'" },
  replies: { table: "conversations", col: "created_at" },
  meetings: { table: "meetings", col: "created_at", where: "AND status = 'booked'" },
};

function metricSeries(metric: string, labels: string[], tz: number): { values: number[]; total: number; previous: number | null } {
  const m = METRICS[metric];
  const map = new Map<string, number>();
  for (const r of rows<Record<string, unknown>>(
    `SELECT ${m.col} AS t FROM ${m.table} WHERE ${m.col} IS NOT NULL ${m.where ?? ""}`)) {
    const d = localDay(String(r.t), tz);
    map.set(d, (map.get(d) ?? 0) + 1);
  }
  const values = labels.map((l) => map.get(l) ?? 0);
  const total = values.reduce((a, b) => a + b, 0);
  return { values, total, previous: null };
}

export function numbers(days: number, tz: number, campaign: string): Record<string, unknown> {
  const allDays = 730;
  let prev: string | null = null;
  const today = new Date(Date.now() + shiftMinutes(tz) * 60000).toISOString().slice(0, 10);
  if (days <= 0) {
    days = 30;
  } else {
    days = Math.max(1, Math.min(allDays, days));
    prev = new Date(new Date(today + "T00:00:00Z").getTime() - (2 * days - 1) * 86400000).toISOString().slice(0, 10);
  }
  const labels: string[] = [];
  for (let n = days - 1; n >= 0; n--) {
    labels.push(new Date(new Date(today + "T00:00:00Z").getTime() - n * 86400000).toISOString().slice(0, 10));
  }
  const series: Record<string, unknown> = {};
  for (const m of Object.keys(METRICS)) series[m] = metricSeries(m, labels, tz);
  const start = labels[0];
  // The funnel: the people found in the range.
  const cohort = rows<{ id: string; created_at: string }>("SELECT id, created_at FROM prospects WHERE created_at IS NOT NULL")
    .filter((r) => localDay(r.created_at, tz) >= start).map((r) => r.id);
  const emailed = new Set(rows<{ prospect_id: string; sent_at: string }>(
    "SELECT prospect_id, sent_at FROM outbox WHERE status = 'sent' AND sent_at IS NOT NULL")
    .filter((r) => cohort.includes(r.prospect_id) && localDay(r.sent_at, tz) >= start).map((r) => r.prospect_id));
  const replied = new Set(rows<{ prospect_id: string; created_at: string }>(
    "SELECT prospect_id, created_at FROM conversations WHERE prospect_id IS NOT NULL")
    .filter((r) => emailed.has(r.prospect_id) && localDay(r.created_at, tz) >= start).map((r) => r.prospect_id));
  const met = new Set(rows<{ id: string }>("SELECT id FROM prospects WHERE stage IN ('meeting_booked','proposal','won') OR status = 'meeting'")
    .map((r) => r.id));
  const funnel = [
    { key: "found", label: "Found", n: cohort.length },
    { key: "emailed", label: "Emailed", n: emailed.size },
    { key: "replied", label: "Replied", n: replied.size },
    { key: "meeting", label: "Meeting", n: [...replied].filter((r) => met.has(r)).length },
  ];
  const camps = rows<{ id: string; name: string; prospect_ids_json: string; created_at: string }>(
    "SELECT id, name, prospect_ids_json, created_at FROM campaigns ORDER BY created_at DESC");
  const byCampaign = camps.map((c) => {
    let people = 0;
    try { people = (JSON.parse(c.prospect_ids_json || "[]") as string[]).filter(Boolean).length; } catch { /* empty */ }
    const sentN = scalar(`SELECT COUNT(*) AS n FROM outbox o WHERE o.status = 'sent' AND o.campaign_id = ?`, [c.id]);
    const repliesN = scalar(`SELECT COUNT(*) AS n FROM conversations c WHERE c.campaign_id = ?`, [c.id]);
    return { id: c.id, name: c.name || "Untitled campaign", people, sent: sentN, replies: repliesN };
  });
  return {
    days: labels, range: days, has_previous: prev !== null, campaign,
    series, funnel, by_campaign: byCampaign,
    by_inbox: [],
    campaigns: camps.map((c) => ({ id: c.id, name: c.name || "Untitled campaign" })),
  };
}

const STAT_LISTS: Record<string, (tz: number, from: string) => Array<Record<string, unknown>>> = {
  found: (tz, from) => rows<Record<string, unknown>>(
    `SELECT id, first_name, last_name, title, company, email, email_status, created_at AS at FROM prospects ORDER BY created_at DESC LIMIT 200`)
    .filter((r) => localDay(String(r.at), tz) >= from),
  sent: (tz, from) => rows<Record<string, unknown>>(
    `SELECT o.id, o.prospect_id, o.to_email, o.subject, o.step, o.sent_at AS at, p.first_name, p.last_name, p.company
     FROM outbox o LEFT JOIN prospects p ON p.id = o.prospect_id
     WHERE o.status = 'sent' ORDER BY o.sent_at DESC LIMIT 200`)
    .filter((r) => localDay(String(r.at), tz) >= from),
  replies: (tz, from) => rows<Record<string, unknown>>(
    `SELECT c.id, c.prospect_id, c.stage, c.status, c.intent, c.created_at AS at, p.first_name, p.last_name, p.company, p.email
     FROM conversations c LEFT JOIN prospects p ON p.id = c.prospect_id ORDER BY c.created_at DESC LIMIT 200`)
    .filter((r) => localDay(String(r.at), tz) >= from),
  meetings: (tz, from) => rows<Record<string, unknown>>(
    `SELECT m.id, m.prospect_id, m.starts_at, m.created_at AS at, p.first_name, p.last_name, p.company, p.email
     FROM meetings m LEFT JOIN prospects p ON p.id = m.prospect_id WHERE m.status = 'booked' ORDER BY m.created_at DESC LIMIT 200`)
    .filter((r) => localDay(String(r.at), tz) >= from),
};

export function statPage(metric: string, days: number, tz: number): Response {
  if (!STAT_LISTS[metric]) return json({ error: "unknown stat" }, 404);
  const today = new Date(Date.now() + shiftMinutes(tz) * 60000).toISOString().slice(0, 10);
  const labels: string[] = [];
  for (let n = Math.max(1, Math.min(730, days)) - 1; n >= 0; n--) {
    labels.push(new Date(new Date(today + "T00:00:00Z").getTime() - n * 86400000).toISOString().slice(0, 10));
  }
  const s = metricSeries(metric, labels, tz);
  return json({ metric, days: labels, range: days, ...s, items: STAT_LISTS[metric](tz, labels[0]) });
}

export function calendar(start: string, days: number, tz: number): Record<string, unknown> {
  days = Math.max(1, Math.min(42, days));
  const cfg = loadConfig();
  let first: Date;
  try {
    first = start ? new Date(start + "T00:00:00Z") : new Date(Date.now() + shiftMinutes(tz) * 60000);
    if (Number.isNaN(first.getTime())) throw new Error("bad date");
  } catch {
    first = new Date(Date.now() + shiftMinutes(tz) * 60000);
  }
  const labels: string[] = [];
  for (let n = 0; n < days; n++) labels.push(new Date(first.getTime() + n * 86400000).toISOString().slice(0, 10));
  const out = new Map(labels.map((d) => [d, {
    date: d, waiting: 0, scheduled: 0, sent: 0, replies: 0, first_waiting: null, first_scheduled: null, hours: [] as Array<{ h: number; kind: string; n: number }>,
  }]));
  for (const o of rows<{ status: string; send_at: string; sent_at: string }>(
    `SELECT status, send_at, sent_at FROM outbox WHERE status IN ('pending_review','approved','sending','sent') AND (send_at IS NOT NULL OR sent_at IS NOT NULL)`)) {
    const when = o.sent_at || o.send_at;
    if (!when) continue;
    const day = localDay(when, tz);
    const slot = out.get(day);
    if (!slot) continue;
    const kind = o.status === "pending_review" ? "waiting" : o.status === "sent" ? "sent" : "scheduled";
    if (kind === "sent") slot.sent++;
    else if (kind === "waiting") { slot.waiting++; if (!slot.first_waiting || when < slot.first_waiting) slot.first_waiting = when; }
    else { slot.scheduled++; if (!slot.first_scheduled || when < slot.first_scheduled) slot.first_scheduled = when; }
    const h = parseInt(when.slice(11, 13), 10);
    const existing = slot.hours.find((x) => x.h === h && x.kind === kind);
    if (existing) existing.n++;
    else slot.hours.push({ h, kind, n: 1 });
  }
  for (const r of rows<{ created_at: string }>("SELECT created_at FROM conversations WHERE created_at IS NOT NULL")) {
    const day = out.get(localDay(r.created_at, tz));
    if (day) day.replies++;
  }
  const meetings = rows<Record<string, unknown>>(
    `SELECT p.id, p.first_name, p.last_name, p.email, p.title, p.company,
            COALESCE(m.created_at, p.updated_at) AS updated_at, m.starts_at, m.note
     FROM prospects p LEFT JOIN meetings m ON m.id = (SELECT id FROM meetings WHERE prospect_id = p.id AND status = 'booked' ORDER BY created_at DESC LIMIT 1)
     WHERE p.stage = 'meeting_booked' OR p.status = 'meeting'
     ORDER BY COALESCE(m.starts_at, m.created_at, p.updated_at) DESC LIMIT 50`);
  for (const m of meetings) {
    const when = String(m.starts_at ?? "");
    m.day = when && out.has(when.slice(0, 10)) ? when.slice(0, 10) : "";
  }
  return {
    days: labels.map((d) => out.get(d)!), meetings,
    booking_url: bookingPrefix(cfg),
    paused: getSetting("sending_paused") ?? "",
  };
}

export function activity(): Response {
  const list = rows<Record<string, unknown>>("SELECT * FROM actions ORDER BY created_at DESC LIMIT 100");
  for (const r of list) {
    try { r.details = JSON.parse(String(r.details_json ?? "{}")); } catch { r.details = {}; }
    delete r.details_json;
  }
  return json(list);
}

export function feedbackAdd(body: Record<string, unknown>): Response {
  const comment = String(body.comment ?? "").trim().slice(0, 4000);
  if (!comment) return json({ success: false, message: "Comment is required." });
  const fid = id("fb_");
  run("INSERT INTO feedback (id, entity_type, entity_id, comment, created_at) VALUES (?,?,?,?,?)",
    [fid, String(body.entity_type ?? "").slice(0, 50), String(body.entity_id ?? "").slice(0, 100), comment, nowStr()]);
  return json({ success: true, id: fid });
}

export function feedbackGet(entityType: string, entityId: string): Response {
  return json(rows("SELECT * FROM feedback WHERE entity_type = ? AND entity_id = ? ORDER BY created_at DESC", [entityType, entityId]));
}

// ── Companies ──

export function companiesList(): Response {
  const list = rows<Record<string, unknown>>(
    `SELECT c.*, (SELECT COUNT(*) FROM prospects p WHERE p.company_id = c.id) as contact_count
     FROM companies c ORDER BY c.created_at DESC LIMIT 2000`);
  for (const c of list) {
    const obs = rows<{ label: string; t: string }>(
      `SELECT COALESCE(NULLIF(sc.label,''), o.signal_code) AS label, o.value_text AS t
       FROM observations o LEFT JOIN signal_codes sc ON sc.code = o.signal_code
       WHERE o.company_id = ? AND o.signal_code IN ('NO_ONLINE_BOOKING','RUNNING_GOOGLE_ADS','INCUMBENT_AGENCY','HIRING_ROLE','TECH_STACK','NO_WEBSITE')`,
      [c.id]);
    const why: string[] = [];
    for (const o of obs) {
      if (o.label === "No website at all" && o.t) why.push("No website at all");
      else if (o.t && o.t !== "" && o.t !== "no") why.push(o.label + (o.t === "yes" ? "" : ": " + o.t));
    }
    c.fit = Math.min(100, why.length * 18 + (c.contact_count ? 0 : 10));
    c.fit_reasons = why.slice(0, 3);
    c.register_status = why.length ? "fits" : "weak fit";
    c.register_why = why.length ? "" : "No confirmed signal yet — run profile to read its site.";
  }
  list.sort((a, b) => Number(b.fit) - Number(a.fit));
  return json(list);
}

export function companyProfile(companyId: string): Response {
  const c = one<Record<string, unknown>>("SELECT * FROM companies WHERE id = ?", [companyId]);
  if (!c) return json({ error: "not found" }, 404);
  const observations = rows<Record<string, unknown>>(
    `SELECT o.signal_code, o.value_text, o.value_num, o.evidence_url, o.observed_at,
            COALESCE(sc.label, o.signal_code) AS label
     FROM observations o LEFT JOIN signal_codes sc ON sc.code = o.signal_code
     WHERE o.company_id = ? AND o.prospect_id = '' ORDER BY o.observed_at DESC LIMIT 200`, [companyId]);
  return json({ company: c, register: { fit: 0, fit_reasons: [], status: "", why_not_contacted: "" }, observations });
}

export function companyContacts(companyId: string): Response {
  return json(rows("SELECT * FROM prospects WHERE company_id = ? ORDER BY score DESC", [companyId]));
}

export function exportCompaniesCsv(): Response {
  const lines = ["name,domain,website,industry,location,contact_count"];
  for (const c of rows<Record<string, unknown>>(
    `SELECT c.name, c.domain, c.website, c.industry, c.location,
            (SELECT COUNT(*) FROM prospects p WHERE p.company_id = c.id) AS contact_count FROM companies c ORDER BY c.created_at`)) {
    lines.push([c.name, c.domain, c.website, c.industry, c.location, c.contact_count].map(csvCell).join(","));
  }
  return csvResponse("\uFEFF" + lines.join("\n"), "company-register.csv");
}

export function exportProspectsCsv(all: boolean, minScore: number, emailStatus: string): Response {
  const statuses = emailStatus.split(",").map((s) => s.trim()).filter(Boolean);
  const list = rows<Record<string, unknown>>("SELECT * FROM prospects ORDER BY created_at DESC");
  const filtered = list.filter((p) => {
    if (!all) {
      if (!["verified", "risky"].includes(String(p.email_status ?? ""))) return false;
      if (["opted_out", "lost"].includes(String(p.status ?? ""))) return false;
    }
    if (Number(p.score ?? 0) < minScore) return false;
    if (statuses.length && !statuses.includes(String(p.email_status ?? ""))) return false;
    return true;
  });
  const lines = ["first_name,last_name,email,title,company,industry,phone,status,email_status,score,notes,source"];
  for (const p of filtered) {
    lines.push([p.first_name, p.last_name, p.email, p.title, p.company, p.industry, p.phone, p.status,
      p.email_status, p.score, p.personalization_notes, p.source].map(csvCell).join(","));
  }
  return csvResponse(lines.join("\n"), "prospects.csv");
}

// ── Suppressions ──

export function suppressionsList(): Response {
  const counts = rows<{ reason: string; n: number }>("SELECT reason, COUNT(*) AS n FROM suppressions GROUP BY reason");
  return json({
    rows: rows("SELECT * FROM suppressions ORDER BY created_at DESC LIMIT 500"),
    counts: Object.fromEntries(counts.map((r) => [r.reason, r.n])),
    total: counts.reduce((a, r) => a + r.n, 0), shown: 500,
  });
}

export function suppressionAdd(body: Record<string, unknown>): Response {
  const value = String(body.value ?? "").trim().slice(0, 254).toLowerCase();
  if (!value) return refuse("Give an email address or a domain.", 400);
  const kind = value.includes("@") ? "address" : "domain";
  const exists = one("SELECT id FROM suppressions WHERE kind = ? AND value = ?", [kind, value]);
  if (!exists) run("INSERT INTO suppressions (id, kind, value, reason, source, created_at) VALUES (?,?,?,?,?,?)",
    [id("s_"), kind, value, "manual", "dashboard", nowStr()]);
  return json({ success: true, added: !exists, kind, value });
}

export function suppressionRemove(suppressionId: string): Response {
  const r = dbRun("DELETE FROM suppressions WHERE id = ?", [suppressionId]);
  if (!r) return refuse("That entry is already gone.", 404);
  return json({ success: true });
}

export function exportSuppressionsCsv(): Response {
  const lines = ["kind,value,reason,source,added_at"];
  for (const r of rows<Record<string, unknown>>("SELECT * FROM suppressions ORDER BY created_at")) {
    lines.push([r.kind, r.value, r.reason, r.source, r.created_at].map(csvCell).join(","));
  }
  return csvResponse(lines.join("\n"), "sellbird-never-email.csv");
}

// ── Email records (DNS) ──

export async function emailRecords(domainWanted: string): Promise<Record<string, unknown>> {
  const cfg = loadConfig();
  const { resolveMx, resolveTxt } = await import("node:dns/promises");
  const smtpUser = getSetting("SMTP_USERNAME") || "";
  const domains: string[] = [];
  const main = smtpUser.includes("@") ? smtpUser : cfg.persona.email;
  for (const a of [main]) {
    const d = String(a).split("@")[1]?.trim().toLowerCase().replace(/\.$/, "") ?? "";
    if (d && !domains.includes(d)) domains.push(d);
  }
  const wanted = domainWanted.trim().toLowerCase().replace(/\.$/, "");
  if (wanted && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(wanted)) domains.splice(0, domains.length, wanted);
  const out: Array<Record<string, unknown>> = [];
  for (const domain of domains.slice(0, 10)) {
    const checks: Array<Record<string, unknown>> = [];
    let mx: Array<{ exchange: string }> = [];
    try { mx = await resolveMx(domain); } catch { /* none */ }
    checks.push({ name: "MX", status: mx.length ? "ok" : "fail", detail: mx.length ? mx.map((m) => m.exchange).join(", ") : "no MX record: mail to this domain cannot arrive", unknown: false });
    let spf = false;
    try {
      const txts = await resolveTxt(domain);
      spf = txts.some((t) => (Array.isArray(t) ? t.join("") : t).toLowerCase().startsWith("v=spf1"));
    } catch { /* none */ }
    checks.push({ name: "SPF", status: spf ? "ok" : "warn", detail: spf ? "an SPF record is published" : "no SPF record found", unknown: false });
    checks.push({ name: "DKIM", status: "unknown", detail: "DKIM selectors are private to your mail provider; check it there.", unknown: true });
    let dmarc = false;
    try {
      const txts = await resolveTxt(`_dmarc.${domain}`);
      dmarc = txts.some((t) => (Array.isArray(t) ? t.join("") : t).toLowerCase().startsWith("v=dmarc1"));
    } catch { /* none */ }
    checks.push({ name: "DMARC", status: dmarc ? "ok" : "warn", detail: dmarc ? "a DMARC record is published" : "no DMARC record found", unknown: false });
    const worst = checks.some((c) => c.status === "fail") ? "fail" : checks.some((c) => c.status === "warn") ? "warn" : "ok";
    out.push({ domain, state: worst, checks });
  }
  return { domains: out, config_file: "the plugin's own store" };
}

// ── The agent page ──

export function agentPage(): Record<string, unknown> {
  const requests = rows<Record<string, unknown>>("SELECT * FROM agent_requests ORDER BY created_at DESC LIMIT 100");
  return {
    access: getSetting("agent_access") === "off" ? "off" : "on",
    panes: [],
    has_token: requests.length > 0,
    last_seen: requests[0]?.created_at ?? "",
    reads: requests.filter((r) => String(r.method) === "GET").length,
    may_do: ["write campaigns", "draft replies", "run discovery and profiling", "record opt-outs", "add leads and mentions", "export"],
    requests: requests.map((r) => ({ ...r, what: describePath(String(r.path ?? "")) })),
  };
}

function describePath(path: string): string {
  if (path.startsWith("/api/outbox")) return "read the outbox or approve drafts";
  if (path.startsWith("/api/prospects")) return "read people or move stages";
  if (path.startsWith("/api/companies")) return "read companies";
  if (path.startsWith("/api/leads")) return "add or read leads";
  if (path.startsWith("/api/mentions")) return "draft mention replies";
  if (path.startsWith("/api/social")) return "draft social posts";
  return "read Sellbird";
}

export function agentReport(limit: number): Record<string, unknown> {
  limit = Math.max(1, Math.min(Number(limit) || 12, 100));
  const since = daysAgoStr(1);
  const day = {
    found: scalar("SELECT COUNT(*) AS n FROM prospects WHERE created_at >= ?", [since]),
    written: scalar("SELECT COUNT(*) AS n FROM outbox WHERE created_at >= ?", [since]),
    sent: scalar("SELECT COUNT(*) AS n FROM outbox WHERE status = 'sent' AND sent_at >= ?", [since]),
    pending: scalar("SELECT COUNT(*) AS n FROM outbox WHERE status = 'pending_review'"),
  };
  const actions = rows<{ action_type: string; agent: string; details_json: string; created_at: string }>(
    "SELECT action_type, agent, details_json, created_at FROM actions WHERE agent NOT IN ('main') ORDER BY created_at DESC LIMIT ?", [limit * 3]);
  const log = actions.map((a) => {
    let details: Record<string, unknown> = {};
    try { details = JSON.parse(a.details_json || "{}"); } catch { /* empty */ }
    const who = ["user", "dashboard"].includes(a.agent) ? "you" : "agent";
    return { at: a.created_at, who, by: a.agent, action_type: a.action_type, details,
      via: ["scout", "writer", "sender", "handler", "analyst", "discover", "profile", "contacts"].includes(a.agent) ? "sellbird" : a.agent === "agent" ? "key" : "" };
  });
  const merged: Array<Record<string, unknown>> = [];
  for (const item of log) {
    const prev = merged[merged.length - 1];
    if (prev && prev.who === item.who && prev.action_type === item.action_type
        && JSON.stringify(prev.details) === JSON.stringify(item.details)) {
      prev.times = (Number(prev.times ?? 1) || 1) + 1;
      continue;
    }
    merged.push(item);
  }
  return {
    name: "Your agent (open-bot)",
    chip: getSetting("agent_access") === "off" ? "off" : "connected",
    engine_running: false,
    last_seen: actions[0]?.created_at ?? "",
    day, log: merged.slice(0, limit),
  };
}

export function agentAccess(body: Record<string, unknown>, ownerOnly: boolean): Response {
  const access = String(body.access ?? "").trim().toLowerCase();
  if (access !== "on" && access !== "off") return refuse('access must be "on" or "off".', 400);
  if (access === "on" && !ownerOnly) return refuse("Only you can do this, from your own dashboard.", 403);
  setSetting("agent_access", access === "off" ? "off" : "");
  logAction("agent_access_" + access, "dashboard", {});
  return json({ success: true, access, panes_signed_out: 0 });
}

export function agentsConnectList(): Record<string, unknown> {
  return {
    agents: [{
      agent: "openbot",
      name: "Open-bot (this desktop)",
      state: "connected",
      label: "Connected",
      detail: "The sellbird skill is installed in this desktop's threads.",
      action: "",
    }],
    folder: "open-bot plugin",
  };
}

export function agentsConnectApply(body: Record<string, unknown>): Response {
  return refuse("Connect is built in: the skill ships with the plugin and is already available to every thread on this desktop.", 400);
}

// ── Pane and navigate (the card's way in) ──

const nav = { seq: 0, page: "" };
const navWaiters = new Set<() => void>();
const NAV_LISTEN_MS = 25_000; // one long-poll, like the original dashboard

export function navigateNext(after: number): Response | Promise<Response> {
  // First poll learns where things stand; a newer seq answers at once.
  if (after < 0 || after > nav.seq) return json({ seq: nav.seq });
  if (nav.seq > after) return json({ seq: nav.seq, page: nav.page });
  // Nothing new: hold the request up to 25 s. Answering instantly would turn
  // this into a hot loop — the client re-polls as soon as we answer.
  return new Promise<Response>((resolve) => {
    const wake = () => {
      clearTimeout(timer);
      navWaiters.delete(wake);
      resolve(nav.seq > after ? json({ seq: nav.seq, page: nav.page }) : json({ seq: nav.seq }));
    };
    const timer = setTimeout(() => {
      navWaiters.delete(wake);
      resolve(json({ seq: nav.seq }));
    }, NAV_LISTEN_MS);
    navWaiters.add(wake);
  });
}
function navPush(page: string): void {
  nav.seq++;
  nav.page = page;
  for (const w of [...navWaiters]) w();
}

export function paneCode(): Response {
  return refuse("Browser panes are open-bot chat actions here — add the Sellbird button to a chat instead.", 400);
}
export function paneSessions(): Response { return json({ sessions: [] }); }
export function paneSignOut(): Response { return json({ success: true, signed_out: 0 }); }

export function navigate(body: Record<string, unknown>): Response {
  const page = String(body.page ?? "");
  const allowed = ["today", "outbox", "campaigns", "discover", "signals", "leads", "texts", "mentions",
    "prospects", "companies", "calendar", "numbers", "settings", "company", "inboxes", "controls", "usage",
    "social", "events", "agent", "activity", "help", "conversations", "stat"];
  if (!allowed.includes(page)) return json({ ok: false, message: "That isn't a page." }, 400);
  navPush(page);
  return json({ ok: true, delivered: true, open_tabs: 1, page });
}


export function navigateAck(): Response { return json({ ok: true }); }
export function navigatePass(): Response {
  return json({ ok: true, pass: "", expires_in: 0, path: "", message: "open-bot chat actions do not need a pass" });
}
