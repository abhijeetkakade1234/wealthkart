# Status: where we are and what's left

**Current phase: Phase 4, growth** (Phases 0–2 done; Phase 3 code done, its audit, bug bounty and mainnet deploy are owner/external; the Phase 1 milestone is deferred by the owner). Work lands on `abhijeet`.
Last updated: 2026-12-25

How to use this file:

- Tick `[x]` when done; add the PR or commit link if there is one.
- New work goes under the right phase. Don't start a later phase's items while the current phase's exit criteria are open.
- Phase details: [`../PLAN.md`](../PLAN.md) §5. Why things are this way: [`decisions/`](decisions/README.md).

---

## Phase 0: Foundation (target: 2 weeks)

**Exit criteria:** rule engine tested against G1 (done) · Core connect on Fuji · CI green · designs approved

### Planning

- [x] Understand G1 (guide + sheet) → `CLAUDE.md`
- [x] Product plan → `PLAN.md`
- [x] Decisions recorded → `docs/decisions/` (ADR 0001–0026)
- [x] Page map + monorepo layout
- [x] Testing strategy → `docs/testing.md`
- [x] ADR 0014: deadlines in UTC; UI shows local time too
- [x] ADR 0016: nominee wallet
- [x] ADR 0015: no loops over members
- [x] ADRs 0017–0022: payment holiday, loan cap vs stake, rule-change delay + rage-quit, immutable contracts, dissolve vote, rules as a parameter menu
- [x] Red-team PLAN.md → `docs/redteam/2026-11-plan-redteam.md` (32 findings; membership blockers fixed in ADRs 0028–0030)

### Repo and tooling

- [x] Monorepo: pnpm workspaces + Turborepo (pnpm store on D:)
- [x] `README.md` in every folder (exceptions in `docs/engineering.md` §1)
- [x] TypeScript strict, ESLint, Prettier, Solhint, `forge fmt`
- [x] Husky: pre-commit (lint-staged), commit-msg (commitlint), pre-push (typecheck + unit tests)
- [x] GitHub Actions CI, first version: format, lint, typecheck, test, build, Foundry fmt/build/test + Solhint + Slither (coverage gate, E2E still to add)
- [ ] Cloudflare Pages project + preview deploy per PR
- [x] PR template, CODEOWNERS
- [ ] Branch protection on `main` and `dev` (GitHub settings, owner action)
- [x] `.env.example`, secrets in GitHub/Cloudflare only
- [x] Manual "Deploy contracts" workflow (Fuji, environment approval, Snowtrace verify)
- [ ] Create GitHub environment `fuji` with `DEPLOYER_PRIVATE_KEY` (and optional `FUJI_RPC_URL`), fund the deployer from the Fuji faucet, run the workflow, commit `packages/sdk/src/deployments/43113.json`

### Contracts (`packages/contracts`)

- [x] Foundry project (D: oolsoundry), forge-std v1.9.7, OpenZeppelin v5.4.0
- [x] `PeriodMath` + `SharesMath` libraries with unit + fuzz tests
- [x] Solhint, Slither in CI (Slither first run happens in CI; not runnable on the dev machine)
- [x] `CircleFactory` + `CircleVault` contributions slice (shares/NAV, fees, holidays, invariants)
- [x] Scenario test harness (actors: honest member, late payer, attacker, contract wallet)

### SDK (`packages/sdk`)

- [x] Generated ABIs, chains, deployments map, formatting helpers

### Rules engine (`packages/rules`)

- [x] NAV/shares, UTC periods, late fees, payment holidays (15 scenario tests)
- [x] Interest, tenors, XIRR (`src/interest.ts`, `src/xirr.ts`; rules 15/17/18, repayment order)
- [x] G1 sheet fixtures: reproduce ₹35,73,552 value and ₹8,65,375 interest (exact; `test/g1-replay.test.ts`, gaps in `docs/testing.md`)

### Web (`apps/web`)

