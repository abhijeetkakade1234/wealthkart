# 0062. Fund-safety campaign and the settle grace

- **Status:** Accepted
- **Date:** 2026-12-07

## Context

The founder's bar for mainnet: members' money must never get locked, and we must never have to hand money back by hand. The per-module invariant suites (I-1..I-14) each cover one area. Nothing drove every action together over a circle's whole life, and nothing asked the liveness question directly: from any reachable state, can every member still get their money out?

We ran that campaign (report: [`../redteam/2026-12-07-fund-safety.md`](../redteam/2026-12-07-fund-safety.md)). It found one real lock, RT-FS-01:

- Frozen members (a defaulted borrower and their guarantor) stay in `voterCount`, the quorum base, but can't vote. With two defaulted loans in a 6-member circle, four of the six are frozen. A settle about one loan has the other loan's frozen pair in its base, so the one honest member left can never reach quorum. Dormant votes and a dissolve fail the same way.
- An exit is paid all at once, from cash. With 80% of the fund lent out to the two defaulters, the honest member's exit waits for cash that only a settle can account for, and the settle can't pass. Before this change the money stayed locked for good (S-FS-06).

## Decision

1. **Settle grace.** `proposeSettle` settles at once, with no vote and by anyone, once a loan has been in default for `LoanBook.SETTLE_GRACE_MONTHS` (3) whole periods, as it already did after a dissolve. During the grace the settle still needs a member vote, and the borrower can still cure by paying what is owed. Settling burns the borrower's shares, then the guarantor's, at NAV, and writes off the rest; nothing else changes. LoanBook grows by 53 bytes; the vault is unchanged in size.
2. **Campaign as a permanent gate.** One handler (`test/helpers/FundSafetyHandler.sol`) drives every member action in random order for AVAX and USDT circles, with wallets that refuse AVAX, burn gas or return-bomb, Tether-style freezes, a token fee up to 1% and forced money. New invariants I-15..I-23 (docs/testing.md) check money conservation, NAV fairness, pause bounds, exact loan ties, and liveness: from every state a member with no loan ties who asks to exit is paid at the end of the notice or waits only because money is lent out, and after every run the whole circle winds down to an empty vault. Gas at the bounds (50 members, 49 exits in one batch, the most open requests) is measured in `CircleVault.gasBounds.t.sol` and must stay under 8M.
3. **Deep profile.** `FOUNDRY_PROFILE=deep` runs 1000 invariant runs × depth 200 and 20k fuzz runs; `.github/workflows/nightly-contracts.yml` runs it every night. PR CI keeps the `ci` profile.

## Alternatives considered

- **Take frozen members out of the quorum base.** Fixes the gridlock for every vote kind, not just settles, but touches `voterCount` bookkeeping in five places and needs a fresh vote stamp on unfreeze to keep `yes + no <= eligible`. More code in the vault (1.4 KB margin left) and more risk than the problem needs: the money lock comes only from settles. Kept open for the audit.
- **Pay exits in part from the cash there is.** Removes the cash wait entirely but changes first-come-first-served payouts and the NAV paid to the members who stay. A bigger design change; not needed for liveness once settles can't stall.
- **A longer grace (6-12 months).** Waits longer for honest members stuck behind a default. Three months on top of `defaultAfter` (1-6 missed months) gives a borrower 4-9 months from the first missed payment to cure.

## Consequences

- An honest member's exit can wait for cash only while money is lent out to loans that are still running, defaulted for less than the grace, or settled-and-paid-back; the longest wait is bounded by the loan's own term (3 tenors, at most 72 months) plus the grace. That is stated in the audit pack.
- Quorum gridlock still blocks dormant votes, nominee claims, rule changes and dissolves when the members who can't vote (frozen, or more than one period behind) are at least `100 - quorumPct`% of the base. No money is locked by it (exits and the settle grace still work), but a dead member's nominee can't claim in that state. Documented as RT-FS-02 for the audit.
- Last deep run (2026-12-08, local): each of the 4 suites ran `invariant_all` at 1000 runs x depth 200, so 200,000 handler calls each and 800,000 in all, every invariant checked after every call and a full wind-down (I-23) after each of the 4,000 runs. All passed. Every one of the 48 actions was called about 4,000 times or more per suite; the only reverts (about 400 per suite) were `finalize` on votes not yet decided. Each suite took about 70 minutes. The default profile (256 runs x depth 100 for each of the 8 invariant functions, 4 suites) also passes.
- Halmos could not prove the share, fee and period properties (every query timed out: non-linear maths). The same bodies run as fuzz tests; a stronger solver or a hand proof is left for the audit.
- The deep campaign is part of the audit pack: `docs/audit/README.md` lists I-15..I-23 and how to run them.
