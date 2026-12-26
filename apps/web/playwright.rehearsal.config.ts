import { defineConfig, devices } from "@playwright/test";

import { WEB_PORT } from "./e2e/support/env";

/**
 * The Fuji dress rehearsal's smoke test (ADR 0061). Started only by `pnpm rehearse:fuji`
 * (scripts/rehearse-fuji.mjs), which has already deployed with the real forge script on a Fuji
 * fork, started the indexer from a filled copy of wrangler.toml and served the Pages-style build.
 * So there is no webServer and no global setup here: the servers belong to the rehearsal.
 * Ports and the factory come in E2E_ANVIL_PORT / E2E_WEB_PORT / E2E_INDEXER_PORT /
 * E2E_FACTORY_ADDRESS. Results go to REHEARSAL_REPORT (JSON) for the rehearsal's checklist, and
 * traces to REHEARSAL_OUTPUT (a temp folder), so the repo stays untouched.
 */
export default defineConfig({
  testDir: "./e2e",
  testMatch: "rehearsal.e2e.ts",
  grep: /@rehearsal/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  // A fork reads real Fuji state over the network the first time each account is touched.
  timeout: 180_000,
  expect: { timeout: 30_000 },
  outputDir: process.env.REHEARSAL_OUTPUT || "test-results/rehearsal",
  reporter: [
    ["list"],
    ["json", { outputFile: process.env.REHEARSAL_REPORT || "test-results/rehearsal.json" }],
  ],
  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "rehearsal", use: { ...devices["Desktop Chrome"] } }],
});
