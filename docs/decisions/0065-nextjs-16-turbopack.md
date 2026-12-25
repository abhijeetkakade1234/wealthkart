# 0065. Next.js 16: Turbopack builds, flat ESLint config, React 19.3

- **Status:** Accepted
- **Date:** 2026-12-25
- **Supersedes:** the webpack alias and `experimental.webpackBuildWorker` details in [0060](0060-core-mobile-walletconnect.md) (the aliases themselves stay)

## Context

`apps/web` was on Next.js 15.5.29 with React 19.1.0. Next 16 has been the `latest` tag for a while (16.5.3 today) and 15.x only gets backports. The app is a static export for Cloudflare Pages (ADR 0011): `output: "export"`, trailing slashes, unoptimised images, no middleware, no server code. Of the Next 16 breaking changes, four touch us:

- **Turbopack is the default for `next dev` and `next build`,** and `next build` stops if the config has a `webpack()` hook. Ours had one, only for the two aliases from ADR 0060: `@reown/appkit/core` to an empty module (the WalletConnect QR modal is never built) and `@wealthkart/wagmi-walletconnect` to the single `walletConnect.js` file inside `@wagmi/connectors` (so Coinbase, MetaMask and Base connector code isn't built). It also kept `experimental.webpackBuildWorker` on.
- **`eslint-config-next` 16 ships flat configs.** Loading it through `FlatCompat` (our `eslint.config.mjs`) crashes ESLint. `next lint` is gone, but our `lint` script already called `eslint` directly.
- **`eslint-plugin-react-hooks` 7** turns on React Compiler rules (`set-state-in-effect`, `purity`, `refs`). Ten places failed.
- **TypeScript:** Next sets `"jsx": "react-jsx"` in `tsconfig.json` and adds `.next/dev/types/**/*.ts` to `include`.

Everything else in the upgrade guide doesn't apply: request APIs were already async (`params` is awaited in `[lang]` and `og/[file]`), there's no middleware, no AMP, no runtime config, no parallel routes, no `next/image` optimisation, no cache APIs. Node 22 in CI and Pages is above the new 20.9 minimum.

## Decision

- **Upgrade to Next 16.5.3, React and React DOM 19.3.1, `eslint-config-next` 16.5.3,** `@types/react` ^19.3.4 and `@types/react-dom` ^19.3.0. ESLint stays on 9. `@eslint/eslintrc` is dropped.
- **Turbopack for dev and build, no webpack config.** The two aliases move to `turbopack.resolveAlias` with the same effect: `"@reown/appkit/core": false` (the provider's `import()` resolves to an empty module, as with webpack), and `"@wealthkart/wagmi-walletconnect"` to the connector file. Turbopack matches alias keys exactly, so webpack's `$` suffix is gone. The target is written relative to `apps/web` with forward slashes (`../../node_modules/.pnpm/...`), the form Turbopack documents, and the package's `exports` map would hide the file from a package-style path. `next.config.ts` checks the file exists and stops the build with a plain message if a wagmi upgrade moves it, as before. `experimental.webpackBuildWorker` is removed.
- **Flat ESLint config:** `eslint.config.mjs` spreads `eslint-config-next/core-web-vitals` and `eslint-config-next/typescript` directly.
- **React Compiler lint rules stay on as errors.** Five places were changed to satisfy them without changing what the user sees:
  - `useIsPhone` (sign-in) and the invite card's origin and share support read browser facts through `useSyncExternalStore` with a server snapshot, so the static HTML and hydration still see "not a phone" and an empty link, and the client gets the real value straight after.
  - The record page fills its address box from the URL by adjusting state during render instead of in an effect.
  - `Deadline` keys its drift counter by the block time it counts from, so a new block resets it without a `setState` in the effect.
  - `usePhoneConnect` updates its cancel-on-leave ref in an effect instead of during render.
- **Five named lint exceptions.** Five places keep their pattern with a one-line `eslint-disable-next-line` and a reason: three read `sessionStorage`/`localStorage` or browser support after mount so the static HTML never depends on them (join page request id, first-run checklist, reminders), and two read the clock during render on purpose (`useChainNow` before the first block, and the "saved N minutes ago" stale note). Moving the three storage reads to `use(browser())` inside `<Suspense>` or `useSyncExternalStore` is left as a TODO; it changes when those widgets first render, so it needs its own E2E pass.
- **Fix Next's Windows segment-file bug after the build.** Next 16's export names each segment prefetch file after the segment path with `/` swapped for `.` (`out/rules/__next.!KHB1YmxpYyk.rules.__PAGE__.txt`), and the browser asks for exactly that name. On Windows the export reads the path with `path.relative`, which gives backslashes, so the swap misses them and the file lands in folders (`out/rules/__next.!KHB1YmxpYyk/rules/__PAGE__.txt`). Every prefetch on a Windows-built site then 404s with a console error, and some client-side navigations end on a page without content (the footer links in S-LAND-03; S-E2E-24's move to the activity page looked the same and passed once the files were fixed). The landing E2E tests, which fail on any console error, caught it. Linux builds, which is what CI and Cloudflare Pages run, are right. The code is the same in 16.6 canary, so `pnpm build` now runs `scripts/fix-export-segments.mjs` between `next build` and `localize-html.mjs`: it flattens any `__next.*` folder back into dotted names, does nothing when there are none, and stops rather than overwrite a file (S-WEB-70..72). When Next fixes the bug, the script reports "nothing to fix" and can be deleted.
- **Accept the new static output.** `out/` keeps every file it had: every route with its trailing-slash `index.html` and `index.txt`, `404.html`, `/hi/` and `/mr/`, `_headers`, `sw.js`, the icons, Markdown twins, `robots.txt`, `sitemap.xml`, `manifest.webmanifest` and llms files (the text files are byte-identical). Next 16 adds per-segment prefetch files next to each page (`__next._tree.txt`, `__next.<segment>/__PAGE__.txt`) and a `_not-found/` folder. On Linux they are flat files; on Windows they are flat after the fix above. The service worker treats them like any page request (network first, cached for offline), and `localize-html.mjs` still sets `lang="hi"`/`"mr"`.

## Alternatives considered

- **Stay on webpack with `next build --webpack`.** Works, but webpack is now the opt-out path, and our config is only two aliases that Turbopack supports. Rejected.
- **Lower the new React Hooks rules to warnings.** The Next guide allows it as a stopgap. It would also hide new problems in code written from now on, so the rules stay errors and the five exceptions are named, one line each.
- **Stay on 15.5.x.** The only break found, the Windows segment files, has a small fix that is a no-op where production builds, so there was no reason to.
- **Patch Next with `pnpm patch`** (normalise the separator in `collectSegmentPaths`). Fixes the cause, but patches a dependency on every install, CI and Pages included, for a bug only Windows has. Rejected for a post-build step in our own scripts, next to `localize-html.mjs`.

## Consequences

- Production builds are faster: about 1.5 minutes instead of 7.5 on the dev PC (Turbopack, with `next.config.ts` loading in a quarter of a second). The static JS is slightly smaller (4.15 MB against 4.25 MB in `_next/static`), and the bundle still has no AppKit modal or Coinbase/MetaMask/Base SDK code.
- `next build` no longer prints per-route sizes or First Load JS. Lighthouse in CI is the size check.
- `next/og` now draws with Geist by default instead of Noto Sans, so the OG share images (`/og/*.png`) look slightly different. The layout is the same and nothing overlaps; using the brand fonts in OG images is a separate design task.
- `next dev` writes to `.next/dev` and can run next to `next build`. `pnpm dev:local` is unchanged.
- On Windows, `next build` now writes the generated `next-env.d.ts` with CRLF line endings, which failed `pnpm format:check` after a local build. The file is generated and git-ignored, so it is now in `.prettierignore` too.
- Any future webpack-only plugin or loader needs a Turbopack equivalent first.
- Cloudflare Pages has to serve the new file names, which contain `!` and `$` (`__next.!KHB1YmxpYyk.faq.__PAGE__.txt`, `__next.$d$lang.__PAGE__.txt`). The local E2E server does; check the first preview deploy's network tab for 404s on `__next.*.txt`.
- TODO: move the three mount-time storage reads to `use(browser())` or `useSyncExternalStore` and drop their lint exceptions.
