# Fund-safety review, 2026-12-07

**Question:** can members' money get stuck in a circle, or be taken by someone it doesn't belong to?
**Scope:** `packages/contracts/src` at `995782d` (CircleVault, Membership, LoanBook, Exits, Governance, Rules, Ledger, the maths libraries), AVAX and USDT circles.
**Attacker model:** any member or group of members, an outsider, a member's own wallet behaving badly (refusing AVAX, burning gas, return-bombing), the token (freezes, a fee up to 1%), anyone forcing money in, and plain neglect: members who stop paying, stop voting or lose their keys.
**Method:** a combined stateful invariant campaign (ADR 0062), liveness probes from every reached state, a wind-down after every run, gas at the bounds, an eight-year lifecycle replay, Halmos on the maths, and the repo skills `solidity-hardening` and `redteam-attack` read with this one question.

Decision: [ADR 0062](../decisions/0062-fund-safety-campaign.md), and [ADR 0064](../decisions/0064-quorum-base-without-frozen-members.md) for RT-FS-02. Tests: `S-FS-*`, I-15..I-24 in [`../testing.md`](../testing.md).

## Summary

One real lock found and fixed (RT-FS-01). The rest are bounded waits, known limits restated plainly, or out of our control. Tests lower the risk; they do not replace the external audit.

| ID       | Title                                                                          | Severity | Status                                |
| -------- | ------------------------------------------------------------------------------ | -------- | ------------------------------------- |
| RT-FS-01 | Two defaults freeze enough members that no settle can pass; exits wait forever | High     | **Fixed** (settle grace, ADR 0062)    |
| RT-FS-02 | Quorum gridlock blocks dormant votes, nominee claims, rule changes, dissolve   | Medium   | **Fixed** (ADR 0064)                  |
| RT-FS-03 | Exit waits while money is lent out, up to the loan's own term                  | Medium   | By design, bounded, documented        |
| RT-FS-04 | Exits pay NAV with defaulted loans at full value (RT-08, RT-18)                | Medium   | Open by design; value shifts, no lock |
| RT-FS-05 | `claimExit` behind 48 gas-burning exits costs about 7.0M gas                   | Low      | Bounded under 8M, documented          |
| RT-FS-06 | Lost wallet with no nominee: the share stays in the circle                     | Low      | By design (ADR 0016)                  |
| RT-FS-07 | Tether freezes a member or the vault                                           | Low      | Out of our control (L-2, L-4)         |
| RT-FS-08 | Money forced into the vault is never claimable                                 | Low      | Known (L-1); books unaffected         |
| RT-FS-09 | Outgoing token fee lowers what the recipient gets                              | Low      | Token behaviour; books unaffected     |
| RT-FS-10 | RT-13 migration and RT-15 k ramp                                               | Info     | No lock risk                          |

## Findings

### RT-FS-01: two defaults freeze enough members that no settle can pass [High, fixed]

**Vector.** Six members. C borrows 40% of the fund guaranteed by D; E borrows 40% guaranteed by F (80% lent; the reserve is 20%). Both stop paying and are marked in default, which freezes C, D, E and F. A asks to exit and is paid from the cash. B asks to exit; the cash left is less than B's stake, so B waits. To clear the cash wait the circle must settle the loans, but frozen members stay in `voterCount` (the quorum base) while being unable to vote: a settle about C's loan has E and F in its base, so B is one of three eligible and can't reach 50% quorum. A dormant vote and a dissolve fail the same way.
**Impact.** B's money is locked for good; nothing B or anyone outside can do moves it. Reproduced in `test_S_FS_06_*` (the "before" half runs on every build).
**Fix (done).** `proposeSettle` settles at once, by anyone, with no vote, once the default is `SETTLE_GRACE_MONTHS` (3) periods old, as after a dissolve. Inside the grace a vote is still needed and the borrower can still cure (`test_S_FS_06b_*`). LoanBook +53 bytes, vault unchanged. One older scenario changed with it: S-RV-LOAN-06 now settles two months after the default, inside the grace, so it still goes to a vote.
**How it was found.** By reasoning about who counts in a quorum base while reading the settle path, then confirmed by the targeted scenario. The random campaign did not hit it on its own: with the fix removed, 100 runs of each adversarial suite still wound down, because in an 8-founder circle two defaults freeze too few voters to stall a vote once the others pay up. Gridlocks need a small circle or a large frozen share; S-FS-06 builds one on purpose.

