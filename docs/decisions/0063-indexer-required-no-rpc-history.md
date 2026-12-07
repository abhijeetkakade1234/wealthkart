# 0063. History only from the indexer; indexer, VAPID key and WalletConnect id required in every build

- **Status:** Accepted
- **Date:** 2026-12-08
- **Supersedes:** the RPC fallback in [0036](0036-indexer-cloudflare-worker-d1.md), the local-build exemption in [0060](0060-core-mobile-walletconnect.md), and "reminders hidden when not set up" in [0052](0052-payment-reminders-web-push.md)

## Context

ADR 0036 made the indexer a speed-up: with `NEXT_PUBLIC_INDEXER_URL` set, `useCircleEvents` read history from it and the newest blocks from the RPC, and on any indexer trouble (or with no URL) it read the whole history from the RPC in 2048-block `eth_getLogs` chunks, capped at 300 chunks with a "showing recent history only" note. ADR 0060 then made the WalletConnect id required in deployed builds but let builds against a local chain leave it out. Reminders (ADR 0052) and the phone option were hidden when their setting was empty.

The founder doesn't want optional features (2026-12-08: "don't have optional things", choosing "require, no fallback"). Two code paths for history meant two behaviours to test and a quiet failure mode: a broken indexer looked fine because the RPC filled in, slowly, and old circles silently showed only recent history. Builds without a setting shipped an app with a feature missing and nothing said so.

## Decision

- **History comes only from the indexer.** `useCircleEvents` (activity feed, charts, analytics, loans list, guarantor lines) pages through `GET /v1/circles/:address/logs` and nothing else. There's no `eth_getLogs` in the app any more; `NEXT_PUBLIC_LOG_CHUNK`, `chunkRanges`, `MAX_CHUNKS` and the "recent history only" notes are gone. Live state (balances, membership, dues, loans, votes) still comes from contract reads on the RPC: that is the source of truth, not a fallback. The hook also asks the RPC for the latest block number, only to tell how far behind the indexer is.
- **States, through one wrapper (`HistoryView`, ADR 0026):**
  - _loading_: skeleton, as before.
  - _error_ (indexer down, 5xx, wrong chain, nothing loaded yet): "We can't load this circle's history right now..." with a Retry button. Never a crash, never an empty list that looks real.
  - _stale_: the last good copy stays on screen with "Last updated N minutes ago" and Refresh, when a refresh fails or the indexer is more than 150 blocks (about 5 minutes) behind the chain.
  - _catching up_: when the indexer answers `known: false` (a circle created a moment ago that the indexer hasn't reached) or hasn't indexed anything yet, a loader with "Reading this circle's history. New circles show up here within a minute." The hook polls every 5 seconds while catching up or while the indexer is behind the tip, and every 30 seconds otherwise, so a brand-new circle and a payment made a moment ago appear without a reload.
  - A wrong-chain indexer is a misconfiguration and shows the error state.
- **Required settings, every build.** `apps/web/next.config.ts` (`REQUIRED_PUBLIC_ENV`) stops `next build` when any of these is missing or malformed, with a message naming the setting and the `docs/deploy.md` step:
  - `NEXT_PUBLIC_INDEXER_URL`: an `https://` URL. Plain `http://` is accepted only for an indexer on this machine in a build whose RPC is also on this machine.
  - `NEXT_PUBLIC_VAPID_PUBLIC_KEY`: base64url of an uncompressed P-256 point (65 bytes, first byte `0x04`), so a pasted private key or a truncated key fails the build instead of failing in members' browsers.
  - `NEXT_PUBLIC_WC_PROJECT_ID`: as in 0060, but without the local exemption. A dummy id works locally (the phone option shows; a real pairing needs a real id).
- **Local builds have all three.** `pnpm dev:local` always starts the local indexer (the `--indexer` flag is gone), makes a VAPID pair for the run and writes a dummy WalletConnect id (or `DEV_WC_PROJECT_ID`) into `.env.local`. E2E and `pnpm rehearse:fuji` already started the indexer and made VAPID keys. CI builds that reach no network pass dummies.
- **No hidden-when-empty paths.** Reminders no longer have a "not set up on this site" state in the app, and the phone connector is always in the wagmi config. A Worker without its VAPID private key still answers 503, which the app shows as the existing plain message.
- **Indexer stays at the tip.** `CONFIRMATIONS` goes from 1 to 0 on Fuji and mainnet: Avalanche's RPC serves only accepted (final) blocks, and with no RPC tail in the app every block the indexer trails is a block members can't see.

## Alternatives considered

- **Keep the RPC fallback, add a warning when it is used.** Still two code paths, and the slow path is slowest exactly when people look (old circles). Rejected by the founder.
- **Fall back only for the newest blocks (RPC tail).** Small, but it's still a second source and hides an indexer that has stopped. Rejected; the 5-second poll while behind does the same job through the indexer.
- **A setting to turn the indexer off for local work.** That is the optional feature the founder ruled out; `pnpm dev:local` starts it instead.

## Consequences

- The indexer is now part of the app's availability: if it is down, history and charts show the error state until it is back (live balances and actions keep working). The monitor alerts (ADR 0041) and `/v1/health` are what the owner watches. If D1 fills up (ADR 0047), history goes stale with "last updated" until the database is cleared or moved; there's no RPC to cover it.
- Owner actions before the next Cloudflare Pages build: `NEXT_PUBLIC_INDEXER_URL` (after the indexer deploy) and `NEXT_PUBLIC_VAPID_PUBLIC_KEY` join `NEXT_PUBLIC_WC_PROJECT_ID` in Production and Preview, or the build fails. `docs/deploy.md` steps 4 to 6 are no longer optional.
- `pnpm dev:local` needs wrangler to run locally and takes longer to start (the indexer is up before `next dev`).
- The app bundle loses the chunked RPC reader. E2E S-E2E-54/55 cover the indexer returning 500 or being unreachable and the recovery; S-WEB-68/69 cover the build check; S-ACT-07..09 cover the hook's states.
