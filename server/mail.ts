// ── Mail: a small SMTP sender and a small IMAP reader ──
// Written directly on node:net/node:tls (Bun implements both), so the plugin
// ships with no dependencies. SMTP sends approved email; IMAP reads replies
// the same mailbox received. Settings live in the store's key/value table
// (SMTP_HOST, SMTP_PORT, SMTP_USERNAME, IMAP_*) and the passwords in the
// plugin's vault (smtp_password, imap_password) — never in the source.

import net from "node:net";
import tls from "node:tls";
import { getSetting } from "./db.ts";
import { getSecret } from "./secrets.ts";
import { loadConfig } from "./config.ts";

type SocketLike = {
  write(data: string): boolean | void;
  end(data?: string): void;
  destroy(): void;
  on(event: string, cb: (arg?: unknown) => void): unknown;
};

export type MailSettings = {
  host: string; port: number; user: string; password: string;
  imapHost: string; imapPort: number; imapUser: string; imapPassword: string;
};

export function mailSettings(): MailSettings {
  return {
    host: getSetting("SMTP_HOST") ?? "",
    port: parseInt(getSetting("SMTP_PORT") || "587", 10) || 587,
    user: getSetting("SMTP_USERNAME") ?? "",
    password: getSecret("smtp_password"),
    imapHost: getSetting("IMAP_HOST") ?? "",
    imapPort: parseInt(getSetting("IMAP_PORT") || "993", 10) || 993,
    imapUser: getSetting("IMAP_USERNAME") ?? "",
    imapPassword: getSecret("imap_password"),
  };
}

// Certificates are validated by default. A user on a box with a broken trust
// store can opt out explicitly with the MAIL_INSECURE_TLS setting; the
// dashboard copy warns what that exposes.
function tlsVerify(): boolean {
  return (getSetting("MAIL_INSECURE_TLS") ?? "") !== "1";
}

export function smtpConfigured(): boolean {
  const s = mailSettings();
  return Boolean(s.host && s.user && s.password);
}

/** The address mail is sent FROM: the sender identity from Your company,
 * falling back to the SMTP username only when it is an actual mailbox.
 * Providers like Cloudflare Email Service use the literal string
 * "api_token" as the username — never a sender address. */
export function mailFromAddress(cfg = loadConfig()): string {
  const persona = (cfg.persona.email ?? "").trim();
  if (persona.includes("@")) return persona;
  const user = (getSetting("SMTP_USERNAME") ?? "").trim();
  if (user.includes("@")) return user;
  return "";
}
export function imapConfigured(): boolean {
  const s = mailSettings();
  return Boolean(s.imapHost && s.imapUser && s.imapPassword);
}

// ── Line protocol plumbing ──

async function openSocket(host: string, port: number, secure: boolean): Promise<SocketLike> {
  if (secure) {
    return tls.connect({ host, port, servername: host, rejectUnauthorized: tlsVerify() }) as unknown as SocketLike;
  }
  return net.connect({ host, port }) as unknown as SocketLike;
}

class LineClient {
  private buffer = "";
  private queue: Array<(line: string) => void> = [];
  constructor(private sock: SocketLike) {
    sock.on("data", (chunk: unknown) => {
      this.buffer += String(chunk);
      let idx: number;
      while ((idx = this.buffer.indexOf("\r\n")) >= 0) {
        const line = this.buffer.slice(0, idx);
        this.buffer = this.buffer.slice(idx + 2);
        const next = this.queue.shift();
        if (next) next(line);
      }
    });
    sock.on("error", () => {
      for (const w of this.queue.splice(0)) w("");
    });
    sock.on("close", () => {
      for (const w of this.queue.splice(0)) w("");
    });
  }
  read(timeoutMs = 30000): Promise<string> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const i = this.queue.indexOf(resolver);
        if (i >= 0) this.queue.splice(i, 1);
        resolve("");
      }, timeoutMs);
      const resolver = (line: string) => {
        clearTimeout(timer);
        resolve(line);
      };
      this.queue.push(resolver);
    });
  }
  write(data: string): void {
    this.sock.write(data);
  }
  end(): void {
    try { this.sock.end(); } catch { /* already gone */ }
  }
  destroy(): void {
    try { this.sock.destroy(); } catch { /* ignore */ }
  }
}

