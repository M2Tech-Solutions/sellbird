// ── One throwaway store for the whole bun-test process ──
// db.ts pins DATA_DIR at first import and bun runs all test files in one
// process, so the temp path is decided exactly once here. Both store-using
// suites call testStore() before importing server code; the last one calls
// cleanupTestStore(). A guard refuses to run against the real store.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let tmp = "";

export function testStore(): string {
  if (!tmp) {
    tmp = mkdtempSync(join(tmpdir(), "sellbird-test-"));
    process.env.OPEN_BOT_PAGES_DATA = tmp;
  }
  const dir = String(process.env.OPEN_BOT_PAGES_DATA ?? "");
  if (!dir.startsWith(tmpdir())) {
    throw new Error("refusing to run tests against a non-temp store: " + dir);
  }
  return tmp;
}

export function cleanupTestStore(): void {
  if (!tmp) return;
  const dir = String(process.env.OPEN_BOT_PAGES_DATA ?? "");
  if (dir === tmp) {
    try { rmSync(tmp, { recursive: true, force: true }); } catch { /* temp */ }
  }
  tmp = "";
}
