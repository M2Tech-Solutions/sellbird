# Sellbird (open-bot plugin)

[Sellbird](https://github.com/ethanplusai/sellbird) — the open-source outreach
platform that finds companies and decision makers, checks their email
addresses, writes personal cold email, sends it and handles the replies —
adapted to run on an open-bot desktop as a plugin.

The dashboard is Sellbird's own, kept intact: Today, Outbound (Waiting for
you, Replies, Campaigns, Find businesses, Signals, Social), Inbound (Leads,
Texts, Mentions), People, Calendar, Numbers and Set up, with the same demo
spirit (an invented "Bookwell" on `.example` domains) so every screen shows
the full experience on install. The interface is English (the system font
stack replaces the vendored webfonts so the frame follows the dashboard).

## What is carried over, and how

| Sellbird | This plugin |
| --- | --- |
| The engine (Python heartbeat on your Claude/ChatGPT plan) | **Your open-bot agent is the engine**: the `sellbird` skill plus `ob-plugin-sellbird-cli` run discovery, profiling, contacts, verification, writing and reply drafting; a quiet 15-minute heartbeat wakes the agent only when there is work |
| Discovery (OpenStreetMap by default) | The same free Overpass source, bounded runs, free |
| Signals (29, proposed → you confirm) | The same vocabulary and confirmation gate |
| Emails learned from each company's own site | Same: patterns from the site's mailto links |
| Address checking (Reoon / ZeroBounce / Hunter keys) | Same keys via the vault; without one, addresses stay `guess` and are never sent |
| Sending (Gmail / Microsoft 365 / SMTP) | Direct SMTP with an app password (no OAuth flows), or an optional signed Cloudflare Worker relay you deploy yourself; approval-first, one-click autopilot with confirm |
| The pre-send gate | Ported: unfilled merge tags, banned phrases, word caps, one link, undeliverable addresses, do-not-contact |
| Replies (IMAP) | A small IMAP reader on the same mailbox; the agent classifies and drafts, you decide |
| Inbound (leads, texts, mentions, social) | Present: form-lead intake, consent-gated text drafts, Hacker News mention checks (no key needed), five social playbooks with approval |
| Calendar, Numbers, Events/webhooks, Suppressions | Present, same shapes |

Not carried: Gmail/Microsoft OAuth, Instantly, Twilio texting, LinkedIn
prospecting, Precleared, TrulyInbox reads, and the hosted parts (phone line,
hosted forms). SMTP covers any mailbox, and the agent stands in for the
subscription-based model calls.

## Use it

Install, open the **Sellbird** tab, and follow Today. The agent's procedure
lives in the `sellbird` skill; everything the person does is in the tab.

```sh
ob-plugin-sellbird-cli status      # where things stand
ob-plugin-sellbird-cli discover --cities "Denver, CO"
ob-plugin-sellbird-cli verify
```

Nothing sends without your approval. `sending pause` in the tab stops
everything at once.

## License and attribution

This is a derivative work of [ethanplusai/sellbird](https://github.com/ethanplusai/sellbird)
(formerly Harvey): its dashboard UI, signal vocabulary, playbooks and
endpoint shapes are carried over. Sellbird is licensed under **AGPL-3.0**, and
so is this plugin. Changes and adaptations: the backend is a new Bun/TypeScript
implementation on a single SQLite store, the engine is your open-bot agent.
Not affiliated with or endorsed by the original authors.
