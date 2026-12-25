# apps/web/scripts

**What's here:** build-time checks run by `pnpm lint`, two post-build steps, the local dev runner and the Fuji deploy rehearsal.
**Open this when:** the no-emoji check fails, `pnpm dev:local` misbehaves, or `pnpm rehearse:fuji` fails.

**Key files**

- `check-no-emoji.mjs`: fails if any `src/**/*.{ts,tsx}` contains an emoji (S-UX-08); its test sits alongside
- `dev-local.mjs`: `pnpm dev:local` (ADR 0053): anvil, contract deploy (`../e2e/support/local-chain.cjs`), test USDT, `.env.local`, `next dev`, optional indexer; Ctrl+C stops it all. Usage in `../README.md`
- `fix-export-segments.mjs`: run by `pnpm build` right after `next build` (ADR 0065): on Windows, Next 16 writes each page's segment prefetch files into `__next.*` folders instead of the dotted file names the browser asks for, so every prefetch 404s; this flattens them back. Does nothing on Linux (CI, Cloudflare Pages). Safe to run twice; tests in `fix-export-segments.test.ts` (S-WEB-70..72)
- `localize-html.mjs`: run by `pnpm build` after `next build` (ADR 0057): sets `<html lang="hi">` / `"mr"` in `out/hi/**` and `out/mr/**`, since the root layout always renders `lang="en"`. Safe to run twice
- `rehearse-fuji.mjs`: `pnpm rehearse:fuji` (ADR 0061): a dress rehearsal of the Fuji deploy. Anvil forks Fuji (`--no-fork` for offline), the workflow's `packages/contracts/scripts/deploy.mjs` deploys with an anvil key (JSON to a temp folder), the workflow's `wrangler.toml` check runs on the real file (must refuse) and a filled temp copy (must pass), D1 migrations and the indexer start from that copy, the site is built like Pages and served, `e2e/rehearsal.e2e.ts` runs (S-REH-01..08), then a checklist in `docs/deploy.md` order prints and everything is torn down. How to run: `docs/deploy.md` step 0
- `rehearse-lib.mjs`: its pure helpers (temp `wrangler.toml`, Playwright report to checklist lines); tests in `rehearse-lib.test.ts` (S-REH-20..22)
