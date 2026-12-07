# apps/web/scripts

**What's here:** build-time checks run by `pnpm lint`, a post-build step, the local dev runner and the Fuji deploy rehearsal.
**Open this when:** the no-emoji check fails, `pnpm dev:local` misbehaves, or `pnpm rehearse:fuji` fails.

**Key files**

- `check-no-emoji.mjs`: fails if any `src/**/*.{ts,tsx}` contains an emoji (S-UX-08); its test sits alongside
- `dev-local.mjs`: `pnpm dev:local` (ADR 0053): anvil, contract deploy (`../e2e/support/local-chain.cjs`), test USDT, `.env.local`, `next dev`, optional indexer; Ctrl+C stops it all. Usage in `../README.md`
- `localize-html.mjs`: run by `pnpm build` after `next build` (ADR 0057): sets `<html lang="hi">` / `"mr"` in `out/hi/**` and `out/mr/**`, since the root layout always renders `lang="en"`. Safe to run twice
- `rehearse-fuji.mjs`: `pnpm rehearse:fuji` (ADR 0061): a dress rehearsal of the Fuji deploy. Anvil forks Fuji (`--no-fork` for offline), the workflow's `packages/contracts/scripts/deploy.mjs` deploys with an anvil key (JSON to a temp folder), the workflow's `wrangler.toml` check runs on the real file (must refuse) and a filled temp copy (must pass), D1 migrations and the indexer start from that copy, the site is built like Pages and served, `e2e/rehearsal.e2e.ts` runs (S-REH-01..08), then a checklist in `docs/deploy.md` order prints and everything is torn down. How to run: `docs/deploy.md` step 0
- `rehearse-lib.mjs`: its pure helpers (temp `wrangler.toml`, Playwright report to checklist lines); tests in `rehearse-lib.test.ts` (S-REH-20..22)
