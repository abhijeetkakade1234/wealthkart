// @vitest-environment node
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("./fix-export-segments.mjs", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "wk-segments-"));

function fixture(name: string, files: Record<string, string>) {
  const dir = join(root, name);
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  }
  return dir;
}

function run(dir: string) {
  return spawnSync(process.execPath, [SCRIPT, dir], { encoding: "utf8" });
}

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("fix-export-segments (ADR 0065)", () => {
  it("S-WEB-70 flattens the Windows folder layout into the dotted names the browser asks for", () => {
    const out = fixture("windows", {
      "index.html": "home",
      "__next._tree.txt": "tree",
      "__next.!KHB1YmxpYyk.txt": "public layout",
      "__next.!KHB1YmxpYyk/__PAGE__.txt": "home page",
      "rules/index.html": "rules",
      "rules/__next.!KHB1YmxpYyk/rules/__PAGE__.txt": "rules page",
      "hi/__next.$d$lang/__PAGE__.txt": "hi page",
      "app/circle/pay/__next.app/circle/pay/__PAGE__.txt": "pay page",
    });
    const r = run(out);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("moved 4");
    const read = (p: string) => readFileSync(join(out, p), "utf8");
    expect(read("__next.!KHB1YmxpYyk.__PAGE__.txt")).toBe("home page");
    expect(read("rules/__next.!KHB1YmxpYyk.rules.__PAGE__.txt")).toBe("rules page");
    expect(read("hi/__next.$d$lang.__PAGE__.txt")).toBe("hi page");
    expect(read("app/circle/pay/__next.app.circle.pay.__PAGE__.txt")).toBe("pay page");
    // Untouched: pages, the tree file and the layout segment beside the old folder.
    expect(read("__next._tree.txt")).toBe("tree");
    expect(read("__next.!KHB1YmxpYyk.txt")).toBe("public layout");
    expect(read("rules/index.html")).toBe("rules");
    expect(existsSync(join(out, "rules", "__next.!KHB1YmxpYyk"))).toBe(false);
  });

  it("S-WEB-71 does nothing on a Linux-style export and is safe to run twice", () => {
    const out = fixture("linux", {
      "rules/__next.!KHB1YmxpYyk.rules.__PAGE__.txt": "rules page",
      "rules/__next._tree.txt": "tree",
    });
    for (let i = 0; i < 2; i++) {
      const r = run(out);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain("nothing to fix");
    }
    expect(readFileSync(join(out, "rules/__next.!KHB1YmxpYyk.rules.__PAGE__.txt"), "utf8")).toBe(
      "rules page",
    );
  });

  it("S-WEB-72 stops instead of overwriting a file that already has the dotted name", () => {
    const out = fixture("clash", {
      "rules/__next.x/__PAGE__.txt": "nested",
      "rules/__next.x.__PAGE__.txt": "flat",
    });
    const r = run(out);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("already exists");
    expect(readFileSync(join(out, "rules/__next.x.__PAGE__.txt"), "utf8")).toBe("flat");
  });
});
