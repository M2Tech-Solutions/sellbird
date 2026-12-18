// ── The gate's pure logic, hermetically ──
// The store lives in a temp DATA_DIR set before the first import: the gate
// reads suppressions from it, so the tests seed what they need.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { testStore } from "./test-store.ts";

const tmp = testStore();

let preSendCheck: (to: string, subject: string, body: string, status?: string) => { ok: boolean; reasons: string[]; held: boolean };
let autopilotHold: (subject: string, body: string) => string[];
let csvCell: (v: unknown) => string;
let run: (sql: string, params?: unknown[]) => void;
let initDb: () => void;

beforeAll(async () => {
  ({ preSendCheck, autopilotHold } = await import("./server/gate.ts"));
  ({ csvCell } = await import("./server/api.ts"));
  const db = await import("./server/db.ts");
  run = db.run;
  initDb = db.initDb;
  initDb(); // the temp store needs its schema before the suppressions seed
});



describe("preSendCheck", () => {
  const fine = { to: "jane@example.org", subject: "Booking on your site", body: "Hi Jane,\n\nOne question: do you take bookings online?\n\nSam", status: "verified" };

  test("a clean email passes", () => {
    const r = preSendCheck(fine.to, fine.subject, fine.body, fine.status);
    expect(r.ok).toBe(true);
  });

  test("an unfilled merge tag is held", () => {
    const r = preSendCheck(fine.to, "Hi {{name}}", fine.body, fine.status);
    expect(r.ok).toBe(false);
    expect(r.reasons.some((x) => x.includes("merge tag"))).toBe(true);
  });

  test("banned phrases are held", () => {
    const r = preSendCheck(fine.to, fine.subject, "I hope this email finds you well.\n" + fine.body, fine.status);
    expect(r.ok).toBe(false);
  });

  test("over 220 words is held", () => {
    const r = preSendCheck(fine.to, fine.subject, "word ".repeat(230), fine.status);
    expect(r.ok).toBe(false);
  });

  test("two links are held", () => {
    const r = preSendCheck(fine.to, fine.subject, fine.body + "\nhttps://a.example https://b.example", fine.status);
    expect(r.ok).toBe(false);
  });

  test("a guess address is held", () => {
    const r = preSendCheck(fine.to, fine.subject, fine.body, "guess");
    expect(r.ok).toBe(false);
    expect(r.reasons.some((x) => x.includes("guess"))).toBe(true);
  });

  test("a reserved demo domain never sends", () => {
    const r = preSendCheck("elena@harbordental.example", fine.subject, fine.body, "verified");
    expect(r.ok).toBe(false);
    expect(r.reasons.some((x) => x.includes("reserved domain"))).toBe(true);
  });

  test("a suppressed address is refused, its domain too", () => {
    run("INSERT OR IGNORE INTO suppressions (id, kind, value, reason, source, created_at) VALUES ('t1','address','block@example.org','manual','test','2026-01-01 00:00:00')");
    run("INSERT OR IGNORE INTO suppressions (id, kind, value, reason, source, created_at) VALUES ('t2','domain','blocked.example','manual','test','2026-01-01 00:00:00')");
    const r1 = preSendCheck("block@example.org", fine.subject, fine.body, "verified");
    expect(r1.ok).toBe(false);
    const r2 = preSendCheck("jane@mail.blocked.example", fine.subject, fine.body, "verified");
    expect(r2.ok).toBe(false);
  });
});

describe("autopilotHold", () => {
  test("a foreign link is held", () => {
    expect(autopilotHold("s", "see https://stranger.example/x").length).toBeGreaterThan(0);
  });
  test("your own link passes", () => {
    // The sending domain comes from the seeded demo config (bookwell.example).
    expect(autopilotHold("s", "see https://bookwell.example/x").length).toBe(0);
  });
});

