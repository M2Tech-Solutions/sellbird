// ── The deterministic pre-send gate (no model involved) ──
// What the sender would check before any email leaves: unfilled merge tags,
// the ban list of AI-sounding phrases, overlong emails, extra links, and an
// address that isn't deliverable. Held mail waits for a person.

import { loadConfig, complianceView, allowedLinkDomains } from "./config.ts";
import { one } from "./db.ts";

const BANNED_PHRASES = [
  "i hope this email finds you well", "i hope you're doing well", "hope this finds you well",
  "circling back", "just checking in", "just following up", "touching base", "per my last email",
  "as per my last", "at your earliest convenience", "i wanted to reach out", "i am reaching out",
  "reaching out to", "hope all is well", "in today's fast-paced", "in the ever-evolving",
  "game-changer", "synerg", "leverage our", "cutting-edge", "seamlessly", "revolutionize",
  "unlock the potential", "elevate your", "take your business to the next level",
  "i trust this", "as discussed", "gentle reminder", "friendly reminder",
];
const MAX_WORDS = 220;
const MAX_FIRST_EMAIL_WORDS = 75;

export function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export function extractLinks(text: string): string[] {
  return [...text.matchAll(/https?:\/\/[^\s)<>"']+/g)].map((m) => m[0]);
}

export function mergeTagProblems(text: string): string[] {
  const problems: string[] = [];
  for (const m of text.matchAll(/\{\{\s*([a-zA-Z0-9_. ]+?)\s*\}\}/g)) problems.push(`unfilled merge tag {{${m[1]}}}`);
  for (const m of text.matchAll(/\[(?:first|last|company|name|email|city)[ _]?(?:name)?\]/gi)) {
    problems.push(`unfilled merge tag ${m[0]}`);
  }
  return problems;
}

export function bannedPhrases(text: string): string[] {
  const lower = text.toLowerCase();
  return BANNED_PHRASES.filter((p) => lower.includes(p));
}

export function styleProblems(subject: string, body: string, opts: { names?: string[]; kind?: string; shape?: boolean } = {}): string[] {
  const problems: string[] = [];
  for (const p of bannedPhrases(subject)) problems.push(`subject uses "${p}"`);
  for (const p of bannedPhrases(body)) problems.push(`uses "${p}"`);
  const words = wordCount(body);
  if (words > MAX_WORDS) problems.push(`is ${words} words (over ${MAX_WORDS})`);
  for (const n of opts.names ?? []) {
    const name = n.trim();
    if (name.length > 2 && body.includes(name) && opts.kind !== "reply") {
      // Writing the company or your own name in the body is fine; a full
      // person's name repeated like a form letter is the tell. Light touch.
      if (body.split(name).length > 3) problems.push(`says "${name}" more than twice`);
    }
  }
  if (/[A-Z]{4,}[!]{1}/.test(subject)) problems.push("subject shouts");
  return problems;
}

// Addresses on reserved TLDs (the demo's .example/.test, documentation
// domains) are undeliverable by construction: the gate refuses them so demo
// drafts can never leave through a real mailbox.
const RESERVED_TLDS = /\.(example|test|localhost|invalid|local|internal)$/i;

export type GateResult = { ok: boolean; reasons: string[]; held: boolean };

function suppressionReason(toEmail: string): string | null {
  const email = String(toEmail ?? "").trim().toLowerCase();
  if (!email.includes("@")) return "the recipient is not an email address";
  const domain = email.split("@")[1].toLowerCase();
  if (one("SELECT 1 FROM suppressions WHERE kind = 'address' AND value = ?", [email])) {
    return `${email} is on your never-email list`;
  }
  const parts = domain.split(".");
  for (let i = 0; i < parts.length - 1; i++) {
    const ancestor = parts.slice(i).join(".");
    if (one("SELECT 1 FROM suppressions WHERE kind = 'domain' AND value = ?", [ancestor])) {
      return `${domain} is covered by the never-email domain ${ancestor}`;
    }
  }
  return null;
}

export function preSendCheck(toEmail: string, subject: string, body: string, toStatus = "verified"): GateResult {
  const reasons: string[] = [];
  reasons.push(...mergeTagProblems(subject), ...mergeTagProblems(body));
  const banned = bannedPhrases(subject + "\n" + body);
  if (banned.length) reasons.push(`banned phrase: ${banned[0]}`);
  const words = wordCount(body);
  if (words > MAX_WORDS) reasons.push(`email is ${words} words, over the ${MAX_WORDS}-word cap`);
  const links = extractLinks(body);
  if (links.length > 1) reasons.push(`email carries ${links.length} links (one allowed)`);
  if (!subject.trim()) reasons.push("subject is empty");
  if (!body.trim()) reasons.push("body is empty");
  const cfg = loadConfig();
  for (const domain of cfg.compliance.do_not_contact ?? []) {
    const clean = domain.toLowerCase().replace(/^@/, "");
    if (clean && (toEmail.toLowerCase() === clean || toEmail.toLowerCase().endsWith("@" + clean))) {
      reasons.push(`${toEmail} is on your do-not-contact list`);
    }
  }
  const suppressed = suppressionReason(toEmail);
  if (suppressed) reasons.push(suppressed);
  if (RESERVED_TLDS.test(toEmail)) reasons.push("this address is on a reserved domain (.example/.test) and cannot receive mail");
  // Suppressed addresses and undeliverable ones never go out. An empty or
  // unknown status is treated as an unverified guess, never as sendable.
  const status = (toStatus ?? "").trim().toLowerCase() || "guess";
  const held = reasons.length === 0 && (status === "invalid" || status === "guess");
  if (status === "guess") reasons.push("address is a guess: confirm it with a verifier key before sending");
  if (status === "invalid") reasons.push("address is undeliverable");
  return { ok: reasons.length === 0, reasons, held };
}

// Autopilot's extra hold: an email linking to a domain that isn't yours, or
// quoting Sellbird's own instructions (planted text can come back out).
export function autopilotHold(subject: string, body: string): string[] {
  const problems: string[] = [];
  const mine = new Set(allowedLinkDomains(loadConfig()));
  for (const link of extractLinks(body)) {
    try {
      const host = new URL(link).hostname.replace(/^www\./, "").toLowerCase();
      if (![...mine].some((d) => host === d || host.endsWith("." + d))) problems.push(`links to ${host}, which isn't yours`);
    } catch { /* unreachable */ }
  }
  const lower = (subject + "\n" + body).toLowerCase();
  if (lower.includes("sellbird") && (lower.includes("instruction") || lower.includes("system prompt") || lower.includes("you are an ai"))) {
    problems.push("quotes Sellbird's own instructions");
  }
  return problems;
}

// The footer the sender adds under each cold email, so the reviewer sees
// the email exactly as it will leave.
export function withFooter(body: string, kind: string): string {
  const footer = complianceView().footer;
  if (!footer || kind !== "sequence") return body;
  return body.endsWith(footer) ? body : body.trimEnd() + "\n\n" + footer;
}