// An SMTP response may span several lines; it ends at "NNN " (space).
async function smtpReply(c: LineClient, timeoutMs = 30000): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  for (let i = 0; i < 20; i++) {
    const line = await c.read(timeoutMs);
    if (!line) break;
    lines.push(line);
    if (/^\d{3} /.test(line)) break;
  }
  return { code: parseInt(lines[0]?.slice(0, 3) ?? "0", 10) || 0, lines };
}

function smtpEscape(text: string): string {
  // Dot-stuffing per RFC 5321, CRLF line endings.
  return text.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n").replace(/(^|\r\n)\./g, "$1..");
}

// Headers must be single lines: strip CR/LF so a subject or address can
// never inject extra headers. Addresses must be one plain mailbox.
export function headerValue(value: string): string {
  return String(value ?? "").replace(/[\r\n\x00]+/g, " ").trim().slice(0, 900);
}
export function validAddress(addr: string): string | null {
  const a = String(addr ?? "").trim().replace(/[\r\n\x00]/g, "");
  if (!/^[^<>@\s,;:"]+@[^<>@\s,;:"]+\.[A-Za-z]{2,}$/.test(a)) return null;
  return a;
}

// ── The Cloudflare Worker relay ──
// Cloudflare cannot send arbitrary email itself (Email Routing only forwards
// to verified destinations), so this channel POSTs approved mail to the
// user's own Worker, which sends it through its mail provider. The shared
// token lives in the plugin's vault (cf_relay_token) and as the Worker's
// secret — never in the source, never in the store.

export function buildRelayRequest(token: string, from: string, to: string, subject: string, body: string):
  { url: string; init: RequestInit } {
  return {
    url: getSetting("CF_RELAY_URL"),
    init: {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ from, to, subject, text: body }),
    },
  };
}

export function relayConfigured(): boolean {
  return Boolean((getSetting("CF_RELAY_URL") ?? "").trim());
}

