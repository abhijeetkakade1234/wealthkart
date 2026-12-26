# components/wallet

**What's here:** Core Wallet connection (ADR 0003): `useCoreWallet` (status: no-core / disconnected / connecting / wrong-network / ready), `ConnectButton` for the top bar, `RequireWallet`, which gates wallet-only pages with the right access state, and `usePhoneConnect`, the steps of "Use Core on your phone" through WalletConnect (ADR 0060).
**Open this when:** changing how people connect, switch network, or what they see before connecting.
