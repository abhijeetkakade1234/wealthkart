import { existsSync } from "node:fs";
import { relative, sep } from "node:path";

import type { NextConfig } from "next";

/**
 * Build-time settings every build needs (ADR 0063: no optional features). If one is missing or
 * malformed, `next build` stops and says which one and where to get it. Local builds against
 * anvil (`pnpm dev:local`, E2E, `pnpm rehearse:fuji`) need them too: they start a local indexer,
 * make a VAPID pair and use a dummy WalletConnect id. Add a variable by adding a row here.
 *
 * Kept in this file on purpose: importing a local module from next.config.ts makes Next
 * install a require hook that breaks Tailwind's ESM-only dependency during the build.
 */
type Env = Record<string, string | undefined>;

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "0.0.0.0", "[::1]"];

function hostOf(url: string | undefined): string | null {
  if (!url?.trim()) return null;
  try {
    return new URL(url.trim()).hostname;
  } catch {
    return null;
  }
}

/** True when the build reads from a chain on this machine (anvil), not Fuji or mainnet. */
export function isLocalChainBuild(env: Env): boolean {
  const host = hostOf(env.NEXT_PUBLIC_RPC_URL);
  return host !== null && LOCAL_HOSTS.includes(host);
}

/**
 * Why an indexer URL can't be used, or null. Fuji and mainnet need https; plain http is
 * accepted only for an indexer on this machine in a build against a local chain.
 */
export function indexerUrlProblem(value: string, env: Env): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "isn't a web address";
  }
  if (url.protocol === "https:") return null;
  if (url.protocol === "http:" && LOCAL_HOSTS.includes(url.hostname) && isLocalChainBuild(env)) {
    return null;
  }
  return "must start with https:// (plain http only for a local indexer with a local chain)";
}

/** Why a VAPID public key can't be used, or null: it must be a base64url P-256 point (65 bytes). */
export function vapidKeyProblem(value: string): string | null {
  const key = value.replace(/=+$/, "");
  if (!/^[A-Za-z0-9_-]+$/.test(key)) return "isn't base64url text";
  const bytes = Buffer.from(key, "base64url");
  if (bytes.length !== 65 || bytes[0] !== 4) {
    return `isn't a P-256 public key (expected 65 bytes starting with 0x04, got ${bytes.length})`;
  }
  return null;
}

export const REQUIRED_PUBLIC_ENV = [
  {
    name: "NEXT_PUBLIC_INDEXER_URL",
    what: "indexer Worker URL; circle history is read only from it (ADR 0063)",
    where: "docs/deploy.md step 5",
    problem: indexerUrlProblem,
  },
  {
    name: "NEXT_PUBLIC_VAPID_PUBLIC_KEY",
    what: "Web Push public key for payment reminders (ADR 0052)",
    where: "docs/deploy.md step 4",
    problem: (value: string) => vapidKeyProblem(value),
  },
  {
    name: "NEXT_PUBLIC_WC_PROJECT_ID",
    what: "Reown Cloud project id for Core on your phone (ADR 0060)",
    where: "docs/deploy.md step 6",
    problem: () => null,
  },
] as const;

type Setting = (typeof REQUIRED_PUBLIC_ENV)[number];

/** The required settings that are missing or blank. */
export function missingRequiredEnv(env: Env): Setting[] {
  return REQUIRED_PUBLIC_ENV.filter((v) => !env[v.name]?.trim());
}

/** The required settings that are set but can't work, with the reason. */
export function invalidRequiredEnv(env: Env): Array<{ setting: Setting; reason: string }> {
  const out: Array<{ setting: Setting; reason: string }> = [];
  for (const v of REQUIRED_PUBLIC_ENV) {
    const value = env[v.name]?.trim();
    if (!value) continue;
    const reason = v.problem(value, env);
    if (reason) out.push({ setting: v, reason });
  }
  return out;
}

/** Throws a readable error listing every missing or malformed setting. */
export function assertRequiredEnv(env: Env): void {
  const missing = missingRequiredEnv(env);
  const invalid = invalidRequiredEnv(env);
  if (missing.length === 0 && invalid.length === 0) return;
  const network = env.NEXT_PUBLIC_NETWORK?.trim() || "fuji";
  const lines = [`This ${network} build can't go ahead:`];
  if (missing.length) {
    lines.push("Missing required settings:");
    lines.push(...missing.map((v) => `  - ${v.name}: ${v.what}. See ${v.where}.`));
  }
  if (invalid.length) {
    lines.push("Settings that won't work:");
    lines.push(
      ...invalid.map(
        ({ setting, reason }) => `  - ${setting.name} ${reason}. See ${setting.where}.`,
      ),
    );
  }
  lines.push(
    "Set them in Cloudflare Pages (Settings > Environment variables) or apps/web/.env.local.",
    "Every build needs all of them, local ones too: `pnpm dev:local` and the E2E setup fill them in.",
  );
  throw new Error(lines.join("\n"));
}

// `next build` runs with NODE_ENV=production; `next dev` and tests don't check.
if (process.env.NODE_ENV === "production") assertRequiredEnv(process.env);

/**
 * Static export for Cloudflare Pages (ADR 0011): no server, no SSR.
 * Circle routes use `?id=0x…` query params instead of dynamic segments.
 */
const nextConfig: NextConfig = {
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ["@wealthkart/rules"],
  // `next dev` 16 serves its scripts and live reload only to localhost unless the host is listed
  // here. Without 127.0.0.1 (the URL `pnpm dev:local` prints) the page never hydrates and no
  // button responds. Dev only: the static export ignores it.
  allowedDevOrigins: ["127.0.0.1"],
  // Next 16 `next dev` writes an AGENTS.md of its own into this folder. The repo keeps its
  // instructions in the root CLAUDE.md and docs/, so it stays off (and dev removes the file).
  agentRules: false,
  experimental: { agentUpgrade: false },
  // Turbopack builds dev and production since Next 16 (ADR 0065); there is no webpack config.
  turbopack: {
    // Turbopack alias keys match the import exactly (webpack needed a trailing `$`).
    resolveAlias: {
      // Core on your phone draws its own QR, so WalletConnect's AppKit modal (imported by the
      // provider only with showQrModal) is never built or shipped (ADR 0060).
      "@reown/appkit/core": false,
      "@wealthkart/wagmi-walletconnect": walletConnectFile(),
    },
  },
};

/**
 * wagmi's walletConnect connector file (ADR 0060), as a relative path from this folder with
 * forward slashes, the form Turbopack documents for alias targets on every OS. `@wagmi/connectors` exports only a barrel of every connector, which would make
 * the bundler build Coinbase, MetaMask and Base code too, and its `exports` map hides the
 * single file. If a wagmi upgrade moves the file, the build fails here, loudly.
 */
function walletConnectFile(): string {
  const file = require
    .resolve("@wagmi/connectors/package.json", { paths: [require.resolve("wagmi")] })
    .replace(/package\.json$/, "dist/esm/walletConnect.js");
  if (!existsSync(file)) {
    throw new Error(`wagmi's walletConnect connector moved: ${file} is missing (ADR 0060).`);
  }
  const rel = relative(__dirname, file).split(sep).join("/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

export default nextConfig;
