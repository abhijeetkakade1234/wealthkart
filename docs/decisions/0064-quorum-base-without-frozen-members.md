# 0064. Frozen members leave the quorum base; dormant votes can't expire

- **Status:** Accepted
- **Date:** 2026-12-08
- **Amends:** ADR 0033 (what the quorum base counts) and ADR 0043 (GOV-10); builds on ADR 0062

## Context

Red-team RT-FS-02 (fund-safety report, 2026-12-07; GOV-10 in ADR 0043). Every quorum base starts from `voterCount`, the running count of ADR 0033. Two kinds of member sat in it without being able to vote:

- **Frozen** members: a defaulted borrower and their guarantor (ADR 0009). They can't vote on anything, and they stay frozen until the loan is cured or settled.
- **Behind** members: more than one period behind on installments. They can't vote until they pay. ADR 0033 kept them in the base, because time alone makes a member behind and a count that moves with time can't be kept without looping over members (ADR 0015). The plan was the dormant vote: whoever stops paying is voted dormant and leaves every base.

When these members make up `100 - quorumPct`% of a base, nothing reaches quorum. That includes the dormant votes that were meant to clear the behind members, so the base never shrinks. Small circles and high quorums get there fast: 4 founders, quorum 75%, two lost wallets, and no dormant vote can ever pass. No money locks (exits pay, and ADR 0062 lets anyone settle an old default), but a dead member's nominee can never claim, and the circle can't change its rules or dissolve.

## Decision

1. **Frozen members leave `voterCount`.** The base is now: active, has voting rights, not dormant, not leaving, not frozen (`Membership._counted`). LoanBook freezes and unfreezes only through `Membership.setFrozen`, which adjusts the count. Every place that moves a member in or out of the base (join, voting rights, dormant, wake, exit and cancel, freeze and unfreeze, removal) uses the same test, so a member is never removed twice or added twice: a frozen member voted dormant is not subtracted again, and voting rights earned while frozen count only when the freeze lifts.
2. **Fresh stamp on the way back in.** A member whose freeze lifts gets a new vote stamp (`seq`), like waking or cancelling an exit. They vote only on requests opened after that. So `yes + no <= eligible` still holds on every open request, and `eligible - no` can't underflow.
3. **Dormant votes can't expire.** When a dormant vote's window ends without quorum, the votes cast decide with the usual mark (more than 50% yes). The proposer's yes is always one of them; any member who can vote can still vote no. Early decisions still need quorum, as before. Joins, nominee claims, loans, settles and proposals keep their quorum.
4. **Behind members stay in the base** until voted dormant, as ADR 0033 decided. With (3), the dormant vote that removes them always finishes within one voting window once they have missed `dormantAfter` months.
5. **An empty base is refused, never passed.** If nobody is left who could vote on a request (all frozen, say), opening it reverts (`NoOtherVoters`, `NoOtherLoanVoters`, `NoEligibleVoters`), as before. Nothing passes with nobody voting. The circle gets out by the settle grace (ADR 0062), which unfreezes members with no vote.
6. **Snapshots are unchanged.** A request keeps the base it had when it opened. A member frozen while a vote runs stays in that one request's base and can't vote on it. The request may expire, and the next one has the right base. A member unfrozen mid-vote can't vote on it either (point 2).

The vault grows by 87 bytes (`recordPayment` is inlined into `contribute`): 23,190 of 24,576. LoanBook +185, Membership +19, Governance -60.

## Alternatives considered

- **Count behind members out too, exactly.** A bucket per `nextPeriod` and a cursor that moves forward one month at a time would keep an exact count of behind members. It needs bookkeeping on every payment in the vault's `contribute`, a new storage area that shifts the vault layout, and a loop over the months since the last update. Too much code and risk for a state the dormant vote already clears.
- **Let anyone strike a non-voter from a running request's base.** A member who is counted and stamped before the request but can't vote now could be struck, one call each. It is exact, but each vote type needs a new entry point (the vault has 1.4 KB left) and the app would have to make extra transactions before a vote can finish. Kept as an option if audits find point 3 too loose.
- **Dormant votes with no quorum at all, from the start.** One member could then mark another dormant at once, before anyone else had a chance to vote no. Waiting the full window keeps a chance to object.
- **Only the settle grace (ADR 0062).** It unlocks money but leaves claims, rule changes and dissolve stuck for as long as the defaults or lapsed members stay.

## Consequences

- RT-FS-02 is fixed. Frozen members never stall a vote, and lapsed members can stall one only until they are voted dormant, which can't itself stall. The RT-FS-01 shape (two defaults freezing four of six members) now settles by vote on the honest member's own yes; the settle grace stays as a backstop.
- A dormant vote nobody else answers passes on the proposer's yes when the window ends. The member must really have missed `dormantAfter` months (the contract checks), and paying or `wake()` ends dormancy at any time (ADR 0032), so the cost of a wrong call is low.
- Frozen members don't count toward a dissolve's member bar (ADR 0043) or anything else; members who can vote decide.
- The app shows quorum from the contract's stored `eligible`, so its "x of y" numbers already match. Its mirror of the vote rule now says a dormant vote ended without quorum is approved or rejected by the votes cast, and the tally line says "if time runs out first, the votes cast decide".
- New tests: S-FS-07..S-FS-11 (forge), I-24 in the fund-safety campaign (in a snapshot, from every state: members who stopped paying are voted dormant, each such vote passes when every eligible member says yes, then a fresh proposal's base equals the members who can vote and passes when they all say yes), two campaign suites shaped for gridlock (3 founders with no room to join and quorum 67%; 4 founders, quorum 75%, dormant after 3), app unit tests and E2E S-E2E-FS-08.
- Deep run (2026-12-08, local): `invariant_all` at 1000 runs x depth 200 on all six fund-safety suites (1.2M handler calls, I-15..I-24 after every call, a wind-down after each of the 6,000 runs): all passed. The default profile (410 tests) passes. With the fix reverted, I-24 fails in every suite.
- The campaign's wind-down no longer treats "nobody left to propose a settle" as a failure: in a 3-member circle the others can all be tied to defaults, and the settle grace (ADR 0062) is the way out by design.
