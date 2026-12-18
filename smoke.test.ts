// Plugin smoke test — `bun test` from the plugin root (ob-plugin doctor runs
// it automatically when *.test.ts files exist). Keep it fast and hermetic.
import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"

const manifest = JSON.parse(
  readFileSync(new URL("./open-bot.plugin.json", import.meta.url), "utf8"),
) as {
  id?: unknown
  version?: unknown
  files?: { name: string; source: string }[]
  dashboard?: { pages?: { entry?: string; ui?: string } }
}

// Every module the page server imports must ship in files[]: an undeclared
// file simply does not install, and the server would fail to boot.
function serverImports(source: string): string[] {
  const out: string[] = []
  for (const m of source.matchAll(/from\s+["'](\.\/[^"']+)["']/g)) {
    const rel = m[1]!.replace(/^\.\//, "").replace(/\.ts$/, "")
    if (!rel.startsWith("index")) out.push(rel)
  }
  return out
}

describe("plugin smoke", () => {
  test("manifest is well-formed", () => {
    expect(manifest.id).toBeString()
    expect(manifest.version).toBeString()
  })

  test("every declared files[] source exists on disk", () => {
    for (const f of manifest.files ?? []) {
      expect(existsSync(new URL("./" + f.source, import.meta.url).pathname)).toBe(true)
    }
  })

  test("the page server's import graph is fully declared", () => {
    const entry = (manifest.dashboard?.pages?.entry ?? "")
    const declared = new Set((manifest.files ?? []).map((f) => f.name.replace(/\.ts$/, "")))
    const seen = new Set<string>()
    const visit = (name: string) => {
      if (seen.has(name)) return
      seen.add(name)
      const f = (manifest.files ?? []).find((x) => x.name === name || x.name.replace(/\.ts$/, "") === name)
      if (!f) throw new Error(`undeclared module shipped by the entry graph: ${name}`)
      for (const imp of serverImports(readFileSync(new URL("./" + f.source, import.meta.url), "utf8"))) visit(imp)
    }
    visit(entry.replace(/\.ts$/, ""))
    expect(seen.size).toBeGreaterThan(10)
  })

  test("the ui entry and its assets are declared", () => {
    const ui = manifest.dashboard?.pages?.ui ?? ""
    expect((manifest.files ?? []).some((f) => f.source === ui)).toBe(true)
    for (const name of ["app.ts", "styles.css"]) {
      expect((manifest.files ?? []).some((f) => f.name === name)).toBe(true)
    }
  })

  test("every inline-handler function is published on window", () => {
    // Bundled pages are ES modules: top-level functions are module-scoped,
    // while this UI wires its buttons through inline onclick="fn(...)"
    // handlers that resolve against the global scope. The export block at the
    // end of app.ts publishes every top-level function; this test fails only
    // when a handler names something that exists NOWHERE (a dead button).
    const raw = readFileSync(new URL("./server/app.ts", import.meta.url), "utf8");
    const app = raw.replace(/\/\/.*$/gm, ""); // strip line comments (prose may name fns)
    const declared = new Set(
      [...app.matchAll(/^(?:export )?(?:async )?function ([A-Za-z_$][\w$]*)\(/gm)].map((m) => m[1]!));
    expect(app).toContain("Object.assign(window");
    const called = new Set<string>();
    for (const source of [app, readFileSync(new URL("./server/index.html", import.meta.url), "utf8")]) {
      for (const h of source.matchAll(/on(?:click|input|change|submit|keydown|blur)="([^"]+)"/g)) {
        for (const id of h[1]!.matchAll(/(?<![.\w])([A-Za-z_$][\w$]*)\s*\(/g)) called.add(id[1]!);
      }
    }
    const skip = new Set(["event", "this", "document", "getElementById", "if", "stopPropagation", "mentions"]);
    for (const name of called) {
      if (skip.has(name)) continue;
      expect(declared.has(name) || app.includes(name)).toBe(true);
    }
    // Spot-check dock/setup handlers really are exported.
    for (const name of ["goTab", "goFix", "goBack"]) {
      expect(app).toContain(name + ","); // present in the window export block
    }
    // Every module-scoped `let` an inline handler touches needs an accessor
    // in the statelet table (reads AND writes stay in sync with the module).
    expect(app).toContain("const statelets");
    expect(app).toContain("window.SIGNALS_PROMPT =");
    const lets = new Set(
      [...app.matchAll(/^let ([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]!));
    const touched: string[] = [];
    for (const h of app.matchAll(/on(?:click|input|change|submit|keydown|blur)="([^"]+)"/g)) {
      for (const id of h[1]!.matchAll(/(?<![.\w])(_[A-Za-z_$][\w$]*)\b/g)) {
        if (lets.has(id[1]!)) touched.push(id[1]!);
      }
    }
    for (const name of [...new Set(touched)]) {
      expect(app).toContain(`"${name}"`); // accessor present in the statelet table
    }
  });

  test("the frontend references no /static/ paths from the upstream repo", () => {
    const html = readFileSync(new URL("./server/index.html", import.meta.url), "utf8")
    expect(html.includes("/static/")).toBe(false)
  })
})
