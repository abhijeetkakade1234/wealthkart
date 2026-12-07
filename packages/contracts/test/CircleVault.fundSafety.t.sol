// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {CircleVault} from "../src/CircleVault.sol";
import {CircleFactory} from "../src/CircleFactory.sol";
import {LoanBook} from "../src/modules/LoanBook.sol";
import {Exits} from "../src/modules/Exits.sol";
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

    /// @dev The two-defaults gridlock (RT-FS-01): 6 members; C borrows 40% guaranteed by D, E
    ///      borrows 40% guaranteed by F (80% lent, the reserve is 20%). Both loans default and
    ///      C, D, E, F stop acting. A exits and is paid; B's exit waits for cash. The four frozen
    ///      members still count in every quorum base but can't vote, so B alone can never reach
    ///      quorum on a settle, a dormant vote or a dissolve.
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

        // B comes back to vote: a settle can't reach quorum (1 of 3 eligible, quorum 50%).
        vm.prank(m[1]);
        v.cancelExit();
        (,,, bool due) = v.amountDue(m[1]);
        if (due) _payIn(v, m[1]);
        vm.prank(m[1]);
        uint256 sid = v.proposeSettle(m[2]);
        vm.warp(block.timestamp + 3 days);
        v.finalizeLoan(sid);
        LoanBook.Request memory q = ILoanBookViews(address(v)).loanRequest(sid);
        assertEq(uint8(q.status), uint8(LoanBook.Status.Expired), "settle vote can't pass");
        // Dissolve needs 66% of 5 eligible: B alone can't.
        vm.warp(block.timestamp + 2 days);
        vm.prank(m[1]);
        v.proposeDissolve();
        assertFalse(v.dissolved());
    }

    /// S-FS-06 (RT-FS-01): the gridlock above. Before the fix B's money stayed locked for good.
    ///      After ADR 0062 anyone can settle a loan that has stayed in default for
    ///      `SETTLE_GRACE_MONTHS`, with no vote; the losses are realised and B is paid every wei
    ///      the circle still holds, and the vault ends empty.
    function test_S_FS_06_twoDefaultsCantLockAnHonestMember() public {
        (CircleVault v, address[] memory m) = _gridlock();
        vm.prank(m[1]);
        v.requestExit();
        // Grace: the borrowers had months to cure; now anyone settles, here an outsider.
        vm.warp(block.timestamp + 120 days);
        vm.prank(outsider);
        assertEq(v.proposeSettle(m[2]), 0, "settled at once");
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
        LoanBook.Loan memory ln = ILoanBookViews(address(v)).loanOf(m[2]);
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
