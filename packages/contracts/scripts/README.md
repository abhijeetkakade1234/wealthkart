# packages/contracts/scripts

**What's here:** Node helpers for package scripts and the deploy workflow (Foundry deploy scripts live in `../script`).
**Open this when:** forge can't be found from turbo or the git hooks, or you change how contracts are deployed.

**Key files**

- `forge.mjs`: runs forge from `FOUNDRY_DIR`, `~/.foundry` or PATH
- `deploy.mjs`: the one copy of the deploy command (`forge script script/DeployFactory.s.sol`, RPC, USDT and Snowtrace verifier per network). The "Deploy contracts" workflow runs `node scripts/deploy.mjs --verify`; `pnpm rehearse:fuji` runs it without `--verify` against a local Fuji fork (ADR 0061). Env: `NETWORK`, `DEPLOYER_PRIVATE_KEY`, `FUJI_RPC_URL` / `MAINNET_RPC_URL`, `CONFIRM_MAINNET`.
- `check-deployment.mjs`: checks the deployment JSON (`circleFactory`, `usdt`, `fromBlock`) before it is committed; run by the workflow and the rehearsal.
