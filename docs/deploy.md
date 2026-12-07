# Deploying to Fuji

Step-by-step for the owner: contracts, then the indexer, then the web app, then a smoke test. It takes about an hour the first time. Mainnet uses the same steps with `network=mainnet`, after the audit (ADR 0051).

Secrets go only into GitHub environments, Cloudflare variables or `wrangler secret`. Never commit a private key, API token or `.env.local`.

## 0. Before you start

- A fresh wallet used only for deploying. Its private key will sit in a GitHub secret, so don't reuse a wallet that holds real money.
- About 2 test AVAX in that wallet from the Fuji faucet (https://core.app/tools/testnet-faucet/). A deploy costs well under 1 AVAX; the rest is for test circles.
- A Cloudflare account (free plan) and the `wealthkart` Pages project already connected to the repo.
- All the code you want live is merged into `dev` (Preview) or `main` (Production).

## 1. GitHub environment `fuji`

1. Repo **Settings → Environments → New environment**, name it `fuji`.
2. Add these environment secrets:
   - `DEPLOYER_PRIVATE_KEY`: the deploy wallet's private key, `0x` followed by 64 hex characters.
   - `CLOUDFLARE_API_TOKEN`: from Cloudflare **My Profile → API Tokens → Create token**, using the "Edit Cloudflare Workers" template, with **Account → D1 → Edit** added.
   - `CLOUDFLARE_ACCOUNT_ID`: shown on the Cloudflare dashboard sidebar (Workers & Pages overview).
   - Optional: `FUJI_RPC_URL` if you have a provider URL. Without it, the public Avalanche RPC is used.
3. Optional but recommended: under **Deployment branches**, allow only `main` and `dev`.

## 2. Deploy the contracts

1. **Actions → Deploy contracts → Run workflow**. Pick the branch (`dev`), network `fuji`, leave `confirm_mainnet` empty.
2. The workflow runs the full contract tests, then deploys the libraries, the factory and the faucet test USDT, and verifies them on Snowtrace.
3. Open the run summary. It shows the JSON for `packages/sdk/src/deployments/43113.json`: `circleFactory`, `usdt` and `fromBlock`. The same file is attached to the run as an artifact.
4. Copy that JSON into `packages/sdk/src/deployments/43113.json` on `abhijeet`, commit (`chore: fuji deployment addresses`) and push.

Check: open the `circleFactory` address on https://testnet.snowtrace.io. It should show as verified.

## 3. Create the indexer database

On your PC, from the repo root:

```bash
pnpm --filter @wealthkart/indexer exec wrangler login
pnpm --filter @wealthkart/indexer exec wrangler d1 create wealthkart-indexer
```

It prints a `database_id`. In `workers/indexer/wrangler.toml`, top section (not `[env.mainnet]` or `[env.e2e]`):

- `database_id` = the printed id
- `FACTORY` = `circleFactory` from `43113.json`
- `FROM_BLOCK` = `fromBlock` from `43113.json`. **Don't leave it at 0**, or the indexer reads the whole Fuji chain from its first block, which takes days and burns the free-tier limits.

## 4. Reminder keys (optional, can be done later)

Reminders stay off until both keys are set; everything else works without them.

```bash
pnpm --filter @wealthkart/indexer vapid:keys
```

- Public key: `VAPID_PUBLIC_KEY` in the top section of `wrangler.toml`, and the Cloudflare Pages variable `NEXT_PUBLIC_VAPID_PUBLIC_KEY` (step 6).
- Private key: `pnpm --filter @wealthkart/indexer exec wrangler secret put VAPID_PRIVATE_KEY` (paste when asked). Never commit it.
- Check `APP_DOMAINS` in `wrangler.toml` matches the site's real domain(s).

Commit the `wrangler.toml` changes (`chore: fuji indexer settings`), push, and merge them into the branch you deploy from.

## 5. Deploy the indexer

1. **Actions → Deploy indexer → Run workflow**, same branch, network `fuji`.
2. The workflow refuses to run while `database_id` or `FACTORY` are still placeholders. It applies the D1 migrations, then deploys the Worker.
3. Copy the Worker URL from the log (like `https://wealthkart-indexer.<your-subdomain>.workers.dev`).

Check: open `<worker URL>/v1/health` in a browser. It shows `chainId` 43113, and `indexedTo` should climb toward the current Fuji block within a few minutes. `push` is `true` once the reminder keys are set.

Recommended: in Cloudflare **Security → WAF → Rate limiting rules**, add a rule for paths starting with `/v1/push/` (for example 20 requests per minute per IP).

## 6. Web app variables (Cloudflare Pages)

**Workers & Pages → wealthkart → Settings → Environment variables**, for both **Production** and **Preview**:

| Variable                       | Value                                |
| ------------------------------ | ------------------------------------ |
| `NEXT_PUBLIC_NETWORK`          | `fuji`                               |
| `NEXT_PUBLIC_INDEXER_URL`      | the Worker URL from step 5           |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | the public key from step 4 (if done) |
| `NEXT_PUBLIC_WC_PROJECT_ID`    | the Reown project id (required)      |
| `NODE_VERSION`                 | `22`                                 |

**Core on your phone (required, ADR 0060).** `NEXT_PUBLIC_WC_PROJECT_ID` lets members sign in from a phone's normal browser with the Core app. The build stops with "missing required settings" until it is set. To get one:

1. Sign in at [cloud.reown.com](https://cloud.reown.com) (free plan) and create a project for the app side (**AppKit**), named WealthKart. We use only its project id, not AppKit itself.
2. Copy its **Project ID** into `NEXT_PUBLIC_WC_PROJECT_ID` for Production and Preview.
3. In the project's domain allowlist add every address the site is served from: the production domain, `wealthkart.pages.dev` and the preview address (`dev.wealthkart.pages.dev`). Reown refuses connections from domains that aren't on the list.
4. After redeploying, open `/login/` on a laptop, tap **Use Core on your phone** and scan the code with Core (on Fuji). On a phone, the button opens Core directly.

The project id ships in the page, so it isn't a secret; the allowlist is what stops other sites from using it.

Build settings: build command `pnpm install --frozen-lockfile && pnpm --filter @wealthkart/web build`, output directory `apps/web/out`.

Then redeploy (**Deployments → Retry deployment**, or push to the branch). Variables apply only to new builds.

## 7. Smoke test

With Core Wallet on Fuji, using two or three wallets:

1. Open the site, sign in with Core. The app should say Fuji, not ask you to switch networks.
2. Create an AVAX circle and a USDT circle. On the USDT one, use **Get test USDT**.
3. Invite a second wallet with the circle link, accept the join, pay one installment each.
4. Request a small loan, vote from the other wallet, see it arrive.
5. Check the activity feed and charts fill in (indexer working) and each entry links to Snowtrace.
6. Turn on reminders in a circle (if step 4 was done) and check the browser asks for permission.

Anything wrong: the Actions run logs, the Worker's **Logs** tab in Cloudflare, and the browser console are the three places to look.

## Mainnet later

Same steps with a GitHub environment `mainnet` (with required reviewers), network `mainnet`, `confirm_mainnet` = `yes`, the `[env.mainnet]` section of `wrangler.toml`, its own D1 database (`wealthkart-indexer-mainnet`) and VAPID pair, and `NEXT_PUBLIC_NETWORK=mainnet` on Production only. Not before the audit, the bug bounty and the lawyer review.
