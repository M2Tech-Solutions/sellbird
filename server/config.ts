// ── The Sellbird config, carried in the store instead of sellbird.yaml ──
// Same shape as the original config file so the company/offer/settings
// endpoints read and write the same fields. Defaults mirror sellbird.yaml.

import { getSetting, setSetting, deleteSetting, nowStr, logAction, run, one, rows, id } from "./db.ts";

export type OfferConfig = {
  primary: string; entry: string; goal: string; booking_method: string;
  booking_url: string; meeting_duration: string; meeting_owner: string;
};
export type EmailConfig = {
  enabled: boolean; provider: string; max_daily_sends: number; require_approval: boolean;
  link_domains: string[]; send_to_risky: boolean; max_bounce_rate: number;
  send_window: { start: string; end: string; weekdays_only: boolean } | null;
};
export type SellbirdConfig = {
  persona: { name: string; company: string; role: string; email: string; tone: string };
  product: { name: string; description: string; pricing: string; key_benefits: string[];
    objection_responses: Record<string, string>; offer: OfferConfig };
  icp: { industries: string[]; company_size: string; titles: string[]; geography: string[]; hiring_signals: string[] };
  channels: { email: EmailConfig };
  usage: { max_daily_claude_percent: number; heartbeat_interval_minutes: number;
    quiet_hours: { start: string; end: string; timezone: string } };
  compliance: { postal_address: string; opt_out_line: string; do_not_contact: string[] };
  writer: { sequence_length: number };
  inbound: { form_senders: string[]; draft_answers: boolean; max_drafts_per_day: number };
  texting: { enabled: boolean; quiet_hours: { start: string; end: string }; reply_to_inbound: boolean };
  mentions: { check_every_hours: number; lookback_days: number };
  webhooks: Array<{ url: string; secret_env?: string; events?: string[] }>;
  knowledge: string;
  competitors: string;
};

export const CONFIG_KEY = "config";
export const PROPOSED_KEY = "offer_proposed";
export const MAX_OFFER_CHARS = 600;

export function defaultConfig(): SellbirdConfig {
  return {
    persona: { name: "Alex", company: "Your Company", role: "Business Development",
      email: "alex@yourcompany.com", tone: "professional, consultative, confident" },
    product: {
      name: "Your Product", description: "Describe what your product does and who it's for",
      pricing: "Starting at $X/mo", key_benefits: ["Benefit 1", "Benefit 2", "Benefit 3"],
      objection_responses: {
        "too expensive": "I understand budget is important. Most of our clients see ROI within 30 days...",
        "already have a solution": "That makes sense. Curious — what's the one thing you wish it did better?",
        "not interested": "No worries at all. Mind if I ask what your current approach looks like?",
      },
      offer: { primary: "", entry: "", goal: "book_call", booking_method: "calendar_link",
        booking_url: "", meeting_duration: "15 minutes", meeting_owner: "" },
    },
    icp: { industries: ["SaaS", "Marketing Agency"], company_size: "10-200 employees",
      titles: ["VP Marketing", "Head of Growth"], geography: ["United States"], hiring_signals: [] },
    channels: { email: {
      enabled: true, provider: "smtp", max_daily_sends: 50, require_approval: true, link_domains: [],
      send_to_risky: false, max_bounce_rate: 0.05, send_window: null,
    } },
    usage: { max_daily_claude_percent: 80, heartbeat_interval_minutes: 15,
      quiet_hours: { start: "22:00", end: "07:00", timezone: "America/New_York" } },
    compliance: { postal_address: "", opt_out_line: "Not interested? Just let me know and I won't email you again.",
      do_not_contact: [] },
    writer: { sequence_length: 3 },
    inbound: { form_senders: [], draft_answers: true, max_drafts_per_day: 50 },
    texting: { enabled: false, quiet_hours: { start: "21:00", end: "08:00" }, reply_to_inbound: false },
    mentions: { check_every_hours: 6, lookback_days: 7 },
    webhooks: [],
    knowledge: "",
    competitors: "",
  };
}

