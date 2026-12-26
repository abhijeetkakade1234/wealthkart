# To do

What's open right now. Phase-level progress is in [PHASES.md](PHASES.md); the full checklist is in [docs/STATUS.md](docs/STATUS.md).

Last updated: 2026-12-25

## Done in Phase 1

- [x] Activity feed with a Snowtrace link for every entry
- [x] Indexer: Cloudflare Worker + D1 (`workers/indexer`)

## Phase 2 (done)

- [x] Foundation: blueprint factory, shared ledger, rules with on-chain limits

- [x] Loan request → member vote → AVAX sent automatically
- [x] Interest, repayment, tenors, medical loans, caps, reserve (one loan per member for now)
- [x] Interest late fees, default after 2 missed months, frozen shares, settle by vote
- [x] Rule changes, fee waivers, dissolve and guardian-off by vote (contracts; screens in progress)
- [x] Exits: notice period → payout (Chainlink Automation, with a manual fallback) (contracts; screens in progress)
- [x] Independent reviews of loans, exits and governance; all high and medium findings fixed (ADR 0043)
- [ ] Open by design or deferred to the audit: RT-08 (unpaid interest not in NAV), RT-13 (migration), RT-15 (k ramp), RT-18 (exit haircut for overdue loans)
- [x] Screens: leaving, pause, proposals, rule changes, waivers, closing a circle
- [x] Loan screens

## Phase 3 (audit and mainnet beta)

- [x] Returns, projections and history CSV
- [x] Contract monitoring and alerts (indexer)
- [x] Security policy, bug bounty terms, audit pack
- [x] Reputation record (soulbound), wired into payments and loans, and the public repayment record page
- [x] Member cap 3 to 50 per circle (ADR 0045)
- [x] Circles in AVAX or USDT, chosen once at creation (ADR 0046, 0048), reviewed and hardened (ADR 0050)
- [x] Fuji or mainnet chosen by the environment; `main`/`dev`/local mapping (ADR 0051)
- [x] Indexer stays inside D1's free tier (ADR 0047); monitor reads USDT balances
- [x] Fund-safety campaign: every action mixed at random, liveness checked from every state, one real lock found and fixed (ADR 0062, [report](docs/redteam/2026-12-07-fund-safety.md))
- [x] RT-FS-02 fixed: frozen members are out of every quorum base and dormant votes can't expire (ADR 0064)
- [ ] For the audit: RT-FS-04 (exits paid at full NAV over defaulted loans)

## Next: Phase 4 (growth)

- [x] Landing page with the "one month" scroll scene (ADR 0049)
- [x] Legal pages (draft): privacy, terms and risks (ADR 0055)
- [ ] Lawyer review of privacy/terms/risks (checklist in `docs/legal/README.md`)
- [x] Reminders (Web Push, keyed by wallet, ADR 0052)
- [x] Circle templates: Friends, Family, Office, Custom pre-fill the create form (ADR 0054)
- [x] Hindi and Marathi: the whole app, sign-in, and `/hi/` `/mr/` landing, start and how-it-works pages (ADR 0057)
- [ ] Native-speaker review of the Hindi and Marathi copy before mainnet (glossary in `docs/i18n.md`)
- [x] Onboarding guide at `/start` and a first-run checklist on the home screen (ADR 0054)
- [x] Nominee (backup) wallet in the contracts and app; the checklist reads it from the chain (ADR 0056)
- [x] Backup wallet steps in the activity feed; indexer cron stays under the free tier's 50 requests a run, monitor reads batched with Multicall3 (ADR 0058)
- [x] Free space in the vault (now 23,103 B after the nominee wallet, 1,473 B left under 24 KB)
- [x] "Get test USDT" faucet button on test network builds (ADR 0053)
- [x] Sign in with Core on your phone through WalletConnect, Core only, loaded on tap (ADR 0060)
- [x] E2E for USDT loans (pay interest, repay) and the approve retry (S-E2E-27/28, ADR 0059)
- [x] Confirm on a fork that Avalanche USDt allows re-approving over a non-zero allowance: it does (S-USDT-12, ADR 0059)
- [ ] Re-run the USDt fork test (`AVAX_FORK_RPC=... forge test --match-path test/AvalancheUsdtApprove.fork.t.sol`) before mainnet and after any USDt upgrade
- [x] `pnpm dev:local`: one command for anvil + contracts + app on a PC (ADR 0053)
- [x] Configurable E2E ports so parallel runs can't clash (`pnpm e2e:isolated`, ADR 0053)
- [x] `pnpm rehearse:fuji`: the whole Fuji deploy rehearsed on a fork of Fuji, with a pass/fail checklist (ADR 0061)
- [x] No optional features: history only from the indexer (plain error, stale and catching-up states), indexer URL, VAPID key and WalletConnect id required by every build (ADR 0063)
- [x] Next.js 16 with React 19.3: Turbopack builds, flat ESLint config, React Compiler lint rules on (ADR 0065)
- [ ] Move the three mount-time storage reads (join request id, first-run checklist, reminders) to `use(browser())` or `useSyncExternalStore` and drop their lint exceptions (ADR 0065)

## Owner actions (saved for after all phases are coded)

Step-by-step for the Fuji ones: [docs/deploy.md](docs/deploy.md).

- [ ] Phase 1 milestone: G1 plus 2–3 test circles on Fuji, demo video, Team1 application
- [ ] Deploy the indexer: create the D1 database, add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, run **Deploy indexer**, set `NEXT_PUBLIC_INDEXER_URL` (https). **Required**: builds fail without it, and history comes only from the indexer (ADR 0063)
- [ ] Reminders: `pnpm --filter @wealthkart/indexer vapid:keys`, public key in `workers/indexer/wrangler.toml` and the Pages variable `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `wrangler secret put VAPID_PRIVATE_KEY` (own pair for `--env mainnet`), check `APP_DOMAINS` is the real domain. **Required**: builds fail without `NEXT_PUBLIC_VAPID_PUBLIC_KEY` (ADR 0063)
- [ ] Merge `abhijeet` → `dev` → `main` (ongoing): https://github.com/abhijeetkakade1234/wealthkart/compare/dev...abhijeet
- [ ] Fuji deploy: run `pnpm rehearse:fuji` first (docs/deploy.md step 0), then GitHub environment `fuji` with `DEPLOYER_PRIVATE_KEY`, faucet AVAX, run the deploy workflow
- [ ] Branch protection on `main` and `dev`
- [ ] Reown project id for "Use Core on your phone" (ADR 0060): create a free AppKit project at cloud.reown.com, add the production, `wealthkart.pages.dev` and `dev.wealthkart.pages.dev` domains to its allowlist, set `NEXT_PUBLIC_WC_PROJECT_ID` for both Pages environments. **Required**: every build fails without it ([docs/deploy.md](docs/deploy.md) step 6)
- [ ] Commission the illustrator (the landing hero is still the placeholder piece)
- [x] Cloudflare Pages builds only `main` (Production) and `dev` (Preview)
- [ ] Set `NEXT_PUBLIC_NETWORK=fuji` for both Pages environments (Production switches to `mainnet` after the audit)
- [ ] GitHub `mainnet` environment with required reviewers
- [ ] Book the lawyer review (before mainnet)
