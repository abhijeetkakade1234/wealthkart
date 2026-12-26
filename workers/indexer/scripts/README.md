# workers/indexer/scripts

**What's here:** small one-off tools for the indexer Worker.
**Open this when:** setting up reminders (ADR 0052), or the indexer deploy refuses your `wrangler.toml` (ADR 0061).

**Key files**

- `check-deploy-config.mjs`: refuses a placeholder `database_id`, `FACTORY` or `FROM_BLOCK = "0"` in one network's part of `wrangler.toml`. The "Deploy indexer" workflow and `pnpm rehearse:fuji` both call it, so they can't drift: `node scripts/check-deploy-config.mjs --network fuji [--config file]`. Types in `check-deploy-config.d.mts`; tests in `test/check-deploy-config.test.ts`.

- `vapid-keys.mjs`: prints a fresh VAPID key pair for Web Push. The public key goes in `wrangler.toml` and the web build; the private key only into `wrangler secret put VAPID_PRIVATE_KEY`.
