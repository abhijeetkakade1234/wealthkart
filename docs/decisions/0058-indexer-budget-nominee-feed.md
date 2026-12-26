# 0058. Indexer: backup wallet events in the feed, Multicall3 monitor reads, one subrequest budget per cron run

- **Status:** Accepted
- **Date:** 2026-12-07

## Context

Two loose ends in the indexer Worker (ADR 0036, 0041, 0047, 0052).

1. ADR 0056 added five backup wallet events to the vault: `NomineeSet`, `NomineeClaimRequested`, `NomineeClaimApproved`, `NomineeClaimCancelled` and `NomineePaid`. Nobody had checked that the indexer stores them, and the activity feed skipped them, so a claim on someone's whole share never showed up in the circle's history. Votes on a claim showed as "voted yes on request 7", because the feed only knew join and dormant requests.
2. The Workers free tier allows 50 outgoing requests (subrequests) per invocation. The cron that runs every minute shares them between catch-up, the contract monitor, the alert webhook and reminders, and nothing counted them. The monitor alone made 2 to 4 calls per circle (`asset()`, then the balance, `totalAssets()` and `loansOutstanding()`), 25 circles a run. A catch-up of 50 ranges could make more than 100 calls. Past 50 the Worker throws, and everything after that point in the run is lost.

## Decision

**Backup wallet events.**

- The indexer already decodes every event in the SDK's `circleVaultAbi` and stores it in the generic `logs` table, so the five events were being indexed. No code change and no D1 migration: the table keeps the event name and its arguments as JSON. A unit test (S-IDX-08) encodes each event as the chain logs it, runs it through the real viem reader, `indexStep` and the API, and checks the arguments come back.
- The app's RPC fallback calls `getContractEvents` with the whole vault ABI and no event filter, so it returns them too.
- The activity feed (`apps/web/src/lib/feed.ts`) gets one sentence per event, in en, hi and mr (`activity.*`, glossary words from `docs/i18n.md`: backup wallet, share, notice period). Claim requests are remembered like join and dormant requests, so `Voted` reads "voted yes on paying CarolK's share to their backup wallet". `RequestClosed` for a claim (kind 2) is shown only when the claim failed or ran out of time. A pass is told by `NomineeClaimApproved` and a cancel by `NomineeClaimCancelled`, so neither shows twice. The request and the vote steps go under Votes; naming, cancelling and the payout go under Members.

**Monitor reads through Multicall3.**

- `viemMonitor` reads up to 100 circles in one `aggregate3` call on Multicall3 (`0xcA11bde05977b3631167028862bE2a173976CA11`, at the same address on Fuji, mainnet and the local E2E anvil chain, which `apps/web/e2e/support/multicall3.cjs` sets up). For each circle: `asset()`, `totalAssets()`, `loansOutstanding()` and Multicall3's `getEthBalance(circle)`. A second `aggregate3` reads `balanceOf(circle)` on the token for USDT circles only. A batch costs at most 2 subrequests, so 200 circles cost 4.
- Every call has `allowFailure: true`. A circle whose own calls revert gets an `unreadable` alert that names what failed. The other circles in the batch are still checked, and the alert resolves once the circle can be read again. A circle without `asset()` (built before ADR 0046) is an AVAX circle, not a failure. If the whole read fails (RPC down), the batch is skipped without an alert, as before.
- `MONITOR_BATCH` goes from 25 to 200 circles a run, because the reads are now cheap.

**One budget per cron run.**

- `src/budget.ts`: a `Budget` of 45 subrequests (5 under the limit, for retries and anything we forgot to count). Every outgoing request of a cron run goes through `budget.wrap()`: catch-up, monitor and reminder RPC clients get it as viem's `fetchFn`, and the webhook and the pushes get it as their fetcher. It counts each request and throws `BudgetExhausted` instead of going over, so a wrong estimate can't break the run.
- `src/cron.ts` runs the steps in order, and each leaves a reserve for the ones after it:
  - catch-up starts a range only if `1 + ceil(circles / 100)` requests fit and `4 + 1 + 16` stay free (monitor, webhook, reminders when they are on);
  - the monitor starts a batch only if 2 fit and `1 + 16` stay free; the round-robin cursor stops at the last batch it checked;
  - the webhook post needs 1;
  - reminders start only if their reads (8) fit, and send at most as many pushes as are left.
- Whatever doesn't fit waits for the next minute: the catch-up cursor stays at the last saved range, the monitor cursor at the last checked batch, and reminder pairs keep their `next_at`.
- Budgeted viem clients retry once, not three times, so a flaky RPC can't use up the run.
- Each run logs one JSON line with the subrequests used, the indexed block, alerts and reminders sent.

The `fetch` handler (API requests) is its own invocation with its own 50, and it indexes at most 4 ranges, so it stays as it was.

## Alternatives considered

- **A D1 table per event type for nominee events.** The generic `logs` table already serves every event to the app. A table per event would add migrations without adding any query the app needs.
- **Cache each circle's `asset()` in D1.** It never changes, so caching it would save a quarter of the inner calls. But inner calls are free: only the HTTP request counts, and the cache would need a migration and an `asset` column to keep correct. Not worth it at 2 requests per 100 circles.
- **viem's `multicall` action.** It chunks by calldata size (1 KB by default), so 400 calls would become many requests. Our own `aggregate3` encoding makes the batch size an explicit number of circles.
- **JSON-RPC batching for the monitor (as reminders do).** Several RPC providers count each call in a batch against rate limits, and some public endpoints cap batch length. One `eth_call` to Multicall3 is a single call everywhere.
- **Fixed per-step quotas (e.g. 25 / 5 / 15).** Simpler, but most minutes catch-up and reminders have nothing to do. Reserves let catch-up use everything it can while the later steps still always get their share.
- **Counting by hand at each call site.** Easy to miss a retry or a new call. Counting at the `fetch` layer catches everything, and the pre-checks are only there to avoid starting work that can't finish.

## Consequences

- The circle's activity page now shows every step of a backup wallet claim in plain words, in all three languages. S-ACT-06 covers the sentences and S-E2E-50 checks them in the real app, read through the indexer.
- A cron run can't go over the free tier's subrequest limit. S-IDX-10 runs 200 circles, a long catch-up and 10 wallets × 3 devices of reminders in 43 subrequests, and the rest goes out the next minute.
- A far-behind catch-up is slower per minute: with 200 circles and reminders on, about 7 ranges of 2,048 blocks a minute instead of 50. That is still more than 14,000 blocks a minute, far ahead of the chain.
- New alert kind `unreadable`, sent to the webhook like `insolvent`. A circle whose reads revert is worth a look.
- `MonitorReader` changed from `solvency(circle)` to `solvencyMany(circles)`. Its only users are the Worker and its tests.
- Multicall3 must exist on any new network. It does on Avalanche C-Chain, Fuji and the local anvil chain.
