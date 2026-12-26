#!/usr/bin/env node
/**
 * After `next build` (ADR 0065): undoes a Next 16 static-export bug that only shows on Windows.
 *
 * Next 16 writes a small prefetch file per route segment next to each page, named after the
 * segment path with dots: `out/rules/__next.!KHB1YmxpYyk.rules.__PAGE__.txt`, and the browser
 * asks for exactly that name. On Windows the export reads the segment path with backslashes
 * (`path.relative`), its `/` to `.` swap misses them, and the file lands in folders instead:
 * `out/rules/__next.!KHB1YmxpYyk/rules/__PAGE__.txt`. Every prefetch then 404s. Linux builds
 * (CI, Cloudflare Pages) are already right, so there this does nothing.
 *
 * Fix: every folder named `__next.*` is flattened back into dotted file names beside it.
 * Safe to run twice. Usage: `node scripts/fix-export-segments.mjs [outDir]` (default `out/`).
 */
import { existsSync } from "node:fs";
import { readdir, rename, rm } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "..", "out"));

async function filesUnder(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((e) => (e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)])),
  );
  return nested.flat();
}

/** Folders named `__next.*` anywhere under `dir` (not looking inside them). */
async function segmentFolders(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const found = await Promise.all(
    entries
      .filter((e) => e.isDirectory())
      .map((e) =>
        e.name.startsWith("__next.") ? [join(dir, e.name)] : segmentFolders(join(dir, e.name)),
      ),
  );
  return found.flat();
}

if (!existsSync(OUT)) {
  console.error(`fix-export-segments: ${OUT} is missing; did next build run?`);
  process.exit(1);
}

let moved = 0;
for (const folder of await segmentFolders(OUT)) {
  for (const file of await filesUnder(folder)) {
    const dotted = [folder.split(sep).pop(), ...relative(folder, file).split(sep)].join(".");
    const target = join(dirname(folder), dotted);
    if (existsSync(target)) {
      console.error(`fix-export-segments: ${target} already exists; not overwriting it`);
      process.exit(1);
    }
    await rename(file, target);
    moved += 1;
  }
  await rm(folder, { recursive: true });
}
console.log(
  moved
    ? `fix-export-segments: moved ${moved} prefetch file(s) to their dotted names`
    : "fix-export-segments: nothing to fix",
);
