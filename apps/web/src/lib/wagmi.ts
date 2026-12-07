import { chainForNetwork } from "@wealthkart/sdk";
import { createConfig, http, injected } from "wagmi";

import { corePhone, WC_PROJECT_ID } from "./phone-wallet";

/**
 * Wallet config (ADR 0003): Core Wallet only. Core announces itself through EIP-6963
 * with this id; wagmi turns each announced wallet into its own connector. Core's phone app
 * connects through WalletConnect (ADR 0060).
 */
export const CORE_CONNECTOR_ID = "app.core.extension";
export const CORE_DOWNLOAD_URL = "https://core.app/";

/** The one chain this build talks to: `NEXT_PUBLIC_NETWORK` = fuji (default) or mainnet (ADR 0051). */
export const TARGET_CHAIN = chainForNetwork(process.env.NEXT_PUBLIC_NETWORK);

/**
 * Connectors for a build: the Core extension and Core on your phone. The project id is required
 * at build time (next.config.ts, ADR 0063), so both are always there.
 */
export function connectorsFor(projectId: string) {
  return [injected({ shimDisconnect: true }), corePhone({ projectId, appName: "WealthKart" })];
}

export const wagmiConfig = createConfig({
  chains: [TARGET_CHAIN],
  multiInjectedProviderDiscovery: true,
  connectors: connectorsFor(WC_PROJECT_ID),
  // NEXT_PUBLIC_RPC_URL points reads at a custom node (E2E uses a local anvil chain).
  transports: { [TARGET_CHAIN.id]: http(process.env.NEXT_PUBLIC_RPC_URL || undefined) },
  ssr: false,
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