- [x] Next.js 15 static export (upgraded to Next.js 16 with Turbopack, ADR 0065)
- [x] PWA manifest + service worker (app-shell cache, never caches RPC; icons generated at build)
- [x] shadcn/ui init + "Gallery" theme tokens + fonts (ADR 0025, `docs/ui.md`)
- [x] Placeholder cut-paper SVG piece set (`components/art`) + address-based avatar and circle-cover generator
- [x] Interaction kit (ADR 0026): Button (press/working/done/failed), AnimatedIcon, StateView (8 states), TxTracker, ErrorBoundary (app/page/widget), safeCall wrapper, toast helpers, plain-language message catalogue, no-emoji lint (`feat/interaction-kit`; showcase at `/kit`)
- [x] Shared components: AppShell, PageHeader, StatCard, DataTable, Pagination (URL state), SearchInput (300 ms debounce), Empty/Error/Loading states, AddressLabel, AvaxAmount, TxButton, CountdownUTC
- [x] Landing page: minimal placeholder only (design later)
- [x] Look direction picked: "Gallery" (ADR 0025, `docs/design/gallery.html`)
- [x] Illustrator brief → `docs/design/illustrator-brief.md`
- [ ] Commission the illustrator (owner action)
- [x] SEO base: metadata, sitemap, robots, OG images, JSON-LD, `/llms.txt` + `/llms-full.txt` + `.md` twins (ADR 0024, 0027, `docs/seo.md`)
- [x] Public pages: how-it-works, faq, rules, security (typed content in `src/content`, ADR 0027)
- [x] Lighthouse budget in CI for public pages (docs/seo.md §2)
- [x] Core Wallet connect (EIP-6963), Fuji network switch, access gate
- [x] WalletConnect for Core mobile: "Use Core on your phone" on sign-in, own QR on computers, `core://` link on phones, loaded on tap; `NEXT_PUBLIC_WC_PROJECT_ID` required for deployed builds (ADR 0060). Owner: create the Reown project and set the id
- [x] App shell: top bar, sidebar, bottom nav, page header, portfolio empty state
- [x] Circle pages: create, overview (members table, URL pagination), pay + holiday, UTC countdown
- [x] Circle switcher dropdown in the top bar

### Testing

- [x] Playwright E2E against a local anvil chain with a fake Core wallet; every user-facing feature ships with one (CLAUDE.md)

### Other

- [ ] Figma: portfolio, create, join, pay, loans, votes, members
- [ ] Lawyer review booked (pre-mainnet); brief and checklist in `docs/legal/README.md`

---

## Phase 1: MVP on Fuji (circles, vault, contributions)

- [x] Create circle → deploy via factory (single-page form; wizard steps later if needed)
- [x] Invite link → join request → member vote → member (ADR 0028; `/app/join`, `/app/circle/votes`, E2E S-E2E-04..06)
- [x] Founders accept their invite before they count (RT-02)
- [x] Factory `isCircle` registry and web guard against look-alike circles (RT-01)
- [x] Display names (unique, cooldown, ADR 0029); set from the circle overview (S-E2E-07)
- [x] Sign-in page (`/login`, split layout) with safe return path (S-E2E-08..10)
- [x] Contribute AVAX; shares minted at NAV
- [x] Late fees 1 and 2 (lazy), capped at half the installment (ADR 0030)
- [x] Dormant-member vote (ADR 0032): propose after N missed months, >50% yes, pay or `wake()` to return; members table action, Votes card, dormant notice; forge S-MEM-07/08, S-RT-18, S-TRUST-03, invariants I-12/I-13; E2E S-E2E-11/12
- [x] Vault split into linked libraries (ADR 0031): `Membership` module; factory 18.4 KB (was 23.99 KB)
- [x] Red-team leftovers for membership (ADR 0033): voting rights after N payments with a running voter count as the quorum base (RT-03), 3 open requests per member and inviter stats on join cards (RT-03, RT-05), circle names without links (RT-26); RT-07's quorum part is handled by the dormant vote. Forge S-RT-05/06/34, invariant I-12b; E2E S-E2E-14
- [x] Portfolio across circles; circle overview charts; contribution heatmap (ADR 0034): circle value, money in each month, value of one share, payments heatmap with year filter, portfolio totals and split; every chart has a table view; unit S-ACT-02..04; E2E S-E2E-15
- [x] Activity feed + Snowtrace links: `/app/circle/activity`, every event as a plain sentence with UTC time, filters (payments, members, votes), 300 ms search over names, addresses and tx, 20 per page, URL state; unit S-ACT-05; E2E S-E2E-16
- [x] Indexer (ADR 0036): `workers/indexer` Cloudflare Worker + D1, cron every minute plus catch-up per request, paged API; the app reads history from it (RPC fallback removed by ADR 0063); unit S-IDX-01..06; every E2E run goes through it. Deploy is an owner action (`deploy-indexer.yml`)
- [ ] **Milestone (deferred by the owner, 2026-11-15):** G1 + 2–3 test circles on Fuji; demo video; Team1 application

## Phase 2: Loans and governance

