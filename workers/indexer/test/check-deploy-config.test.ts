import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  checkDeployConfig,
  fillNetworkSection,
  networkSection,
} from "../scripts/check-deploy-config.mjs";

/** The real wrangler.toml, as committed: placeholders until the owner deploys (ADR 0061). */
const real = readFileSync(join(__dirname, "..", "wrangler.toml"), "utf8");
const values = {
  databaseId: "0b9f4c1e-7d2a-4e8b-9a61-3f5c2d1e0a7b",
  factory: "0x1234567890AbcdEF1234567890aBcdef12345678",
  fromBlock: 41_234_567,
};

describe("indexer deploy settings check (ADR 0061)", () => {
  it("S-DEPLOY-02 the committed wrangler.toml is refused for fuji and mainnet, naming all three placeholders", () => {
    for (const network of ["fuji", "mainnet"] as const) {
      const problems = checkDeployConfig(real, network);
      expect(problems).toHaveLength(3);
      expect(problems.join("\n")).toMatch(/database_id/);
      expect(problems.join("\n")).toMatch(/FACTORY/);
      expect(problems.join("\n")).toMatch(/FROM_BLOCK/);
    }
  });

  it("S-DEPLOY-03 filling the fuji section the way docs/deploy.md step 3 says passes; mainnet stays refused", () => {
    const filled = fillNetworkSection(real, "fuji", values);
    expect(checkDeployConfig(filled, "fuji")).toEqual([]);
    expect(checkDeployConfig(filled, "mainnet")).toHaveLength(3);
    // Only the three values changed; the e2e section keeps its own settings.
    expect(networkSection(filled, "fuji")).toContain(`FACTORY = "${values.factory}"`);
    expect(filled).toContain('FACTORY = "0x5FbDB2315678afecb367f032d93F642f64180aa3"');
    expect(filled.split("\n")).toHaveLength(real.replace(/\r\n/g, "\n").split("\n").length);
  });

  it("S-DEPLOY-04 FROM_BLOCK left at 0 is refused even when the rest is filled", () => {
    const filled = fillNetworkSection(real, "fuji", { ...values, fromBlock: 0 });
    expect(checkDeployConfig(filled, "fuji")).toEqual([expect.stringMatching(/FROM_BLOCK/)]);
  });

  it("S-DEPLOY-05 the mainnet section is read only up to [env.e2e], so e2e values never count", () => {
    const filled = fillNetworkSection(real, "mainnet", values);
    expect(checkDeployConfig(filled, "mainnet")).toEqual([]);
    expect(networkSection(filled, "mainnet")).not.toMatch(/env\.e2e/);
    expect(checkDeployConfig(filled, "fuji")).toHaveLength(3);
  });

  it("S-DEPLOY-06 a malformed factory address and an unknown network are refused", () => {
    const bad = fillNetworkSection(real, "fuji", { ...values, factory: "0x1234" });
    expect(checkDeployConfig(bad, "fuji")).toEqual([expect.stringMatching(/FACTORY/)]);
    expect(checkDeployConfig(real, "devnet")).toEqual([expect.stringMatching(/Unknown network/)]);
  });
});
