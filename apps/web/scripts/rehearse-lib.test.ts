import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { checkDeployment } from "../../../packages/contracts/scripts/check-deployment.mjs";
import {
  checkDeployConfig,
  fillNetworkSection,
} from "../../../workers/indexer/scripts/check-deploy-config.mjs";
import { renderChecklist, runnableWranglerToml, smokeResults } from "./rehearse-lib.mjs";

const realToml = readFileSync(
  join(__dirname, "..", "..", "..", "workers", "indexer", "wrangler.toml"),
  "utf8",
);
const good = {
  circleFactory: "0x5F74346302D433Ac8E6e1533204eE6EDD17D2B53",
  usdt: "0x563c3598527DbF78AAef25df73Fc029484A06aF4",
  fromBlock: 62_257_958,
};

describe("Fuji rehearsal helpers (ADR 0061)", () => {
  it("S-REH-20 a deployment JSON needs a factory, a positive fromBlock and the faucet USDT on Fuji", () => {
    expect(checkDeployment(good, "fuji")).toEqual([]);
    expect(checkDeployment({ ...good, fromBlock: 0 }, "fuji")).toHaveLength(1);
    expect(checkDeployment({ ...good, fromBlock: "62257958" }, "fuji")).toHaveLength(1);
    expect(checkDeployment({ circleFactory: null, fromBlock: null }, "fuji")).toHaveLength(3);
    expect(
      checkDeployment({ ...good, usdt: "0x0000000000000000000000000000000000000000" }, "fuji"),
    ).toEqual([expect.stringMatching(/faucet test USDT/)]);
    // Mainnet: C-Chain USDt or none, never the faucet token.
    expect(checkDeployment(good, "mainnet")).toEqual([expect.stringMatching(/C-Chain USDt/)]);
    expect(
      checkDeployment({ ...good, usdt: "0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7" }, "mainnet"),
    ).toEqual([]);
  });

  it("S-REH-21 the runnable temp wrangler.toml keeps the filled values, points at the real Worker and sets the reminder key", () => {
    const filled = fillNetworkSection(realToml, "fuji", {
      databaseId: "0b9f4c1e-7d2a-4e8b-9a61-3f5c2d1e0a7b",
      factory: good.circleFactory,
      fromBlock: good.fromBlock,
    });
    const toml = runnableWranglerToml(filled, {
      workerDir: "D:\\repo\\workers\\indexer",
      vapidPublicKey: "BPublicKey",
    });
    expect(checkDeployConfig(toml, "fuji")).toEqual([]);
    expect(toml).toContain('main = "D:/repo/workers/indexer/src/index.ts"');
    expect(toml).toContain('migrations_dir = "D:/repo/workers/indexer/migrations"');
    // Only the top section's key; mainnet and e2e keep theirs empty.
    expect(toml.match(/^VAPID_PUBLIC_KEY = "BPublicKey"$/gm)).toHaveLength(1);
    expect(toml.match(/^VAPID_PUBLIC_KEY = ""$/gm)).toHaveLength(2);
  });

  it("S-REH-22 Playwright's JSON report becomes one plain line per smoke test", () => {
    const report = {
      suites: [
        {
          specs: [],
          suites: [
            {
              specs: [
                { title: "S-REH-01 signs in", tests: [{ status: "expected", results: [{}] }] },
                {
                  title: "S-REH-02 creates",
                  tests: [
                    {
                      status: "unexpected",
                      results: [
                        {
                          error: {
                            message: "\u001b[31mTimed out\u001b[39m\nmore\nLocator: getByRole('x')",
                          },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    expect(smokeResults(report)).toEqual([
      { title: "S-REH-01 signs in", ok: true },
      { title: "S-REH-02 creates", ok: false, error: "Timed out Locator: getByRole('x')" },
    ]);
    const lines = renderChecklist([
      { step: "2", label: "Deploy", status: "pass" },
      { step: "7 S-REH-02", label: "creates", status: "fail", detail: "Timed out" },
    ]);
    expect(lines[0]).toMatch(/^ {2}\[PASS\] 2 +Deploy$/);
    expect(lines[1]).toContain("[FAIL] 7 S-REH-02  creates");
    expect(lines[1]).toContain("Timed out");
  });
});