- [x] Phase 2 foundation (ADR 0037): blueprint factory (3.2 KB; vault code in data contracts), shared `Ledger` with push-then-pull payouts (RT-20), `Rules` in storage with on-chain bounds, Membership hooks, one marked vault section per module
- [ ] Each Phase 2 feature lands as its own module under `src/modules/` (ADR 0031, 0037); vault has ~9 KB runtime left
- [ ] Re-enable Slither `locked-ether` once exits exist
- [ ] Red-team Phase 2 items: NAV includes interest owed and marks down overdue loans (RT-08, RT-18), k rises with tenure (RT-15), guarantee locks shares (RT-16), no new loans while exits wait (RT-17), pull-payment fallback for wallets that reject AVAX (RT-20), migration targets from a timelocked registry (RT-13)
- [x] Module security reviews (governance, exits, loans) and their fixes: member-bar votes, automatic rule switch-over, rage-quit notice, linked-list exit queue, cash-based dissolution claims, one capped payout path, transient reentrancy lock (ADR 0043, `S-RV-*`)
- [ ] Loan request → vote → auto-disbursal
- [ ] Interest, partial payments, repayment allocation, auto-close
- [ ] Tenors (rule 15), minimum interest (rule 17), medical loans (rule 18), cap (rule 13), reserve (rule 12)
- [ ] Interest late fees; default after 2 missed months; share freeze (borrower + guarantor)
- [x] Governance contracts (ADR 0040): rule change (delay, then next period; rage-quit window), fee waiver with a fixed reason, dissolve + pro-rata claims, guardian off; admit member and dormant votes live in Membership. Risky-parameter supermajority (RT-12) still open
- [ ] Exit: notice → NAV snapshot → Chainlink Automation payout + permissionless fallback
- [x] Exits and governance screens: leave with notice, collect, waiting-for-cash and rage-quit notes, guardian pause banner and button, withdraw refused payouts; proposals on Votes (rule change with before/after and apply, fee waiver, dissolve + claim, guardian off) with a "New proposal" dialog checked against `Rules.validate` bounds; E2E S-E2E-18..22
- [x] Loans screens (ADR 0044): Loans page (your loan with interest due, tenor timeline, pay interest, repay part or full, default notice and how to lift it; ask dialog with live limit checks and a cost preview; guarantor notice with "Back this loan"; all loans with URL filters, sort and search, "Mark as defaulted", "Ask the circle to settle"), loan and settle cards on Votes (`?lpage=`), loan sentences in Activity; unit S-WEB-50..61, E2E S-E2E-23..26
- [ ] Charts: vote tallies (done: loans outstanding per member, where the money is, inflows, NAV per share)
- [ ] **Milestone:** full rulebook on-chain; test report published

## Phase 3: Audit and mainnet beta

- [x] Full analytics, XIRR, projections, CSV export
- [x] Reputation SBT
- [x] Member cap 3 to 50 (ADR 0045)
- [x] Circles in AVAX or USDT, fixed at creation; USDT reviews fixed (ADR 0046, 0048, 0050)
- [x] Network chosen by the environment: `main` Production, `dev` Preview on Fuji, local anvil (ADR 0051)
- [x] Indexer D1 free-tier guard (ADR 0047)
- [ ] Testnet bug bounty
- [ ] External audit + fixes
- [ ] Mainnet deploy with deposit caps; contract verification on Snowtrace
- [x] Monitoring and alerts on contracts (USDT-aware)
- [x] Fund-safety campaign (ADR 0062): combined invariant suite I-15..I-23 for AVAX and USDT with hostile wallets, freezes and fees; liveness probes and a full wind-down after every run; gas at the bounds; eight-year lifecycle replay; Halmos on the maths; nightly deep profile. Fixed RT-FS-01 (two defaults could lock an exit for good: settle with no vote after a 3-month grace). Open for the audit: RT-FS-04 exits at full NAV over defaulted loans
- [x] RT-FS-02 quorum gridlock fixed (ADR 0064): frozen members leave the quorum base (fresh vote stamp when the freeze lifts), and a dormant vote that ends without quorum is decided by the votes cast. S-FS-07..11, invariant I-24 with two gridlock-shaped suites, app tally and E2E S-E2E-FS-08
- [ ] **Milestone:** G1 live on mainnet

## Phase 4: Growth

