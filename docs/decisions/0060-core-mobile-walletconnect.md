# 0060. Core on your phone through WalletConnect, required in deployed builds, loaded only when used

- **Status:** Accepted; local-build exemption superseded by [0063](0063-indexer-required-no-rpc-history.md)
- **Date:** 2026-12-07

## Context

ADR 0003 locks login to Core Wallet: the browser extension, and the phone app through WalletConnect. Until now the app only had the injected connector (Core extension, or Core's in-app browser through EIP-6963). A member who opens the site in a phone's normal browser, or on a laptop without the extension, had no way to sign in with the Core app on their phone.

WalletConnect v2 needs a project id from Reown Cloud (free tier). It also brings a large library (`@walletconnect/ethereum-provider`, its sign client and relay code) that would add well over 100 kB to every page if loaded up front, and it talks to WalletConnect's relay, which sees the visitor's IP and, once connected, the wallet address.

## Decision

- **Required in deployed builds.** No optional features in a deployed build (founder, 2026-12-07): every Fuji or mainnet build has the phone option, and `next build` stops with a plain message when `NEXT_PUBLIC_WC_PROJECT_ID` is missing. The check lives in `apps/web/next.config.ts` (`REQUIRED_PUBLIC_ENV`, one row per setting, so the indexer URL and the VAPID key can join it later). Builds whose `NEXT_PUBLIC_RPC_URL` points at this machine (`pnpm dev:local`, E2E against anvil) are exempt and may use a dummy id or none; with none the phone option is hidden and the app has the extension connector only. CI builds that aren't deployed set a dummy id. The check sits in next.config.ts itself because importing a local module from next.config.ts makes Next install a require hook that breaks Tailwind's ESM-only `magic-string` during the build.
- **wagmi's own `walletConnect` connector**, not Reown AppKit. AppKit's modal is a wallet picker with its own look; we need neither. `showQrModal: false`, `telemetryEnabled: false`. Webpack aliases `@reown/appkit/core` to an empty module, so the modal code the provider could import is never built. `@wagmi/connectors` only exports a barrel of every connector (Coinbase, MetaMask, Base, ...), and webpack builds all of them even for a lazy import, so a second alias points `@wealthkart/wagmi-walletconnect` at its single `walletConnect.js`; a wagmi upgrade that moves the file fails the build. The custom webpack config keeps `experimental.webpackBuildWorker` on, as Next had it by default.
- **Core only.** There is no wallet list. A computer shows our own QR code (drawn with `@paulmillr/qr`, already in the lockfile through wagmi's MetaMask connector) in the Gallery look, with the instruction to scan it with Core. A phone gets an "Open Core" button that deep-links with `core://wc?uri=<encoded pairing uri>`, the format Core mobile handles (ava-labs/core-mobile `handleDeeplink.ts`; it also accepts `https://core.app/wc?uri=`). We don't need Core's WalletConnect explorer id because we never ask the explorer for a list.
- **Loaded lazily.** `corePhone()` in `apps/web/src/lib/phone-wallet.ts` is a thin wagmi connector. It imports `wagmi/connectors` (and so the WalletConnect provider) only when the member taps "Use Core on your phone", or on reload when our own flag `wagmi.walletConnect.connected` says a phone session exists. wagmi calls `getProvider()` on every connector at page load; without the flag our connector answers "none" without loading anything, so a visitor who never uses the phone path sends nothing to WalletConnect.
- **States on the sign-in page** (ADR 0026): preparing (skeleton QR + loader), waiting (QR or Open Core, a spinner and a 5-minute countdown in mono), done, expired (new code) and failed (plain message from the catalogue, try again). Cancel works at every step and drops the pairing proposal (`abortPairingAttempt`) so an old code can't be approved later. Session restore on reload goes through wagmi's normal reconnect; disconnect ends the WalletConnect session and clears the flag; the phone ending the session clears it too.
- **Chain:** the connect asks for `TARGET_CHAIN` only (Fuji or mainnet by `NEXT_PUBLIC_NETWORK`, ADR 0051). If Core answers on another chain the usual "Switch to ..." state takes over and the switch request goes to the phone.
- **Headers:** the app sets no Content-Security-Policy (`apps/web/public/_headers`), so nothing to allow. If a CSP is added later it must allow `wss://relay.walletconnect.org`, `wss://relay.walletconnect.com`, `https://verify.walletconnect.org` and `https://verify.walletconnect.com`.
- **Privacy:** the privacy page names Reown's relay and what it sees, and the storage items: `wagmi.walletConnect.connected`, `wagmi.walletConnect.requestedChains`, and WalletConnect's own `wc@2:*` keys in the IndexedDB database `WALLET_CONNECT_V2_INDEXED_DB`. Only written after the member uses the phone path.

## Alternatives considered

- **Reown AppKit.** Full wallet modal, social logins, analytics hooks; heavier and against "Core only". Rejected.
- **WalletConnect's QR modal (`showQrModal: true`).** It is AppKit underneath and shows other wallets. Rejected.
- **Adding the connector to the wagmi config directly.** wagmi's connector initialises the provider in `setup()` on every page load, which downloads the library and opens the relay connection for every visitor. Rejected for size and privacy.
- **Core's in-app browser only.** Works today and stays, but asks members to open the site inside Core, which many won't find.

## Consequences

- The owner must create a free Reown Cloud project, add the site's domains to its allowlist and set `NEXT_PUBLIC_WC_PROJECT_ID` on Cloudflare Pages (`docs/deploy.md` step 6) before the next deploy, or the build fails.
- English `/login` and `/app` First Load JS grows by a few kB (the thin connector and the panel); the WalletConnect code is a separate chunk fetched on tap.
- `@wagmi/connectors` marks its `walletConnect` as deprecated because `@walletconnect/ethereum-provider@2.21.1` pulls `pino@7` through `@walletconnect/logger`; newer provider versions are no longer Apache-licensed. We stay on 2.21.1 (Apache-2.0) and revisit before mainnet.
- E2E (S-E2E-52, S-E2E-53) never reaches the real relay: Playwright answers the relay WebSocket with a stub that accepts subscriptions, enough to get a real pairing uri and test up to the waiting state, cancel and the phone deep link.
