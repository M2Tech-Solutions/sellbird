// ── The heartbeat cron script: quiet unless new work appears ──
// The manifest's script runs against a stub CLI in a temp HOME so the
// guard's silence contract is tested exactly as it ships.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "sellbird-cron-"));
const bin = join(tmp, "bin");
const home = join(tmp, "home");
mkdirSync(bin, { recursive: true });
mkdirSync(home, { recursive: true });

const manifest = JSON.parse(readFileSync(new URL("./open-bot.plugin.json", import.meta.url), "utf8")) as {
  cron?: Array<{ name: string; script?: string }>;
};
const script = manifest.cron?.find((c) => c.name === "sellbird-heartbeat")?.script ?? "";

function stubCli(output: string, exitCode = 0): void {
  const path = join(bin, "ob-plugin-sellbird-cli");
  writeFileSync(path, `#!/bin/bash\nprintf '%s\\n' '${output.replace(/'/g, "")}'\nexit ${exitCode}\n`);
  chmodSync(path, 0o755);
}

function runScript(): { code: number; out: string } {
  const proc = Bun.spawnSync(["bash", "-c", script], {
    cwd: tmp, stdout: "pipe", stderr: "pipe",
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: home },
  });
  return {
    code: proc.exitCode,
    out: new TextDecoder().decode(proc.stdout),
  };
}

afterAll(() => {
  try { rmSync(tmp, { recursive: true, force: true }); } catch { /* temp */ }
});

describe("the sellbird heartbeat guard", () => {
  test("the manifest ships a script", () => {
    expect(script).toContain("sellbird-heartbeat.state");
  });

  test("no work: silent, state untouched", () => {
    stubCli("");
    const r = runScript();
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe("");
  });

  test("new work wakes the agent with the marker", () => {
    stubCli("[cron-agent] Sellbird work waiting:\n- 3 verified contact(s) with no campaign");
    const r = runScript();
    expect(r.code).toBe(0);
    expect(r.out).toContain("[cron-agent]");
    expect(r.out).toContain("no campaign");
  });

  test("the same work stays silent the second time", () => {
    const r = runScript();
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe("");
  });

  test("changed work re-emits", () => {
    stubCli("[cron-agent] Sellbird work waiting:\n- 3 verified contact(s) with no campaign\n- 1 new lead with no answer");
    const r = runScript();
    expect(r.out).toContain("[cron-agent]");
    expect(r.out).toContain("new lead");
  });

  test("work done: the seen-state file is cleared, so identical work can re-fire", () => {
    stubCli("[cron-agent] Sellbird work waiting:\n- 3 verified contact(s) with no campaign");
    runScript(); // emits, state saved
    stubCli(""); // work handled: quiet run
    const r = runScript();
    expect(r.code).toBe(0);
    const stateExists = Bun.spawnSync(["bash", "-c", `test -f "$HOME/.open-bot/sellbird-heartbeat.state" && echo yes || echo no`], {
      cwd: tmp, env: { PATH: `${bin}:${process.env.PATH}`, HOME: home },
    }).stdout.toString().trim();
    expect(stateExists).toBe("no");
    // The same signature later fires again.
    stubCli("[cron-agent] Sellbird work waiting:\n- 3 verified contact(s) with no campaign");
    const r2 = runScript();
    expect(r2.out).toContain("[cron-agent]");
  });

  test("a failing check exits nonzero without advancing state", () => {
    // Start from a clean slate: the previous test's last run saved state.
    Bun.spawnSync(["bash", "-c", 'rm -f "$HOME/.open-bot/sellbird-heartbeat.state"'],
      { cwd: tmp, env: { PATH: `${bin}:${process.env.PATH}`, HOME: home } });
    stubCli("", 1);
    const r = runScript();
    expect(r.code).toBe(1);
    stubCli("[cron-agent] Sellbird work waiting:\n- 3 verified contact(s) with no campaign");
    const r2 = runScript();
    expect(r2.out).toContain("[cron-agent]");
  });
});