### RT-FS-02: quorum gridlock blocks dormant votes, nominee claims, rule changes and dissolve [Medium, fixed]

**Vector.** Members who can't vote still count in the quorum base: frozen members, and members more than one period behind until voted dormant (ADR 0033 keeps the base O(1)). When they are at least `100 - quorumPct`% of the base, no dormant vote can reach quorum, so nobody becomes dormant, so the base never shrinks.
**Impact.** No money is locked: exits still pay, and since RT-FS-01's fix every defaulted loan can be settled. But a dead member's nominee can't claim while the gridlock lasts, and the circle can't change rules or dissolve.
**Fix (done, 2026-12-08, [ADR 0064](../decisions/0064-quorum-base-without-frozen-members.md)).** Both options, in the libraries. (1) Frozen members leave `voterCount`; LoanBook freezes only through `Membership.setFrozen`, every move in or out of the base uses one test, and a lifted freeze gives a fresh vote stamp, so `yes + no <= eligible` holds on requests already open. (2) A dormant vote whose window ends without quorum is decided by the votes cast (more than 50% yes), so the vote that clears a lapsed member always finishes. Behind members stay in the base until voted dormant (a time-driven count can't be kept without loops). An empty base still refuses to open a request; nothing passes with nobody voting. A member frozen mid-vote stays in that one request's base (it may expire; the next has the right base). Vault +87 bytes (23,190), LoanBook +185, Membership +19. Tests: S-FS-07..11, I-24 and two gridlock-shaped campaign suites (3 founders, quorum 67%; 4 founders, quorum 75%, dormant after 3). The RT-FS-01 shape now settles by vote on the honest member's own yes.

### RT-FS-03: an exit waits while money is lent out [Medium, by design]

**Vector.** Exits are paid in full, first come first served, from cash. Cash below the next payout means a wait (and no new loans, RT-17).
**Impact.** The wait lasts until running loans are repaid or settled. A loan that keeps paying interest runs at most three tenors (rules allow 24-month tenors, so 72 months); a defaulted loan can now always be settled after the grace. I-22 checks from every reached state that a waiting exit only ever waits while loans are out.
**Fix.** None planned. Partial payouts would change the NAV paid to the members who stay; see ADR 0062 alternatives.

### RT-FS-04: exits pay NAV with defaulted loans at full value [Medium, open by design]

RT-08 (unpaid interest not in NAV) and RT-18 (no haircut for overdue loans) were re-assessed for lock risk. Neither can lock money: they shift value. An early leaver is paid a NAV that still counts a defaulted loan at full value, so the loss falls on whoever stays. The settle grace shortens how long that window lasts. A haircut on exit while a loan is overdue would close it; it stays an audit item.

### RT-FS-05: `claimExit` behind 48 gas-burning exits costs about 7.0M gas [Low]

Measured with cold storage (`CircleVault.gasBounds.t.sol`): `processExits(50)` over 49 exits whose wallets burn the full 50k payout gas costs 7,009,257 gas; `claimExit` by the 49th member costs 7,011,703. Both are under the 8M target and the 15M block, and the gas guard stops a batch before a payout could fail for lack of gas. A member can always use smaller batches (`processExits(n)`).

| Function (storage cold)                              | Gas       |
| ---------------------------------------------------- | --------- |
| `createCircle` with 49 invitees                      | 6,287,565 |
| `processExits(50)`, 49 AVAX exits burning payout gas | 7,009,257 |
| `processExits(50)`, 49 USDT exits                    | 3,330,580 |
| `claimExit`, 49th in the queue                       | 7,011,703 |
| `performUpkeep` (20 exits)                           | 2,891,920 |
| `checkUpkeep` (view), 49 queued                      | 28,676    |
| vote on the 20th open join request                   | 43,620    |
| `openLoanRequestsPage(0,50)` (view), 29 open         | 161,565   |
| `payInterest` on a loan unpaid for 6 years           | 43,492    |
| `contribute` 10 years behind                         | 40,039    |
| worst of 50 `claimDissolution`                       | 54,405    |

No write path loops over members; the only write loops are the exit queue walk (at most 50 entries, gas-guarded) and the creator's invitee list at creation (at most 49).

### RT-FS-06: lost wallet with no nominee [Low, by design]

The share stays in the circle, owned by an address nobody controls. After a dissolve everyone else claims their own share; the lost share's value stays in the vault. Members are told to set a nominee (ADR 0056).

### RT-FS-07: Tether freezes a member or the vault [Low, out of our control]

A frozen member's payouts land in `withdrawable` and can be pulled once Tether unfreezes them (S-FS-03). A frozen vault stops everything; nothing in code can prevent that.

### RT-FS-08: money forced into the vault [Low, known]

AVAX forced in (selfdestruct, coinbase) or tokens sent straight to the vault are outside the books and never claimable (L-1). I-15 proves the books stay exact around it.

### RT-FS-09: outgoing token fee [Low]

If the token takes a fee on transfers out, the recipient gets the payout minus the token's fee; the vault's balance drops by the full payout, so the books stay exact (S-FS-03, I-15 with a 1% fee).

### RT-FS-10: RT-13 and RT-15 [Info]

RT-13 (migration targets) is not built, so there is no path that moves money to a new contract. RT-15 (k rising with tenure) only changes how much one member can borrow; the loan-cap and reserve checks bound it either way. No lock risk.

## What the campaign checks

- **Handler:** `test/helpers/FundSafetyHandler.sol`, 48 actions: installments (on time, late, holidays), join requests and votes, dormant votes and wake, names, nominee set/claim/cancel, loans (request, guarantee, vote, interest, repay, default, settle), rule changes (random fields within bounds), fee waivers, dissolve, guardian off, pause/unpause, exits (request, cancel, claim, batch, upkeep), dissolution claims, withdrawals, hostile wallet modes, Tether freezes, a token fee up to 1%, forced money, and time from an hour to 13 months with most members paying as months pass.
- **Actors:** 8 founders (two are contract wallets that refuse AVAX or burn gas) and 5 applicants (one return-bombs), cap 12.
- **Suites:** AVAX and USDT, each with honest borrowers or borrowers who walk away in the wind-down.
- **After every call:** I-15..I-22. **After every run:** I-23, the full wind-down.
- **Runs:** Last deep run (2026-12-08, local): each of the 4 suites ran `invariant_all` at 1000 runs x depth 200, so 200,000 handler calls each and 800,000 in all, every invariant checked after every call and a full wind-down (I-23) after each of the 4,000 runs. All passed. Every one of the 48 actions was called about 4,000 times or more per suite; the only reverts (about 400 per suite) were `finalize` on votes not yet decided. Each suite took about 70 minutes. The default profile (256 runs x depth 100 for each of the 8 invariant functions, 4 suites) also passes.

## Symbolic checks (Halmos)

`test/libraries/MathSymbolic.t.sol` (`check_*`), run with Halmos 0.3 and its default solver (yices), on the local machine.

**Result: nothing proved.** All 8 properties on the real code timed out at 120 s per query (the late-fee and period checks ran 10-17 minutes over hundreds of paths). Three plain-arithmetic models (`check_model_*`: `x * y / d` with uint64 amounts instead of OZ `mulDiv`) also timed out at 300 s. No counterexample was found either.

**Why.** Every property here is non-linear: a product divided by a sum. Bit-vector solvers struggle with 256-bit multiplication and division, and OZ `mulDiv` adds a 512-bit product and a modular inverse on top. The calendar maths (`PeriodMath`) is a chain of divisions over civil dates. That is a known limit of SMT-based tools, not something wrong with the properties.

**What covers it instead.** Forge runs the same bodies as fuzz tests (`testFuzz_FS_*`: 256 runs in the default profile, 20,000 in the deep profile), on top of the older `SharesMath`, `PeriodMath` and fee fuzz suites, and I-17/I-18 check the share maths after every call of the invariant campaign. Fuzzing samples; it does not prove. Next step for the audit: try `--solver bitwuzla` or `cvc5` (not installed here), or a hand proof of the two-line share formulas.

## Skills applied

- `solidity-hardening` checklist: CEI on every payout; one transient reentrancy lock on every money entry point; pull payment for refused payouts; `receive`/`fallback` revert on purpose (no stray AVAX); no `tx.origin`, `selfdestruct`, `transfer` or `send`; `unchecked` only in the calendar maths with a proof comment; every downcast through `SafeCast`; `mulDiv` everywhere money is scaled; rounding for the circle (shares and payouts down, fees up); virtual offsets against share inflation; token decimals never assumed (amounts are in the token's own unit); `SafeERC20` plus a balance delta for fees; delegatecall only to the linked libraries fixed at build time; no owner keys over funds. Nothing new beyond RT-FS-01.
- `redteam-attack` layers used: business logic (RT-FS-01/02/04), state and concurrency (exit queue, snapshot votes), denial of service (RT-FS-05, hostile wallets), economic abuse (RT-FS-04), external dependencies (RT-FS-07/09). The report lives here as markdown, per the repo's review rules, instead of the skill's default `.docx`.

## Addendum, 2026-12-08: red team of the RT-FS-02 fix (ADR 0064)

Scope: `Membership._counted`, `_recount`, `setFrozen`, every `voterCount` change, `LoanBook._syncFrozen`, and the dormant fallback in `Membership._outcome`. Skills: `solidity-hardening` (no external calls, loops, casts or `unchecked` added; every `voterCount -= 1` sits behind a check that the member was counted) and `redteam-attack` (business logic, state, economic abuse).

| ID       | Attack                                                                                                        | Severity | Outcome                                                                                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RT-QB-01 | Count drift: a member removed twice (frozen then voted dormant) or added twice (rights earned while frozen)   | High     | Not possible: one test (`_counted`) before and after every flag change. S-FS-10, I-12b/I-21 now count frozen members out                                                  |
| RT-QB-02 | Unfreeze mid-vote, then vote on a request whose base left you out (`yes + no > eligible`, `e - no` underflow) | High     | Not possible: a lifted freeze renews the vote stamp, like wake and cancelled exits. S-FS-09                                                                               |
| RT-QB-03 | Freeze an opponent to shrink the base: Mallory gets Bob to guarantee, then defaults on purpose                | Low      | Bob leaves the base, but he couldn't vote while frozen before the fix either. Mallory is frozen too and loses her shares at settle. Guaranteeing is Bob's choice          |
| RT-QB-04 | Dormant snipe: open a dormant vote while others are away; it passes on the proposer's yes at the deadline     | Low      | Needs `dormantAfter` real missed months (checked on-chain); anyone who can vote can vote no in the window; paying or `wake()` undoes it                                   |
| RT-QB-05 | Snipe plus nominee: make a lapsed member dormant, then have their nominee claim                               | Low      | The claim keeps its quorum and 66% bar, then a notice of at least 30 days in which the member can cancel (ADR 0056)                                                       |
| RT-QB-06 | `markDefault` right after a request opens, so the frozen pair sit in that base unable to vote                 | Low      | That one request may expire; the next one has the right base. By design (snapshots never change)                                                                          |
| RT-QB-07 | Freeze everyone who can vote, so nothing can open                                                             | Low      | An empty base refuses to open (`NoOtherVoters` and the like), never auto-passes. The settle grace unfreezes after 3 months with no vote. S-FS-11                          |
| RT-QB-08 | Stay two months behind on purpose to sit in the base without voting                                           | Medium   | By design: behind members count until voted dormant (no loop-free count). Same effect as a member who simply doesn't vote, and costs late fees. Bounded by `dormantAfter` |
| RT-QB-09 | Gas griefing through `setFrozen`                                                                              | Info     | O(1): two SLOADs and at most two SSTOREs more per freeze change                                                                                                           |

No new finding needs a code change.

## Priority

1. RT-FS-01: fixed in this change.
2. RT-FS-02: fixed on 2026-12-08 (ADR 0064). RT-FS-04: decide with the external auditor before mainnet.
3. Everything else: documented in `docs/audit/README.md`.
