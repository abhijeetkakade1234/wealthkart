// Pure helpers for `pnpm rehearse:fuji` (ADR 0061), kept apart from the process juggling in
// rehearse-fuji.mjs so they can be unit tested (rehearse-lib.test.ts).

/**
 * The filled wrangler.toml, made runnable from a temp folder: `main` and `migrations_dir` point
 * at the real Worker files, and the top section gets the reminder public key the way
 * docs/deploy.md step 4 says. Nothing else changes.
 * @param {string} toml filled copy of workers/indexer/wrangler.toml
 * @param {{ workerDir: string, vapidPublicKey: string }} opts
 */
export function runnableWranglerToml(toml, { workerDir, vapidPublicKey }) {
  const dir = workerDir.replace(/\\/g, "/");
  const lines = toml.replace(/\r\n/g, "\n").split("\n");
  const firstEnv = lines.findIndex((l) => /^\[env\./.test(l));
  const topEnd = firstEnv === -1 ? lines.length : firstEnv;
  let vapidSet = false;
  const out = lines.map((line, i) => {
    if (/^main\s*=/.test(line)) return line.replace(/"([^"]+)"/, (_, p) => `"${dir}/${p}"`);
    if (/^migrations_dir\s*=/.test(line)) {
      return line.replace(/"([^"]+)"/, (_, p) => `"${dir}/${p}"`);
    }
    if (i < topEnd && /^VAPID_PUBLIC_KEY\s*=/.test(line)) {
      vapidSet = true;
      return `VAPID_PUBLIC_KEY = "${vapidPublicKey}"`;
    }
    return line;
  });
  if (!vapidSet) throw new Error("No VAPID_PUBLIC_KEY line in the top section of wrangler.toml.");
  return out.join("\n");
}

/**
 * Smoke test results from Playwright's JSON reporter: one entry per test, title and outcome.
 * @param {any} report parsed JSON report
 * @returns {{ title: string, ok: boolean, error?: string }[]}
 */
export function smokeResults(report) {
  const out = [];
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        const last = (t.results ?? []).at(-1);
        const ok = t.status === "expected" || t.status === "flaky";
        const msg = last?.error?.message ?? last?.errors?.[0]?.message;
        out.push({
          title: spec.title,
          ok,
          // Playwright colours its messages; the checklist is plain text.
          ...(ok || !msg ? {} : { error: summary(stripAnsi(msg)) }),
        });
      }
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const s of report?.suites ?? []) walk(s);
  return out;
}

const stripAnsi = (s) => s.replace(/\u001b\[[0-9;]*m/g, "");
/** The first line of an error, plus the locator line if Playwright gave one. */
function summary(s) {
  const lines = s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const locator = lines.find((l) => /^Locator:/.test(l));
  const first = lines[0] ?? s;
  return locator && locator !== first ? `${first} ${locator}` : first;
}

/**
 * The pass/fail checklist as plain lines.
 * @param {{ step: string, label: string, status: "pass" | "fail" | "skip" | "todo", detail?: string }[]} items
 */
export function renderChecklist(items) {
  const mark = { pass: "PASS", fail: "FAIL", skip: "SKIP", todo: "----" };
  const width = Math.max(...items.map((i) => i.step.length));
  return items.map((i) => {
    const head = `  [${mark[i.status]}] ${i.step.padEnd(width)}  ${i.label}`;
    return i.detail ? `${head}\n${" ".repeat(width + 11)}${i.detail}` : head;
  });
}
