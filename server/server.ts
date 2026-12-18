// ── Sellbird page server ──
// The same routes the original dashboard served, now over one SQLite store
// under the plugin's pages-data folder. The dashboard proxy strips its
// /api/pages/<id> prefix, so this server sees bare paths, and injects the
// page token on every request: no second sign-in is needed.

import { initDb, scalar } from "./db.ts";
import * as A from "./api.ts";
import * as B from "./api2.ts";
import * as C from "./api3.ts";

const port = Number(process.env.OPEN_BOT_PAGE_PORT ?? 4740);

const expectedToken = process.env.OPEN_BOT_PAGE_TOKEN ?? "";
const authorized = (req: Request) =>
  expectedToken !== "" && expectedToken !== "dev-preview" &&
  req.headers.get("x-open-bot-page-token") === expectedToken;

const expectedOwner = process.env.OPEN_BOT_PAGE_OWNER_TOKEN ?? "";
const ownerAuthorized = (req: Request) =>
  expectedOwner !== "" && expectedOwner !== "dev-preview" &&
  req.headers.get("x-open-bot-owner-token") === expectedOwner;

/** Owner-only operations (credentials, autopilot, webhook config, un-suppress,
 * inbox connects). The page token alone never proves ownership — the public
 * /hooks surface gets it injected too — so these routes require the owner
 * token, and refuse when none is configured. */
function ownerOrLocal(req: Request): boolean {
  return ownerAuthorized(req);
}

// Warm the store (schema + demo seed) before the first request answers.
initDb();

async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const data = await req.json();
    return data && typeof data === "object" ? data as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

const started = Date.now();
let ready = true;

