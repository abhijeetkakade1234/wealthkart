// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {CircleVault} from "../src/CircleVault.sol";
import {CircleFactory} from "../src/CircleFactory.sol";
import {Membership} from "../src/modules/Membership.sol";
import {LoanBook} from "../src/modules/LoanBook.sol";
import {Exits} from "../src/modules/Exits.sol";
import {Rules} from "../src/modules/Rules.sol";
import {ILoanBookViews} from "../src/interfaces/ILoanBookViews.sol";
import {TestUSDT} from "./helpers/MockUSDT.sol";
import {HostileWallet} from "./helpers/HostileWallet.sol";
import {FundSafetyHandler} from "./helpers/FundSafetyHandler.sol";

/// @notice Fund-safety campaign (ADR 0062, docs/testing.md I-15..I-23): one handler mixes every
///         member action over the whole life of a circle, with hostile wallets, Tether-style
///         freezes, a transfer fee up to 1% and forced money. After every call the money and
///         liveness invariants below must hold; after every sequence (`afterInvariant`) the
///         circle winds down and every member must get their money out (I-23).
abstract contract FundSafetyInvariantBase is Test {
    uint256 internal constant DEC_1_2026 = 1_796_083_200;
    uint256 internal constant APPLICANTS = 5;

    CircleVault internal vault;
    TestUSDT internal usdt;
    FundSafetyHandler internal handler;
    address[] internal actors;

    function _token() internal pure virtual returns (bool);

    /// @dev True: borrowers walk away in the wind-down and the circle must settle the defaults.
    function _adversarial() internal pure virtual returns (bool) {
        return false;
    }

    /// @dev Circle shape. The default is 8 founders (two of them contract wallets), up to 12
    ///      members, quorum 50%, dormant after 2 missed months. The gridlock suites (RT-FS-02)
    ///      use small circles and high quorums, where a few members who can't vote used to
    ///      block every vote.
    function _founders() internal pure virtual returns (uint256) {
        return 8;
    }

    function _maxMembers() internal pure virtual returns (uint16) {
        return 12;
    }

    function _quorumPct() internal pure virtual returns (uint8) {
        return 50;
    }

    function _dormantAfter() internal pure virtual returns (uint8) {
        return 2;
    }

    function _unit() internal pure returns (uint256) {
        return _token() ? 50e6 : 0.5 ether;
    }

    function _cfg() internal pure returns (CircleVault.Config memory c) {
        uint128 inst = uint128(_unit());
        Rules.Params memory r = Rules.defaults(inst);
        r.medicalCap = inst * 5;
        c = CircleVault.Config({
            name: "Fund Safety",
            asset: _token() ? CircleVault.Asset.USDT : CircleVault.Asset.AVAX,
            installment: inst,
            fee1: inst / 50,
            fee2: inst / 50,
            dueDay: 10,
            secondFeeDay: 20,
            holidaysPerYear: 3,
            votingWindow: 48 hours,
            quorumPct: _quorumPct(),
            maxMembers: _maxMembers(),
            dormantAfter: _dormantAfter(),
            minPaidToVote: 1,
            rules: r
        });
    }

    function setUp() public virtual {
        vm.warp(DEC_1_2026);
        if (_token()) usdt = new TestUSDT();
        CircleFactory factory = new CircleFactory(type(CircleVault).creationCode, address(usdt));

        // Founders: six wallets and two contract wallets (refuses AVAX, burns gas).
        // Applicants: four wallets and a contract wallet that return-bombs.
        HostileWallet[] memory w = new HostileWallet[](3);
        w[0] = new HostileWallet(address(this), HostileWallet.Mode.Reject);
        w[1] = new HostileWallet(address(this), HostileWallet.Mode.BurnGas);
        w[2] = new HostileWallet(address(this), HostileWallet.Mode.ReturnBomb);
        for (uint256 i = 0; i < _founders() - 2; ++i) {
            actors.push(makeAddr(string.concat("fs_founder", vm.toString(i))));
        }
        actors.push(address(w[0]));
        actors.push(address(w[1]));
        for (uint256 i = 0; i < APPLICANTS - 1; ++i) {
            actors.push(makeAddr(string.concat("fs_applicant", vm.toString(i))));
        }
        actors.push(address(w[2]));

        address[] memory invitees = new address[](_founders() - 1);
        for (uint256 i = 1; i < _founders(); ++i) {
            invitees[i - 1] = actors[i];
        }
        vm.prank(actors[0]);
        vault = CircleVault(payable(factory.createCircle(_cfg(), invitees)));
        for (uint256 i = 1; i < _founders(); ++i) {
            if (i == _founders() - 2 || i == _founders() - 1) {
                HostileWallet(payable(actors[i]))
                    .exec(address(vault), 0, abi.encodeCall(CircleVault.acceptInvite, ()));
            } else {
                vm.prank(actors[i]);
                vault.acceptInvite();
            }
        }

        handler = new FundSafetyHandler(vault, usdt, actors, w);
        for (uint256 i = 0; i < w.length; ++i) {
            w[i].setOwner(address(handler));
        }
        handler.approveAll();
        // First installment from everyone so the circle has money and voters from the start.
        handler.payAll();

        targetContract(address(handler));
        bytes4[] memory s = new bytes4[](48);
        uint256 k;
        s[k++] = FundSafetyHandler.contribute.selector;
        s[k++] = FundSafetyHandler.payAll.selector;
        s[k++] = FundSafetyHandler.declareHoliday.selector;
        s[k++] = FundSafetyHandler.requestToJoin.selector;
        s[k++] = FundSafetyHandler.cancelJoinRequest.selector;
        s[k++] = FundSafetyHandler.vote.selector;
        s[k++] = FundSafetyHandler.voteAll.selector;
        s[k++] = FundSafetyHandler.finalize.selector;
        s[k++] = FundSafetyHandler.proposeDormant.selector;
        s[k++] = FundSafetyHandler.wake.selector;
        s[k++] = FundSafetyHandler.setDisplayName.selector;
        s[k++] = FundSafetyHandler.setNominee.selector;
        s[k++] = FundSafetyHandler.requestNomineeClaim.selector;
        s[k++] = FundSafetyHandler.cancelNomineeClaim.selector;
        s[k++] = FundSafetyHandler.requestLoan.selector;
        s[k++] = FundSafetyHandler.acceptGuarantee.selector;
        s[k++] = FundSafetyHandler.voteLoan.selector;
        s[k++] = FundSafetyHandler.voteLoanAll.selector;
        s[k++] = FundSafetyHandler.finalizeLoan.selector;
        s[k++] = FundSafetyHandler.cancelLoanRequest.selector;
        s[k++] = FundSafetyHandler.payInterest.selector;
        s[k++] = FundSafetyHandler.repay.selector;
        s[k++] = FundSafetyHandler.markDefault.selector;
        s[k++] = FundSafetyHandler.proposeSettle.selector;
        s[k++] = FundSafetyHandler.proposeRuleChange.selector;
        s[k++] = FundSafetyHandler.proposeFeeWaiver.selector;
        s[k++] = FundSafetyHandler.proposeDissolve.selector;
        s[k++] = FundSafetyHandler.proposeGuardianOff.selector;
        s[k++] = FundSafetyHandler.voteProposal.selector;
        s[k++] = FundSafetyHandler.voteProposalAll.selector;
        s[k++] = FundSafetyHandler.finalizeProposal.selector;
        s[k++] = FundSafetyHandler.cancelProposal.selector;
        s[k++] = FundSafetyHandler.applyRuleChange.selector;
        s[k++] = FundSafetyHandler.pause.selector;
        s[k++] = FundSafetyHandler.unpause.selector;
        s[k++] = FundSafetyHandler.requestExit.selector;
        s[k++] = FundSafetyHandler.cancelExit.selector;
        s[k++] = FundSafetyHandler.claimExit.selector;
        s[k++] = FundSafetyHandler.processExits.selector;
        s[k++] = FundSafetyHandler.performUpkeep.selector;
        s[k++] = FundSafetyHandler.claimDissolution.selector;
        s[k++] = FundSafetyHandler.withdraw.selector;
        s[k++] = FundSafetyHandler.setWalletMode.selector;
        s[k++] = FundSafetyHandler.freeze.selector;
        s[k++] = FundSafetyHandler.setTokenFee.selector;
        s[k++] = FundSafetyHandler.donate.selector;
        s[k++] = FundSafetyHandler.warp.selector;
        s[k++] = FundSafetyHandler.warpLong.selector;
        targetSelector(StdInvariant.FuzzSelector({addr: address(handler), selectors: s}));
    }

    // ------------------------------------------------------------------ helpers

    function _vaultBalance() internal view returns (uint256) {
        return _token() ? usdt.balanceOf(address(vault)) : address(vault).balance;
    }

    function _sumWithdrawable() internal view returns (uint256 sum) {
        address[] memory r = handler.receivers();
        for (uint256 i = 0; i < r.length; ++i) {
            sum += vault.withdrawable(r[i]);
        }
    }

    function _loan(address b) internal view returns (LoanBook.Loan memory) {
        return ILoanBookViews(address(vault)).loanOf(b);
    }

    // ------------------------------------------------------------------ money invariants

    /// I-15 Conservation: the vault holds exactly its cash, the refused payouts waiting for
    ///      `withdraw`, and money forced into it; never less. Absorbed token fees come off
    ///      `totalAssets`, so they are inside "cash" already.
    function invariant_I15_conservationExact() public view {
        uint256 owed = vault.totalAssets() - vault.loansOutstanding() + _sumWithdrawable();
        assertEq(_vaultBalance(), owed + handler.donated(), "I-15 balance != books");
    }

    /// I-16 Loans out equal the sum of open principal and never exceed total assets.
    function invariant_I16_loansMatchAndFitAssets() public view {
        uint256 sum;
        for (uint256 i = 0; i < actors.length; ++i) {
            sum += _loan(actors[i]).principal;
        }
        assertEq(vault.loansOutstanding(), sum, "I-16 loansOutstanding");
        assertLe(vault.loansOutstanding(), vault.totalAssets(), "I-16 loans > assets");
    }

    /// I-17 Shares and NAV: member shares sum to total shares; what every member could take
    ///      at NAV never exceeds total assets, and what nobody can take is only the rounding
    ///      dust of the virtual offset (at most TA x 1e6 / TS + one unit per member). No
    ///      assets without shares (nobody would own them).
    function invariant_I17_sharesStakesAndDust() public view {
        uint256 shares;
        uint256 stakes;
        uint256 n;
        for (uint256 i = 0; i < actors.length; ++i) {
            Membership.Member memory m = vault.memberOf(actors[i]);
            if (!m.active) {
                assertEq(m.shares, 0, "I-17 leaver holds shares");
                continue;
            }
            ++n;
            shares += m.shares;
            stakes += vault.stakeOf(actors[i]);
        }
        uint256 ta = vault.totalAssets();
        uint256 ts = vault.totalShares();
        assertEq(shares, ts, "I-17 shares sum");
        assertLe(stakes, ta, "I-17 stakes exceed assets");
        assertLe(ta - stakes, ta * 1e6 / (ts + 1e6) + n + 1, "I-17 unclaimable beyond dust");
        if (ts == 0) assertEq(ta, 0, "I-17 assets nobody owns");
    }

    /// I-18 No payout (exit, batch, upkeep, dissolution claim) lowers the stake of a member
    ///      who stays: nobody takes more than their share.
    function invariant_I18_payoutsNeverDiluteStayers() public view {
        assertFalse(handler.navDropped(), handler.navDroppedWhy());
    }

    /// I-19 The guardian pause always ends: at most 14 days from its start, and never once the
    ///      guardian role is off.
    function invariant_I19_pauseAlwaysEnds() public view {
        uint64 until = vault.pausedUntil();
        assertLe(until, block.timestamp + 14 days, "I-19 pause longer than 14 days");
        uint64 last = vault.lastPauseAt();
        if (last == 0) assertEq(until, 0, "I-19 pause without a start");
        else assertLe(until, last + 14 days, "I-19 pause outlives its window");
        if (vault.guardianDisabled()) assertLe(until, block.timestamp, "I-19 pause after off");
    }

    /// I-20 Loan ties and freezes are exact: ties = own open request + own loan + guarantees
    ///      (accepted requests and live loans); frozen exactly while the member's own loan or
    ///      the loan they guarantee is in default. A tie is what blocks an exit, so a stale tie
    ///      would lock a member in.
    function invariant_I20_tiesAndFreezesExact() public view {
        for (uint256 i = 0; i < actors.length; ++i) {
            address a = actors[i];
            Membership.Member memory m = vault.memberOf(a);
            if (!m.active) continue;
            uint256 ties;
            bool frozen;
            uint256 pend = vault.pendingLoanOf(a);
            if (pend != 0) ++ties;
            LoanBook.Loan memory own = _loan(a);
            if (own.principal != 0) {
                ++ties;
                if (own.defaulted) frozen = true;
            }
            for (uint256 j = 0; j < actors.length; ++j) {
                address b = actors[j];
                LoanBook.Loan memory ln = _loan(b);
                if (ln.principal != 0 && ln.guarantor == a) {
                    ++ties;
                    if (ln.defaulted) frozen = true;
                }
                uint256 id = vault.pendingLoanOf(b);
                if (id != 0) {
                    LoanBook.Request memory q = ILoanBookViews(address(vault)).loanRequest(id);
                    if (q.guarantor == a && q.guarantorAccepted) ++ties;
                }
            }
            assertEq(m.loanTies, ties, "I-20 loanTies");
            assertEq(m.frozen, frozen, "I-20 frozen");
        }
    }

    /// I-21 Counts, the exit queue and `exitsWaiting` are exact (they gate quorums and loans).
    function invariant_I21_countsAndQueueExact() public view {
        uint256 members_;
        uint256 voters;
        uint256 dormant;
        uint256 waiting;
        uint256 flagged;
        for (uint256 i = 0; i < actors.length; ++i) {
            Membership.Member memory m = vault.memberOf(actors[i]);
            Exits.Entry memory e = vault.exitOf(actors[i]);
            if (e.waiting) ++waiting;
            if (e.requestedAt != 0) assertTrue(m.active, "I-21 leaver in queue");
            if (!m.active) continue;
            ++members_;
            if (m.dormant) ++dormant;
            if (m.voter && !m.dormant && !m.exiting && !m.frozen) ++voters;
            if (m.exiting) ++flagged;
        }
        assertEq(vault.memberCount(), members_, "I-21 memberCount");
        assertEq(vault.voterCount(), voters, "I-21 voterCount");
        assertEq(vault.dormantCount(), dormant, "I-21 dormantCount");
        assertEq(vault.exitsWaiting(), waiting, "I-21 exitsWaiting");
        assertEq(vault.exitQueueLength(), flagged, "I-21 queue length");
    }

    /// I-22 Liveness from every state (in a snapshot): a batch with a full block's gas never
    ///      reverts; refused payouts can be pulled; a member with no loan ties who asks to exit
    ///      is paid when the notice ends, or waits only because money is lent out.
    function invariant_I22_exitAndWithdrawProbe() public {
        uint256 t0 = block.timestamp;
        uint256 snap = vm.snapshotState();
        string memory why = handler.probe(t0 + vault.totalAssets());
        vm.revertToState(snap);
        vm.warp(t0);
        assertEq(bytes(why).length, 0, why);
    }

    /// I-24 No quorum gridlock (RT-FS-02, ADR 0064), in a snapshot: once the members who
    ///      stopped paying are voted dormant (each such vote passes when everyone who can vote
    ///      says yes), a fresh proposal's base is exactly the members who can vote, and it passes
    ///      when they all say yes. Frozen members are never in a base.
    function invariant_I24_noQuorumGridlock() public {
        uint256 t0 = block.timestamp;
        uint256 snap = vm.snapshotState();
        string memory why = handler.quorumProbe();
        vm.revertToState(snap);
        vm.warp(t0);
        assertEq(bytes(why).length, 0, why);
    }

    /// I-15..I-22 and I-24 together in one campaign: forge runs each `invariant_*` as its own campaign,
    ///      so the nightly deep profile runs only this one (`--match-test invariant_all`) to
    ///      get 1000 runs x depth 200 with every check after every call.
    function invariant_all() public {
        _checkAll();
    }

    /// S-FS-01 The handler is not shallow: a fixed pseudo-random walk of 2,500 calls reaches
    ///      votes, loans and paid exits (and in most walks interest, repayments, defaults, rule
    ///      changes and dissolution), with every invariant checked as it goes and the wind-down
    ///      at the end. The deep campaign's call metrics show the rest.
    function test_S_FS_01_handlerReachesEveryStage() public {
        bytes4[] memory sel = targetSelectors()[0].selectors;
        uint256 seed = uint256(keccak256(abi.encode(_token(), _adversarial())));
        for (uint256 i = 0; i < 2500; ++i) {
            seed = uint256(keccak256(abi.encode(seed, i)));
            bytes4 s = sel[seed % sel.length];
            bytes memory args = abi.encode(seed >> 16, seed >> 48, seed >> 80, seed >> 96);
            (bool ok,) = address(handler).call(bytes.concat(s, args));
            ok;
            if (i % 100 == 0) _checkAll();
        }
        _checkAll();
        emit log_named_uint("installments paid", handler.nPaid());
        emit log_named_uint("join requests", handler.nJoinReqs());
        emit log_named_uint("member votes", handler.nVotes());
        emit log_named_uint("dormant requests", handler.nDormantReqs());
        emit log_named_uint("wakes", handler.nWakes());
        emit log_named_uint("loan requests", handler.nLoanReqs());
        emit log_named_uint("interest payments", handler.nInterest());
        emit log_named_uint("repayments", handler.nRepays());
        emit log_named_uint("defaults marked", handler.nDefaults());
        emit log_named_uint("settles proposed", handler.nSettles());
        emit log_named_uint("rule changes proposed", handler.nRuleProps());
        emit log_named_uint("fee waivers", handler.nWaivers());
        emit log_named_uint("dissolve proposals", handler.nDissolveProps());
        emit log_named_uint("pauses", handler.nPauses());
        emit log_named_uint("nominee claims", handler.nClaims());
        emit log_named_uint("exit requests", handler.nExitReqs());
        emit log_named_uint("exits paid", handler.nExitsPaid());
        emit log_named_uint("dissolution claims", handler.nDissolutionClaims());
        emit log_named_uint("withdrawals", handler.nWithdraws());
        // A 3-founder circle often loses a member to an early exit, and loans need 3 members;
        // its fuzz campaign reaches loans and defaults, the fixed walk may not.
        if (_founders() >= 4) assertGt(handler.nLoanReqs(), 0, "no loans");
        assertGt(handler.nExitsPaid(), 0, "no exits paid");
        assertGt(handler.nVotes(), 0, "no member votes");
        afterInvariant();
    }

    function _checkAll() internal {
        invariant_I15_conservationExact();
        invariant_I16_loansMatchAndFitAssets();
        invariant_I17_sharesStakesAndDust();
        invariant_I18_payoutsNeverDiluteStayers();
        invariant_I19_pauseAlwaysEnds();
        invariant_I20_tiesAndFreezesExact();
        invariant_I21_countsAndQueueExact();
        invariant_I22_exitAndWithdrawProbe();
        invariant_I24_noQuorumGridlock();
    }

    /// I-23 After any sequence, the circle can wind down: every member gets their money out
    ///      (exits or dissolution claims), refused payouts are pulled once the wallet accepts,
    ///      and the vault ends holding only money forced into it.
    function afterInvariant() public {
        handler.windDown(_adversarial());
        assertTrue(handler.windOk(), handler.windWhy());
    }
}

