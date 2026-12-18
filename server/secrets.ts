// ── Secrets and desktop settings ──
// The control plane writes the plugin's settings and vault keys into
// ~/.config/open-bot/plugin-<id>.json. Read it fresh on every use, never
// cache it, and never print a value. Secret values ride in vault slugs.

import { readFileSync } from "node:fs";

const PLUGIN_ID = "sellbird";

type PluginFile = {
  settings?: Record<string, unknown>;
  vault?: Record<string, { apiKey?: string; accountId?: string; baseUrl?: string }>;
  language?: string;
};

export function pluginFile(): PluginFile {
  try {
    return JSON.parse(
      readFileSync(`${process.env.HOME ?? "/home/agent"}/.config/open-bot/plugin-${PLUGIN_ID}.json`, "utf8"),
    ) as PluginFile;
  } catch {
    return {};
  }
}

export function getSecret(slug: string): string {
  return pluginFile().vault?.[slug]?.apiKey ?? "";
}

export function desktopLanguage(): string {
  return pluginFile().language ?? "";
}

// A vault slug filled from a form value: through the vault CLI, write-only.
export function setSecretViaVault(slug: string, value: string): { ok: boolean; error: string } {
  const proc = Bun.spawnSync(["ob-plugin", "vault", PLUGIN_ID, `${slug}=${value}`], {
    stdout: "pipe", stderr: "pipe",
  });
  return { ok: proc.exitCode === 0, error: proc.exitCode === 0 ? "" : new TextDecoder().decode(proc.stderr).trim() };
}
