import { generateKeyPairSync } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  REQUIRED_PUBLIC_ENV,
  assertRequiredEnv,
  indexerUrlProblem,
  invalidRequiredEnv,
  isLocalChainBuild,
  missingRequiredEnv,
  vapidKeyProblem,
} from "../../../next.config";

/** A real VAPID public key: an uncompressed P-256 point, base64url (65 bytes). */
function vapidPublicKey(): string {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  return Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x!, "base64url"),
    Buffer.from(jwk.y!, "base64url"),
  ]).toString("base64url");
}

const VAPID = vapidPublicKey();
const GOOD = {
  NEXT_PUBLIC_INDEXER_URL: "https://wealthkart-indexer.example.workers.dev",
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: VAPID,
  NEXT_PUBLIC_WC_PROJECT_ID: "abc123",
};
const LOCAL = {
  NEXT_PUBLIC_RPC_URL: "http://127.0.0.1:8545",
  NEXT_PUBLIC_INDEXER_URL: "http://127.0.0.1:8788",
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: VAPID,
  NEXT_PUBLIC_WC_PROJECT_ID: "local-dummy",
};

/** No optional features in any build (ADR 0060, 0063): the build stops on a missing setting. */
describe("S-WEB-68 every build needs the indexer, the VAPID key and the WalletConnect id", () => {
  it("requires all three", () => {
    expect(REQUIRED_PUBLIC_ENV.map((v) => v.name).sort()).toEqual([
      "NEXT_PUBLIC_INDEXER_URL",
      "NEXT_PUBLIC_VAPID_PUBLIC_KEY",
      "NEXT_PUBLIC_WC_PROJECT_ID",
    ]);
  });

  it("passes when all three are set and valid", () => {
    expect(() => assertRequiredEnv(GOOD)).not.toThrow();
    expect(() => assertRequiredEnv({ ...GOOD, NEXT_PUBLIC_NETWORK: "mainnet" })).not.toThrow();
  });

  for (const name of Object.keys(GOOD) as Array<keyof typeof GOOD>) {
    it(`fails without ${name}, naming it and where to get it`, () => {
      for (const blank of [undefined, "", "   "]) {
        const env = { ...GOOD, [name]: blank };
        expect(missingRequiredEnv(env).map((v) => v.name)).toEqual([name]);
        expect(() => assertRequiredEnv(env)).toThrow(
          new RegExp(`Missing required settings:\\n {2}- ${name}: .*docs/deploy\\.md step \\d`),
        );
      }
    });
  }

  it("lists every missing setting at once and names the network", () => {
    expect(missingRequiredEnv({})).toHaveLength(3);
    expect(() => assertRequiredEnv({ NEXT_PUBLIC_NETWORK: "mainnet" })).toThrow(
      /This mainnet build can't go ahead/,
    );
  });

  it("no longer exempts local builds against anvil: they need all three too", () => {
    for (const rpc of ["http://127.0.0.1:8545", "http://localhost:8545", "http://[::1]:8545"]) {
      expect(isLocalChainBuild({ NEXT_PUBLIC_RPC_URL: rpc }), rpc).toBe(true);
      expect(missingRequiredEnv({ NEXT_PUBLIC_RPC_URL: rpc })).toHaveLength(3);
    }
    expect(() => assertRequiredEnv(LOCAL)).not.toThrow();
  });
});

describe("S-WEB-69 a malformed indexer URL or VAPID key stops the build", () => {
  it("wants https for the indexer on Fuji and mainnet", () => {
    expect(indexerUrlProblem("https://idx.example.workers.dev/", {})).toBeNull();
    expect(indexerUrlProblem("http://idx.example.workers.dev", {})).toMatch(/https:\/\//);
    expect(indexerUrlProblem("idx.example.workers.dev", {})).toMatch(/isn't a web address/);
    expect(indexerUrlProblem("ftp://idx.example", {})).toMatch(/https:\/\//);
    const env = { ...GOOD, NEXT_PUBLIC_INDEXER_URL: "http://idx.example.workers.dev" };
    expect(invalidRequiredEnv(env).map((i) => i.setting.name)).toEqual(["NEXT_PUBLIC_INDEXER_URL"]);
    expect(() => assertRequiredEnv(env)).toThrow(
      /Settings that won't work:\n {2}- NEXT_PUBLIC_INDEXER_URL must start with https:\/\/.*step 5/,
    );
  });

  it("allows plain http only for a local indexer in a build against a local chain", () => {
    expect(indexerUrlProblem("http://127.0.0.1:8788", LOCAL)).toBeNull();
    expect(indexerUrlProblem("http://localhost:8788", LOCAL)).toBeNull();
    // A local indexer with a Fuji RPC is a mistake: the deployed site couldn't reach it.
    expect(indexerUrlProblem("http://127.0.0.1:8788", {})).not.toBeNull();
    // A remote http indexer is refused even with a local chain.
    expect(indexerUrlProblem("http://idx.example.workers.dev", LOCAL)).not.toBeNull();
    expect(isLocalChainBuild({ NEXT_PUBLIC_RPC_URL: "https://localhost.evil.example" })).toBe(
      false,
    );
    expect(isLocalChainBuild({ NEXT_PUBLIC_RPC_URL: "not a url" })).toBe(false);
  });

  it("wants a 65-byte uncompressed P-256 key in base64url", () => {
    expect(vapidKeyProblem(VAPID)).toBeNull();
    expect(vapidKeyProblem(`${VAPID}=`)).toBeNull();
    expect(vapidKeyProblem("not a key!")).toMatch(/base64url/);
    // The private key (32 bytes) pasted by mistake.
    expect(vapidKeyProblem(Buffer.alloc(32, 7).toString("base64url"))).toMatch(/got 32/);
    // Right length, wrong first byte (a compressed or garbled point).
    expect(vapidKeyProblem(Buffer.alloc(65, 2).toString("base64url"))).toMatch(/P-256/);
    const env = { ...GOOD, NEXT_PUBLIC_VAPID_PUBLIC_KEY: "abc" };
    expect(() => assertRequiredEnv(env)).toThrow(
      /- NEXT_PUBLIC_VAPID_PUBLIC_KEY isn't a P-256 public key.*step 4/,
    );
  });
});
