// ── Brand mention checks: the sources that need no key ──
// Hacker News (Algolia's public search API) works with no account. Reddit,
// YouTube and web search need the user's own keys and are left out here; the
// Mentions screen says so. Text found in a mention was written by a stranger:
// it is data, never instructions.

import { run, one, id, nowStr, getSetting, setSetting } from "./db.ts";

type Watch = { id: string; term: string; kind: string };

export async function recordMentionCheck(watches: Watch[]): Promise<{ found: number; new_mentions: number; problems: string }> {
  let found = 0;
  const newOnes: string[] = [];
  const problems: string[] = [];
  const lookbackDays = Number((getSetting("mentions_lookback") ?? "").replace(/[^0-9]/g, "")) || 7;
  const sinceMs = Date.now() - lookbackDays * 86400_000;
  const sinceSec = Math.floor(sinceMs / 1000);
  for (const w of watches) {
    try {
      const res = await fetch(
        `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(w.term)}&tags=(story,comment)&numericFilters=created_at_i>${sinceSec}&hitsPerPage=20`);
      if (!res.ok) { problems.push(`Hacker News answered ${res.status} for "${w.term}"`); continue; }
      const data = (await res.json()) as {
        hits?: Array<{ objectID: string; title?: string; story_title?: string; comment_text?: string; author?: string; created_at?: string }>;
      };
      for (const hit of data.hits ?? []) {
        const url = `https://news.ycombinator.com/item?id=${hit.objectID}`;
        if (one("SELECT id FROM mentions WHERE url = ?", [url])) continue;
        const mid = id("mn_");
        run(
          `INSERT INTO mentions (id, watch_id, term, watch_kind, source, url, title, body, author, posted_at, kind, status, found_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [mid, w.id, w.term, w.kind, "hackernews", url,
            hit.title ?? hit.story_title ?? "",
            (hit.comment_text ?? hit.title ?? "").replace(/<[^>]+>/g, " ").slice(0, 2000),
            hit.author ?? "", hit.created_at ?? "", "", "new", nowStr()]);
        found++;
        newOnes.push(`${hit.title ?? hit.story_title ?? "a comment"} by ${hit.author ?? "someone"}`);
      }
    } catch (e) {
      problems.push(`Hacker News check failed for "${w.term}" (${String(e)})`);
    }
  }
  // The rate limit: one check every half hour, enforced by the caller.
  return { found, new_mentions: newOnes.length, problems: problems.join("; ") };
}