describe("mailFromAddress", () => {
  let mailFromAddress: () => string;
  beforeAll(async () => {
    ({ mailFromAddress } = await import("./server/mail.ts"));
  });
  test("the demo sender identity wins over the api_token username", () => {
    // The shared store is the seeded demo: persona.email = sam@bookwell.example,
    // no SMTP_USERNAME set. Cloudflare's username ("api_token") is never a sender.
    expect(mailFromAddress()).toBe("sam@bookwell.example");
  });
});

describe("sendAllowedNow", () => {
  let sendAllowedNow: (cfg: Record<string, any>, at?: Date) => { ok: boolean; reason: string };
  beforeAll(async () => {
    ({ sendAllowedNow } = await import("./server/cli.ts"));
  });
  const at = (hhmm: number) => { const d = new Date(); d.setHours(Math.floor(hhmm / 60), hhmm % 60, 0, 0); return d; };

  test("no quiet hours, no window → sends", () => {
    expect(sendAllowedNow({}, at(600)).ok).toBe(true);
  });
  test("quiet hours 22:00-07:00 hold the night and release the day", () => {
    const cfg = { usage: { quiet_hours: { start: "22:00", end: "07:00" } } };
    expect(sendAllowedNow(cfg, at(23 * 60)).ok).toBe(false);
    expect(sendAllowedNow(cfg, at(6 * 60)).ok).toBe(false);
    expect(sendAllowedNow(cfg, at(9 * 60)).ok).toBe(true);
  });
  test("same-day quiet window 12:00-14:00", () => {
    const cfg = { usage: { quiet_hours: { start: "12:00", end: "14:00" } } };
    expect(sendAllowedNow(cfg, at(13 * 60)).ok).toBe(false);
    expect(sendAllowedNow(cfg, at(15 * 60)).ok).toBe(true);
  });
  test("a weekday-only sending window blocks weekends", () => {
    const cfg = { channels: { email: { send_window: { start: "08:00", end: "17:00", weekdays_only: true } } } };
    const saturday = new Date(2026, 11, 19, 10, 0); // a Saturday
    const monday = new Date(2026, 11, 21, 10, 0);
    expect(sendAllowedNow(cfg, saturday).ok).toBe(false);
    expect(sendAllowedNow(cfg, monday).ok).toBe(true);
  });
  test("outside the sending window on a weekday", () => {
    const cfg = { channels: { email: { send_window: { start: "08:00", end: "17:00", weekdays_only: false } } } };
    expect(sendAllowedNow(cfg, at(18 * 60)).ok).toBe(false);
    expect(sendAllowedNow(cfg, at(10 * 60)).ok).toBe(true);
  });
});

describe("buildRelayRequest", () => {
  let buildRelayRequest: (token: string, from: string, to: string, subject: string, body: string) => { url: string; init: RequestInit };
  beforeAll(async () => {
    ({ buildRelayRequest } = await import("./server/mail.ts"));
    // The builder reads the relay URL from the shared test store.
    run("INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('CF_RELAY_URL', 'https://relay.example.workers.dev', '2026-01-01 00:00:00')");
  });
  test("carries the token header and the mail fields", async () => {
    const { url, init } = buildRelayRequest("tok-123456", "sam@bookwell.example", "jane@example.org", "Hi", "Body");
    expect(url).toBe("https://relay.example.workers.dev");
    const headers = (init.headers ?? {}) as Record<string, string>;
    expect(headers.authorization).toBe("Bearer tok-123456");
    const payload = JSON.parse(String(init.body));
    expect(payload.to).toBe("jane@example.org");
    expect(payload.text).toBe("Body");
  });
});

describe("csvCell", () => {
  test("quotes commas and quotes", () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
  });
  test("guards formula prefixes", () => {
    expect(csvCell("=SUM(A1)")).toBe('"=SUM(A1)"');
    expect(csvCell("@cmd")).toBe('"@cmd"');
  });
  test("plain text stays plain", () => {
    expect(csvCell("Harbor Dental")).toBe("Harbor Dental");
  });
});
