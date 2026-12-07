import type { NextConfig } from "next";

/**
 * Build-time settings a deployed build (Fuji or mainnet) can't go without. No optional
 * features in deployed builds: if one is missing, `next build` stops and says which one and
 * where to get it. Add a variable by adding a row here.
 *
 * Exempt: builds whose `NEXT_PUBLIC_RPC_URL` points at a chain on this machine
 * (`pnpm dev:local`, E2E against anvil, ADR 0053). They may leave these out or use dummies.
 *
 * Kept in this file on purpose: importing a local module from next.config.ts makes Next
 * install a require hook that breaks Tailwind's ESM-only dependency during the build.
 */
export const REQUIRED_PUBLIC_ENV = [
  {
    name: "NEXT_PUBLIC_WC_PROJECT_ID",
    what: "Reown Cloud project id for Core on your phone (ADR 0060)",
    where: "docs/deploy.md step 6",
  },
] as const;

type Env = Record<string, string | undefined>;

/** True when the build reads from a chain on this machine (anvil), not Fuji or mainnet. */
export function isLocalChainBuild(env: Env): boolean {
  const rpc = env.NEXT_PUBLIC_RPC_URL?.trim();
  if (!rpc) return false;
  try {
    return ["localhost", "127.0.0.1", "0.0.0.0", "[::1]"].includes(new URL(rpc).hostname);
  } catch {
    return false;
  }
}

/** The required settings that are missing or blank; always none for a local-chain build. */
export function missingRequiredEnv(env: Env) {
  if (isLocalChainBuild(env)) return [];
  return REQUIRED_PUBLIC_ENV.filter((v) => !env[v.name]?.trim());
}

/** Throws a readable error listing every missing setting. */
export function assertRequiredEnv(env: Env): void {
  const missing = missingRequiredEnv(env);
  if (missing.length === 0) return;
  const network = env.NEXT_PUBLIC_NETWORK?.trim() || "fuji";
  throw new Error(
    [
      `This ${network} build is missing required settings:`,
      ...missing.map((v) => `  - ${v.name}: ${v.what}. See ${v.where}.`),
      "Set them in Cloudflare Pages (Settings > Environment variables) or apps/web/.env.local.",
      "Local builds against anvil (NEXT_PUBLIC_RPC_URL on localhost) don't need them.",
    ].join("\n"),
  );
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
  // A custom webpack() turns Next's build worker off by default; keep it on like before.
  experimental: { webpackBuildWorker: true },
  webpack(webpackConfig) {
    // wagmi's walletConnect connector file (ADR 0060). `@wagmi/connectors` exports only a
    // barrel of every connector, which would make webpack build Coinbase, MetaMask and Base
    // code too. If a wagmi upgrade moves this file, the build fails here, loudly.
    const walletConnectFile = require
      .resolve("@wagmi/connectors/package.json", { paths: [require.resolve("wagmi")] })
      .replace(/package\.json$/, "dist/esm/walletConnect.js");
    webpackConfig.resolve.alias = {
      ...webpackConfig.resolve.alias,
      // Core on your phone draws its own QR, so WalletConnect's AppKit modal (imported by the
      // provider only with showQrModal) is never built or shipped.
      "@reown/appkit/core": false,
      "@wealthkart/wagmi-walletconnect$": walletConnectFile,
    };
    return webpackConfig;
  },
};

export default nextConfig;