async function sendViaRelay(from: string, to: string, subject: string, body: string): Promise<{ ok: boolean; error: string; messageId: string }> {
  const url = (getSetting("CF_RELAY_URL") ?? "").trim();
  if (!/^https:\/\//.test(url)) return { ok: false, error: "CF_RELAY_URL must be an https Worker URL", messageId: "" };
  const token = getSecret("cf_relay_token");
  if (!token) return { ok: false, error: "no relay token — fill the cf_relay_token vault key (the Worker's RELAY_TOKEN secret)", messageId: "" };
  const { url: relayUrl, init } = buildRelayRequest(token, from, to, subject, body);
  try {
    const res = await fetch(relayUrl, { ...init, redirect: "error" });
    const detail = await res.text().catch(() => "");
    if (res.ok) return { ok: true, error: "", messageId: `relay:${res.headers.get("x-message-id") ?? ""}` };
    return { ok: false, error: `relay answered ${res.status}: ${detail.slice(0, 200)}`, messageId: "" };
  } catch (e) {
    return { ok: false, error: `relay unreachable (${String((e as Error).message ?? e)})`, messageId: "" };
  }
}

export async function sendMail(fromRaw: string, toRaw: string, subjectRaw: string, body: string,
  headers: Record<string, string> = {}): Promise<{ ok: boolean; error: string; messageId: string }> {
  if (relayConfigured()) {
    const relayFrom = validAddress(mailFromAddress()) ?? validAddress(fromRaw);
    const to = validAddress(toRaw);
    if (!relayFrom) return { ok: false, error: "the sender address is not a single valid mailbox", messageId: "" };
    if (!to) return { ok: false, error: "the recipient address is not a single valid mailbox", messageId: "" };
    return sendViaRelay(relayFrom, to, headerValue(subjectRaw), body);
  }
  // SMTP path: MAIL FROM is the sender identity from Your company — the SMTP
  // username is auth-only (Cloudflare's username is the literal "api_token").
  const from = validAddress(fromRaw === "@smtp" ? mailFromAddress() : fromRaw) ?? validAddress(mailFromAddress());
  const to = validAddress(toRaw);
  if (!from) return { ok: false, error: "the sender address is not a single valid mailbox", messageId: "" };
  if (!to) return { ok: false, error: "the recipient address is not a single valid mailbox", messageId: "" };
  const subject = headerValue(subjectRaw);
  const s = mailSettings();
  if (!s.host || !s.user || !s.password) {
    return { ok: false, error: "no mailbox is connected — add it under Set up, Sending and keys", messageId: "" };
  }
  const secure = s.port === 465;
  const ehloName = (from.split("@")[1] || "localhost").replace(/[^A-Za-z0-9.-]/g, "") || "localhost";
  let sock: SocketLike | null = null;
  let c: LineClient | null = null;
  try {
    sock = await openSocket(s.host, s.port, secure);
    c = new LineClient(sock);
    const greet = await smtpReply(c);
    if (greet.code !== 220) throw new Error(`server greeted with ${greet.code}`);

    const ehlo = async (): Promise<string[]> => {
      c!.write(`EHLO ${ehloName}\r\n`);
      const r = await smtpReply(c!);
      return r.lines;
    };
    let caps = await ehlo();
    const offersStartTls = caps.some((l) => l.slice(4).toUpperCase().startsWith("STARTTLS"));
    let encrypted = secure;
    if (!secure && offersStartTls) {
      // Upgrade in place: node:tls adopts the live socket.
      const upgraded = tls.connect({
        socket: sock as unknown as net.Socket, servername: s.host, rejectUnauthorized: tlsVerify(),
      });
      await new Promise<void>((res, rej) => {
        upgraded.once("secureConnect", res);
        upgraded.once("error", rej);
      });
      sock = upgraded as unknown as SocketLike;
      c = new LineClient(sock);
      await c.read(15000); // the server hello after the handshake
      caps = await ehlo();
      encrypted = true;
    }
    if (!encrypted) {
      // AUTH PLAIN over plaintext would hand the mailbox password to anyone
      // on the wire: refuse instead. Use port 465, or a host that offers
      // STARTTLS on 587.
      return { ok: false, error: "the mail server does not offer STARTTLS on this port — use port 465 (implicit TLS) or a host that supports STARTTLS", messageId: "" };
    }
    const authPlain = Buffer.from(`\0${s.user}\0${s.password}`).toString("base64");
    c.write(`AUTH PLAIN ${authPlain}\r\n`);
    const auth = await smtpReply(c);
    if (auth.code !== 235) throw new Error(`authentication failed (${auth.code})`);
    c.write(`MAIL FROM:<${from}>\r\n`);
    const mailFrom = await smtpReply(c);
    if (mailFrom.code !== 250) throw new Error(`sender refused (${mailFrom.code})`);
    c.write(`RCPT TO:<${to}>\r\n`);
    const rcpt = await smtpReply(c);
    if (rcpt.code !== 250) throw new Error(`recipient refused (${rcpt.code}): ${rcpt.lines[0]?.slice(4) ?? ""}`);
    c.write(`DATA\r\n`);
    const data = await smtpReply(c);
    if (data.code !== 354) throw new Error(`DATA refused (${data.code})`);
    const messageId = `<${crypto.randomUUID().replaceAll("-", "")}@${from.split("@")[1] ?? "local"}>`;
    const headerLines = [
      `From: ${from}`, `To: ${to}`, `Subject: ${subject}`, `Date: ${new Date().toUTCString()}`,
      `Message-ID: ${messageId}`, `MIME-Version: 1.0`,
      `Content-Type: text/plain; charset=utf-8`,
      ...Object.entries(headers).map(([k, v]) => `${headerValue(k).replace(/[^\x21-\x7e]/g, "_")}: ${headerValue(v)}`),
    ];
    c.write(headerLines.join("\r\n") + "\r\n\r\n" + smtpEscape(body) + "\r\n.\r\n");
    const sent = await smtpReply(c, 60000);
    if (sent.code !== 250) throw new Error(`send refused (${sent.code})`);
    c.write(`QUIT\r\n`);
    c.end();
    return { ok: true, error: "", messageId };
  } catch (e) {
    try { c?.destroy(); } catch { /* ignore */ }
    try { sock?.destroy(); } catch { /* ignore */ }
    return { ok: false, error: String((e as Error).message ?? e), messageId: "" };
  }
}

// ── IMAP: list unseen messages, fetch them, mark them seen ──

export type InboxMessage = { uid: string; from: string; subject: string; date: string; body: string };

async function imapSession(settings: MailSettings, fn: (send: (line: string) => void, next: () => Promise<string>) => Promise<void>): Promise<void> {
  // IMAP only over implicit TLS (993). A plaintext LOGIN would hand the
  // vault password to anyone on the wire, so other ports are refused with
  // the fix in the message rather than attempted.
  if (settings.imapPort !== 993) {
    throw new Error("use IMAP port 993 (implicit TLS) — this plugin never sends the mailbox password over plaintext");
  }
  const sock = await openSocket(settings.imapHost, settings.imapPort, true);
  const c = new LineClient(sock);
  try {
    await c.read(30000); // greeting
    let n = 0;
    const send = (line: string) => {
      n++;
      c.write(`A${n.toString().padStart(3, "0")} ${line}\r\n`);
    };
    const next = () => c.read(30000);
    await imapCommand(send, next, `LOGIN "${settings.imapUser.replace(/"/g, "")}" "${settings.imapPassword.replace(/"/g, "")}"`);
    await fn(send, next);
    send("LOGOUT");
    await c.read(5000);
  } finally {
    c.end();
  }
}

async function imapCommand(
  send: (line: string) => void, next: () => Promise<string>, line: string,
): Promise<{ ok: boolean; lines: string[] }> {
  send(line);
  const lines: string[] = [];
  for (let i = 0; i < 3000; i++) {
    const l = await next();
    if (!l) return { ok: false, lines };
    lines.push(l);
    if (/^A\d+ (OK|NO|BAD)/.test(l)) return { ok: l.includes(" OK"), lines };
  }
  return { ok: false, lines };
}

export async function fetchUnseen(limit = 20, knownSender?: (from: string) => boolean): Promise<InboxMessage[]> {
  const s = mailSettings();
  if (!s.imapHost || !s.imapUser || !s.imapPassword) return [];
  const out: InboxMessage[] = [];
  await imapSession(s, async (send, next) => {
    const sel = await imapCommand(send, next, "SELECT INBOX");
    if (!sel.ok) throw new Error("cannot open INBOX");
    const search = await imapCommand(send, next, "UID SEARCH UNSEEN");
    const searchLine = search.lines.find((l) => l.startsWith("* SEARCH"));
    const uids = (searchLine?.slice(8).trim().split(/\s+/) ?? []).filter(Boolean);
    // Scan unseen mail newest-last up to a wide header bound, so noise can
    // never starve replies from real prospects deeper in the mailbox. Only
    // messages from people Sellbird knows are fetched (body) and marked
    // \Seen: the user's other mail keeps its unread state, always.
    for (const uid of uids.slice(0, 200)) {
      const head = await imapCommand(send, next, `UID FETCH ${uid} (BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE)])`);
      const raw = head.lines.join("\r\n");
      const from = raw.match(/^From:\s*(.*)$/im)?.[1] ?? "";
      const subject = raw.match(/^Subject:\s*(.*)$/im)?.[1] ?? "";
      const date = raw.match(/^Date:\s*(.*)$/im)?.[1] ?? "";
      if (knownSender && !knownSender(from)) continue; // stays unread
      const fetch = await imapCommand(send, next, `UID FETCH ${uid} (BODY.PEEK[TEXT])`);
      const raw2 = fetch.lines.join("\r\n");
      const bodyMatch = raw2.match(/BODY\[TEXT\]:?\s*(?:\{\d+\}\r?\n)?([\s\S]*?)(?:\r\nA\d{3} |$)/);
      out.push({ uid, from, subject, date, body: (bodyMatch?.[1] ?? "").slice(0, 8000) });
      await imapCommand(send, next, `UID STORE ${uid} +FLAGS.SILENT (\\Seen)`);
    }
  });
  return out;
}

export async function imapHealth(): Promise<{ ok: boolean; error: string; unseen: number }> {
  const s = mailSettings();
  if (!s.imapHost || !s.imapUser || !s.imapPassword) return { ok: false, error: "not configured", unseen: 0 };
  try {
    let unseen = -1;
    await imapSession(s, async (send, next) => {
      const st = await imapCommand(send, next, "STATUS INBOX (UNSEEN)");
      const m = st.lines.join(" ").match(/UNSEEN (\d+)/i);
      if (m) unseen = parseInt(m[1], 10);
    });
    return { ok: unseen >= 0, error: unseen >= 0 ? "" : "could not read the mailbox", unseen: Math.max(0, unseen) };
  } catch (e) {
    return { ok: false, error: String((e as Error).message ?? e), unseen: 0 };
  }
}
