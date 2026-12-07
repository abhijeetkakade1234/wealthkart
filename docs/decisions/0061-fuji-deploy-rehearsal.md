# 0061. Rehearse the Fuji deploy on a fork before the real one

- **Status:** Accepted
- **Date:** 2026-12-07

## Context

The first Fuji deploy (docs/deploy.md) is a one-time owner action spread over two GitHub workflows, a hand-edited `wrangler.toml`, Cloudflare Pages variables and a manual smoke test. None of it had ever run end to end: the contracts workflow had never deployed, the indexer had only run from its `[env.e2e]` section against a fresh anvil, and the web app had only been built with the E2E overrides. A mistake would show up on the owner's first try, with real secrets and a public chain, which is the worst place to find it.

`pnpm dev:local` and the E2E suite (ADR 0053) don't cover this. They deploy with their own TypeScript deploy code at fixed addresses, use the e2e indexer settings, and start at block 0.

## Decision

- **`pnpm rehearse:fuji`** (repo root, `apps/web/scripts/rehearse-fuji.mjs`) runs the deploy on the PC in one command, on free ports:
  1. anvil forks Fuji (public RPC, chain id 43113, one-second blocks), so real Fuji state is there: Multicall3, the block gas limit, a deployer with a non-zero nonce. `--no-fork` runs offline on a plain anvil with the Multicall3 helper.
  2. The contracts are deployed by the same script the workflow runs, minus `--verify`, with anvil's public key 0. The JSON is checked for `circleFactory`, `usdt` and `fromBlock`, every deploy transaction must fit in a block, and `fromBlock` must be at or before the deploy.
  3. The workflow's indexer settings check runs on the committed `wrangler.toml` (must refuse) and on a temp copy filled with the factory, `fromBlock` and a random D1 id (must pass).
  4. D1 migrations are applied locally and the indexer Worker starts from that copy, with a fresh VAPID pair (public key in the copy, private key in `.dev.vars` in place of `wrangler secret`). Only `RPC_URL` (the fork) and `APP_DOMAINS` (the local site) are overridden. The cron trigger is fired through `wrangler dev --test-scheduled` every 15 seconds, like Cloudflare's every-minute cron.
  5. The site is built with the Pages variables (`NEXT_PUBLIC_NETWORK=fuji`, indexer URL, VAPID key, a dummy `NEXT_PUBLIC_WC_PROJECT_ID`) plus the RPC and factory overrides, and `apps/web/out` is served.
  6. A Playwright smoke run (`e2e/rehearsal.e2e.ts`, `@rehearsal`, S-REH-01..08) walks docs/deploy.md step 7 with the existing E2E helpers.
  7. It prints a PASS/FAIL checklist in docs/deploy.md order and tears everything down, Ctrl+C included. `git status` must be unchanged at the end, and that is checked.
- **One copy of each deploy step**, so the workflows and the rehearsal can't drift:
  - `packages/contracts/scripts/deploy.mjs` holds the forge command (RPC, USDT and verifier per network). The "Deploy contracts" workflow runs it with `--verify`.
  - `packages/contracts/scripts/check-deployment.mjs` checks the JSON; the workflow runs it after deploying.
  - `workers/indexer/scripts/check-deploy-config.mjs` replaces the workflow's inline `sed`/`grep` placeholder check. It also refuses `FROM_BLOCK = "0"`, which docs/deploy.md warned about but the old check let through.
- **The committed deployment JSON is never written.** `DeployFactory.s.sol` takes `DEPLOYMENT_OUT`; `foundry.toml` allows writes to the git-ignored `cache/rehearsal/`, and `FOUNDRY_BROADCAST` sends forge's broadcast record there too (`broadcast/*/43113/` isn't git-ignored). The rehearsal copies the JSON to a temp folder and deletes `cache/rehearsal/`.
- **The E2E helpers take the factory from `E2E_FACTORY_ADDRESS`**, because on a fork the deployer's nonce isn't 0. The default Playwright config ignores `rehearsal.e2e.ts`; `playwright.rehearsal.config.ts` runs only it, with no web servers of its own.
- **CI: a manual workflow**, "Rehearse Fuji deploy" (`workflow_dispatch`, fork or offline). It needs no secrets, and on a public repo the minutes are free. It is not run on every push because it depends on the public Fuji RPC, which can rate-limit, and the E2E job already covers the app on anvil.

## Alternatives considered

- **Deploy to real Fuji from CI on every merge:** needs a funded key in CI and leaves a trail of dead factories; it also can't test the owner's hand-edited `wrangler.toml`.
- **Reuse `local-chain.cjs` for the deploy:** fast, but it is not the code the workflow runs, which is the point.
- **Temporarily write `43113.json` and restore it:** a crash or Ctrl+C at the wrong moment leaves a bogus address in a committed file.
- **Parse the workflow YAML and run its shell steps:** brittle, and the steps use GitHub expressions. Moving the logic into scripts both call is simpler.
- **Run the rehearsal on every PR:** a public RPC outage would block unrelated work.

## Consequences

- Before the owner's deploy, `pnpm rehearse:fuji` gives a yes/no on everything except the secrets, Snowtrace verification and the Cloudflare login.
- Changing a deploy step means changing the shared script, and the rehearsal then tests the change.
- The rehearsal builds into `apps/web/out` like the E2E suite, so don't run both at once in one worktree.
- If Fuji's block gas limit drops below the factory's deploy gas (about 20.5M sent, 15.8M used, against 32M on Fuji today), the rehearsal fails before the owner's deploy does.