- [x] Landing page: plain-language sections, cut-paper hero, GSAP scroll scene (ADR 0049)
- [x] Legal pages (draft): `/privacy`, `/terms`, `/risks` in plain words with a "Draft, pending legal review" note; footer Legal row, sign-in agreement line, sitemap, llms.txt; privacy page tested against what the code stores (ADR 0055, S-LEGAL-01..08, `docs/legal/README.md`)
- [ ] Lawyer review of privacy, terms and risks (checklist in `docs/legal/README.md`), then remove the draft notes
- [x] Reminders (Web Push, wallet-keyed, ADR 0052): indexer cron sends installment, late-fee, interest, vote and money-waiting reminders in UTC stages; SIWE to turn on, device token after; Reminders card per circle and a Settings page; unit S-REM-01..44, E2E S-E2E-33..36. VAPID keys are an owner action
- [x] Circle templates (friends / family / office / custom) on the create form (ADR 0054)
- [x] Hindi + Marathi (ADR 0057): typed dictionaries in `src/i18n` (hi and mr load on demand), all of `/app`, sign-in, the checklist and the message catalogue; language picker in the header, sign-in and Settings, saved as `wk.locale`; static `/hi/` and `/mr/` landing, `/start` and `/how-it-works` with hreflang and sitemap entries; Noto Devanagari fonts only for hi/mr; glossary in `docs/i18n.md`; S-I18N-01..24
- [ ] Native-speaker review of the Hindi and Marathi copy before mainnet (`docs/i18n.md`)
- [x] Onboarding guide `/start` (install Core, back up phrase, get AVAX) + first-run checklist (ADR 0054)
- [x] "Get test USDT" faucet button on test network builds (ADR 0053)
- [x] USDT loans and the approve retry in E2E (ADR 0059): S-E2E-27 (loan voted through and paid out in USDT, interest and full repayment approve-then-pay, activity in USDT) and S-E2E-28 (pay step rejected after the approve: plain failed state, retry with no second approve); fake Core can reject a transaction; anvil runs with 14 accounts
- [x] Avalanche USDt re-approve checked on a C-Chain fork (S-USDT-12, opt-in `AVAX_FORK_RPC`): non-zero to non-zero works, so the app keeps approving directly (ADR 0059)
- [ ] Re-run the USDt fork test before mainnet and after any USDt implementation upgrade
- [x] Dev tools: `pnpm dev:local` (anvil + contracts + app on a PC) and configurable / free E2E ports (`pnpm e2e:isolated`) (ADR 0053)
- [x] Fuji deploy rehearsal: `pnpm rehearse:fuji` forks Fuji, runs the workflows' own deploy script and `wrangler.toml` check (now shared scripts, and the check also refuses `FROM_BLOCK = 0`), starts the indexer from a filled copy, builds like Pages, runs a Playwright smoke (S-REH-01..08) and prints a checklist; `--no-fork` offline; manual "Rehearse Fuji deploy" workflow (ADR 0061, docs/deploy.md step 0)
- [x] Nominee (backup) wallet built (ADR 0016, 0056): `setNominee`, claim vote at 66%, notice of at least 30 days, payout through the exit queue to the nominee, any member action ends a claim; Backup wallet card, "You are the backup wallet for ...", claim cards on Votes, cancel alert; checklist reads `nomineeOf`; S-NOM-01..16, I-14, S-E2E-50/51; self-review in `docs/redteam/2026-11-16-nominee-review.md`
- [x] Backup wallet events in the activity feed (en/hi/mr) and covered in the indexer; monitor reads batched with Multicall3 (200 circles = 4 requests, failing circle reported); one 45-subrequest budget per cron run across catch-up, monitor, webhook and reminders (ADR 0058); S-IDX-08..10, S-ACT-06, S-E2E-50 checks the feed
- [x] No optional features (ADR 0063): circle history (activity, charts, loans list) only from the indexer, no RPC fallback; one `HistoryView` with error + Retry, stale with "last updated", and "catching up" for a circle the indexer hasn't reached (polls every 5 s until it has); `NEXT_PUBLIC_INDEXER_URL` (https), `NEXT_PUBLIC_VAPID_PUBLIC_KEY` (65-byte P-256) and `NEXT_PUBLIC_WC_PROJECT_ID` required by every build, local ones too; `pnpm dev:local` always starts the indexer with a VAPID pair; reminders and phone sign-in have no hidden path; indexer `CONFIRMATIONS` 0; S-WEB-68/69, S-ACT-07..09, S-E2E-54/55. Owner: set all three Pages variables before the next build
- [x] Next.js 16.5 with React 19.3 (ADR 0065): Turbopack builds dev and production, WalletConnect aliases moved to `turbopack.resolveAlias`, flat ESLint config, React Compiler lint rules on as errors (five places fixed, five named exceptions); static export unchanged apart from Next's new per-segment prefetch files; `scripts/fix-export-segments.mjs` undoes Next's Windows-only misnaming of those files (S-WEB-70..72)
- [ ] Move the three mount-time storage reads (join request id, first-run checklist, reminders) to `use(browser())` or `useSyncExternalStore` and drop their lint exceptions (ADR 0065)

## Phase 5: USDC vaults + WealthKart L1

## Phase 6: Ecosystem (credit lines, reserve yield by vote; no circle-to-circle lending, ADR 0035)