async function route(req: Request, pathname: string): Promise<Response> {
  const url = new URL(req.url);
  const q = url.searchParams;
  const method = req.method;
  const post = () => body(req);
  const seg = pathname.split("/").filter(Boolean); // e.g. ["api","prospects","p_1","stage"]

  // ── Setup, suite, recommended, controls ──
  if (pathname === "/api/demo/clear" && method === "POST") {
    return ownerOrLocal(req) ? A.clearDemoData() : A.refuse("Only the dashboard owner can clear the demo.", 403);
  }
  if (pathname === "/api/setup-status") {
      A.setFrameLanguage(req.headers.get("x-open-bot-language") ?? url.searchParams.get("lang") ?? "");
      return A.json(await A.setupStatus(req));
    }
  if (pathname === "/api/suite") return A.json(A.suite());
  if (pathname === "/api/recommended") return A.recommended();
  if (pathname === "/api/finding-choice" && method === "POST") return A.findingChoice();
  if (pathname === "/api/rename-notice") return A.renameNotice();
  if (pathname === "/api/rename-notice/dismiss" && method === "POST") return A.dismissRenameNotice();
  if (pathname === "/api/instance") return A.instance();

  // ── Settings, company, offer ──
  if (pathname === "/api/settings") return A.json(A.settings());
  if (pathname === "/api/settings/env" && method === "POST") return ownerOrLocal(req) ? A.saveEnvSettings(await post()) : A.refuse("Only the dashboard owner can change credentials.", 403);
  if (pathname === "/api/settings/test-smtp" && method === "POST") return A.testSmtp();
  if (pathname === "/api/settings/test-imap" && method === "POST") return A.testImap();
  if (pathname === "/api/settings/test-instantly" && method === "POST") return A.json({ success: false, message: "Instantly isn't carried by this plugin: SMTP works with any mailbox." });
  if (pathname === "/api/trulyinbox/connect" && method === "POST") return A.trulyinboxConnect(await post());
  if (pathname === "/api/trulyinbox/other" && method === "POST") return A.trulyinboxOther();
  if (pathname === "/api/offer") return method === "POST" ? A.saveOffer(await post()) : A.offer();
  if (pathname === "/api/offer/suggest" && method === "POST") return A.suggestOffers();
  if (pathname === "/api/offer/preview" && method === "POST") return A.previewOffer(await post());
  if (pathname === "/api/offer/propose" && method === "POST") return A.proposeOffer(await post());
  if (pathname === "/api/offer/propose" && method === "DELETE") return A.dismissProposedOffer();
  if (pathname === "/api/company") {
      if (method !== "POST") return A.company();
      return ownerOrLocal(req) ? saveCompany(await post()) : A.refuse("Only the dashboard owner can change Your company, webhooks or the do-not-contact list.", 403);
    }

  // ── Pipeline data ──
  if (pathname === "/api/stats") return A.json(A.stats());
  if (pathname === "/api/usage") return A.json(A.usage());
  if (pathname === "/api/today") return A.json(await A.today());
  if (pathname === "/api/live-status") return A.json(A.liveStatus());
  if (pathname === "/api/runs") return A.runsList();
  if (pathname === "/api/trend") return A.json(B.trend(Number(q.get("days") ?? 14) || 14, Number(q.get("tz") ?? 0) || 0));
  if (pathname === "/api/numbers") return A.json(B.numbers(Number(q.get("days") ?? 30) || 30, Number(q.get("tz") ?? 0) || 0, q.get("campaign") ?? ""));
  if (seg[1] === "stat" && seg[2]) return B.statPage(seg[2], Number(q.get("days") ?? 30) || 30, Number(q.get("tz") ?? 0) || 0);
  if (pathname === "/api/calendar") return A.json(B.calendar(q.get("start") ?? "", Number(q.get("days") ?? 7) || 7, Number(q.get("tz") ?? 0) || 0));
  if (pathname === "/api/activity") return B.activity();

  // ── Prospects, people, pipeline ──
  if (pathname === "/api/prospects") return B.prospectsList();
  if (seg[1] === "prospects" && seg[2] && !seg[3]) return B.personRecord(seg[2]);
  if (seg[1] === "prospects" && seg[2] && seg[3] === "deal" && method === "POST") return B.setPersonDeal(seg[2], await post());
  if (pathname === "/api/pipeline") return B.pipeline();
  if (seg[1] === "prospects" && seg[2] && seg[3] === "stage") {
    if (method === "GET") return B.prospectStage(seg[2]);
    return B.setProspectStage(seg[2], await post(), req);
  }
  if (seg[1] === "prospects" && seg[2] && seg[3] === "meeting" && method === "POST") return B.recordMeeting(seg[2], await post(), req);
  if (seg[1] === "prospects" && seg[2] && seg[3] === "sent" && method === "POST") return B.markProspectSent(seg[2], await post());
  if (seg[1] === "prospects" && seg[2] && seg[3] === "opt-out" && !seg[4] && method === "POST") return B.recordOptOut(seg[2], await post(), req);
  if (seg[1] === "prospects" && seg[2] && seg[3] === "opt-out" && !seg[4]) return B.optOutView(seg[2]);
  if (seg[1] === "prospects" && seg[2] && seg[3] === "opt-out" && seg[4] === "undo" && method === "POST") {
    // Un-suppressing is the owner's alone, like removing a suppression row.
    return ownerOrLocal(req) ? B.undoOptOut(seg[2], await post()) : A.refuse("Only the dashboard owner can undo an opt-out.", 403);
  }
  if (pathname === "/api/export/prospects.csv") {
    return B.exportProspectsCsv(q.get("all") === "true" || q.get("all") === "1", Number(q.get("min_score") ?? 0) || 0, q.get("email_status") ?? "");
  }

  // ── Companies ──
  if (pathname === "/api/companies") return B.companiesList();
  if (pathname === "/api/export/companies.csv") return B.exportCompaniesCsv();
  if (seg[1] === "companies" && seg[2] && seg[3] === "profile") return B.companyProfile(seg[2]);
  if (seg[1] === "companies" && seg[2] && seg[3] === "contacts") return B.companyContacts(seg[2]);

  // ── Campaigns, outbox, sending ──
  if (pathname === "/api/campaigns") return B.campaignsList();
  if (seg[1] === "campaigns" && seg[2] && seg[3] === "report") return B.campaignReport(seg[2]);
  if (pathname === "/api/outbox") return A.json(B.outbox());
  if (pathname === "/api/outbox/approve-all" && method === "POST") return ownerOrLocal(req) ? B.outboxApproveAll() : A.refuse("Only the dashboard owner can approve email.", 403);
  if (seg[1] === "outbox" && seg[2] && seg[3] === "approve" && method === "POST") return ownerOrLocal(req) ? B.outboxApprove(seg[2]) : A.refuse("Only the dashboard owner can approve email.", 403);
  if (seg[1] === "outbox" && seg[2] && seg[3] === "edit" && method === "POST") return ownerOrLocal(req) ? B.outboxEdit(seg[2], await post()) : A.refuse("Only the dashboard owner can edit a draft.", 403);
  if (seg[1] === "outbox" && seg[2] && seg[3] === "reject" && method === "POST") return B.outboxReject(seg[2]);
  if (pathname === "/api/sending-mode") {
    if (method === "POST") return ownerOrLocal(req) ? B.setSendingMode(await post(), req) : A.refuse("Only the dashboard owner can switch sending modes.", 403);
    return A.json(B.sendingMode());
  }
  if (seg[1] === "sending" && seg[2] && method === "POST") {
    // Resuming is the owner's alone (the agent and a pane never resume).
    if (seg[2] === "resume" && !ownerOrLocal(req)) return A.refuse("Only the dashboard owner can turn sending back on.", 403);
    return B.sendingToggle(seg[2]);
  }
  if (pathname === "/api/limits") return A.json(B.limits());

  // ── Conversations ──
  if (pathname === "/api/conversations") return B.conversationsList(q.get("awaiting") === "1" || q.get("awaiting") === "true");
  if (seg[1] === "conversations" && seg[2] && seg[3] === "status" && method === "POST") return B.setConversationStatus(seg[2], await post());
  if (pathname === "/api/offers/accepted") return B.offersAccepted();

  // ── Inbound: leads, texts, consent, mentions, social ──
  if (pathname === "/api/leads") return method === "POST" ? C.leadsAdd(await post(), req) : C.leadsList();
  if (seg[1] === "leads" && seg[2] && seg[3] === "answer" && method === "POST") return C.leadAnswer(seg[2], await post(), req);
  if (seg[1] === "leads" && seg[2] && seg[3] === "dismiss" && method === "POST") return C.leadDismiss(seg[2]);
  if (pathname === "/api/texting") return A.json(C.textingView());
  if (seg[1] === "texts" && seg[2] && seg[3] === "approve" && method === "POST") return ownerOrLocal(req) ? C.textApprove(seg[2]) : A.refuse("Only the dashboard owner can approve a text.", 403);
  if (seg[1] === "texts" && seg[2] && seg[3] === "reject" && method === "POST") return C.textReject(seg[2]);
  if (pathname === "/api/texts" && method === "POST") return C.textDraft(await post(), req);
  if (pathname === "/api/consent" && method === "POST") return ownerOrLocal(req) ? C.consentRecord(await post(), req) : A.refuse("Only the dashboard owner records consent.", 403);
  if (pathname === "/api/consent/check" && method === "POST") return C.consentCheck(await post(), req);
  if (pathname === "/api/phone-blocks" && method === "POST") return C.phoneBlockAdd(await post(), req);
  if (pathname === "/api/phone-blocks/remove" && method === "POST") return ownerOrLocal(req) ? C.phoneBlockRemove(await post(), req) : A.refuse("Only the dashboard owner can take a number off the do-not-contact list.", 403);
  if (pathname === "/api/mentions") return A.json(C.mentionsView());
  if (pathname === "/api/mentions/watches" && method === "POST") return C.mentionWatchAdd(await post(), req);
  if (seg[1] === "mentions" && seg[2] === "watches" && seg[3] && method === "POST") return C.mentionWatchChange(seg[3], await post());
  if (pathname === "/api/mentions/check" && method === "POST") return C.mentionsCheck(req);
  if (seg[1] === "mentions" && seg[2] && seg[3] === "lead" && method === "POST") return C.mentionToLead(seg[2], req);
  if (seg[1] === "mentions" && seg[2] && seg[3] === "status" && method === "POST") return C.mentionStatus(seg[2], await post());
  if (seg[1] === "mentions" && seg[2] && method === "POST") return C.mentionUpdate(seg[2], await post(), req);
  if (pathname === "/api/social") return A.json(C.socialView());
  if (seg[1] === "social" && seg[2] === "playbooks" && seg[3]) {
    if (method === "GET") return C.socialPlaybook(seg[3]);
    return C.socialPlaybookSwitch(seg[3], await post());
  }
  if (pathname === "/api/social/posts" && method === "POST") return C.socialPostDraft(await post(), req);
  if (seg[1] === "social" && seg[2] === "posts" && seg[3] && seg[4] && method === "POST") return ownerOrLocal(req) ? C.socialPostAction(seg[3], seg[4], await post(), req) : A.refuse("Only the dashboard owner can approve or post.", 403);

  // ── Events, email records, suppressions ──
  if (pathname === "/api/events") return A.json(C.eventsView());
  if (pathname === "/api/events/test" && method === "POST") return C.eventsTest();
  if (pathname === "/api/email-records") return A.json(await B.emailRecords(q.get("domain") ?? ""));
  if (pathname === "/api/suppressions" && method === "POST") return B.suppressionAdd(await post());
  if (pathname === "/api/suppressions") return B.suppressionsList();
  if (seg[1] === "suppressions" && seg[2] && seg[3] === "remove" && method === "POST") return ownerOrLocal(req) ? B.suppressionRemove(seg[2]) : A.refuse("Only the dashboard owner can take an address off the never-email list.", 403);
  if (pathname === "/api/export/suppressions.csv") return B.exportSuppressionsCsv();

  // ── The agent, its panes, navigation ──
  if (pathname === "/api/agent") return A.json(B.agentPage());
  if (pathname === "/api/agent/report") return A.json(B.agentReport(Number(q.get("limit") ?? 12) || 12));
  if (pathname === "/api/agent/access" && method === "POST") return B.agentAccess(await post(), ownerAuthorized(req));
  if (pathname === "/api/agents/connect") {
    if (method === "POST") return B.agentsConnectApply(await post());
    return A.json(B.agentsConnectList());
  }
  if (pathname === "/api/pane/code" && method === "POST") return B.paneCode();
  if (pathname === "/api/pane/sessions") return B.paneSessions();
  if (pathname === "/api/pane/sign-out" && method === "POST") return B.paneSignOut();
  if (pathname === "/api/navigate" && method === "POST") return B.navigate(await post());
  if (pathname === "/api/navigate/pass" && method === "POST") return B.navigatePass();
  if (pathname === "/api/navigate/next") return B.navigateNext(Number(q.get("after") ?? -1));
  if (pathname === "/api/navigate/ack" && method === "POST") return B.navigateAck();

  // ── Signals, cohort, discovery, profiling ──
  if (pathname === "/api/signals") return A.json(A.signals());
  if (pathname === "/api/signals/status" && method === "POST") return ownerOrLocal(req) ? A.setSignalsStatus(await post()) : A.refuse("Only the dashboard owner confirms the signal-collection gate.", 403);
  if (pathname === "/api/cohort" && method === "POST") return A.cohortPreview(await post());
  if (pathname === "/api/cohort.csv") return A.cohortCsv(q.get("require") ?? "", q.get("exclude") ?? "", q.get("ranges") ?? "");
  if (pathname === "/api/discover/providers") return A.json(A.discoveryProviders());
  if (pathname === "/api/discover/estimate" && method === "POST") return A.discoveryEstimate(await post());
  if (pathname === "/api/discover/run" && method === "POST") return A.discoveryRun(await post());
  if (pathname === "/api/discover/stop" && method === "POST") return A.discoveryStop();
  if (pathname === "/api/profile/run" && method === "POST") return A.profileRun();
  if (pathname === "/api/contacts/run" && method === "POST") return A.contactsRun();
  if (pathname === "/api/verify/run" && method === "POST") return A.verifyRun();

  // ── Inboxes (extra sending inboxes; the main mailbox = Sending and keys) ──
  if (pathname === "/api/inboxes") return A.json(C.inboxesView());
  if (pathname === "/api/inboxes/main/connect" && method === "POST") return C.inboxMainConnect();
  if (pathname === "/api/inboxes/connect/status") return C.inboxConnectStatus();
  if (seg[1] === "inboxes" && seg[2] === "connect" && seg[3] && method === "POST") return ownerOrLocal(req) ? C.inboxConnect(seg[3], await post()) : A.refuse("Only the dashboard owner can connect an inbox.", 403);
  if (seg[1] === "inboxes" && seg[2] && seg[3] === "fetch-replies" && method === "POST") return C.inboxFetchReplies();
  if (seg[1] === "inboxes" && seg[2] && seg[3] && method === "POST") {
    if (seg[3] === "resume" && !ownerOrLocal(req)) return A.refuse("Only the dashboard owner can turn sending back on.", 403);
    return C.inboxAction(seg[2], seg[3], await post());
  }

  // ── Engine controls (the heartbeat is the agent; Start/Stop stay honest) ──
  if (pathname === "/api/sellbird/status") return A.json(A.sellbirdStatus());
  if (pathname === "/api/sellbird/start" && method === "POST") return A.sellbirdStart();
  if (pathname === "/api/sellbird/stop" && method === "POST") return A.sellbirdStop();
  if (pathname === "/api/sellbird/logs") return A.json(A.sellbirdLogs());

  // ── Feedback ──
  if (pathname === "/api/feedback" && method === "POST") return B.feedbackAdd(await post());
  if (seg[1] === "feedback" && seg[2] && seg[3]) return B.feedbackGet(seg[2], seg[3]);

  return A.json({ error: "no such endpoint: " + pathname }, 404);
}

