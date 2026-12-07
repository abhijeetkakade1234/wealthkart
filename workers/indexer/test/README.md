# workers/indexer/test

**What's here:** unit tests for the indexer, run on Node's built-in SQLite with the real migrations.
**Open this when:** changing the indexer.

**Key files**

- `indexer.test.ts` (S-IDX-01..05), `sqlite-d1.ts` (the D1 subset on node:sqlite)
- `monitor.test.ts` (S-MON-*)
- `nominee.test.ts` (S-IDX-08): backup wallet events through the real viem reader
- `budget.test.ts` (S-IDX-09, S-IDX-10): Multicall3 monitor reads and the per-run subrequest budget
- `fake-rpc.ts`: a fake JSON-RPC node behind `fetch` (blocks, logs, Multicall3 `aggregate3` with per-call reverts) that counts requests
- `push-schedule.test.ts` (S-REM-01..09), `push-auth.test.ts` (S-REM-10..15), `push-api.test.ts` (S-REM-20..31), `push-helpers.ts` (test signer, device keys, a decryptor that reads pushes like a browser)
- `check-deploy-config.test.ts` (S-DEPLOY-02..06): the deploy workflow's placeholder check against the real `wrangler.toml`, empty and filled (ADR 0061)
