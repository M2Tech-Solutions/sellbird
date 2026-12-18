// ── Events other tools can listen to ──
// Every reply, new lead, booking and stage change is written to the events
// table and delivered to the configured webhook endpoints, signed with HMAC
// so the receiver can verify it came from here.

import { run, rows, id, nowStr, getSetting } from "./db.ts";
import { loadConfig } from "./config.ts";
import { createHmac } from "node:crypto";

export const EVENT_TYPES = [
  "reply.received", "lead.received", "meeting.booked", "stage.changed", "test.ping",
] as const;
export const SIGNATURE_HEADER = "x-sellbird-signature";
export const API_VERSION = "2026-12-01";

export function describeEndpoints(cfg = loadConfig()): Array<Record<string, unknown>> {
  return cfg.webhooks.map((w, i) => {
    let host = "", problem = "";
    try {
      const u = new URL(w.url);
      if (!["http:", "https:"].includes(u.protocol)) throw new Error("bad protocol");
      host = u.host;
    } catch {
      problem = "that isn't a URL the internet can reach";
    }
    return { key: "ep" + i, host, events: w.events ?? ["all"], secret_env: w.secret_env ?? "", problem };
  });
}

export function recordEvent(type: string, payload: Record<string, unknown>): void {
  if (!(EVENT_TYPES as readonly string[]).includes(type) && type !== "test.ping") return;
  const eventId = id("e_");
  run("INSERT INTO events (id, type, payload_json, created_at) VALUES (?,?,?,?)",
    [eventId, type, JSON.stringify(payload), nowStr()]);
  void deliverWebhooks(eventId, type, payload);
}

export function deliverEvent(type: string, payload: Record<string, unknown>): void {
  recordEvent(type, payload);
}

async function deliverWebhooks(eventId: string, type: string, payload: Record<string, unknown>): Promise<void> {
  const cfg = loadConfig();
  const body = JSON.stringify({
    id: "evt_" + id(""), type, created_at: new Date().toISOString().slice(0, 19),
    api_version: API_VERSION, data: payload,
  });
  for (const w of cfg.webhooks) {
    if (w.events?.length && !w.events.includes(type)) continue;
    const secret = getSetting("WEBHOOK_SECRET") || "";
    const sig = secret ? createHmac("sha256", secret).update(body).digest("hex") : "";
    let status = "failed", httpStatus = 0, error = "";
    try {
      const res = await fetch(w.url, {
        method: "POST", headers: {
          "content-type": "application/json", ...(sig ? { [SIGNATURE_HEADER]: `sha256=${sig}` } : {}),
        }, body, redirect: "error",
      });
      status = res.ok ? "delivered" : "retrying";
      httpStatus = res.status;
    } catch (e) {
      error = String(e);
    }
    run("INSERT OR REPLACE INTO event_deliveries (event_id, endpoint, status, attempts, response_status, error, updated_at) VALUES (?,?,?,?,?,?,?)",
      [eventId, w.url, status, 1, httpStatus, error, nowStr()]);
  }
}

export function eventsView(): Record<string, unknown> {
  const cfg = loadConfig();
  return {
    types: [...EVENT_TYPES],
    endpoints: describeEndpoints(cfg),
    signature_header: SIGNATURE_HEADER,
    config_file: "the plugin's own store",
    events: rows("SELECT * FROM events ORDER BY created_at DESC LIMIT 50").map((e) => ({
      id: e.id, type: e.type, created_at: e.created_at,
      data: safeParse(String(e.payload_json ?? "{}")),
      deliveries: rows("SELECT endpoint, status, attempts, response_status, error FROM event_deliveries WHERE event_id = ?", [e.id]),
    })),
  };
}

function safeParse(raw: string): Record<string, unknown> {
  try { return JSON.parse(raw); } catch { return {}; }
}

export async function sendTestEvent(): Promise<Response> {
  const endpoints = describeEndpoints();
  if (!endpoints.length) {
    return new Response(JSON.stringify({
      success: false,
      message: "No webhook endpoint is set. Add one under webhooks in Your company first.",
    }), { status: 409, headers: { "content-type": "application/json" } });
  }
  const results: Array<Record<string, unknown>> = [];
  for (const ep of endpoints) {
    if (ep.problem) { results.push({ host: ep.host, ok: false, detail: ep.problem }); continue; }
    try {
      const w = loadConfig().webhooks.find((x) => new URL(x.url).host === ep.host);
      const body = JSON.stringify({ id: "evt_test_" + id(""), type: "test.ping",
        created_at: new Date().toISOString().slice(0, 19), api_version: API_VERSION,
        data: { message: "A test event from your Sellbird dashboard." } });
      const secret = w?.secret_env ? getSetting("WEBHOOK_SECRET") : "";
      const sig = secret ? createHmac("sha256", secret).update(body).digest("hex") : "";
      const res = await fetch(String(w?.url), {
        method: "POST", headers: { "content-type": "application/json", ...(sig ? { [SIGNATURE_HEADER]: `sha256=${sig}` } : {}) },
        body, redirect: "error",
      });
      results.push({ host: ep.host, ok: res.ok, detail: `answered ${res.status}` });
    } catch (e) {
      results.push({ host: ep.host, ok: false, detail: "no answer (" + String(e) + ")" });
    }
  }
  return new Response(JSON.stringify({ success: true, results }), { headers: { "content-type": "application/json" } });
}

export function eventCount(): number {
  return scalar("SELECT COUNT(*) AS n FROM events");
}