import { loadConfig, saveCompanySection } from "./config.ts";

async function saveCompany(body: Record<string, unknown>): Promise<Response> {
  const section = String(body.section ?? "");
  const fields = body.fields;
  if (typeof fields !== "object" || fields === null || Array.isArray(fields) || !Object.keys(fields).length) {
    return A.json({ success: false, message: "Nothing to save." }, 400);
  }
  try {
    saveCompanySection(section, fields as Record<string, unknown>);
    if (section === "compliance" || section === "product") void loadConfig();
  } catch (e) {
    return A.json({ success: false, message: `Not saved: ${(e as Error).message}` }, 400);
  }
  return A.json({ success: true, message: "Saved. New emails use it from the next draft." });
}

// ── The chat action badge: drafts waiting for approval ──

// The dashboard's plugin frame is an opaque origin (CSP `sandbox`): every
// fetch leaves with `Origin: null`, so the browser hides each response
// unless it carries permissive CORS headers. The page token in the path
// remains the credential — CORS only lets the frame READ what it already
// may call. Preflights carry no token and are answered before the gate.
const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "content-type, x-open-bot-page-token, x-open-bot-owner-token",
  "access-control-max-age": "600",
};
function withCors(res: Response): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(CORS_HEADERS)) out.headers.set(k, v);
  return out;
}

