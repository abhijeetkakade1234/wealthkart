import { describe, expect, it } from "vitest";

import {
  REQUIRED_PUBLIC_ENV,
  assertRequiredEnv,
  isLocalChainBuild,
  missingRequiredEnv,
} from "../../../next.config";

/** No optional features in deployed builds (ADR 0060): the build stops on a missing setting. */
describe("S-WEB-67 a Fuji or mainnet build needs every required setting", () => {
  it("requires the WalletConnect project id", () => {
    expect(REQUIRED_PUBLIC_ENV.map((v) => v.name)).toContain("NEXT_PUBLIC_WC_PROJECT_ID");
  });

  it("fails a Fuji or mainnet build without it, naming the setting and where to get it", () => {
    for (const env of [
      {},
      { NEXT_PUBLIC_NETWORK: "mainnet", NEXT_PUBLIC_WC_PROJECT_ID: "   " },
      { NEXT_PUBLIC_RPC_URL: "https://api.avax-test.network/ext/bc/C/rpc" },
    ]) {
      expect(missingRequiredEnv(env).map((v) => v.name)).toEqual(["NEXT_PUBLIC_WC_PROJECT_ID"]);
      expect(() => assertRequiredEnv(env)).toThrow(
        /missing required settings:\n {2}- NEXT_PUBLIC_WC_PROJECT_ID: .*docs\/deploy\.md step 6/,
      );
    }
    expect(() => assertRequiredEnv({ NEXT_PUBLIC_NETWORK: "mainnet" })).toThrow(
      /This mainnet build/,
    );
  });

  it("passes when it is set", () => {
    expect(() => assertRequiredEnv({ NEXT_PUBLIC_WC_PROJECT_ID: "abc123" })).not.toThrow();
  });

  it("lets local builds against anvil leave it out (pnpm dev:local, E2E)", () => {
    for (const rpc of ["http://127.0.0.1:8545", "http://localhost:8545", "http://[::1]:8545"]) {
      expect(isLocalChainBuild({ NEXT_PUBLIC_RPC_URL: rpc }), rpc).toBe(true);
      expect(missingRequiredEnv({ NEXT_PUBLIC_RPC_URL: rpc })).toEqual([]);
    }
    expect(isLocalChainBuild({ NEXT_PUBLIC_RPC_URL: "not a url" })).toBe(false);
    expect(isLocalChainBuild({ NEXT_PUBLIC_RPC_URL: "https://localhost.evil.example" })).toBe(
      false,
    );
  });
});
