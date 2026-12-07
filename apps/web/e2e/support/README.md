# apps/web/e2e/support

**What's here:** helpers for the Playwright suite; `../README.md` explains how a run works.
**Open this when:** writing a new E2E test.

**Key files**

- `env.ts`: ports (`E2E_*_PORT` or `E2E_PORTS=auto`, ADR 0053), chain id, anvil dev accounts 0-13 (anvil starts with `--accounts 14`; one owner test per wallet), factory address
- `local-chain.cjs`: plain-JS deploy shared with `pnpm dev:local`: Foundry binaries, Multicall3, factory + libraries + MockUSDT, test funding
- `ports.mjs`: free-port finder
- `fake-core.ts`: test wallet that announces itself as Core and forwards to anvil; `rejectNextTx` makes it refuse the next matching transaction like "Reject" in Core (ADR 0059), `sentTxs` lists what was sent
- `phone.ts`: Core on your phone (ADR 0060): the dummy project id the E2E build uses, a stub of WalletConnect's relay WebSocket so tests never reach the real relay, and `withoutProjectId` to see the page as a build without the id
- `chain.ts`: JSON-RPC, time travel, snapshots
- `global-setup.ts`: runs `local-chain.cjs` on the E2E anvil: Multicall3, the factory, the libraries it links (ADR 0031) and the faucet MockUSDT it takes as its USDT (ADR 0046)
- `vault.ts`: wallet-in-a-browser, circle creation and setup writes
- `usdt.ts`: factory USDT address, faucet `mintUsdt`, `approveUsdt`, `payAllDueUsdt` (setup payments in USDT circles), token balance and allowance, `vaultView` (`asset`, `maxMembers`)
- `multicall3.cjs`: Multicall3 runtime bytecode