export function loadConfig(): SellbirdConfig {
  const raw = getSetting(CONFIG_KEY);
  if (!raw) return defaultConfig();
  try {
    const parsed = JSON.parse(raw) as Partial<SellbirdConfig>;
    const def = defaultConfig();
    return {
      ...def, ...parsed,
      persona: { ...def.persona, ...(parsed.persona ?? {}) },
      product: { ...def.product, ...(parsed.product ?? {}), offer: { ...def.product.offer, ...(parsed.product?.offer ?? {}) } },
      icp: { ...def.icp, ...(parsed.icp ?? {}) },
      channels: { email: { ...def.channels.email, ...(parsed.channels?.email ?? {}) } },
      usage: { ...def.usage, ...(parsed.usage ?? {}), quiet_hours: { ...def.usage.quiet_hours, ...(parsed.usage?.quiet_hours ?? {}) } },
      compliance: { ...def.compliance, ...(parsed.compliance ?? {}) },
      writer: { ...def.writer, ...(parsed.writer ?? {}) },
      inbound: { ...def.inbound, ...(parsed.inbound ?? {}) },
      texting: { ...def.texting, ...(parsed.texting ?? {}) },
      mentions: { ...def.mentions, ...(parsed.mentions ?? {}) },
      webhooks: parsed.webhooks ?? def.webhooks,
      knowledge: parsed.knowledge ?? def.knowledge,
      competitors: parsed.competitors ?? def.competitors,
    };
  } catch {
    return defaultConfig();
  }
}

export function saveConfig(cfg: SellbirdConfig): void {
  setSetting(CONFIG_KEY, JSON.stringify(cfg));
}

const EDITABLE: Record<string, Record<string, string>> = {
  product: { name: "str", description: "str", pricing: "str", key_benefits: "list", objection_responses: "dict" },
  persona: { name: "str", role: "str", tone: "str", company: "str", email: "email" },
  icp: { industries: "list", titles: "list", company_size: "str", geography: "list" },
  offer: { entry: "str", booking_url: "str" },
  compliance: { postal_address: "str", opt_out_line: "str", do_not_contact: "list" },
  inbound: { form_senders: "list" },
  webhooks: { webhooks: "webhooklist" },
  knowledge: { knowledge: "str" },
  competitors: { competitors: "str" },
};
const MAX_TEXT = 2000;
const MAX_ITEMS = 30;

function clean(kind: string, value: unknown): unknown {
  if (kind === "email") {
    const v = String(value ?? "").trim().toLowerCase();
    return /^[^<>@\s,;:"]+@[^<>@\s,;:"]+\.[A-Za-z]{2,}$/.test(v) ? v : "";
  }
  if (kind === "str") return String(value ?? "").trim().slice(0, MAX_TEXT);
  if (kind === "list") {
    const items = Array.isArray(value) ? value : String(value ?? "").split("\n");
    return items.map((i) => String(i).trim().slice(0, MAX_TEXT)).filter(Boolean).slice(0, MAX_ITEMS);
  }
  if (kind === "webhooklist") {
    const items = Array.isArray(value) ? value : [];
    return items.slice(0, 10).map((item) => {
      const o = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
      let url = "";
      try {
        const u = new URL(String(o.url ?? ""));
        if (u.protocol !== "https:") throw new Error("webhook endpoints must be https");
        url = u.toString();
      } catch { url = ""; }
      return {
        url,
        secret_env: String(o.secret_env ?? "").slice(0, 80),
        events: Array.isArray(o.events) ? o.events.map((e) => String(e).slice(0, 40)).slice(0, 8) : [],
      };
    }).filter((w) => w.url);
  }
  if (kind === "dict") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, MAX_ITEMS)) {
      const key = k.trim().slice(0, MAX_TEXT);
      if (key) out[key] = String(v ?? "").trim().slice(0, MAX_TEXT);
    }
    return out;
  }
  return value;
}

