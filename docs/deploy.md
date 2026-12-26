# Deploying to Fuji

Step-by-step for the owner: contracts, then the indexer, then the web app, then a smoke test. It takes about an hour the first time. Mainnet uses the same steps with `network=mainnet`, after the audit (ADR 0051).

Secrets go only into GitHub environments, Cloudflare variables or `wrangler secret`. Never commit a private key, API token or `.env.local`.

## Step 0: rehearse on your PC

Before touching Fuji, run the whole deploy once on your PC against a copy of Fuji (ADR 0061). It needs Foundry, Node 22, pnpm and Playwright's Chromium (`pnpm --filter @wealthkart/web exec playwright install chromium`), but no secrets, no AVAX and no Cloudflare account. From the repo root:

```bash
pnpm install --frozen-lockfile
pnpm rehearse:fuji              # anvil forks Fuji over the public RPC
pnpm rehearse:fuji --no-fork    # offline: a plain local chain instead of a Fuji copy
```

It picks free ports and does what steps 2 to 7 below do:

- **Step 2:** runs the same deploy script the workflow runs (`packages/contracts/scripts/deploy.mjs`, without `--verify`) with a public anvil test key, then checks that the deployment JSON has `circleFactory`, `usdt` and `fromBlock`, that every deploy transaction fits in a Fuji block, and that `fromBlock` is at or before the deploy. The JSON goes to a temp folder; `packages/sdk/src/deployments/43113.json` is never touched.
- **Steps 3 and 5:** runs the workflow's settings check (`workers/indexer/scripts/check-deploy-config.mjs`) on the committed `wrangler.toml`, which must refuse it, and on a temp copy filled with the new factory, `fromBlock` and a local D1 id, which must pass. Then it applies the D1 migrations, starts the indexer Worker from that copy and triggers its cron.
- **Step 4:** makes a fresh VAPID pair. The public key goes into the copy and the build, the private key into the Worker's local secrets.
- **Step 6:** builds the site with the Pages variables (`NEXT_PUBLIC_NETWORK=fuji`, the indexer URL, the VAPID key, a dummy WalletConnect id) and serves `apps/web/out`.
- **Step 7:** a Playwright run (S-REH-01 to 08): sign in, an AVAX circle, a second wallet accepts, everyone pays, a loan voted through and paid out, a member asks to leave, a USDT circle with **Get test USDT** and a USDT payment, the activity feed filled by the indexer, reminders offered.

At the end it prints a PASS/FAIL list in the order of this page and stops everything; Ctrl+C at any point does the same. Nothing in the repo changes. If a line fails, fix it before the real deploy. Step 1 (GitHub secrets), Snowtrace verification and the Cloudflare login can't be rehearsed.

The same rehearsal runs on GitHub too: **Actions → Rehearse Fuji deploy → Run workflow** (fork mode, no secrets).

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
2. The workflow runs the full contract tests, then deploys the libraries, the factory and the faucet test USDT (`packages/contracts/scripts/deploy.mjs`), verifies them on Snowtrace and checks the deployment JSON.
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

## 4. Reminder keys (required)

Every build needs the public key (ADR 0063): `next build` stops with "can't go ahead" until `NEXT_PUBLIC_VAPID_PUBLIC_KEY` is set to a valid key, and the Worker answers reminder requests with 503 until it has both halves.

```bash
pnpm --filter @wealthkart/indexer vapid:keys
```

- Public key: `VAPID_PUBLIC_KEY` in the top section of `wrangler.toml`, and the Cloudflare Pages variable `NEXT_PUBLIC_VAPID_PUBLIC_KEY` (step 6).
- Private key: `pnpm --filter @wealthkart/indexer exec wrangler secret put VAPID_PRIVATE_KEY` (paste when asked). Never commit it.
- Check `APP_DOMAINS` in `wrangler.toml` matches the site's real domain(s).

Commit the `wrangler.toml` changes (`chore: fuji indexer settings`), push, and merge them into the branch you deploy from.

## 5. Deploy the indexer

1. **Actions → Deploy indexer → Run workflow**, same branch, network `fuji`.
2. The workflow refuses to run while `database_id`, `FACTORY` or `FROM_BLOCK` are still placeholders (`workers/indexer/scripts/check-deploy-config.mjs`; run it yourself with `node workers/indexer/scripts/check-deploy-config.mjs --network fuji`). It applies the D1 migrations, then deploys the Worker.
3. Copy the Worker URL from the log (like `https://wealthkart-indexer.<your-subdomain>.workers.dev`). The web build needs it (step 6): circle history, the activity feed and the charts come only from the indexer (ADR 0063), so the build fails without it, and if the Worker is down those screens say so until it is back.

Check: open `<worker URL>/v1/health` in a browser. It shows `chainId` 43113, and `indexedTo` should climb toward the current Fuji block within a few minutes. `push` is `true` once the reminder keys are set.

Recommended: in Cloudflare **Security → WAF → Rate limiting rules**, add a rule for paths starting with `/v1/push/` (for example 20 requests per minute per IP).

## 6. Web app variables (Cloudflare Pages)

**Workers & Pages → wealthkart → Settings → Environment variables**, for both **Production** and **Preview**:

| Variable                       | Value                              |
| ------------------------------ | ---------------------------------- |
| `NEXT_PUBLIC_NETWORK`          | `fuji`                             |
| `NEXT_PUBLIC_INDEXER_URL`      | the Worker URL from step 5 (https) |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | the public key from step 4         |
| `NEXT_PUBLIC_WC_PROJECT_ID`    | the Reown project id               |
| `NODE_VERSION`                 | `22`                               |

**All three `NEXT_PUBLIC_` settings above are required (ADR 0063).** The build stops with a plain message naming the missing or malformed one and the step to get it: the indexer URL must be `https://`, the VAPID key must be the 65-byte public key (not the private one). There's no optional feature left to switch off.

**Core on your phone (ADR 0060).** `NEXT_PUBLIC_WC_PROJECT_ID` lets members sign in from a phone's normal browser with the Core app. The build stops with "missing required settings" until it is set. To get one:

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
6. Turn on reminders in a circle and check the browser asks for permission.

Anything wrong: the Actions run logs, the Worker's **Logs** tab in Cloudflare, and the browser console are the three places to look.

## Mainnet later

Same steps with a GitHub environment `mainnet` (with required reviewers), network `mainnet`, `confirm_mainnet` = `yes`, the `[env.mainnet]` section of `wrangler.toml`, its own D1 database (`wealthkart-indexer-mainnet`) and VAPID pair, and `NEXT_PUBLIC_NETWORK=mainnet` on Production only. Not before the audit, the bug bounty and the lawyer review.
