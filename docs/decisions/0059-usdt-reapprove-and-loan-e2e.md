# 0059. Avalanche USDt allows re-approving over a non-zero allowance; the app approves directly

- **Status:** Accepted
- **Date:** 2026-12-07

## Context

USDT payments are two steps: approve the vault on the token, then call the vault (ADR 0046). The app approves only what a payment needs (the installment plus both late fees for installments, the exact amount for interest and repayments), never an unlimited allowance. So a member often has some allowance left (2 USDT after a fee-free installment) and the next payment needs a bigger one.

Tether's USDT on Ethereum reverts `approve(x)` while the current allowance is not zero (its old race-condition guard). If the token on Avalanche did the same, the app's next approve would revert whenever a leftover allowance didn't cover the payment, and the member could only pay after approving 0 first. ADR 0050 lists what we accept about Tether but didn't check this.

Two more gaps sat next to it: no browser test covered a USDT loan (ask, vote, payout, interest, repayment), and none covered what happens when the approve goes through but the second step is refused.

## Decision

1. **Checked on a C-Chain fork, not assumed.** `packages/contracts/test/AvalancheUsdtApprove.fork.t.sol` (S-USDT-12) forks C-Chain mainnet and, from a fresh address, approves 52 USDt, then 75 (non-zero to non-zero), then 1, then 0, checking `allowance` each time. It runs only when `AVAX_FORK_RPC` is set and is reported as skipped otherwise, so CI needs no RPC. Run on 2026-12-07 against `https://api.avax.network/ext/bc/C/rpc` (block about 102,494,407; USDt proxy `0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7`, implementation `0xBA2a995Bd4ab9e605454cCEf88169352cd5F75A6`): every approve succeeded. **Avalanche USDt does not have Ethereum USDT's non-zero allowance guard.**
2. **The app keeps approving directly.** `useAssetPayment` reads the allowance, skips the approve when it already covers the amount, and otherwise approves the needed amount in one transaction over whatever is left. No `approve(0)` first: it would cost every member an extra wallet prompt and gas for a guard the token doesn't have.
3. **Retry after a refused second step reuses the approval.** When the approve is mined but the pay step is rejected in the wallet or fails, the step list shows approve done and pay failed, with the plain catalogue message. Pressing Pay again re-reads the allowance and goes straight to the pay step. This was already the design; S-E2E-28 now pins it, including the case of a leftover allowance too small for the payment.
4. **USDT loans have an E2E.** S-E2E-27: a USDT circle of three, a 50 USDT loan voted through in the browser and paid out in USDT, interest paid approve-then-pay (exact amount, nothing left approved), full repayment approve-then-repay, and the activity feed in USDT. Both tests use new wallets: anvil starts with `--accounts 14` in the Playwright config so accounts 10 to 13 exist.
5. **The fake Core wallet in E2E can say no.** `rejectNextTx(page, selector)` makes the next matching `eth_sendTransaction` fail with EIP-1193 code 4001, and `sentTxs(page)` lists what the app asked the wallet to send, so tests can count wallet prompts.

## Alternatives considered

- **Always approve 0 first when the allowance is non-zero.** Safe on any token, but two approve prompts for most payments, more gas, and more ways to fail half way. Not needed for the only USDT the deploy script accepts (ADR 0050).
- **`increaseAllowance`.** Not part of ERC-20 and not on every token; plain `approve` works on USDt.
- **Unlimited approval once.** Fewer prompts, but a bug or a compromised vault could drain the wallet. ADR 0046 already rejected it.
- **A fork test that always runs in CI.** Needs a dependable RPC and makes CI depend on the network. Opt-in by env var is enough for a token behaviour that only changes if Tether upgrades the proxy.

## Consequences

- If Tether upgrades the USDt implementation and adds the guard, a member with a small leftover allowance would see the approve fail. Re-run the fork test before mainnet and after any USDt upgrade (`AVAX_FORK_RPC=https://api.avax.network/ext/bc/C/rpc forge test --match-path test/AvalancheUsdtApprove.fork.t.sol`). The fix then is an `approve(0)` step in `useAssetPayment` only when the allowance is non-zero and too small.
- A USDT circle on a token with the guard (another chain, another stablecoin) needs that same fix before it is supported. The factory only takes C-Chain USDt on mainnet today.
- E2E wallets: Ivan, Judy and Ken (accounts 10 to 12) belong to the USDT loan test, Lena (13) to the retry test. New wallets need a bigger `--accounts` value.
- See also ADR 0046 (asset per circle) and ADR 0050 (USDT hardening); neither is rewritten.
