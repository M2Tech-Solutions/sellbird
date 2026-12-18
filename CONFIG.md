# Configuring Sellbird (open-bot) with the user

You are configuring the `sellbird` open-bot plugin on this desktop for the
user. Walk them through it step by step. Never print or echo secret values;
fill them with the write-only commands shown here.

This plugin works with no configuration at all: the dashboard opens on an
invented demo (`.example` domains, fictional people) so every screen shows the
full experience. The steps below turn it into a real outreach machine. Ask one
thing at a time; the dashboard's Today page tracks what is still missing.

## The order

1. **Who you are** — open the **Sellbird** tab → Set up → **Your company**, and
   fill in the product, the offer, the ideal customer and the sender. This is
   the writer's brief. Nothing is collected against it before that.
2. **Signals** — Set up → **Signals**: confirm which facts make a good
   prospect. The free ones (read from company websites) need nothing.
3. **Sending and keys** (below) — the mailbox and any checker key.
4. **Find businesses** — Set up → Find businesses, or ask the agent to run
   discovery. Free, OpenStreetMap.
5. **Write and approve** — the agent writes campaigns; the person approves
   every email in the Outbox.

## Vault keys (secret — the user fills them themselves)

Never ask for a password or key in chat, and never accept one pasted there.
The user fills each slug in one of these two places, on their own:

- **Dashboard**: Plugins → Sellbird → Settings → Vault keys (each slug below
  has its own field), or the Set up → Sending and keys password fields, which
  write the same slugs.
- **Their own terminal**, if they prefer:
  `ob-plugin vault sellbird smtp_password=<the app password>` — typed by them,
  never echoed by the agent.

The slugs:

- `smtp_password` — the mailbox password or app password for SMTP sending.
- `imap_password` — the same mailbox's IMAP password, so replies can be read.
- `reoon_api_key` / `zerobounce_api_key` — an email checker (Reoon has a free
  tier of 600 checks a month). Without one, found addresses stay `guess` and
  are never sent — that is the designed, safe state.
- `hunter_api_key` — optional third checker: Hunter's email-verifier is used
  when Reoon/ZeroBounce are not set (50 searches a month free).

Verify afterwards (no value is ever shown): `ob-plugin vault sellbird` lists
the slug as set; the dashboard's "Sending and keys" shows it as present;
"Test connection" sends one email to their own address.

## Plain settings (no secret)

Set on Set up → Sending and keys, stored in the plugin's own store:

- `SMTP_HOST`, `SMTP_PORT` (587, or 465 for implicit TLS), `SMTP_USERNAME`
- `IMAP_HOST` (usually the same host), `IMAP_PORT` (993), `IMAP_USERNAME`

The plugin speaks SMTP directly (any provider's app password works: Google
Workspace, Microsoft 365 with an app password, Fastmail, AgentMail…). It does
not carry OAuth flows, Instantly or Twilio.

### Cloudflare Email Service (recommended sending channel)

Cloudflare's Email Service exposes a plain SMTP endpoint — the plugin fills it
like any mailbox:

- **Host / port**: `smtp.mx.cloudflare.net` : `465` (implicit TLS — required;
  no STARTTLS on 587).
- **Username**: the literal string `api_token` (never your email).
- **Password**: a Cloudflare API token with **Email Sending: Edit** — the user
  fills the `smtp_password` vault slug themselves (dashboard vault field or
  their own terminal), never in chat.
- **Sender address**: the mailbox's address on a domain onboarded under
  **Email Service → Email Sending** in their Cloudflare account (set in
  Your company → persona email; the plugin always sends MAIL FROM from that
  identity, so the `api_token` username is auth-only).
- **Verify**: Set up → Sending and keys → Test connection sends one email;
  Cloudflare signs DKIM/ARC and shows delivery logs in its dashboard.

Two things to know:

- On the **Workers Free plan**, SMTP accepts only *verified destination
  addresses* in their account — cold outreach to anyone else refuses with
  `550 5.7.1`. Sending to arbitrary recipients needs the **Workers Paid plan**.
- Account-wide daily limits return `451 4.7.1` — the Outbox records the
  failure and the agent can retry later.

### Optional: sending through a Cloudflare Worker relay

Cloudflare cannot send arbitrary email itself (Email Routing only forwards to
verified destinations), so this channel is a small Worker you deploy on your
own Cloudflare account: the plugin POSTs each approved email to it, and the
Worker sends it through a mail provider (MailChannels API key, or a Resend
key). The provider key lives in the Worker's secrets, not on the desktop;
the two sides share one long random token.

1. Ask the agent to deploy it: *"Deploy the Sellbird email relay on
   Cloudflare"* (it uses the plugin's `worker/` folder and your logged-in
   `wrangler`; `wrangler secret put RELAY_TOKEN` and
   `wrangler secret put MAIL_API_KEY` are typed by you, never in chat).
2. The agent generates a long random token, fills the Worker secret with it,
   and fills the plugin side:
   `ob-plugin settings sellbird CF_RELAY_URL=https://sellbird-email-relay.<your-subdomain>.workers.dev`
   and the same token into the `cf_relay_token` vault slug (via the dashboard
   vault field, or typed by you in your own terminal).
3. Verify: `ob-plugin settings sellbird` shows `CF_RELAY_URL`; approving one
   draft in the Outbox sends through the relay (the Outbox error column shows
   `relay 401/502` details if the token or provider key is wrong).

With no `CF_RELAY_URL` set, sending stays plain SMTP — both channels pass the
same approval gate and pre-send checks.

## What to walk through with the user, in order

Ask about facts, never about secrets:

1. "Which mailbox will send — and is it warmed?" (a new mailbox needs 2-4
   weeks of warmup before cold email; record their warmup choice on Today)
2. "Which host and username?" — you can fill those settings yourself; the
   **app password** the user types into the vault field or the Sending and
   keys screen, never into chat.
3. "Do you want replies read?" — same host, IMAP settings + `imap_password`
   filled the same way.
4. "Do you have an email-checker key (Reoon/ZeroBounce)?" — the user fills
   the vault slug; without one the pipeline still runs, but nothing sends.
5. Confirm signals, run discovery, and write the first campaign together.

## Prove it works

- `ob-plugin vault sellbird` — every slug the user meant to set shows as set.
- Dashboard → Set up → Sending and keys → **Test connection** sends one email
  to the user's own address.
- Dashboard → Today shows the remaining setup steps; nothing blocks besides
  the mailbox and (for sending) an address checker.
- The Outbox stays approval-first: approving a draft sends it once, from the
  configured mailbox, inside the daily limit; the shipped demo addresses
  (`.example`) are undeliverable and the gate refuses them.