export async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const pathname = url.pathname.replace(/\/+$/, "") || "/";
  if (req.method === "OPTIONS") return withCors(new Response(null, { status: 204 }));
  if (pathname === "/healthz") {
    // The store is warmed at import; a same-millisecond probe must not
    // answer 503 (flake), so readiness alone decides.
    return withCors(ready ? new Response("ok") : new Response("starting", { status: 503 }));
  }
  // The 401 carries CORS too, so a misconfigured frame can SEE the refusal
  // instead of an opaque network error.
  if (!authorized(req)) return withCors(new Response("unauthorized", { status: 401 }));
  try {
    // Server-composed strings follow the frame language (header or ?lang=).
    A.setFrameLanguage(req.headers.get("x-open-bot-language") ?? url.searchParams.get("lang") ?? "");
    if (pathname === "/api/action-badge") {
      const action = url.searchParams.get("action") ?? "";
      const count = action === "today-card"
        ? scalar("SELECT COUNT(*) AS n FROM outbox WHERE status = 'pending_review'")
          + scalar("SELECT COUNT(*) AS n FROM conversations WHERE status = 'needs_human'")
        : 0;
      return Response.json({ count: Math.max(0, Math.min(99, count)) });
    }
    return withCors(await route(req, pathname));
  } catch (e) {
    console.error("route failed", pathname, e);
    return withCors(Response.json({ error: String(e) }, { status: 500 }));
  }
}

const routes = process.env.OPEN_BOT_PAGE_UI
  ? {
      "/": () =>
        new Response(Bun.file(process.env.OPEN_BOT_PAGE_UI as string), {
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    }
  : { "/": await import("./index.html").then((m) => m.default) };

if (import.meta.main) {
  const server = Bun.serve({
    port,
    routes,
    fetch: handle,
    // The navigate long-poll holds a quiet connection for 25s: Bun's default
    // 10s idle timeout would kill it mid-poll.
    idleTimeout: 60,
    ...(process.env.OPEN_BOT_PAGE_UI ? {} : {}),
  });
  console.log(`sellbird page server listening on ${server.port}`);
}
