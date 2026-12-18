// ── Sellbird email relay (Cloudflare Worker) ──
// Receives approved mail from the open-bot plugin (Authorization: Bearer
// RELAY_TOKEN) and sends it through a mail provider. Deploy it on your own
// Cloudflare account; the provider credentials live here, as Worker secrets,
// never on the desktop.
//
//   wrangler deploy                 (from this folder, after wrangler login)
//   wrangler secret put RELAY_TOKEN     — the same value as the plugin's
//                                         cf_relay_token vault key
//   wrangler secret put MAIL_API_KEY    — your provider key
//   set RELAY_PROVIDER in wrangler.jsonc: "mailchannels" | "resend"
//
// Everything else is refused: bad token, bad addresses, oversized bodies.

interface Env {
  RELAY_TOKEN: string;
  MAIL_API_KEY: string;
  RELAY_PROVIDER?: string; // "mailchannels" (default) | "resend"
  MAIL_FROM?: string;      // allowed sender identity; must match "from"
}

const MAX_BODY = 64_000;
const ADDR_RE = /^[^<>@\s,;:"]+@[^<>@\s,;:"']+\.[A-Za-z]{2,}$/;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== "POST") return json({ error: "POST only" }, 405);
    const auth = request.headers.get("authorization") ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!env.RELAY_TOKEN || token.length < 16 || token !== env.RELAY_TOKEN) {
      return json({ error: "unauthorized" }, 401);
    }
    let mail: { from?: string; to?: string; subject?: string; text?: string };
    try {
      mail = (await request.json()) as typeof mail;
    } catch {
      return json({ error: "invalid JSON" }, 400);
    }
    const from = String(mail.from ?? "").trim();
    const to = String(mail.to ?? "").trim();
    const subject = String(mail.subject ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 900);
    const text = String(mail.text ?? "");
    if (!ADDR_RE.test(from) || !ADDR_RE.test(to)) return json({ error: "bad address" }, 400);
    if (!subject) return json({ error: "empty subject" }, 400);
    if (text.length > MAX_BODY) return json({ error: "body too large" }, 413);
    if (env.MAIL_FROM && from !== env.MAIL_FROM) return json({ error: "sender not allowed" }, 403);

    const provider = (env.RELAY_PROVIDER ?? "mailchannels").toLowerCase();
    try {
      if (provider === "resend") {
        const res = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${env.MAIL_API_KEY}` },
          body: JSON.stringify({ from, to: [to], subject, text }),
        });
        const detail = await res.text();
        if (!res.ok) return json({ error: `provider ${res.status}`, detail: detail.slice(0, 300) }, 502);
        const id = (JSON.parse(detail) as { id?: string }).id ?? "";
        return json({ ok: true, id }, 200, { "x-message-id": id });
      }
      // mailchannels: POST /email/v1/send with the API key header.
      const res = await fetch("https://mailchannels-email-api.api.mailchannels.net/email/v1/send", {
        method: "POST",
        headers: { "content-type": "application/json", "X-API-Key": env.MAIL_API_KEY },
        body: JSON.stringify({
          personalizations: [{ to: [{ email: to }] }],
          from: { email: from },
          subject,
          content: [{ type: "text/plain", value: text }],
        }),
      });
      const detail = await res.text();
      if (!res.ok) return json({ error: `provider ${res.status}`, detail: detail.slice(0, 300) }, 502);
      return json({ ok: true }, 200);
    } catch (e) {
      return json({ error: `provider unreachable: ${String(e)}` }, 502);
    }
  },
};
