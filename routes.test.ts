// ── Route smoke over the real handlers ──
// A throwaway store, a fresh token, no listening server: handle() is called
// directly. The demo seed ships with every fresh store, so the endpoints
// answer with the same data the dashboard's first open shows.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cleanupTestStore, testStore } from "./test-store.ts";

// The store is created once for the whole process (see test-store.ts); this
// file, as the last store user, owns the cleanup.
const tmp = testStore();
process.env.OPEN_BOT_PAGE_TOKEN = "test-token-abcdefabcdefabcdefabcdefabcdef";
process.env.OPEN_BOT_PAGE_OWNER_TOKEN = "owner-token-abcdefabcdefabcdefabcdefabcdef";
const AUTH = {
  "x-open-bot-page-token": "test-token-abcdefabcdefabcdefabcdefabcdef",
  "x-open-bot-owner-token": "owner-token-abcdefabcdefabcdefabcdefabcdef",
};
const PAGE_ONLY = { "x-open-bot-page-token": "test-token-abcdefabcdefabcdefabcdefabcdef" };

let handle: (req: Request) => Promise<Response>;

beforeAll(async () => {
  ({ handle } = await import("./server/server.ts"));
});

afterAll(() => {
  cleanupTestStore();
});

const get = (path: string) => handle(new Request("http://x" + path, { headers: AUTH }));
const post = (path: string, body?: unknown) =>
  handle(new Request("http://x" + path, {
    method: "POST", headers: { ...AUTH, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));

describe("auth", () => {
  test("no token is refused", async () => {
    const r = await handle(new Request("http://x/api/stats"));
    expect(r.status).toBe(401);
  });
  test("dev-preview tokens are refused", async () => {
    const r = await handle(new Request("http://x/api/stats", { headers: { "x-open-bot-page-token": "dev-preview" } }));
    expect(r.status).toBe(401);
  });
  test("healthz needs no token", async () => {
    const r = await get("/healthz");
    expect(r.status).toBe(200);
  });
  test("OPTIONS preflight is answered before the token gate", async () => {
    const r = await handle(new Request("http://x/api/today", { method: "OPTIONS" }));
    expect(r.status).toBe(204);
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(r.headers.get("access-control-allow-headers")).toContain("content-type");
  });
});

describe("the demo answers on a fresh store", () => {
  test("stats carries the seeded pipeline", async () => {
    const data = (await (await get("/api/stats")).json()) as { prospects: { total: number }; pipeline: Record<string, number> };
    expect(data.prospects.total).toBeGreaterThan(5);
    expect(data.pipeline.to_write).toBeGreaterThan(0);
  });
  test("today has the outbox item", async () => {
    const data = (await (await get("/api/today")).json()) as { items: Array<{ key: string }>; stats: Record<string, number> };
    expect(data.items.some((i) => i.key === "outbox")).toBe(true);
  });
  test("signals group into the four categories", async () => {
    const data = (await (await get("/api/signals")).json()) as { groups: Array<{ key: string }>; total: number };
    expect(data.total).toBe(29);
    expect(data.groups.map((g) => g.key)).toEqual(["discovery", "profile", "people", "verification"]);
  });
  test("signals/status rejects an unknown code", async () => {
    const r = (await (await post("/api/signals/status", { status: "confirmed", codes: ["NOPE"] })).json()) as { unknown: string[] };
    expect(r.unknown).toEqual(["NOPE"]);
  });
});

describe("the gate at the approval desk", () => {
  test("approving a demo draft refuses the reserved domain", async () => {
    const outbox = (await (await get("/api/outbox")).json()) as { pending: Array<{ id: string; to_email: string }> };
    // Julia's address is marked risky, so the approval reaches the reserved-domain rule.
    const pending = outbox.pending.find((p) => p.to_email.includes("larkspur.example"));
    expect(pending).toBeTruthy();
    const r = (await (await post(`/api/outbox/${pending!.id}/approve`)).json()) as { success: boolean; message?: string };
    expect(r.success).toBe(false);
    expect(String(r.message)).toContain("reserved domain");
  });
  test("the pause kill switch blocks approval", async () => {
    const { setSetting } = await import("./server/db.ts");
    setSetting("sending_paused", "paused from dashboard");
    const outbox = (await (await get("/api/outbox")).json()) as { pending: Array<{ id: string }> };
    const first = outbox.pending[0];
    const r = (await (await post(`/api/outbox/${first!.id}/approve`)).json()) as { success: boolean; message?: string };
    expect(r.success).toBe(false);
    expect(String(r.message)).toContain("paused");
    setSetting("sending_paused", "");
  });
  test("approval is owner-gated (page token alone is refused)", async () => {
    const outbox = (await (await get("/api/outbox")).json()) as { pending: Array<{ id: string }> };
    const first = outbox.pending[0];
    const r = await handle(new Request(`http://x/api/outbox/${first!.id}/approve`, {
      method: "POST", headers: { ...PAGE_ONLY, "content-type": "application/json" },
    }));
    expect(r.status).toBe(403);
    const r2 = await handle(new Request("http://x/api/outbox/approve-all", {
      method: "POST", headers: { ...PAGE_ONLY },
    }));
    expect(r2.status).toBe(403);
  });
  test("draft edit is owner-gated", async () => {
    const outbox = (await (await get("/api/outbox")).json()) as { pending: Array<{ id: string }> };
    const first = outbox.pending[0];
    const r = await handle(new Request(`http://x/api/outbox/${first!.id}/edit`, {
      method: "POST", headers: { ...PAGE_ONLY, "content-type": "application/json" },
      body: JSON.stringify({ subject: "S", body: "B" }),
    }));
    expect(r.status).toBe(403);
  });
  test("a guess draft is held for a verifier key", async () => {
    const outbox = (await (await get("/api/outbox")).json()) as { pending: Array<{ id: string; to_email: string }> };
    const pending = outbox.pending.find((p) => p.to_email.includes("summitexteriors.example"));
    expect(pending).toBeTruthy();
    const r = (await (await post(`/api/outbox/${pending!.id}/approve`)).json()) as { success: boolean; message?: string };
    expect(r.success).toBe(false);
    expect(String(r.message)).toContain("guess");
  });
});

describe("honest engine and inboxes routes", () => {
  test("sellbird status answers (never Offline)", async () => {
    const data = (await (await get("/api/sellbird/status")).json()) as { running: boolean };
    expect(typeof data.running).toBe("boolean");
  });
  test("sellbird start explains the open-bot engine", async () => {
    const r = (await (await post("/api/sellbird/start")).json()) as { success: boolean; message: string };
    expect(r.success).toBe(false);
    expect(r.message).toContain("open-bot");
  });
  test("inboxes list is native with the smtp shape", async () => {
    const data = (await (await get("/api/inboxes")).json()) as { native: boolean; inboxes: unknown[]; max_daily_sends: number };
    expect(data.native).toBe(true);
    expect(Array.isArray(data.inboxes)).toBe(true);
    expect(data.max_daily_sends).toBeGreaterThan(0);
  });
  test("an oauth connect is refused honestly", async () => {
    const r = (await (await post("/api/inboxes/connect/gmail", {})).json()) as { success: boolean; message: string };
    expect(r.success).toBe(false);
    expect(r.message).toContain("SMTP");
  });
  test("engine runs stay bookkeeped: profile run on an empty set completes", async () => {
    const r = (await (await post("/api/profile/run")).json()) as { success: boolean; pending: number };
    expect(r.success).toBe(true);
    expect(r.pending).toBe(0);
  });
});

describe("settings save is honest about what it does not carry", () => {
  test("owner operations refuse a page-token-only request", async () => {
    const r = await handle(new Request("http://x/api/settings/env", {
      method: "POST", headers: { ...PAGE_ONLY, "content-type": "application/json" },
      body: JSON.stringify({ SMTP_HOST: "smtp.example.org" }),
    }));
    expect(r.status).toBe(403);
  });
  test("OAuth and Instantly keys are refused, not swallowed", async () => {
    const r = (await (await post("/api/settings/env", { GMAIL_CLIENT_ID: "x.apps.googleusercontent.com", SMTP_HOST: "smtp.example.org" })).json()) as { success: boolean; message: string };
    expect(r.success).toBe(false);
    expect(r.message).toContain("GMAIL_CLIENT_ID");
  });
  test("the Cloudflare relay url saves and the token stays out of the store", async () => {
    // An empty secret is skipped without touching the real vault; the
    // routing claim under test is that secret keys never land in settings.
    const r = (await (await post("/api/settings/env", { CF_RELAY_URL: "https://relay.example.workers.dev", CF_RELAY_TOKEN: "" })).json()) as { success: boolean };
    expect(r.success).toBe(true);
    const s = (await (await get("/api/settings")).json()) as { cf_relay_url: string; cf_relay_token_set: boolean };
    expect(s.cf_relay_url).toContain("workers.dev");
    expect(s.cf_relay_token_set).toBe(false);
    const inStore = (await (await get("/api/activity")).json()) as unknown[];
    void inStore;
    const dbmod = await import("./server/db.ts");
    expect(dbmod.getSetting("cf_relay_token")).toBe("");
    expect(dbmod.getSetting("CF_RELAY_TOKEN")).toBe("");
  });
  test("smtp fields still save", async () => {
    const r = (await (await post("/api/settings/env", { SMTP_HOST: "smtp.example.org", SMTP_PORT: "587", SMTP_USERNAME: "me@example.org" })).json()) as { success: boolean };
    expect(r.success).toBe(true);
  });
});

describe("counts without parameters answer", () => {
  test("the action badge counts the demo's pending drafts", async () => {
    const r = await handle(new Request("http://x/api/action-badge?action=today-card", { headers: AUTH }));
    const data = (await r.json()) as { count: number };
    expect(data.count).toBeGreaterThan(0);
  });
});

describe("the navigate long-poll", () => {
  test("answers at once for a first poll", async () => {
    const r = (await (await get("/api/navigate/next?after=-1")).json()) as { seq: number };
    expect(typeof r.seq).toBe("number");
  });
  test("holds with nothing new, wakes on a push (bounded, not a hot loop)", async () => {
    const started = Date.now();
    const pending = get("/api/navigate/next?after=0");
    const held = await Promise.race([
      pending.then(() => "answered-early"),
      new Promise((r) => setTimeout(() => r("still-held"), 1500)),
    ]);
    expect(held).toBe("still-held"); // not the hot loop: the request stays open
    await post("/api/navigate", { page: "outbox" });
    const answered = (await (await pending).json()) as { seq: number; page: string };
    expect(answered.page).toBe("outbox");
    expect(Date.now() - started).toBeLessThan(15000);
  });
});

describe("CORS for the opaque plugin frame", () => {
  test("api responses carry permissive CORS headers", async () => {
    const r = await get("/api/stats");
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
  });
  test("OPTIONS preflight answers before the token gate", async () => {
    const r = await handle(new Request("http://x/api/today", { method: "OPTIONS" }));
    expect(r.status).toBe(204);
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(r.headers.get("access-control-allow-headers")).toContain("content-type");
  });
});

describe("escalation hand-off", () => {
  test("a conversation can be handed to the person", async () => {
    const convos = (await (await get("/api/conversations")).json()) as Array<{ id: string; status: string }>;
    const open = convos.find((c) => c.status === "open");
    expect(open).toBeTruthy();
    const r = (await (await post(`/api/conversations/${open!.id}/status`, { status: "needs_human" })).json()) as { success: boolean };
    expect(r.success).toBe(true);
    const bad = await post(`/api/conversations/${open!.id}/status`, { status: "won" });
    expect(bad.status).toBe(400);
  });
});

describe("the production switch (demo clear)", () => {
  test("is owner-gated", async () => {
    const r = await handle(new Request("http://x/api/demo/clear", {
      method: "POST", headers: { ...PAGE_ONLY, "content-type": "application/json" }, body: "{}",
    }));
    expect(r.status).toBe(403);
  });
  test("wipes the pure-demo store and stops the demo flag", async () => {
    const r = (await (await post("/api/demo/clear", {})).json()) as { success: boolean };
    expect(r.success).toBe(true);
    const stats = (await (await get("/api/stats")).json()) as { prospects: { total: number } };
    expect(stats.prospects.total).toBe(0);
    const today = (await (await get("/api/today")).json()) as { items: Array<{ key: string }> };
    expect(today.items.some((i) => i.key === "demo")).toBe(false);
  });
});

describe("unknown routes", () => {
  test("404 with the endpoint name", async () => {
    const r = (await (await get("/api/nope")).json()) as { error: string };
    expect(r.error).toContain("/api/nope");
  });
});
