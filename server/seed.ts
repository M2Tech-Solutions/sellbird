// ── The invented demo (seeded once, on the very first start) ──
// The same spirit as the project's demo screenshots: "Bookwell" selling
// online booking to roofers, dental practices and HVAC shops, on .example
// and .test domains, with invented people. Nothing here is a real person or
// business, and nothing sends: demo addresses are undeliverable by design.

import {
  run, one, id, nowStr, daysAgoStr, logAction, setSetting,
} from "./db.ts";
import { defaultConfig, saveConfig, loadConfig } from "./config.ts";

const P = (first: string, last: string, email: string, title: string, opts: Record<string, unknown> = {}) => ({
  first, last, email, title, ...opts,
});

export function seedDemo(): void {
  // ── Companies ──
  const C = (name: string, domain: string, industry: string, location: string, description: string,
             extra: Record<string, unknown> = {}) => {
    const cid = id("co_");
    run(
      `INSERT INTO companies (id, name, domain, website, description, industry, company_size, location,
        source, external_id, phone, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [cid, name, domain, domain ? `https://${domain}` : "", description, industry,
        extra.size ?? "2-10", location, extra.source ?? "osm", extra.external_id ?? `osm:demo/${cid}`,
        extra.phone ?? "", daysAgoStr(extra.age_days ?? 10), nowStr()],
    );
    return cid;
  };

  const highline = C("Highline Roofing", "highlineroofing.example", "Roofing contractor", "Denver, CO",
    "Family roofing company serving the front range since 1998. Storm repair, re-roofs and gutters.",
    { age_days: 13, phone: "+1 555 0101", size: "5-15" });
  const harbor = C("Harbor Dental Studio", "harbordental.example", "Dental practice", "Boulder, CO",
    "Two-chair dental studio focused on preventive care. Booking by phone only.",
    { age_days: 12, phone: "+1 555 0102" });
  const phoenix = C("Phoenix HVAC", "phoenixhvac.test", "HVAC contractor", "Denver, CO",
    "Heating and cooling service and installation. Dispatches five trucks across the metro.",
    { age_days: 11, phone: "+1 555 0103" });
  const cedar = C("Cedar & Stone Interiors", "", "Interior design", "Fort Collins, CO",
    "Boutique interior design studio. Works by referral; found on the map listing only.",
    { age_days: 10, source: "osm", size: "1-2" });
  const bluepeak = C("Bluepeak Plumbing", "bluepeakplumbing.example", "Plumbing", "Lakewood, CO",
    "24-hour plumbing repairs and remodels. Same owner since 2009.",
    { age_days: 9, phone: "+1 555 0105" });
  const maple = C("Maple Dental Care", "mapledental.test", "Dental practice", "Denver, CO",
    "Neighborhood dental office with evening hours.",
    { age_days: 8 });
  const summit = C("Summit Exteriors", "summitexteriors.example", "Roofing contractor", "Colorado Springs, CO",
    "Roofing and siding contractor; insurance-claim specialists.",
    { age_days: 7 });
  const riverbend = C("Riverbend HVAC", "riverbendhvac.example", "HVAC contractor", "Boulder, CO",
    "Residential HVAC maintenance plans and installs.",
    { age_days: 6 });
  const goldleaf = C("Goldleaf Dental", "goldleafdental.test", "Dental practice", "Denver, CO",
    "Modern practice with online booking and a marketing agency on retainer.",
    { age_days: 6 });
  const northgate = C("Northgate Contractors", "northgate.example", "General contractor", "Denver, CO",
    "Remodels and additions. One office manager, three crews.",
    { age_days: 5 });
  const larkspur = C("Larkspur Dental", "larkspur.example", "Dental practice", "Longmont, CO",
    "Family dental practice, two locations.",
    { age_days: 4 });
  const truenorth = C("True North Roofing", "truenorthroofing.test", "Roofing contractor", "Westminster, CO",
    "Roof replacement and repair, mostly residential.",
    { age_days: 3 });

  // ── Prospects ──
  const people = [
    P("Elena", "Park", "elena.park@harbordental.example", "Owner", { c: harbor, status: "replied", stage: "talking", score: 86, email_status: "verified", notes: "Books by phone only; two chairs; evening slots free — booking gaps after 5pm.", deal: 4800, step: "Trial call Thursday" }),
    P("Marcus", "Webb", "mwebb@phoenixhvac.test", "Owner / Operator", { c: phoenix, status: "meeting", stage: "meeting_booked", score: 91, email_status: "verified", notes: "Hiring a second dispatcher — phones can't keep up; no after-hours booking.", deal: 7200 }),
    P("Priya", "Nair", "priya@highlineroofing.example", "Owner", { c: highline, status: "replied", stage: "talking", score: 78, email_status: "verified", notes: "Running Google Ads but the site has no booking — paid clicks land on a contact form.", deal: 5200 }),
    P("Dan", "Okafor", "dan@bluepeakplumbing.example", "Owner", { c: bluepeak, status: "contacted", stage: "new", score: 64, email_status: "risky", notes: "Catch-all domain; pattern learned from the site's mailto." }),
    P("Sarah", "Lindqvist", "sarah.lindqvist@mapledental.test", "Practice Manager", { c: maple, status: "contacted", stage: "new", score: 71, email_status: "verified", notes: "Evening hours advertised; no online booking anywhere on the site." }),
    P("Tom", "Ruiz", "tom.ruiz@summitexteriors.example", "Owner", { c: summit, status: "queued", score: 58, email_status: "guess", notes: "Insurance-claim season; site lists only a phone number." }),
    P("Alicia", "Fontaine", "alicia@riverbendhvac.example", "Office Manager", { c: riverbend, status: "queued", score: 66, email_status: "guess", notes: "Maintenance plans sold by phone; site has a contact form only." }),
    P("Ravi", "Patel", "rpatel@goldleafdental.test", "Owner", { c: goldleaf, status: "opted_out", stage: "lost", score: 40, email_status: "verified", notes: "Already books online; asked not to be emailed again." }),
    P("Grace", "Nkemelu", "grace@northgate.example", "Office Manager", { c: northgate, status: "queued", score: 61, email_status: "guess", notes: "Three crews, one office manager — scheduling by spreadsheet." }),
    P("Julia", "Moreau", "jmoreau@larkspur.example", "Owner", { c: larkspur, status: "queued", score: 69, email_status: "risky", notes: "Two locations share one phone line; site has no booking." }),
    P("Owen", "Blackwood", "owen@truenorthroofing.test", "Owner", { c: truenorth, status: "queued", score: 57, email_status: "guess", notes: "Site is a one-pager with a phone number." }),
    P("Nadia", "Sergeeva", "nadia@highlineroofing.example", "Office Manager", { c: highline, status: "contacted", stage: "new", score: 55, email_status: "guess", notes: "Second contact at the same company; steps stop when Priya replies." }),
  ];
  const pids: Record<string, string> = {};
  for (const p of people) {
    const pid = id("p_");
    pids[p.first] = pid;
    const company = one<{ name: string; industry: string; company_size: string }>(
      "SELECT name, industry, company_size FROM companies WHERE id = ?", [p.c]);
    run(
      `INSERT INTO prospects (id, company_id, first_name, last_name, email, title, source, status, score,
        personalization_notes, company, industry, company_size, email_status, stage, lead_source,
        deal_value, next_step, deal_notes, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [pid, p.c, p.first, p.last, p.email, p.title, "site", p.status, p.score, p.notes,
        company?.name ?? "", company?.industry ?? "", company?.company_size ?? "", p.email_status ?? "guess",
        p.stage ?? "new", "cold_email", p.deal ?? 0, p.step ?? "",
        p.deal ? "Owner sounded keen on the trial; follow up after the pilot." : "",
        daysAgoStr(11), nowStr()],
    );
  }

  // ── Campaigns ──
  const camp1 = id("c_"), camp2 = id("c_");
  const seq = (step: string, wait: string) => ({ step, wait });
  run(`INSERT INTO campaigns (id, name, channel, sequence_json, prospect_ids_json, status, created_at)
       VALUES (?,?,?,?,?,?,?)`,
    [camp1, "Harbor Dental — booking pilot", "email",
      JSON.stringify([seq("First email — the evening booking gap", "day 0"), seq("Follow-up — the phone tag cost", "day 3"), seq("Short breakup", "day 6")]),
      JSON.stringify([pids.Elena, pids.Marcus, pids.Priya, pids.Sarah, pids.Dan].filter(Boolean)),
      "active", daysAgoStr(9)]);
  run(`INSERT INTO campaigns (id, name, channel, sequence_json, prospect_ids_json, status, created_at)
       VALUES (?,?,?,?,?,?,?)`,
    [camp2, "Roofers — spring storm season", "email",
      JSON.stringify([seq("First email — paid clicks with nowhere to book", "day 0"), seq("Follow-up — the after-hours form", "day 3")]),
      JSON.stringify([pids.Tom, pids.Alicia, pids.Grace, pids.Julia, pids.Owen, pids.Nadia].filter(Boolean)),
      "active", daysAgoStr(6)]);

  // ── Outbox ──
  const ob = (campaign: string, pid: string, email: string, step: number, subject: string, body: string,
              status: string, extra: Record<string, unknown> = {}) => {
    run(
      `INSERT INTO outbox (id, campaign_id, prospect_id, step, kind, to_email, subject, body, status,
        send_at, sent_at, error, approved_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id("ob_"), campaign, pid, step, extra.kind ?? "sequence", email, subject, body, status,
        extra.send_at ?? null, extra.sent_at ?? null, extra.error ?? "", extra.approved_by ?? "",
        extra.created_at ?? daysAgoStr(5), nowStr()],
    );
  };
  const footer = "— Sam, Bookwell\n\nNot interested? Just let me know and I won't email you again.\nBookwell, 123 Demo Street, Montreal (Quebec) H0H 0H0";

  ob(camp1, pids.Elena, "elena.park@harbordental.example", 1,
    "Booking after 5pm at Harbor Dental",
    "Hi Elena,\n\nHarbor Dental's site says to call to book — which works great until 5pm, when I guess the phones go quiet and the evening questions start.\n\nBookwell puts a real booking calendar on your site in an afternoon. Patients pick a slot; you stop playing phone tag.\n\nIf it helps, I'll set one up on your site for a two-week trial — no card, no setup fee. Worst case you take it off.\n\nWorth a look?\n\nSam",
    "sent", { sent_at: daysAgoStr(8, 15), created_at: daysAgoStr(8, 14), approved_by: "you" });
  ob(camp1, pids.Marcus, "mwebb@phoenixhvac.test", 1,
    "Dispatch phones at Phoenix HVAC",
    "Hi Marcus,\n\nYou're hiring a second dispatcher — which usually means the phones, not the trucks, are the bottleneck.\n\nBookwell lets customers book their own service windows online, so the dispatcher handles the exceptions instead of every call. Five trucks run on it today.\n\nI can wire one up on your site for a free two-week trial this week.\n\nOpen to it?\n\nSam",
    "sent", { sent_at: daysAgoStr(7, 16), created_at: daysAgoStr(7, 15), approved_by: "you" });
  ob(camp1, pids.Priya, "priya@highlineroofing.example", 1,
    "Your Google Ads land on a contact form",
    "Hi Priya,\n\nHighline is running Google Ads right now — and every paid click lands on a contact form that waits for a callback.\n\nBookwell adds a booking calendar to the same page, so a homeowner can pick a roof-inspection slot before they click away. Ads keep paying; the site starts converting them.\n\nTwo-week trial, I'll set it up myself.\n\nWant the link?\n\nSam",
    "sent", { sent_at: daysAgoStr(6, 17), created_at: daysAgoStr(6, 16), approved_by: "you" });
  ob(camp1, pids.Sarah, "sarah.lindqvist@mapledental.test", 1,
    "Evening slots nobody can book",
    "Hi Sarah,\n\nMaple Dental advertises evening hours — but the site can't book one. Anyone checking after work finds a phone number and office hours that just closed.\n\nBookwell puts a real calendar on your site: patients pick an evening slot, you get the confirmation, nobody plays phone tag.\n\nI'll set it up free for two weeks. If it doesn't book anyone, take it off.\n\nBest,\nSam",
    "sent", { sent_at: daysAgoStr(4, 15), created_at: daysAgoStr(4, 14), approved_by: "you" });
  ob(camp1, pids.Dan, "dan@bluepeakplumbing.example", 1,
    "Bluepeak after hours",
    "Hi Dan,\n\nBluepeak answers 24 hours — but the website's only door is a contact form nobody reads at 2am.\n\nBookwell adds online booking: an emergency slot at 3am, a remodel consult at noon, straight into your calendar.\n\nTwo-week trial, no card.\n\nSam",
    "sent", { sent_at: daysAgoStr(3, 18), created_at: daysAgoStr(3, 17), approved_by: "you" });
  ob(camp2, pids.Tom, "tom.ruiz@summitexteriors.example", 1,
    "Storm season bookings at Summit",
    "Hi Tom,\n\nStorm season fills Summit's phone lines fast. Bookwell lets homeowners book a roof inspection online, so the office does the paperwork, not the scheduling.\n\nTwo-week trial, I'll set it up.\n\nSam",
    "pending_review", { send_at: daysAgoStr(-1, 10), created_at: daysAgoStr(1, 9) });
  ob(camp2, pids.Alicia, "alicia@riverbendhvac.example", 1,
    "Maintenance plans that renew themselves",
    "Hi Alicia,\n\nRiverbend's maintenance plans are sold by phone, one call at a time. Bookwell adds a booking calendar to your site — homeowners pick a tune-up slot, the plan renews itself.\n\nTwo-week trial, free setup.\n\nSam",
    "pending_review", { send_at: daysAgoStr(-1, 11), created_at: daysAgoStr(1, 10) });
  ob("", pids.Julia, "jmoreau@larkspur.example", 1,
    "Two locations, one phone line",
    "Hi Julia,\n\nLarkspur's two locations share one phone line — which means phone tag between them and the patients. Bookwell gives each location its own booking calendar on the site you already have.\n\nTwo-week trial, no card.\n\nSam",
    "pending_review", { send_at: daysAgoStr(-2, 9), created_at: daysAgoStr(0, 8) });
  ob(camp1, pids.Nadia, "nadia@highlineroofing.example", 1,
    "Highline's site booking",
    "Hi Nadia,\n\nQuick note: Bookwell adds a booking calendar to Highline's site, so homeowners pick inspection slots themselves instead of waiting on a callback.\n\nTwo-week trial, I'll set it up.\n\nSam",
    "pending_review", { send_at: daysAgoStr(-2, 14), created_at: daysAgoStr(0, 13) });
  ob(camp1, pids.Grace, "grace@northgate.example", 1,
    "Scheduling at Northgate",
    "Hi Grace,\n\nNorthgate runs three crews off a spreadsheet — which works until two clients want the same Tuesday.\n\nBookwell lets clients book their own walk-through slots into the calendar you already use.\n\nTwo-week trial.\n\nSam",
    "sent", { sent_at: daysAgoStr(2, 19), created_at: daysAgoStr(2, 18), approved_by: "you" });

  // Reply drafts waiting for approval (kind=reply, tied to conversations)
  const convo1 = id("cv_"), convo2 = id("cv_"), convo3 = id("cv_"), convo4 = id("cv_");
  const ob1body = "Hi Elena,\n\nHarbor Dental's site says to call to book — which works great until 5pm, when I guess the phones go quiet and the evening questions start.\n\nBookwell puts a real booking calendar on your site in an afternoon. Patients pick a slot; you stop playing phone tag.\n\nIf it helps, I'll set one up on your site for a two-week trial — no card, no setup fee. Worst case you take it off.\n\nWorth a look?\n\nSam";

  const thread1 = [
    { sender: "you", content: ob1body, timestamp: daysAgoStr(8, 15) },
    { sender: "prospect", content: "Hi Sam — this actually hit at the right time. We keep losing the 5-7pm window. What does the trial involve on our end? Elena", timestamp: daysAgoStr(6, 20) },
  ];

  const thread2 = [
    { sender: "you", content: "Hi Priya,\n\nHighline is running Google Ads right now — and every paid click lands on a contact form that waits for a callback.\n\nBookwell adds a booking calendar to the same page, so a homeowner can pick a roof-inspection slot before they click away. Ads keep paying; the site starts converting them.\n\nTwo-week trial, I'll set it up myself.\n\nWant the link?\n\nSam", timestamp: daysAgoStr(6, 17) },
    { sender: "prospect", content: "We already have a CRM with scheduling, thanks. Won't this duplicate it?", timestamp: daysAgoStr(4, 22) },
  ];

  run(`INSERT INTO conversations (id, prospect_id, campaign_id, channel, thread_json, intent, stage, status, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [convo1, pids.Elena, camp1, "email", JSON.stringify(thread1), "interested", "presenting", "open", daysAgoStr(6, 20), daysAgoStr(6, 20)]);
  run(`INSERT INTO conversations (id, prospect_id, campaign_id, channel, thread_json, intent, stage, status, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [convo2, pids.Priya, camp1, "email", JSON.stringify(thread2), "objection", "qualifying", "open", daysAgoStr(4, 22), daysAgoStr(4, 22)]);
  run(`INSERT INTO outbox (id, campaign_id, prospect_id, conversation_id, step, kind, to_email, subject, body, status, send_at, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id("ob_"), camp1, pids.Elena, convo1, 0, "reply", "elena.park@harbordental.example",
      "Re: Booking after 5pm at Harbor Dental",
      "Hi Elena,\n\nAlmost nothing — I add a small booking widget to your site and link it to a two-week trial calendar. Your front desk keeps working exactly as it does; the calendar just catches what the phone misses.\n\nI can have it live by Thursday if that works. Shall I?\n\nSam\n\nNot interested? Just let me know and I won't email you again.",
      "pending_review", daysAgoStr(-0, 9), daysAgoStr(0, 8), nowStr()]);
  run(`INSERT INTO outbox (id, campaign_id, prospect_id, conversation_id, step, kind, to_email, subject, body, status, send_at, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id("ob_"), camp1, pids.Priya, convo2, 0, "reply", "priya@highlineroofing.example",
      "Re: Your Google Ads land on a contact form",
      "Hi Priya,\n\nFair question — it doesn't replace the CRM. Bookwell sits on the public site: homeowners book an inspection slot without calling. The booking lands in the CRM you already use, as a regular appointment.\n\nIf your CRM already takes public bookings, I'll say so and leave you alone. Does it?\n\nSam\n\nNot interested? Just let me know and I won't email you again.",
      "pending_review", daysAgoStr(-0, 10), daysAgoStr(0, 9), nowStr()]);

  // A booked meeting (Phoenix HVAC)
  const thread3 = [
    { sender: "you", content: "Hi Marcus,\n\nYou're hiring a second dispatcher — which usually means the phones, not the trucks, are the bottleneck.\n\nBookwell lets customers book their own service windows online, so the dispatcher handles the exceptions instead of every call. Five trucks run on it today.\n\nI can wire one up on your site for a free two-week trial this week.\n\nOpen to it?\n\nSam", timestamp: daysAgoStr(7, 16) },
    { sender: "prospect", content: "This is exactly the problem. Can we talk Thursday afternoon? — Marcus", timestamp: daysAgoStr(5, 21) },
  ];
  run(`INSERT INTO conversations (id, prospect_id, campaign_id, channel, thread_json, intent, stage, status, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [convo3, pids.Marcus, camp1, "email", JSON.stringify(thread3), "meeting_request", "negotiating", "closed", daysAgoStr(5, 21), daysAgoStr(5, 21)]);
  run(`INSERT INTO meetings (id, prospect_id, starts_at, note, recorded_by, status, created_at)
       VALUES (?,?,?,?,?,?,?)`,
    [id("m_"), pids.Marcus, "", "Marcus asked for Thursday afternoon — call to confirm the hour.", "sellbird", "booked", daysAgoStr(5, 21)]);

  // One conversation handed to a human
  const thread4 = [
    { sender: "you", content: "Hi Dan,\n\nBluepeak answers 24 hours — but the website's only door is a contact form nobody reads at 2am.\n\nBookwell adds online booking: an emergency slot at 3am, a remodel consult at noon, straight into your calendar.\n\nTwo-week trial, no card.\n\nSam", timestamp: daysAgoStr(3, 18) },
    { sender: "prospect", content: "Sure — but can you also quote me a full repipe of a 1974 two-storey? My brother-in-law is a plumber too and said you'd know what that means. If you do, call my cell tonight after 9. Also what's your policy on lifetime warranties, asking for a friend who is a lawyer.", timestamp: daysAgoStr(1, 23) },
  ];
  run(`INSERT INTO conversations (id, prospect_id, campaign_id, channel, thread_json, intent, stage, status, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [convo4, pids.Dan, camp1, "email", JSON.stringify(thread4), "escalated", "qualifying", "needs_human", daysAgoStr(1, 23), daysAgoStr(1, 23)]);

  // Stage events
  const se = (pid: string, from: string, to: string, by: string, reason: string, days: number) =>
    run("INSERT INTO stage_events (id, prospect_id, from_stage, to_stage, changed_by, reason, created_at) VALUES (?,?,?,?,?,?,?)",
      [id("se_"), pid, from, to, by, reason, daysAgoStr(days, 15)]);
  se(pids.Elena, "new", "talking", "sellbird", "replied to the first email", 6);
  se(pids.Priya, "new", "talking", "sellbird", "replied with an objection", 4);
  se(pids.Marcus, "new", "talking", "sellbird", "replied asking to meet", 5);
  se(pids.Marcus, "talking", "meeting_booked", "you", "Thursday afternoon call agreed", 5);
  se(pids.Dan, "new", "talking", "sellbird", "replied", 1);
  se(pids.Ravi, "talking", "lost", "sellbird", "opted out", 3);

  // Observations (profile + discovery signals)
  const obs = (company: string, code: string, num: number | null, text: string, days: number, evidence = "") =>
    run("INSERT INTO observations (id, company_id, signal_code, collector, value_num, value_text, evidence_url, observed_at, run_id) VALUES (?,?,?,?,?,?,?,?,?)",
      [id("o_"), company, code, "profile", num, text, evidence, daysAgoStr(days, 11), ""]);
  obs(harbor, "NO_ONLINE_BOOKING", 1, "yes", 8, "https://harbordental.example");
  obs(harbor, "INCUMBENT_AGENCY", null, "Bright Pixel Studio (site footer)", 8);
  obs(harbor, "TECH_STACK", null, "WordPress", 8);
  obs(harbor, "REVIEW_RATING", 4.6, "", 12);
  obs(phoenix, "HIRING_ROLE", null, "Dispatcher / Office Coordinator", 9);
  obs(phoenix, "NO_ONLINE_BOOKING", 1, "yes", 9);
  obs(phoenix, "TECH_STACK", null, "Squarespace", 9);
  obs(highline, "RUNNING_GOOGLE_ADS", 1, "yes", 10);
  obs(highline, "NO_ONLINE_BOOKING", 1, "yes", 10);
  obs(highline, "TECH_STACK", null, "Wix", 10);
  obs(cedar, "NO_WEBSITE", 1, "yes", 7);
  obs(bluepeak, "NO_ONLINE_BOOKING", 1, "yes", 9);
  obs(bluepeak, "UNCLAIMED_LISTING", 1, "yes", 12);
  obs(maple, "NO_ONLINE_BOOKING", 1, "yes", 8);
  obs(summit, "TECH_STACK", null, "GoDaddy Website Builder", 7);
  obs(riverbend, "NO_ONLINE_BOOKING", 1, "yes", 6);
  obs(goldleaf, "NO_ONLINE_BOOKING", 0, "no", 6);
  obs(goldleaf, "TECH_STACK", null, "Teethspar", 6);
  obs(northgate, "NO_ONLINE_BOOKING", 1, "yes", 5);
  obs(larkspur, "NO_ONLINE_BOOKING", 1, "yes", 4);
  obs(truenorth, "NO_ONLINE_BOOKING", 1, "yes", 3);

  for (const [cid, checked] of [[harbor, 8], [phoenix, 9], [highline, 10], [bluepeak, 9], [maple, 8], [summit, 7], [riverbend, 6], [goldleaf, 6], [northgate, 5], [larkspur, 4], [truenorth, 3]] as Array<[string, number]>)
    run("UPDATE companies SET profile_checked_at = ?, prospects_checked_at = ? WHERE id = ?",
      [daysAgoStr(checked, 11), daysAgoStr(checked, 12), cid]);
  run("UPDATE companies SET prospects_checked_at = NULL WHERE id = ?", [cedar]);

  // Signal statuses: the free ones confirmed, rank ones still proposed
  const confirmed = ["NO_ONLINE_BOOKING", "INCUMBENT_AGENCY", "TECH_STACK", "HIRING_ROLE",
    "RUNNING_GOOGLE_ADS", "NO_WEBSITE", "REVIEW_RATING", "UNCLAIMED_LISTING", "FOUND_IN_SERP", "EMAIL_STATUS"];
  run(`UPDATE signal_codes SET status = 'confirmed' WHERE code IN (${confirmed.map(() => "?").join(",")})`, confirmed);

  // Runs
  const rn = (stage: string, provider: string, records: number, cost: number, days: number, status = "completed") =>
    run("INSERT INTO runs (id, stage, status, provider, records, cost_usd, params_json, started_at, ended_at) VALUES (?,?,?,?,?,?,?,?,?)",
      [id("r_"), stage, status, provider, records, cost, "{}", daysAgoStr(days, 10), daysAgoStr(days, 11)]);
  rn("discover", "osm", 12, 0, 13);
  rn("profile", "", 11, 0, 12);
  rn("contacts", "", 11, 0, 12);

  // Leads
  const lead1 = id("l_"), lead2 = id("l_");
  run(`INSERT INTO leads (id, prospect_id, source, via, form_name, email, phone, name, message, fields_json, status, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [lead1, "", "form", "you", "Website contact form", "karen.w@example.com", "", "Karen Walsh",
      "Hi — do you work with solo dental practices? I just took over a practice in Aurora and the booking situation is a disaster. What does it cost?",
      "{}", "new", daysAgoStr(1, 9)]);
  run(`INSERT INTO leads (id, prospect_id, source, via, form_name, email, phone, name, message, fields_json, status, note, outbox_id, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [lead2, "", "form", "you", "Website contact form", "t.alvarez@example.net", "", "Tomás Alvarez",
      "Saw your demo — can it sync two calendars? We run an ortho clinic and a general practice on the same site.",
      "{}", "answered", "Answer drafted and approved; sent from the main mailbox.", "", daysAgoStr(4, 10)]);

  // Mentions
  const w1 = id("w_");
  run("INSERT INTO mention_watches (id, term, kind, active, added_by, created_at) VALUES (?,?,?,?,?,?)",
    [w1, "Bookwell", "brand", 1, "you", daysAgoStr(9, 10)]);
  const m1 = id("mn_"), m2 = id("mn_"), m3 = id("mn_");
  run(`INSERT INTO mentions (id, watch_id, term, watch_kind, source, url, title, body, author, posted_at, kind, status, reply, found_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [m1, w1, "Bookwell", "brand", "hackernews", "https://news.example.com/item?id=88123",
      "Ask HN: booking tools for trade businesses?",
      "Anyone using a lightweight booking tool for a trade business (roofing/HVAC)? Saw Bookwell mentioned in a newsletter, looks simple. Worth it?",
      "throwaway_dispatch", daysAgoStr(2, 14), "", "new", "", daysAgoStr(2, 16)]);
  run(`INSERT INTO mentions (id, watch_id, term, watch_kind, source, url, title, body, author, posted_at, kind, status, reply, found_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [m2, w1, "Bookwell", "brand", "reddit", "https://reddit.example.com/r/smallbusiness/comments/abc",
      "PSA: Bookwell added after-hours booking for my HVAC shop",
      "Set up Bookwell's calendar on our site last month. After-hours requests used to go to voicemail; now they book a slot. Small thing, big difference. Not affiliated, just happy.",
      "furnace_filter_guy", daysAgoStr(5, 19), "customer", "replied", "Thanks for the kind words — if you ever want the after-hours slots on the site header too, ping us and we'll wire it up.", daysAgoStr(5, 20)]);
  run(`INSERT INTO mentions (id, watch_id, term, watch_kind, source, url, title, body, author, posted_at, kind, status, found_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [m3, w1, "Bookwell", "brand", "news", "https://news.example.com/2026/12/local-software-roundup",
      "Local software roundup: five tools for service businesses",
      "Bookwell, the Montreal-made booking widget for trade businesses, added a two-week self-serve trial this month.",
      "", daysAgoStr(3, 9), "press", "noted", daysAgoStr(3, 10)]);

  // Social playbooks + one drafted post
  for (const [key, label] of [["tips", "Booking tips for trades"], ["casestudy", "Customer stories"], ["behindscenes", "Behind the scenes"]] as Array<[string, string]>)
    run("INSERT INTO social_playbooks (key, active, updated_at) VALUES (?,0,?)", [key, nowStr()]);
  run(`INSERT INTO social_posts (id, playbook, platform, body, media_note, status, drafted_by, created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
    [id("sp_"), "tips", "linkedin",
      "A roofer told me his best leads used to hit voicemail at 6pm.\n\nNow they book an inspection slot on his site at 11pm — while he sleeps.\n\nYou don't need more leads. You need the ones you already paid for to be able to say yes.",
      "No image needed; text-only post.", "pending_review", "agent", daysAgoStr(0, 8)]);

  // Suppressions (Ravi opted out)
  run("INSERT INTO suppressions (id, kind, value, reason, source, created_at) VALUES (?,?,?,?,?,?)",
    [id("s_"), "address", "rpatel@goldleafdental.test", "opt_out", "reply", daysAgoStr(3, 12)]);

  // Events
  run("INSERT INTO events (id, type, payload_json, created_at) VALUES (?,?,?,?)",
    [id("e_"), "reply.received", JSON.stringify({ prospect: "Priya Nair", company: "Highline Roofing", intent: "objection" }), daysAgoStr(4, 22)]);
  run("INSERT INTO events (id, type, payload_json, created_at) VALUES (?,?,?,?)",
    [id("e_"), "meeting.booked", JSON.stringify({ prospect: "Marcus Webb", company: "Phoenix HVAC" }), daysAgoStr(5, 21)]);
  run("INSERT INTO events (id, type, payload_json, created_at) VALUES (?,?,?,?)",
    [id("e_"), "reply.received", JSON.stringify({ prospect: "Elena Park", company: "Harbor Dental Studio", intent: "interested" }), daysAgoStr(6, 20)]);

  // Actions log
  logAction("discovery_run", "discover", { provider: "osm", companies: 12, cost_usd: 0 });
  logAction("campaign_written", "writer", { campaign: "Harbor Dental — booking pilot", emails: 5 });
  logAction("outbox_approved", "user", { count: 5 });
  logAction("reply_received", "handler", { from: "Elena Park", intent: "interested" });
  logAction("reply_received", "handler", { from: "Priya Nair", intent: "objection" });
  logAction("meeting_booked", "handler", { prospect: "Marcus Webb" });
  logAction("opt_out", "handler", { prospect: "Ravi Patel" });

  // Config: the demo's own trained state
  const cfg = defaultConfig();
  cfg.persona = { name: "Sam", company: "Bookwell", role: "Founder", email: "sam@bookwell.example", tone: "plain, specific, no hype" };
  cfg.product = {
    name: "Bookwell",
    description: "Online booking for trade businesses: a booking calendar on the company's own site so customers pick slots instead of playing phone tag.",
    pricing: "$29/mo per location",
    key_benefits: ["Customers book themselves, 24/7", "Installs on the site you already have, in an afternoon", "Two-week trial, no card", "Works with the calendar you use"],
    objection_responses: {
      "too expensive": "One missed booking usually costs more than a year of Bookwell.",
      "already have a solution": "If your CRM already takes public bookings, I'll say so and leave you alone. Does it?",
      "not interested": "Fair enough — mind if I check back before storm season?",
    },
    offer: { primary: "$29/mo per location", entry: "a free two-week trial on their own site, set up for them",
      goal: "book_call", booking_method: "calendar_link", booking_url: "https://cal.bookwell.example/sam/trial",
      meeting_duration: "15 minutes", meeting_owner: "Sam" },
  };
  cfg.icp = { industries: ["Roofing contractor", "Dental practice", "HVAC contractor", "Plumbing"],
    company_size: "1-20", titles: ["Owner", "Practice Manager", "Office Manager"], geography: ["Colorado"],
    hiring_signals: ["dispatcher", "office coordinator", "office manager"] };
  cfg.compliance = { postal_address: "123 Demo Street, Montreal (Quebec) H0H 0H0",
    opt_out_line: "Not interested? Just let me know and I won't email you again.", do_not_contact: ["competitor.example"] };
  cfg.inbound.form_senders = ["forms@example.com"];
  cfg.knowledge = "# Product knowledge (demo)\n\nBookwell adds a booking calendar to a business's own website. Demo training text — replace it with yours from Your company.\n\n- Installs in an afternoon on any site\n- Works with Google Calendar and Outlook\n- After-hours bookings are the headline win for trades";
  cfg.competitors = "# Competitive intel (demo)\n\n- Scheduling suites (the CRMs): heavy, sales-led, priced per seat\n- Standalone booking pages: separate site, separate login\n- Bookwell: lives on the company's own site, one widget";
  saveConfig(cfg);
  saveConfig(loadConfig()); // normalize once through the loader
  setSetting("finding_sources_choice", "");
  setSetting("discovery_provider", "osm");
  setSetting("sending_paused", "");
  setSetting("agent_access", "");
  setSetting("demo", "1");
}
