// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {CircleVault} from "../src/CircleVault.sol";
import {CircleFactory} from "../src/CircleFactory.sol";
import {LoanBook} from "../src/modules/LoanBook.sol";
import {Exits} from "../src/modules/Exits.sol";
import {Membership} from "../src/modules/Membership.sol";
import {Governance} from "../src/modules/Governance.sol";
import {Rules} from "../src/modules/Rules.sol";
import {ILoanBookViews} from "../src/interfaces/ILoanBookViews.sol";
import {CircleVaultBase} from "./CircleVault.base.sol";
import {TestUSDT} from "./helpers/MockUSDT.sol";
import {HostileWallet} from "./helpers/HostileWallet.sol";

/// @notice Fund-safety scenarios (ADR 0062, docs/redteam/2026-12-07-fund-safety.md): can an
///         honest member's money get stuck because of what other members, their wallets or the
///         token do? Each test is one production story ending in "and everyone got paid".
contract CircleVaultFundSafetyTest is CircleVaultBase {
    // ------------------------------------------------------------------ helpers

    function _six() internal returns (CircleVault v, address[] memory m) {
        m = new address[](6);
        for (uint256 i = 0; i < 6; ++i) {
            m[i] = members[i];
        }
        v = _createCircle(_cfg(), m);
    }

    function _payAll(CircleVault v, address[] memory m) internal {
        for (uint256 i = 0; i < m.length; ++i) {
            if (!v.isMember(m[i])) continue;
            (,,, bool due) = v.amountDue(m[i]);
            if (due) _payIn(v, m[i]);
        }
    }

    function _borrow(CircleVault v, address[] memory m, address b, address g, uint256 amount)
        internal
    {
        vm.prank(b);
        uint256 id = v.requestLoan(amount, false, g);
        if (g != address(0)) {
            vm.prank(g);
            v.acceptGuarantee(b);
        }
        for (uint256 i = 0; i < m.length; ++i) {
            if (!v.canVoteLoan(id, m[i])) continue;
            vm.prank(m[i]);
            v.voteLoan(id, true);
        }
        assertEq(ILoanBookViews(address(v)).loanOf(b).principal, amount, "loan not paid out");
    }

    // ------------------------------------------------------------------ RT-FS-01

    /// @dev The two-defaults shape (RT-FS-01): 6 members; C borrows 40% guaranteed by D, E
    ///      borrows 40% guaranteed by F (80% lent, the reserve is 20%). Both loans default and
    ///      C, D, E, F stop acting. A exits and is paid; B's exit waits for cash. Before ADR 0064
    ///      the four frozen members counted in every quorum base but couldn't vote, so B alone
    ///      could never reach quorum on a settle (RT-FS-02). Now they are out of the base: B's
    ///      settle about C is a base of one and passes on B's own vote.
    function _gridlock() internal returns (CircleVault v, address[] memory m) {
        (v, m) = _six();
        _payAll(v, m); // Dec 2026: 3 AVAX in
        _borrow(v, m, m[2], m[3], 1.2 ether);
        _borrow(v, m, m[4], m[5], 1.2 ether);
        // A and B keep paying; C..F never pay anything again.
        for (uint256 month = 1; month <= 3; ++month) {
            _warpTo(2027, month, 5, 0, 0, 0);
            _payIn(v, m[0]);
            _payIn(v, m[1]);
        }
        v.markDefault(m[2]);
        v.markDefault(m[4]);
        assertTrue(v.memberOf(m[3]).frozen && v.memberOf(m[5]).frozen, "guarantors frozen");

        vm.prank(m[0]);
        v.requestExit();
        vm.prank(m[1]);
        v.requestExit();
        vm.warp(block.timestamp + 31 days);
        v.processExits(10);
        assertFalse(v.isMember(m[0]), "A is paid");
        assertTrue(v.isMember(m[1]), "B waits for cash");
        assertEq(v.exitsWaiting(), 1);

        // B comes back to vote: the frozen four aren't in the base, so B is 1 of 1.
        vm.prank(m[1]);
        v.cancelExit();
        (,,, bool due) = v.amountDue(m[1]);
        if (due) _payIn(v, m[1]);
        assertEq(v.voterCount(), 1, "only B can vote");
        vm.prank(m[1]);
        uint256 sid = v.proposeSettle(m[2]);
        LoanBook.Request memory q = ILoanBookViews(address(v)).loanRequest(sid);
        assertEq(q.eligible, 1, "base: B alone");
        assertEq(uint8(q.status), uint8(LoanBook.Status.Approved), "settled on B's vote");
        assertEq(ILoanBookViews(address(v)).loanOf(m[2]).principal, 0, "C's loan settled");
    }

    /// S-FS-06 (RT-FS-01): the shape above. Before ADR 0062 B's money stayed locked for good.
    ///      B now settles C's loan by vote (ADR 0064), and anyone can settle a loan that has
    ///      stayed in default for `SETTLE_GRACE_MONTHS`, with no vote, here E's; the losses are
    ///      realised and B is paid every wei the circle still holds, and the vault ends empty.
    function test_S_FS_06_twoDefaultsCantLockAnHonestMember() public {
        (CircleVault v, address[] memory m) = _gridlock();
        vm.prank(m[1]);
        v.requestExit();
        // Grace: the borrower had months to cure; now anyone settles, here an outsider.
        vm.warp(block.timestamp + 120 days);
        vm.prank(outsider);
        assertEq(v.proposeSettle(m[4]), 0, "settled at once");
        assertEq(v.loansOutstanding(), 0, "losses realised");
        assertFalse(v.memberOf(m[3]).frozen, "guarantor free again");

        uint256 before = m[1].balance;
        v.processExits(10);
        assertFalse(v.isMember(m[1]), "B is paid");
        assertGt(m[1].balance, before, "B got money");
        assertEq(v.totalAssets(), 0, "B, the last shareholder, took everything");
        assertEq(address(v).balance, 0, "vault empty");
        // The four who walked away hold no shares and can still leave with nothing.
        for (uint256 i = 2; i < 6; ++i) {
            assertEq(v.memberOf(m[i]).shares, 0);
            vm.prank(m[i]);
            v.requestExit();
        }
        vm.warp(block.timestamp + 31 days);
        v.processExits(10);
        assertEq(v.memberCount(), 0);
    }

    /// S-FS-06b: inside the grace a settle still needs a vote (outsiders and the frozen pair are
    ///      refused), and a borrower who cures within the grace keeps their shares.
    function test_S_FS_06b_settleWithoutVoteOnlyAfterGrace() public {
        (CircleVault v, address[] memory m) = _gridlock();
        LoanBook.Loan memory ln = ILoanBookViews(address(v)).loanOf(m[4]);
        uint256 cur = v.currentPeriod();
        assertLt(cur, uint256(ln.defaultPeriod) + LoanBook.SETTLE_GRACE_MONTHS, "inside grace");
        vm.prank(outsider);
        vm.expectRevert(abi.encodeWithSelector(LoanBook.NotAVoter.selector, outsider));
        v.proposeSettle(m[4]);
        // E cures: pays everything owed.
        (uint256 interest, uint256 fees,) = v.interestDue(m[4]);
        vm.prank(m[4]);
        v.payInterest{value: interest + fees}();
        assertFalse(ILoanBookViews(address(v)).loanOf(m[4]).defaulted, "cured");
        vm.warp(block.timestamp + 200 days);
        vm.prank(outsider);
        vm.expectRevert(abi.encodeWithSelector(LoanBook.NotInDefault.selector, m[4]));
        v.proposeSettle(m[4]);
    }

    // ------------------------------------------------------------------ RT-FS-02

    /// @dev `n` founders (members[0..n-1]) with the given quorum; everyone else as in `_cfg`.
    function _circle(uint256 n, uint8 quorumPct)
        internal
        returns (CircleVault v, address[] memory m)
    {
        m = new address[](n);
        for (uint256 i = 0; i < n; ++i) {
            m[i] = members[i];
        }
        CircleVault.Config memory c = _cfg();
        c.quorumPct = quorumPct;
        v = _createCircle(c, m);
    }

    /// @dev Members `idx` pay what is due this month, if anything.
    function _paySome(CircleVault v, address[] memory m, uint256[] memory idx) internal {
        for (uint256 i = 0; i < idx.length; ++i) {
            (,,, bool due) = v.amountDue(m[idx[i]]);
            if (due) _payIn(v, m[idx[i]]);
        }
    }

    function _idx(uint256 a, uint256 b) internal pure returns (uint256[] memory r) {
        r = new uint256[](2);
        r[0] = a;
        r[1] = b;
    }

    function _idx(uint256 a, uint256 b, uint256 c) internal pure returns (uint256[] memory r) {
        r = new uint256[](3);
        r[0] = a;
        r[1] = b;
        r[2] = c;
    }

    /// @dev The quorum base by brute force: active, voting rights, not dormant, not leaving,
    ///      not frozen (ADR 0064).
    function _assertVoterCount(CircleVault v, address[] memory m) internal view {
        uint256 n;
        for (uint256 i = 0; i < m.length; ++i) {
            Membership.Member memory x = v.memberOf(m[i]);
            if (x.active && x.voter && !x.dormant && !x.exiting && !x.frozen) ++n;
        }
        assertEq(v.voterCount(), n, "voterCount != members who can be counted");
    }

    /// S-FS-07 (RT-FS-02): 5 founders, quorum 60%. C borrows guaranteed by D and defaults, so
    ///      C and D are frozen; E dies (stops paying) with an heir as nominee. Before ADR 0064
    ///      C and D sat in every quorum base: the dormant vote on E had 4 in its base and the
    ///      two honest members could reach only 50%, so E never went dormant and the heir could
    ///      never claim. Now frozen members leave the base: E goes dormant, the heir's claim
    ///      passes and the heir is paid E's share.
    function test_S_FS_07_frozenMembersDontStallDormantVoteOrNomineeClaim() public {
        (CircleVault v, address[] memory m) = _circle(5, 60);
        address heir = makeAddr("heir");
        vm.prank(m[4]);
        v.setNominee(heir);
        _payAll(v, m); // Dec 2026
        _borrow(v, m, m[2], m[3], 1 ether);
        // A, B, C, D keep paying installments; C pays no interest; E pays nothing again.
        uint256[] memory payers = new uint256[](4);
        for (uint256 i = 0; i < 4; ++i) {
            payers[i] = i;
        }
        for (uint256 month = 1; month <= 3; ++month) {
            _warpTo(2027, month, 5, 0, 0, 0);
            _paySome(v, m, payers);
        }
        v.markDefault(m[2]);
        assertTrue(v.memberOf(m[2]).frozen && v.memberOf(m[3]).frozen, "C and D frozen");
        assertEq(v.voterCount(), 3, "frozen members are out of the quorum base");
        _assertVoterCount(v, m);

        _warpTo(2027, 3, 11, 0, 0, 0); // E has missed Jan, Feb and Mar
        vm.prank(m[0]);
        uint256 id = v.proposeDormant(m[4]);
        assertEq(v.getRequest(id).eligible, 2, "base: A and B only");
        vm.prank(m[1]);
        v.vote(id, true);
        assertTrue(v.memberOf(m[4]).dormant, "E is dormant");

        vm.prank(heir);
        uint256 cid = v.requestNomineeClaim(m[4]);
        assertEq(v.getRequest(cid).eligible, 2, "claim base: A and B only");
        vm.prank(m[0]);
        v.vote(cid, true);
        vm.prank(m[1]);
        v.vote(cid, true);
        (, address payTo) = v.nomineeClaimOf(m[4]);
        assertEq(payTo, heir, "claim approved");
        uint256 stake = v.exitValue(m[4]);
        assertGt(stake, 0);
        vm.warp(block.timestamp + 31 days);
        v.processExits(10);
        assertFalse(v.isMember(m[4]), "E's share is paid out");
        assertGt(heir.balance, 0, "the heir got the money");
        _assertVoterCount(v, m);
    }

    /// S-FS-08 (RT-FS-02): 4 founders, quorum 75%. C and D lose their wallets. Each dormant
    ///      vote has the other lost member in its base, so 2 of 3 (66%) is all that can vote.
    ///      Before ADR 0064 both votes expired forever. Now a dormant vote that ends without
    ///      quorum is decided by the votes cast: C goes dormant at the deadline, then D's vote
    ///      reaches quorum at once, and the circle can change its rules again.
    function test_S_FS_08_lostWalletsDontStallDormantVotes() public {
        (CircleVault v, address[] memory m) = _circle(4, 75);
        _payAll(v, m); // Dec 2026
        for (uint256 month = 1; month <= 3; ++month) {
            _warpTo(2027, month, 5, 0, 0, 0);
            _paySome(v, m, _idx(0, 1));
        }
        _warpTo(2027, 3, 11, 0, 0, 0);
        vm.prank(m[0]);
        uint256 id = v.proposeDormant(m[2]);
        assertEq(v.getRequest(id).eligible, 3, "D is behind but still in the base");
        vm.prank(m[1]);
        v.vote(id, true);
        assertFalse(v.memberOf(m[2]).dormant, "no quorum yet: 2 of 3 < 75%");
        vm.warp(block.timestamp + 48 hours + 1);
        v.finalize(id);
        assertEq(uint8(v.getRequest(id).status), uint8(Membership.Status.Approved));
        assertTrue(v.memberOf(m[2]).dormant, "C dormant on the votes cast");

        vm.prank(m[0]);
        uint256 id2 = v.proposeDormant(m[3]);
        vm.prank(m[1]);
        v.vote(id2, true);
        assertTrue(v.memberOf(m[3]).dormant, "D dormant at once: 2 of 2");
        assertEq(v.voterCount(), 2);

        Rules.Params memory r = v.rules();
        r.tenorMonths = r.tenorMonths == 6 ? 12 : 6;
        vm.prank(m[0]);
        uint256 pid = v.proposeRuleChange(r);
        vm.prank(m[1]);
        v.voteProposal(pid, true);
        assertEq(uint8(v.proposal(pid).status), uint8(Governance.Status.Approved));
    }

    /// S-FS-08b: the dormant fallback still follows the votes cast. 5 founders, quorum 75%;
    ///      C, D and E stop paying. A proposes C dormant and B votes no: at the deadline 1 yes
    ///      of 2 cast is not more than 50%, so the vote is rejected, not passed.
    function test_S_FS_08b_dormantFallbackFollowsVotesCast() public {
        (CircleVault v, address[] memory m) = _circle(5, 75);
        _payAll(v, m);
        for (uint256 month = 1; month <= 3; ++month) {
            _warpTo(2027, month, 5, 0, 0, 0);
            _paySome(v, m, _idx(0, 1));
        }
        _warpTo(2027, 3, 11, 0, 0, 0);
        vm.prank(m[0]);
        uint256 id = v.proposeDormant(m[2]);
        vm.prank(m[1]);
        v.vote(id, false);
        vm.warp(block.timestamp + 48 hours + 1);
        v.finalize(id);
        assertEq(uint8(v.getRequest(id).status), uint8(Membership.Status.Rejected));
        assertFalse(v.memberOf(m[2]).dormant);
    }

    /// S-FS-09 (RT-FS-02): a member frozen or unfrozen while a vote runs can't break its count.
    ///      A join vote opens with 5 in its base; C defaults (C and D frozen, the count drops to
    ///      3) and cures (both counted again with a fresh stamp). C and D can't vote on the open
    ///      request, so yes + no never exceeds its base; the other three still carry it; a new
    ///      request counts all five again.
    function test_S_FS_09_freezeAndUnfreezeMidVoteKeepCountsExact() public {
        (CircleVault v, address[] memory m) = _circle(5, 50);
        _payAll(v, m);
        _borrow(v, m, m[2], m[3], 1 ether);
        for (uint256 month = 1; month <= 3; ++month) {
            _warpTo(2027, month, 5, 0, 0, 0);
            _payAll(v, m);
        }
        address newbie = makeAddr("newbie");
        vm.prank(newbie);
        uint256 id = v.requestToJoin("newbie", m[0]);
        assertEq(v.getRequest(id).eligible, 5);

        v.markDefault(m[2]);
        assertEq(v.voterCount(), 3, "C and D leave the base");
        _assertVoterCount(v, m);
        assertFalse(v.canVote(id, m[2]));
        assertFalse(v.canVote(id, m[3]));

        (uint256 interest, uint256 fees,) = v.interestDue(m[2]);
        vm.prank(m[2]);
        v.payInterest{value: interest + fees}();
        assertFalse(v.memberOf(m[2]).frozen, "cured");
        assertEq(v.voterCount(), 5, "both counted again");
        _assertVoterCount(v, m);
        assertFalse(v.canVote(id, m[2]), "fresh stamp: not on the old request");
        assertFalse(v.canVote(id, m[3]), "fresh stamp: not on the old request");

        _votes(v, id, m);
        Membership.Request memory r = v.getRequest(id);
        assertLe(uint256(r.yes) + r.no, r.eligible, "yes + no <= eligible");
        vm.warp(block.timestamp + 48 hours + 1);
        v.finalize(id);
        assertTrue(v.isMember(newbie), "A, B and E carried it");

        address second = makeAddr("second");
        vm.prank(second);
        uint256 id2 = v.requestToJoin("second", m[0]);
        assertEq(v.getRequest(id2).eligible, 5, "C and D count again on new requests");
        assertTrue(v.canVote(id2, m[2]) && v.canVote(id2, m[3]));
    }

    /// @dev Every member in `m` who can vote on member request `id` votes yes.
    function _votes(CircleVault v, uint256 id, address[] memory m) internal {
        for (uint256 i = 0; i < m.length; ++i) {
            if (!v.canVote(id, m[i])) continue;
            vm.prank(m[i]);
            v.vote(id, true);
        }
    }

    /// S-FS-10 (RT-FS-02): the count stays exact through freeze, dormant, unfreeze and wake in
    ///      any order. C borrows guaranteed by D and walks away; C is frozen, then voted
    ///      dormant (no double removal), then settled after the grace (D counts again, C stays
    ///      out while dormant), then wakes (C counts again).
    function test_S_FS_10_frozenDormantWakeCountsOnce() public {
        (CircleVault v, address[] memory m) = _circle(5, 50);
        _payAll(v, m);
        _borrow(v, m, m[2], m[3], 1 ether);
        uint256[] memory payers = new uint256[](4);
        payers[0] = 0;
        payers[1] = 1;
        payers[2] = 3;
        payers[3] = 4;
        for (uint256 month = 1; month <= 3; ++month) {
            _warpTo(2027, month, 5, 0, 0, 0);
            _paySome(v, m, payers);
        }
        v.markDefault(m[2]);
        assertEq(v.voterCount(), 3);
        _assertVoterCount(v, m);

        _warpTo(2027, 3, 11, 0, 0, 0);
        vm.prank(m[0]);
        uint256 id = v.proposeDormant(m[2]);
        assertEq(v.getRequest(id).eligible, 3, "C is frozen, so not subtracted twice");
        vm.prank(m[1]);
        v.vote(id, true);
        assertTrue(v.memberOf(m[2]).dormant && v.memberOf(m[2]).frozen);
        assertEq(v.voterCount(), 3, "a frozen member going dormant is not removed twice");
        _assertVoterCount(v, m);

        for (uint256 month = 4; month <= 7; ++month) {
            _warpTo(2027, month, 5, 0, 0, 0);
            _paySome(v, m, payers);
        }
        vm.prank(outsider);
        assertEq(v.proposeSettle(m[2]), 0, "settled after the grace");
        assertFalse(v.memberOf(m[3]).frozen || v.memberOf(m[2]).frozen);
        assertEq(v.voterCount(), 4, "D counts again; C is still dormant");
        _assertVoterCount(v, m);

        vm.prank(m[2]);
        v.wake();
        assertEq(v.voterCount(), 5, "C counts again after waking");
        _assertVoterCount(v, m);
    }

    /// S-FS-11 (RT-FS-02): an empty base never passes anything. 3 founders; C is voted dormant
    ///      with an heir as nominee; then A defaults with B as guarantor, so nobody is left who
    ///      can vote. The heir's claim is refused (`NoOtherVoters`) instead of opening a vote
    ///      that could never pass, or one that passes with nobody voting. After the settle grace
    ///      A and B are free again and the claim goes through.
    function test_S_FS_11_emptyBaseRefusesInsteadOfAutoPassing() public {
        (CircleVault v, address[] memory m) = _circle(3, 50);
        address heir = makeAddr("heir");
        vm.prank(m[2]);
        v.setNominee(heir);
        _payAll(v, m);
        _borrow(v, m, m[0], m[1], 0.6 ether);
        for (uint256 month = 1; month <= 3; ++month) {
            _warpTo(2027, month, 5, 0, 0, 0);
            _paySome(v, m, _idx(0, 1));
        }
        _warpTo(2027, 3, 11, 0, 0, 0);
        vm.prank(m[0]);
        uint256 id = v.proposeDormant(m[2]);
        vm.prank(m[1]);
        v.vote(id, true);
        assertTrue(v.memberOf(m[2]).dormant);

        v.markDefault(m[0]);
        assertEq(v.voterCount(), 0, "A and B frozen, C dormant");
        vm.prank(heir);
        vm.expectRevert(Membership.NoOtherVoters.selector);
        v.requestNomineeClaim(m[2]);

        for (uint256 month = 4; month <= 7; ++month) {
            _warpTo(2027, month, 5, 0, 0, 0);
            _paySome(v, m, _idx(0, 1));
        }
        vm.prank(heir);
        assertEq(v.proposeSettle(m[0]), 0, "anyone settles after the grace");
        assertEq(v.voterCount(), 2);
        vm.prank(heir);
        uint256 cid = v.requestNomineeClaim(m[2]);
        _votes(v, cid, m);
        (, address payTo) = v.nomineeClaimOf(m[2]);
        assertEq(payTo, heir);
    }

    // ------------------------------------------------------------------ griefing receivers

    /// S-FS-02: members whose wallets refuse AVAX, burn every unit of gas or return-bomb sit at
    ///      the front of the exit queue. One batch still pays everyone behind them; their own
    ///      payouts wait in `withdrawable` and arrive in full once the wallets accept.
    function test_S_FS_02_hostileWalletsAtTheFrontDontBlockExits() public {
        HostileWallet[3] memory w;
        address[] memory f = new address[](6);
        w[0] = new HostileWallet(address(this), HostileWallet.Mode.Reject);
        w[1] = new HostileWallet(address(this), HostileWallet.Mode.BurnGas);
        w[2] = new HostileWallet(address(this), HostileWallet.Mode.ReturnBomb);
        f[0] = members[0];
        f[1] = address(w[0]);
        f[2] = address(w[1]);
        f[3] = address(w[2]);
        f[4] = members[4];
        f[5] = members[5];
        CircleVault v = _createCircleNoAccept(_cfg(), f);
        for (uint256 i = 1; i < 6; ++i) {
            if (i <= 3) {
                w[i - 1].exec(address(v), 0, abi.encodeCall(CircleVault.acceptInvite, ()));
            } else {
                vm.prank(f[i]);
                v.acceptInvite();
            }
        }
        vm.deal(address(this), 10 ether);
        for (uint256 i = 0; i < 6; ++i) {
            if (i >= 1 && i <= 3) {
                w[i - 1].exec{value: 0.5 ether}(
                    address(v), 0.5 ether, abi.encodeCall(CircleVault.contribute, ())
                );
            } else {
                _payIn(v, f[i]);
            }
        }
        // Hostile wallets ask first, then two honest members.
        for (uint256 i = 0; i < 3; ++i) {
            w[i].exec(address(v), 0, abi.encodeCall(CircleVault.requestExit, ()));
        }
        vm.prank(f[4]);
        v.requestExit();
        vm.prank(f[5]);
        v.requestExit();
        vm.warp(block.timestamp + 31 days);
        uint256 g = gasleft();
        assertEq(v.processExits(10), 5, "all five settled in one batch");
        assertLt(g - gasleft(), 2_000_000, "batch stays cheap despite gas burners");
        assertEq(f[4].balance, FUNDS, "honest paid back in full");
        for (uint256 i = 0; i < 3; ++i) {
            assertEq(v.withdrawable(address(w[i])), 0.5 ether, "refused payout kept");
            w[i].setMode(HostileWallet.Mode.Accept);
            uint256 b = address(w[i]).balance;
            w[i].exec(address(v), 0, abi.encodeCall(CircleVault.withdraw, ()));
            assertEq(address(w[i]).balance, b + 0.5 ether, "pulled in full");
        }
        assertEq(address(v).balance, 0.5 ether, "only the creator's stake is left");
    }

    /// S-FS-03 (USDT): Tether freezes the member at the front of the queue and switches on a
    ///      1% fee. The batch pays the members behind; the frozen member's payout waits in
    ///      `withdrawable`, `withdraw` fails while frozen and pays once unfrozen. Books and
    ///      token balance agree at every step.
    function test_S_FS_03_usdtFreezeAndFeeDontBlockExits() public {
        TestUSDT t = new TestUSDT();
        CircleFactory fac = new CircleFactory(type(CircleVault).creationCode, address(t));
        CircleVault.Config memory c = _cfg();
        c.asset = CircleVault.Asset.USDT;
        c.installment = 50e6;
        c.fee1 = 1e6;
        c.fee2 = 1e6;
        c.rules = Rules.defaults(50e6);
        address[] memory f = new address[](4);
        address[] memory inv = new address[](3);
        for (uint256 i = 0; i < 4; ++i) {
            f[i] = members[i];
            t.mint(f[i], 1000e6);
            if (i > 0) inv[i - 1] = f[i];
        }
        vm.prank(f[0]);
        CircleVault v = CircleVault(payable(fac.createCircle(c, inv)));
        for (uint256 i = 0; i < 4; ++i) {
            if (i > 0) {
                vm.prank(f[i]);
                v.acceptInvite();
            }
            vm.startPrank(f[i]);
            t.approve(address(v), type(uint256).max);
            v.contribute();
            vm.stopPrank();
        }
        for (uint256 i = 1; i < 4; ++i) {
            vm.prank(f[i]);
            v.requestExit();
        }
        t.setBlacklisted(f[1], true);
        t.setFeeBps(100);
        vm.warp(block.timestamp + 31 days);
        assertEq(v.processExits(10), 3);
        assertEq(v.withdrawable(f[1]), 50e6, "frozen member's payout kept");
        assertEq(t.balanceOf(f[2]), 1000e6 - 50e6 + 49.5e6, "paid, minus the token's own fee");
        assertEq(t.balanceOf(address(v)), v.totalAssets() + 50e6, "books match the balance");
        vm.prank(f[1]);
        vm.expectRevert();
        v.withdraw();
        t.setBlacklisted(f[1], false);
        vm.prank(f[1]);
        v.withdraw();
        assertEq(t.balanceOf(address(v)), v.totalAssets(), "only the creator's stake left");
    }

    // ------------------------------------------------------------------ pause

    /// S-FS-04: the guardian pauses and disappears. Exits, installments, interest, repayments
    ///      and withdrawals keep working during the pause; new loans and joins wait; the pause
    ///      ends by itself after 14 days; a second pause within 90 days is refused.
    function test_S_FS_04_pauseNeverBlocksMoneyAndAlwaysEnds() public {
        _payAll(vault, members); // Dec 2026
        _borrow(vault, members, members[3], address(0), 1 ether);
        vm.prank(members[5]);
        vault.requestExit(); // matures Dec 31
        _warpTo(2026, 12, 25, 0, 0, 0);
        vm.prank(honest);
        vault.pause();
        uint64 until = vault.pausedUntil();
        assertEq(until, block.timestamp + 14 days);

        _warpTo(2027, 1, 2, 0, 0, 0); // paused
        assertGt(until, block.timestamp);
        assertEq(vault.processExits(10), 1, "exit paid during the pause");
        _payIn(vault, members[4]);
        (uint256 interest, uint256 fees,) = vault.interestDue(members[3]);
        vm.prank(members[3]);
        vault.payInterest{value: interest + fees}();
        vm.prank(members[3]);
        vault.repay{value: 0.5 ether}();
        vm.prank(members[6]);
        vm.expectRevert(LoanBook.LoansPaused.selector);
        vault.requestLoan(0.1 ether, false, address(0));
        vm.prank(outsider);
        vm.expectRevert(abi.encodeWithSelector(Exits.CirclePaused.selector, until));
        vault.requestToJoin("newcomer", honest);

        vm.warp(until); // over by itself, nobody unpaused
        vm.prank(members[6]);
        vault.requestLoan(0.1 ether, false, address(0));
        vm.prank(honest);
        vm.expectRevert(
            abi.encodeWithSelector(Exits.PauseTooSoon.selector, until - 14 days + 90 days)
        );
        vault.pause();
    }
}
