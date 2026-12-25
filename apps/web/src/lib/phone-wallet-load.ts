/**
 * Loaded on demand by `corePhone()` (ADR 0060): wagmi's own walletConnect connector and
 * nothing else. `wagmi/connectors` is a barrel of every connector wagmi ships (Coinbase,
 * MetaMask, Base, ...); importing it, even lazily, makes the bundler build all of them. So
 * next.config.ts points this alias at the single walletConnect file inside
 * `@wagmi/connectors`, and the type comes from the public export.
 */
import type { walletConnect as WalletConnect } from "wagmi/connectors";
// @ts-expect-error resolved by the Turbopack alias in next.config.ts
import { walletConnect as connector } from "@wealthkart/wagmi-walletconnect";

export const walletConnect: typeof WalletConnect = connector;
