# Engineering standards

How we work in this repo. Short on purpose; each rule exists because skipping it bites later.

## 1. Folder READMEs (mandatory)

Every folder has a `README.md` with:

```md
# <folder name>

**What's here:** one or two lines.
**Open this when:** you need to … (so you can skip it otherwise)
**Key files:** file → one-line purpose
**Depends on / used by:** …
```

A PR that adds a folder without a README fails review. A PR that changes what a folder contains updates its README.

Exceptions: Next.js route folders that hold a single `page.tsx` or `route.ts` (the parent route README describes them), git submodules under `packages/contracts/lib/`, and `__tests__/` folders.

## 2. Decisions → ADRs

Architecture, money flow, security, data or scope decisions get an ADR in `docs/decisions/` before merge. See its README.

## 3. Status and todos

`docs/STATUS.md` holds the current phase and the checklist. Update it in the same PR that completes an item.

## 4. Git

- **Three long-lived branches:** `main` ← `dev` ← `abhijeet`
  - `abhijeet`: day-to-day work; all commits go here
  - `dev`: integration; updated only by PR from `abhijeet`
  - `main`: production; updated only by PR from `dev`
- No other branches unless agreed (a parallel tool worktree may use a short-lived branch that merges into `abhijeet` and is then deleted)
- **Conventional Commits** (`feat(contracts): add exit queue`), enforced by commitlint
- PRs need a green CI; `main` and `dev` are protected
- Versioning and changelog via Changesets

## 5. Husky hooks

| Hook         | Runs                                                                                     |
| ------------ | ---------------------------------------------------------------------------------------- |
| `pre-commit` | lint-staged: Prettier, ESLint (changed TS), Solhint + `forge fmt --check` (changed .sol) |
| `commit-msg` | commitlint (conventional)                                                                |
| `pre-push`   | `turbo typecheck` + unit tests for affected packages                                     |

## 6. CI (GitHub Actions)

On every PR:

1. Install (pnpm, cached) → Turborepo affected graph
2. Lint + format check (ESLint, Prettier, Solhint, `forge fmt --check`)
3. Typecheck (`tsc --noEmit`, strict)
4. Contracts: `forge build` (size check), `forge test` (scenarios, fuzz, invariants), coverage gate, `forge snapshot --diff`
5. Slither + Aderyn (fail on new high/medium)
6. Rules engine: Vitest + differential vectors vs contracts
7. Web: build static export, Playwright E2E against Anvil
8. Preview deploy to Cloudflare Pages (comment the URL on the PR)

On `main`: the same, plus a production deploy of `apps/web` to Cloudflare Pages.

**Which branch runs where (founder setting, 2026-11-16; ADR 0051).** Cloudflare Pages builds only `main` and `dev`:

| Branch     | Cloudflare              | `NEXT_PUBLIC_NETWORK`                                                                                                       |
| ---------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `main`     | Production              | `fuji` for now; `mainnet` after the audit                                                                                   |
| `dev`      | Preview (branch deploy) | `fuji`                                                                                                                      |
| `abhijeet` | not deployed            | n/a                                                                                                                         |
| your PC    | `pnpm dev:local`        | `fuji` against a local anvil (chain id 43113): the script deploys the contracts and writes `apps/web/.env.local` (ADR 0053) |

`pnpm dev:local` (root) starts anvil, deploys the factory, libraries and faucet test USDT like the E2E setup, gives the anvil test wallets test USDT, starts the indexer Worker with a fresh VAPID pair, writes `apps/web/.env.local` (all required settings, a dummy WalletConnect id) and runs `next dev`; add `--fund 0x...` for your own wallet. Ctrl+C stops everything and removes the generated `.env.local`. Details in `apps/web/README.md`.

`pnpm rehearse:fuji` (root) rehearses the Fuji deploy on a fork of Fuji with the deploy workflows' own scripts (`packages/contracts/scripts/deploy.mjs`, `workers/indexer/scripts/check-deploy-config.mjs`), the indexer, a Pages-style build and a Playwright smoke, then prints a checklist; also a manual workflow, "Rehearse Fuji deploy" (ADR 0061, `docs/deploy.md` step 0).

**Required build settings (ADR 0063).** Every `next build` needs `NEXT_PUBLIC_INDEXER_URL` (https; plain http only for a local indexer with a local chain), `NEXT_PUBLIC_VAPID_PUBLIC_KEY` (base64url P-256 public key) and `NEXT_PUBLIC_WC_PROJECT_ID`, or it stops with a plain message (`REQUIRED_PUBLIC_ENV` in `apps/web/next.config.ts`). No exemptions: `pnpm dev:local`, the E2E config and `pnpm rehearse:fuji` fill them in, and the CI build and Lighthouse jobs pass dummies (an `.invalid` indexer host, a throwaway public key) because they reach no network. Circle history comes only from the indexer; there's no RPC fallback.

Set the variables per environment in the Pages project (Settings, Environment variables: Production and Preview). Going live is changing Production to `mainnet` and redeploying `main`.
Nightly: deep invariant runs, Fuji fork tests, dependency audit.
Contract deploys: **manual workflow** with environment approval (Fuji / mainnet), verify on Snowtrace, write the address to `packages/contracts/deployments/<chain>.json`, sdk picks it up.

## 7. Code rules

- TypeScript strict; no `any` without a comment saying why
- Money is `bigint` (wei) everywhere in TS; format only at display
- Contracts: Solidity pinned version, OpenZeppelin, checks-effects-interactions, `ReentrancyGuard` on value transfers, custom errors, events for every state change (the indexer depends on them), NatSpec on all externals
- No loops over members in write paths (ADR 0015)
- Web: Next.js 16 builds dev and production with Turbopack (ADR 0065). No `webpack()` hook in `next.config.ts`; module aliases go in `turbopack.resolveAlias`. Lint is the ESLint CLI with the flat `eslint-config-next` configs, and the React Compiler rules from `eslint-plugin-react-hooks` 7 are errors: fix the code (state from a prop change during render, `useSyncExternalStore` for browser facts); a real exception is one `eslint-disable-next-line` with its reason
- Circle contracts are immutable (ADR 0020): no proxies, no `delegatecall` to mutable targets. Every new factory version ships with migration tests (old circle → new circle, balances and shares identical)

## 8. Secrets and config

- `.env.example` documents every variable; real values live in GitHub Actions secrets / Cloudflare env only
- Reminders (ADR 0052): the VAPID private key is a Worker secret only (`wrangler secret put VAPID_PRIVATE_KEY`, plus `--env mainnet` with its own pair); the public key goes in `workers/indexer/wrangler.toml` and the Pages variable `NEXT_PUBLIC_VAPID_PUBLIC_KEY`. Make a pair with `pnpm --filter @wealthkart/indexer vapid:keys`
- Required build settings (ADR 0060): `next build` for Fuji or mainnet stops if a variable in `REQUIRED_PUBLIC_ENV` (`apps/web/next.config.ts`) is missing; today that is `NEXT_PUBLIC_WC_PROJECT_ID` (public Reown project id, locked to our domains by its allowlist). Builds against a local anvil are exempt; CI's non-deployed builds use a dummy id
- Deployer keys are never on a laptop for mainnet: hardware wallet or multisig (Safe)
- Guardian (pause only, limited per ADR 0020) = founder multisig (Safe); no one holds upgrade or fund-moving powers

## 9. Security

- `SECURITY.md`: how to report a vulnerability
- Pre-mainnet: external audit, bug bounty
- Runtime: monitoring and alerts on contract events (large exits, pauses, failed automation), and an incident runbook in `docs/runbook.md`