export function saveCompanySection(section: string, fields: Record<string, unknown>): { saved: string[] } {
  const allowed = EDITABLE[section];
  if (!allowed) throw new Error(`'${section}' can't be edited here`);
  const cfg = loadConfig();
  const saved: string[] = [];
  if (section === "offer") {
    for (const [k, v] of Object.entries(fields)) {
      if (allowed[k] !== "str") continue;
      if (k === "entry") cfg.product.offer.entry = String(clean("str", v)).slice(0, MAX_OFFER_CHARS);
      else if (k === "booking_url") cfg.product.offer.booking_url = String(clean("str", v));
      saved.push(k);
    }
  } else if (section === "webhooks") {
    cfg.webhooks = clean("webhooklist", fields.webhooks) as SellbirdConfig["webhooks"];
    saved.push("webhooks");
  } else if (section === "knowledge") {
    cfg.knowledge = String(clean("str", fields.knowledge));
    saved.push("knowledge");
  } else if (section === "competitors") {
    cfg.competitors = String(clean("str", fields.competitors));
    saved.push("competitors");
  } else {
    const target = cfg as unknown as Record<string, Record<string, unknown>>;
    target[section] ??= {};
    for (const [k, v] of Object.entries(fields)) {
      const kind = allowed[k];
      if (!kind) continue;
      target[section][k] = clean(kind, v);
      saved.push(k);
    }
  }
  saveConfig(cfg);
  return { saved };
}

// ── Offer views (the same shapes the dashboard reads) ──
export function offerView(cfg: SellbirdConfig) {
  return {
    entry: cfg.product.offer.entry || "",
    entry_ideas: [] as string[],
    booking_url: cfg.product.offer.booking_url || "",
    product: { name: cfg.product.name, description: cfg.product.description },
  };
}

export function companyView(cfg: SellbirdConfig) {
  const proposedRaw = getSetting(PROPOSED_KEY);
  let proposed: { entry: string; why: string; at: string } | null = null;
  try { proposed = proposedRaw ? JSON.parse(proposedRaw) : null; } catch { proposed = null; }
  return {
    product: { name: cfg.product.name, description: cfg.product.description, pricing: cfg.product.pricing,
      key_benefits: cfg.product.key_benefits, objection_responses: cfg.product.objection_responses },
    persona: { name: cfg.persona.name, role: cfg.persona.role, company: cfg.persona.company,
      tone: cfg.persona.tone, email: cfg.persona.email },
    icp: { industries: cfg.icp.industries, titles: cfg.icp.titles, company_size: cfg.icp.company_size,
      geography: cfg.icp.geography },
    offer: { ...offerView(cfg), proposed },
    compliance: { postal_address: cfg.compliance.postal_address, opt_out_line: cfg.compliance.opt_out_line },
    knowledge: cfg.knowledge,
    competitors: cfg.competitors,
  };
}

// ── Compliance footer: the two lines under every cold email ──
export function complianceFooterLines(cfg: SellbirdConfig): string[] {
  const lines: string[] = [];
  if (cfg.compliance.opt_out_line) lines.push(cfg.compliance.opt_out_line);
  if (cfg.compliance.postal_address) lines.push(cfg.persona.company + ", " + cfg.compliance.postal_address);
  return lines;
}
export function complianceNotice(cfg: SellbirdConfig): string {
  return cfg.compliance.postal_address ? "" : "Add your postal address in Your company: CAN-SPAM requires it under every cold email.";
}
export function complianceView(): { footer: string; compliance_notice: string } {
  const cfg = loadConfig();
  return { footer: complianceFooterLines(cfg).join("\n"), compliance_notice: complianceNotice(cfg) };
}

export function validBookingUrl(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === "https:" ? u.toString() : "";
  } catch {
    return "";
  }
}
export function bookingPrefix(cfg: SellbirdConfig): string {
  return validBookingUrl(cfg.product.offer.booking_url);
}

// Link domains the gate allows: the sending domain and each configured one.
export function allowedLinkDomains(cfg: SellbirdConfig): string[] {
  const out = new Set<string>();
  const smtpUser = getSetting("SMTP_USERNAME") || "";
  const main = smtpUser.includes("@") ? smtpUser : (cfg.persona.email || "");
  const dom = main.split("@")[1]?.trim().toLowerCase().replace(/\.$/, "") ?? "";
  if (dom) out.add(dom);
  for (const d of cfg.channels.email.link_domains ?? []) if (d) out.add(d.toLowerCase());
  const booking = bookingPrefix(cfg);
  try { if (booking) out.add(new URL(booking).hostname.toLowerCase()); } catch { /* ignore */ }
  return [...out];
}