contract FundSafetyAvaxInvariantTest is FundSafetyInvariantBase {
    function _token() internal pure override returns (bool) {
        return false;
    }
}

contract FundSafetyUsdtInvariantTest is FundSafetyInvariantBase {
    function _token() internal pure override returns (bool) {
        return true;
    }
}

/// @dev Borrowers walk away in the wind-down: the circle must settle every default by vote (or
///      at once after a dissolve) and still pay everyone out.
contract FundSafetyAvaxAdversarialInvariantTest is FundSafetyInvariantBase {
    function _token() internal pure override returns (bool) {
        return false;
    }

    function _adversarial() internal pure override returns (bool) {
        return true;
    }
}

contract FundSafetyUsdtAdversarialInvariantTest is FundSafetyInvariantBase {
    function _token() internal pure override returns (bool) {
        return true;
    }

    function _adversarial() internal pure override returns (bool) {
        return true;
    }
}

/// @dev RT-FS-02 shape: 3 founders (one wallet, two contract wallets), room for one more,
///      quorum 67%. One frozen or lapsed member is a third of every base; borrowers walk away.
contract FundSafetyGridlockSmallInvariantTest is FundSafetyInvariantBase {
    function _token() internal pure override returns (bool) {
        return false;
    }

    function _adversarial() internal pure override returns (bool) {
        return true;
    }

    function _founders() internal pure override returns (uint256) {
        return 3;
    }

    function _maxMembers() internal pure override returns (uint16) {
        return 4;
    }

    function _quorumPct() internal pure override returns (uint8) {
        return 67;
    }
}

/// @dev RT-FS-02 shape: 4 founders, room for 8 more, quorum 75%, dormant only after 3 missed
///      months, so members stay behind (in the base, unable to vote) for a while first.
contract FundSafetyGridlockQuorumInvariantTest is FundSafetyInvariantBase {
    function _token() internal pure override returns (bool) {
        return true;
    }

    function _founders() internal pure override returns (uint256) {
        return 4;
    }

    function _quorumPct() internal pure override returns (uint8) {
        return 75;
    }

    function _dormantAfter() internal pure override returns (uint8) {
        return 3;
    }
}
