// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {CircleVault} from "../../src/CircleVault.sol";
import {Membership} from "../../src/modules/Membership.sol";
import {LoanBook} from "../../src/modules/LoanBook.sol";
import {Governance} from "../../src/modules/Governance.sol";
import {Rules} from "../../src/modules/Rules.sol";
import {ILoanBookViews} from "../../src/interfaces/ILoanBookViews.sol";
import {TestUSDT} from "./MockUSDT.sol";
import {HostileWallet} from "./HostileWallet.sol";

/// @notice Fund-safety campaign handler (ADR 0062): every member action across a circle's whole
///         life, in random order, for an AVAX or a USDT circle. Joins and votes, installments
///         (on time, late, holidays), dormant votes and wake, loans (request, guarantee, vote,
///         interest, repay, default, settle), rule changes with delay and rage-quit, fee waivers,
///         guardian pause, nominee set/claim/cancel, exits (notice, claim, batches, upkeep),
///         dissolution, withdrawals, time warps of hours to a year, plus hostile conditions:
///         wallets that refuse AVAX, burn gas or return-bomb, Tether-style freezes, a transfer
///         fee up to 1%, and money forced into the vault.
/// @dev Every action is a real call from a real member; failures are expected and swallowed
///      (`fail_on_revert = false`). `windDown` is the liveness check run after each sequence:
///      from whatever state the run reached, every member must be able to get their money out.
contract FundSafetyHandler is Test {
    CircleVault public immutable vault;
    /// @dev address(0) for an AVAX circle.
    TestUSDT public immutable usdt;
    bool public immutable token;
    address public immutable creator;
    address public constant HEIR = address(0xBEEF);
    /// @dev A member's transaction gets at most a block's worth of gas (C-Chain: 15M).
    uint256 internal constant TX_GAS = 15_000_000;

    address[] public actors;
    mapping(address account => bool) public hostile;
    HostileWallet[] internal wallets;

    /// @dev Money pushed into the vault outside its books (forced AVAX, direct token transfers).
    uint256 public donated;
    /// @dev Set if a payout lowered the stake of a member who stayed (I-18).
    bool public navDropped;
    string public navDroppedWhy;

    // ---- coverage counters (successful calls), printed by the suite
    uint256 public nPaid;
    uint256 public nHolidays;
    uint256 public nJoinReqs;
    uint256 public nVotes;
    uint256 public nDormantReqs;
    uint256 public nWakes;
    uint256 public nLoanReqs;
    uint256 public nLoanVotes;
    uint256 public nInterest;
    uint256 public nRepays;
    uint256 public nDefaults;
    uint256 public nSettles;
    uint256 public nRuleProps;
    uint256 public nRuleApplied;
    uint256 public nWaivers;
    uint256 public nDissolveProps;
    uint256 public nPauses;
    uint256 public nNominees;
    uint256 public nClaims;
    uint256 public nExitReqs;
    uint256 public nExitsPaid;
    uint256 public nDissolutionClaims;
    uint256 public nWithdraws;
    uint256 public nWarps;

    constructor(CircleVault v, TestUSDT t, address[] memory a, HostileWallet[] memory w) {
        vault = v;
        usdt = t;
        token = address(t) != address(0);
        creator = v.creator();
        actors = a;
        for (uint256 i = 0; i < w.length; ++i) {
            wallets.push(w[i]);
            hostile[address(w[i])] = true;
        }
    }

    // ================================================================ plumbing

    /// @dev Called once by the suite after the wallets are handed over: token allowances.
    function approveAll() external {
        if (!token) return;
        for (uint256 i = 0; i < actors.length; ++i) {
            address a = actors[i];
            usdt.mint(a, 1e15);
            if (hostile[a]) {
                HostileWallet(payable(a))
                    .exec(
                        address(usdt),
                        0,
                        abi.encodeCall(usdt.approve, (address(vault), type(uint256).max))
                    );
            } else {
                vm.prank(a);
                usdt.approve(address(vault), type(uint256).max);
            }
        }
    }

    function actorCount() external view returns (uint256) {
        return actors.length;
    }

    function actorAt(uint256 i) external view returns (address) {
        return actors[i];
    }

    /// @dev Everyone who can ever hold a `withdrawable` balance: actors and the outside nominee.
    function receivers() public view returns (address[] memory r) {
        r = new address[](actors.length + 1);
        for (uint256 i = 0; i < actors.length; ++i) {
            r[i] = actors[i];
        }
        r[actors.length] = HEIR;
    }

    function _a(uint256 seed) internal view returns (address) {
        return actors[seed % actors.length];
    }

    function _call(address who, uint256 value, bytes memory data) internal returns (bool ok) {
        if (hostile[who]) {
            vm.deal(address(this), address(this).balance + value);
            try HostileWallet(payable(who)).exec{value: value, gas: TX_GAS}(
                address(vault), value, data
            ) {
                return true;
            } catch {
                return false;
            }
        }
        vm.deal(who, who.balance + value);
        vm.prank(who);
        (ok,) = address(vault).call{value: value, gas: TX_GAS}(data);
    }

    function _balanceOf(address who) internal view returns (uint256) {
        return token ? usdt.balanceOf(who) : who.balance;
    }

    function _stakes() internal view returns (uint256[] memory s) {
        s = new uint256[](actors.length);
        for (uint256 i = 0; i < actors.length; ++i) {
            if (vault.isMember(actors[i])) s[i] = vault.stakeOf(actors[i]);
        }
    }

    /// @dev I-18: a payout never lowers the stake of a member who stays (rounding favours the
    ///      vault; at most a few wei move when a dissolution claim shares out the virtual offset).
    function _checkStakes(uint256[] memory before, address skip, string memory what) internal {
        for (uint256 i = 0; i < actors.length; ++i) {
            address a = actors[i];
            if (a == skip || !vault.isMember(a)) continue;
            uint256 nowStake = vault.stakeOf(a);
            if (nowStake + 10 < before[i]) {
                navDropped = true;
                navDroppedWhy = what;
            }
        }
    }

    // ================================================================ installments

    function contribute(uint256 who) public {
        address a = _a(who);
        if (!vault.isMember(a)) return;
        (, uint256 amount,, bool due) = vault.amountDue(a);
        if (!due) return;
        if (_call(a, token ? 0 : amount, abi.encodeCall(CircleVault.contribute, ()))) ++nPaid;
    }

    /// @dev Everyone pays what is due (keeps the circle's voters current, so votes can pass).
    function payAll() public {
        for (uint256 i = 0; i < actors.length; ++i) {
            for (uint256 k = 0; k < 3; ++k) {
                if (!vault.isMember(actors[i])) break;
                (,,, bool due) = vault.amountDue(actors[i]);
                if (!due) break;
                contribute(i);
            }
        }
    }

    function declareHoliday(uint256 who) external {
        if (_call(_a(who), 0, abi.encodeCall(CircleVault.declareHoliday, ()))) ++nHolidays;
    }

    // ================================================================ membership

    uint256 internal nameNonce;

    function requestToJoin(uint256 who, uint256 inviter) external {
        address a = _a(who);
        if (vault.isMember(a)) return;
        address by = inviter % 3 == 0 ? address(0) : _a(inviter);
        string memory n = string.concat(
            "joiner_", vm.toString(who % actors.length), "_", vm.toString(++nameNonce)
        );
        if (_call(a, 0, abi.encodeCall(CircleVault.requestToJoin, (n, by)))) ++nJoinReqs;
    }

    function cancelJoinRequest(uint256 who) external {
        _call(_a(who), 0, abi.encodeCall(CircleVault.cancelJoinRequest, ()));
    }

    function _openMemberRequest(uint256 pick) internal view returns (uint256) {
        uint256 n = vault.openRequestCount();
        if (n == 0) return 0;
        (uint256[] memory ids,) = vault.openRequestsPage(0, n);
        return ids[pick % ids.length];
    }

    function vote(uint256 who, uint256 pick, uint256 yes) public {
        bool support = yes % 2 == 0;
        uint256 id = _openMemberRequest(pick);
        if (id == 0) return;
        if (_call(_a(who), 0, abi.encodeCall(CircleVault.vote, (id, support)))) ++nVotes;
    }

    /// @dev Every member who can votes `support` (a request the circle wants, or not).
    function voteAll(uint256 pick, uint256 yes) external {
        bool support = yes % 2 == 0;
        uint256 id = _openMemberRequest(pick);
        if (id == 0) return;
        for (uint256 i = 0; i < actors.length; ++i) {
            if (vault.getRequest(id).status != Membership.Status.Open) break;
            if (!vault.canVote(id, actors[i])) continue;
            if (_call(actors[i], 0, abi.encodeCall(CircleVault.vote, (id, support)))) ++nVotes;
        }
    }

    function finalize(uint256 pick) external {
        uint256 id = _openMemberRequest(pick);
        if (id == 0) return;
        vault.finalize(id);
    }

    function proposeDormant(uint256 who, uint256 target) external {
        if (_call(_a(who), 0, abi.encodeCall(CircleVault.proposeDormant, (_a(target))))) {
            ++nDormantReqs;
        }
    }

    function wake(uint256 who) external {
        if (_call(_a(who), 0, abi.encodeCall(CircleVault.wake, ()))) ++nWakes;
    }

    function setDisplayName(uint256 who) external {
        string memory n =
            string.concat("name_", vm.toString(who % actors.length), "_", vm.toString(++nameNonce));
        _call(_a(who), 0, abi.encodeCall(CircleVault.setDisplayName, (n)));
    }

    // ================================================================ nominee

    function setNominee(uint256 who, uint256 nom) external {
        address n = nom % 3 == 0 ? HEIR : (nom % 7 == 1 ? address(0) : _a(nom));
        if (_call(_a(who), 0, abi.encodeCall(CircleVault.setNominee, (n)))) ++nNominees;
    }

    function requestNomineeClaim(uint256 target) external {
        address m = _a(target);
        address n = vault.nomineeOf(m);
        if (n == address(0)) return;
        bool ok;
        if (n == HEIR) {
            vm.prank(HEIR);
            (ok,) = address(vault).call(abi.encodeCall(CircleVault.requestNomineeClaim, (m)));
        } else {
            ok = _call(n, 0, abi.encodeCall(CircleVault.requestNomineeClaim, (m)));
        }
        if (ok) ++nClaims;
    }

    function cancelNomineeClaim(uint256 who) external {
        _call(_a(who), 0, abi.encodeCall(CircleVault.cancelNomineeClaim, ()));
    }

    // ================================================================ loans

    function requestLoan(uint256 who, uint256 amount, uint256 med, uint256 g) external {
        bool medical = med % 4 == 0;
        uint256 lendable = vault.lendableCash();
        if (lendable == 0) return;
        address guarantor = g % 2 == 0 ? address(0) : _a(g);
        // Mostly inside the k x stake cap, sometimes anything up to all lendable cash.
        uint256 cap = lendable;
        if (amount % 8 != 0) {
            uint256 stake = vault.stakeOf(_a(who));
            if (guarantor != address(0)) stake += vault.stakeOf(guarantor);
            uint256 k = stake * vault.rules().kMultiplier;
            if (k < cap) cap = k;
            if (cap == 0) return;
        }
        amount = _bound(amount >> 3, 1, cap);
        bool ok = _call(
            _a(who), 0, abi.encodeCall(CircleVault.requestLoan, (amount, medical, guarantor))
        );
        if (!ok) return;
        ++nLoanReqs;
        // Half the time the guarantor accepts and the circle votes at once (yes or no).
        if ((g >> 8) % 2 == 0) return;
        if (guarantor != address(0)) {
            _call(guarantor, 0, abi.encodeCall(CircleVault.acceptGuarantee, (_a(who))));
        }
        uint256 id = vault.pendingLoanOf(_a(who));
        for (uint256 i = 0; i < actors.length && id != 0; ++i) {
            if (!vault.canVoteLoan(id, actors[i])) continue;
            bool yes = (g >> (16 + i)) % 4 != 0;
            if (_call(actors[i], 0, abi.encodeCall(CircleVault.voteLoan, (id, yes)))) ++nLoanVotes;
        }
    }

    function acceptGuarantee(uint256 borrowerSeed) external {
        address b = _a(borrowerSeed);
        uint256 id = vault.pendingLoanOf(b);
        if (id == 0) return;
        LoanBook.Request memory q = ILoanBookViews(address(vault)).loanRequest(id);
        if (q.guarantor == address(0)) return;
        _call(q.guarantor, 0, abi.encodeCall(CircleVault.acceptGuarantee, (b)));
    }

    function _openLoanRequest(uint256 pick) internal view returns (uint256) {
        (uint256[] memory ids,) = ILoanBookViews(address(vault)).openLoanRequestsPage(0, 100);
        if (ids.length == 0) return 0;
        return ids[pick % ids.length];
    }

    function voteLoan(uint256 who, uint256 pick, uint256 yes) external {
        bool support = yes % 2 == 0;
        uint256 id = _openLoanRequest(pick);
        if (id == 0) return;
        if (_call(_a(who), 0, abi.encodeCall(CircleVault.voteLoan, (id, support)))) ++nLoanVotes;
    }

    /// @dev Every member who can votes `support` on one open loan or settle request.
    function voteLoanAll(uint256 pick, uint256 yes) public {
        bool support = yes % 2 == 0;
        uint256 id = _openLoanRequest(pick);
        if (id == 0) return;
        for (uint256 i = 0; i < actors.length; ++i) {
            if (!vault.canVoteLoan(id, actors[i])) continue;
            if (_call(actors[i], 0, abi.encodeCall(CircleVault.voteLoan, (id, support)))) {
                ++nLoanVotes;
            }
        }
    }

    function finalizeLoan(uint256 pick) external {
        uint256 id = _openLoanRequest(pick);
        if (id == 0) return;
        try vault.finalizeLoan(id) {} catch {}
    }

    function cancelLoanRequest(uint256 who) external {
        _call(_a(who), 0, abi.encodeCall(CircleVault.cancelLoanRequest, ()));
    }

    function payInterest(uint256 who) public returns (bool ok) {
        address b = _a(who);
        (uint256 interest, uint256 fees,) = vault.interestDue(b);
        if (interest + fees == 0) return false;
        ok = _call(b, token ? 0 : interest + fees, abi.encodeCall(CircleVault.payInterest, ()));
        if (ok) ++nInterest;
    }

    function repay(uint256 who, uint256 amount, uint256 mode) external {
        _repay(who, amount, mode % 2 == 0);
    }

    function _repay(uint256 who, uint256 amount, bool full) internal returns (bool ok) {
        address b = _a(who);
        LoanBook.Loan memory ln = ILoanBookViews(address(vault)).loanOf(b);
        if (ln.principal == 0) return false;
        if (full) {
            payInterest(who);
            amount = vault.payoffDue(b);
        } else {
            if (ln.principal < 2) return false;
            amount = _bound(amount, 1, ln.principal - 1);
        }
        ok = _call(b, token ? 0 : amount, abi.encodeWithSignature("repay(uint256)", amount));
        if (ok) ++nRepays;
    }

    function markDefault(uint256 target) external {
        if (_call(_a(target), 0, abi.encodeCall(CircleVault.markDefault, (_a(target))))) {
            ++nDefaults;
        }
    }

    function proposeSettle(uint256 who, uint256 target) external {
        if (_call(_a(who), 0, abi.encodeCall(CircleVault.proposeSettle, (_a(target))))) {
            ++nSettles;
        }
    }

    // ================================================================ governance

    function _rules(uint256 seed) internal view returns (Rules.Params memory r) {
        r = vault.rules();
        uint256 v = seed >> 8;
        uint256 f = seed % 9;
        if (f == 0) {
            r.exitNoticeDays = uint16(v % 91);
        } else if (f == 1) {
            r.exitFeeBps = uint16(v % 1001);
        } else if (f == 2) {
            r.reserveBps = uint16(v % 8001);
        } else if (f == 3) {
            r.interestBps = uint16(v % 501);
            if (r.tenor2Bps < r.interestBps) r.tenor2Bps = r.interestBps;
            if (r.tenor3Bps < r.tenor2Bps) r.tenor3Bps = r.tenor2Bps;
        } else if (f == 4) {
            r.tenorMonths = uint8(1 + v % 24);
        } else if (f == 5) {
            r.maxLoanBps = uint16(100 + v % 9901);
        } else if (f == 6) {
            r.kMultiplier = uint8(1 + v % 10);
        } else if (f == 7) {
            r.defaultAfter = uint8(1 + v % 6);
        } else {
            r.guarantorRequired = !r.guarantorRequired;
        }
    }

    function proposeRuleChange(uint256 who, uint256 seed) external {
        Rules.Params memory r = _rules(seed);
        if (_call(_a(who), 0, abi.encodeCall(CircleVault.proposeRuleChange, (r)))) ++nRuleProps;
    }

    function proposeFeeWaiver(uint256 who, uint256 target, uint256 reason) external {
        address m = _a(target);
        if (!vault.isMember(m)) return;
        uint256 period = vault.memberOf(m).nextPeriod;
        bool ok = _call(
            _a(who),
            0,
            abi.encodeCall(CircleVault.proposeFeeWaiver, (m, period, Governance.Reason(reason % 4)))
        );
        if (ok) ++nWaivers;
    }

    function proposeDissolve(uint256 who) external {
        if ((who >> 128) % 4 != 0) return;
        if (_call(_a(who), 0, abi.encodeCall(CircleVault.proposeDissolve, ()))) ++nDissolveProps;
    }

    function proposeGuardianOff(uint256 who) external {
        _call(_a(who), 0, abi.encodeCall(CircleVault.proposeGuardianOff, ()));
    }

    function _openProposal(uint256 pick) internal view returns (uint256) {
        (uint256[] memory ids,) = vault.openProposalsPage(0, 20);
        if (ids.length == 0) return 0;
        return ids[pick % ids.length];
    }

    function voteProposal(uint256 who, uint256 pick, uint256 yes) external {
        bool support = yes % 2 == 0;
        uint256 id = _openProposal(pick);
        if (id == 0) return;
        _call(_a(who), 0, abi.encodeCall(CircleVault.voteProposal, (id, support)));
    }

    /// @dev Every member who can votes `support` on one open proposal.
    function voteProposalAll(uint256 pick, uint256 yes) public {
        bool support = yes % 2 == 0;
        uint256 id = _openProposal(pick);
        if (id == 0) return;
        // Dissolving ends the circle, so members back it less often.
        if (vault.proposal(id).kind == Governance.Kind.Dissolve && support) support = yes % 8 == 0;
        for (uint256 i = 0; i < actors.length; ++i) {
            if (vault.proposal(id).status != Governance.Status.Open) break;
            if (!vault.canVoteProposal(id, actors[i])) continue;
            _call(actors[i], 0, abi.encodeCall(CircleVault.voteProposal, (id, support)));
        }
    }

    function finalizeProposal(uint256 pick) external {
        uint256 id = _openProposal(pick);
        if (id == 0) return;
        try vault.finalizeProposal(id) {} catch {}
    }

    function cancelProposal(uint256 pick) external {
        uint256 id = _openProposal(pick);
        if (id == 0) return;
        _call(vault.proposal(id).proposer, 0, abi.encodeCall(CircleVault.cancelProposal, (id)));
    }

    function applyRuleChange() external {
        try vault.applyRuleChange() {
            ++nRuleApplied;
        } catch {}
    }

    function pause() external {
        if (_call(creator, 0, abi.encodeCall(CircleVault.pause, ()))) ++nPauses;
    }

    function unpause(uint256 who) external {
        _call(who % 2 == 0 ? creator : _a(who), 0, abi.encodeCall(CircleVault.unpause, ()));
    }

    // ================================================================ exits and payouts

    /// @dev Leaving is final, so only one call in four goes ahead: circles live longer and
    ///      reach deeper states before members drain out.
    function requestExit(uint256 who) external {
        if ((who >> 128) % 4 != 0) return;
        if (_call(_a(who), 0, abi.encodeCall(CircleVault.requestExit, ()))) ++nExitReqs;
    }

    function cancelExit(uint256 who) external {
        _call(_a(who), 0, abi.encodeCall(CircleVault.cancelExit, ()));
    }

    function claimExit(uint256 who) external {
        uint256[] memory before = _stakes();
        uint256 len = vault.exitQueueLength();
        _call(_a(who), 0, abi.encodeCall(CircleVault.claimExit, ()));
        nExitsPaid += len - vault.exitQueueLength();
        _checkStakes(before, address(0), "claimExit");
    }

    function processExits(uint256 n) external {
        uint256[] memory before = _stakes();
        try vault.processExits(_bound(n, 0, 60)) returns (uint256 paid) {
            nExitsPaid += paid;
        } catch {}
        _checkStakes(before, address(0), "processExits");
    }

    function performUpkeep() external {
        uint256[] memory before = _stakes();
        (bool needed,) = vault.checkUpkeep("");
        if (needed) {
            try vault.performUpkeep("") {} catch {}
        }
        _checkStakes(before, address(0), "performUpkeep");
    }

    function claimDissolution(uint256 who) public {
        address a = _a(who);
        uint256[] memory before = _stakes();
        if (_call(a, 0, abi.encodeCall(CircleVault.claimDissolution, ()))) ++nDissolutionClaims;
        _checkStakes(before, a, "claimDissolution");
    }

    function withdraw(uint256 who) external {
        uint256 i = who % (actors.length + 1);
        address a = i == actors.length ? HEIR : actors[i];
        if (vault.withdrawable(a) == 0) return;
        bool ok;
        if (a == HEIR) {
            vm.prank(HEIR);
            (ok,) = address(vault).call(abi.encodeCall(CircleVault.withdraw, ()));
        } else {
            ok = _call(a, 0, abi.encodeCall(CircleVault.withdraw, ()));
        }
        if (ok) ++nWithdraws;
    }

    // ================================================================ hostile world

    function setWalletMode(uint256 i, uint256 mode) external {
        if (wallets.length == 0) return;
        wallets[i % wallets.length].setMode(HostileWallet.Mode(mode % 4));
    }

    function freeze(uint256 who, uint256 onOff) external {
        bool on = onOff % 2 == 0;
        if (!token) return;
        usdt.setBlacklisted(_a(who), on);
    }

    function setTokenFee(uint256 bps) external {
        if (!token) return;
        usdt.setFeeBps(_bound(bps, 0, 100));
    }

    function donate(uint256 amount) external {
        if (token) {
            amount = _bound(amount, 1, 1000e6);
            usdt.mint(address(vault), amount);
        } else {
            amount = _bound(amount, 1, 10 ether);
            vm.deal(address(vault), address(vault).balance + amount);
        }
        donated += amount;
    }

    // ================================================================ time

    /// @dev Time passes; most members pay what falls due (each skips with 1-in-4 odds, so some
    ///      fall behind, pay late or go dormant).
    function warp(uint256 secondsAhead) external {
        vm.warp(block.timestamp + _bound(secondsAhead, 1 hours, 12 days));
        ++nWarps;
        for (uint256 i = 0; i < actors.length; ++i) {
            if ((secondsAhead >> (2 * i)) & 3 == 0) continue;
            contribute(i);
        }
    }

    /// @dev One to thirteen months pass, a month at a time; each month most members pay (a
    ///      member skips a month with 1-in-4 odds), so the circle ages with late payers, missed
    ///      months and interest building up on loans nobody services.
    function warpLong(uint256 seed) external {
        uint256 months = 1 + seed % 13;
        for (uint256 k = 0; k < months; ++k) {
            vm.warp(block.timestamp + 30 days);
            seed = uint256(keccak256(abi.encode(seed, k)));
            for (uint256 i = 0; i < actors.length; ++i) {
                if ((seed >> (2 * i)) & 3 == 0) continue;
                contribute(i);
            }
        }
        ++nWarps;
    }

    // ================================================================ liveness: probes

    /// @notice Liveness probe from the current state (I-22, run inside a state snapshot by the
    ///         suite, never by the fuzzer): a batch with a full block's gas never reverts; a
    ///         member with no loan ties who asks to exit gets paid at the end of the notice, or
    ///         waits only because money is lent out; any refused payout can be pulled by a wallet
    ///         that accepts.
    /// @return why Empty if every check held.
    function probe(uint256 seed) external returns (string memory why) {
        (bool ok,) =
            address(vault).call{gas: 15_000_000}(abi.encodeCall(CircleVault.processExits, (60)));
        if (!ok) return "processExits(60) reverted with 15M gas";

        address[] memory r = receivers();
        for (uint256 i = 0; i < r.length; ++i) {
            address a = r[i];
            if (vault.withdrawable(a) == 0 || hostile[a]) continue;
            if (token && usdt.blacklisted(a)) continue;
            vm.prank(a);
            (ok,) = address(vault).call(abi.encodeCall(CircleVault.withdraw, ()));
            if (!ok) return "withdraw failed for an accepting wallet";
        }

        address m = _a(seed);
        if (vault.dissolved() || !vault.isMember(m)) return "";
        Membership.Member memory mm = vault.memberOf(m);
        if (mm.frozen || mm.loanTies != 0) return "";
        (, address payTo) = vault.nomineeClaimOf(m);
        if (payTo != address(0)) return "";
        if (vault.exitOf(m).requestedAt == 0) {
            if (!_call(m, 0, abi.encodeCall(CircleVault.requestExit, ()))) {
                return "an untied member could not ask to exit";
            }
        }
        uint64 at = vault.exitOf(m).maturesAt;
        if (block.timestamp < at) vm.warp(at);
        if (!_call(m, 0, abi.encodeCall(CircleVault.claimExit, ()))) {
            return "claimExit reverted after the notice";
        }
        if (vault.isMember(m) && vault.loansOutstanding() == 0) {
            return "an exit waits although no money is lent out";
        }
        if (vault.isMember(m) && vault.exitsWaiting() == 0) {
            return "an unpaid matured exit is not marked waiting";
        }
        return "";
    }

    // ================================================================ liveness: no quorum gridlock

    /// @dev Counted in the quorum base (`voterCount`, ADR 0064).
    function _counted(address a) internal view returns (bool) {
        Membership.Member memory m = vault.memberOf(a);
        return m.active && m.voter && !m.dormant && !m.exiting && !m.frozen;
    }

    /// @dev Counted and at most one period behind: can vote on anything opened now.
    function _currentVoter(address a) internal view returns (bool) {
        return _counted(a) && uint256(vault.memberOf(a).nextPeriod) + 1 >= vault.currentPeriod();
    }

    /// @dev Members who can vote now pay what is due, so the probe's own warps don't put them
    ///      behind.
    function _currentPay() internal {
        for (uint256 i = 0; i < actors.length; ++i) {
            if (!_currentVoter(actors[i])) continue;
            for (uint256 k = 0; k < 3; ++k) {
                (,,, bool due) = vault.amountDue(actors[i]);
                if (!due) break;
                contribute(i);
            }
        }
    }

    /// @dev Every member who can vote on member request `id` votes yes; if it is still open
    ///      the window ends and it is finalized.
    function _carryRequest(uint256 id) internal {
        for (uint256 i = 0; i < actors.length; ++i) {
            if (vault.getRequest(id).status != Membership.Status.Open) break;
            if (vault.canVote(id, actors[i])) {
                _call(actors[i], 0, abi.encodeCall(CircleVault.vote, (id, true)));
            }
        }
        if (vault.getRequest(id).status == Membership.Status.Open) {
            vm.warp(uint256(vault.getRequest(id).deadline) + 1);
            try vault.finalize(id) {} catch {}
        }
    }

    /// @dev A member counted in the base who can't vote (behind) and has missed enough months:
    ///      returns them, or address(0). `waiting` is set when one is behind but not yet
    ///      dormant-eligible (a holiday, or `dormantAfter` above 2).
    function _behind() internal view returns (address who, bool waiting) {
        for (uint256 i = 0; i < actors.length; ++i) {
            address a = actors[i];
            if (!_counted(a) || _currentVoter(a)) continue;
            if (vault.periodsOverdue(a) >= vault.dormantAfter()) return (a, waiting);
            waiting = true;
        }
    }

    /// @notice I-24 (RT-FS-02, ADR 0064), run inside a snapshot by the suite: no quorum
    ///         gridlock. From the current state: (1) every open vote closes; (2) every member who
    ///         sits in the base but can't vote is voted dormant by the members who can (each
    ///         such vote, with every eligible yes, must pass); (3) a fresh rule change must then
    ///         have exactly the members who can vote in its base, and pass when they all say yes.
    /// @return why Empty if every check held.
    function quorumProbe() external returns (string memory why) {
        if (vault.dissolved()) return "";
        _closeAllVotes();
        if (vault.dissolved()) return "";
        // A rule change still waiting would block the fresh proposal in (3): apply it first.
        (, uint64 effectiveAt) = vault.pendingRuleChange();
        if (effectiveAt != 0) {
            if (effectiveAt > block.timestamp) vm.warp(effectiveAt);
            try vault.applyRuleChange() {} catch {}
        }
        _currentPay();
        // (2) Clear the members who stopped paying. Each round removes one, or a month passes
        // for one who is behind but not yet dormant-eligible.
        for (uint256 round = 0; round < actors.length + 13; ++round) {
            (address who, bool waiting) = _behind();
            if (who == address(0)) {
                if (!waiting) break;
                vm.warp(block.timestamp + 31 days);
                _currentPay();
                continue;
            }
            // The proposer's yes may already decide it (a base of one, or a clear majority).
            for (uint256 i = 0; i < actors.length; ++i) {
                if (vault.openDormantOf(who) != 0 || vault.memberOf(who).dormant) break;
                if (!_currentVoter(actors[i])) continue;
                _call(actors[i], 0, abi.encodeCall(CircleVault.proposeDormant, (who)));
            }
            if (vault.memberOf(who).dormant) {
                _currentPay();
                continue;
            }
            uint256 id = vault.openDormantOf(who);
            if (id == 0) {
                // Nobody left who can vote: every remaining member is frozen or behind.
                for (uint256 i = 0; i < actors.length; ++i) {
                    if (_currentVoter(actors[i])) return "a dormant vote could not be opened";
                }
                return "";
            }
            _carryRequest(id);
            if (!vault.memberOf(who).dormant) {
                return "a dormant vote with every eligible voter saying yes did not pass";
            }
            _currentPay();
        }
        if (vault.dissolved()) return "";
        // (3) A fresh proposal: the base is exactly who can vote, and all-yes passes.
        vm.warp(block.timestamp + 1 days + 1); // proposal cooldown
        _currentPay();
        // Ran out of rounds, or someone fell behind during the warps (a Tether-frozen member
        // can't pay): not a gridlock claim.
        (address left, bool still) = _behind();
        if (left != address(0) || still) return "";
        address proposer;
        uint256 able;
        for (uint256 i = 0; i < actors.length; ++i) {
            if (!_currentVoter(actors[i])) continue;
            if (proposer == address(0)) proposer = actors[i];
            ++able;
        }
        if (proposer == address(0)) return "";
        if (vault.voterCount() != able) return "the quorum base counts members who can't vote";
        Rules.Params memory r = vault.rules();
        r.tenorMonths = r.tenorMonths % 24 + 1;
        if (!_call(proposer, 0, abi.encodeCall(CircleVault.proposeRuleChange, (r)))) {
            return "a current voter could not propose a rule change";
        }
        uint256 pid = vault.proposalCount();
        if (vault.proposal(pid).eligible != able) return "a new proposal's base != voters";
        for (uint256 i = 0; i < actors.length; ++i) {
            if (vault.proposal(pid).status != Governance.Status.Open) break;
            if (vault.canVoteProposal(pid, actors[i])) {
                _call(actors[i], 0, abi.encodeCall(CircleVault.voteProposal, (pid, true)));
            }
        }
        if (vault.proposal(pid).status == Governance.Status.Open) {
            vm.warp(uint256(vault.proposal(pid).deadline) + 1);
            try vault.finalizeProposal(pid) {} catch {}
        }
        if (vault.proposal(pid).status != Governance.Status.Approved) {
            return "a rule change every eligible voter backed did not pass";
        }
        return "";
    }

    // ================================================================ liveness: wind down

    /// @dev Outcome of the last `windDown`.
    bool public windOk;
    string public windWhy;

    function _fail(string memory why) internal {
        if (windOk) {
            windOk = false;
            windWhy = why;
        }
    }

    /// @notice From the current state, everyone tries to get their money out. Honest borrowers
    ///         repay (`adversarial` false), or every borrower walks away and the circle settles
    ///         the defaults (`adversarial` true). Then every member exits (or claims the
    ///         dissolution), refused payouts are withdrawn once the wallet accepts again, and the
    ///         vault must end empty apart from money forced into it.
    function windDown(bool adversarial) external {
        windOk = true;
        windWhy = "";
        // Tether lifts its freezes (a frozen member waits for this; documented, L-2).
        if (token) {
            for (uint256 i = 0; i < actors.length; ++i) {
                usdt.setBlacklisted(actors[i], false);
            }
        }
        // Open loan requests are withdrawn, and every vote closes once its window ends.
        for (uint256 i = 0; i < actors.length; ++i) {
            if (vault.pendingLoanOf(actors[i]) != 0) {
                _call(actors[i], 0, abi.encodeCall(CircleVault.cancelLoanRequest, ()));
            }
        }
        _closeAllVotes();

        if (!adversarial) {
            for (uint256 i = 0; i < actors.length; ++i) {
                if (ILoanBookViews(address(vault)).loanOf(actors[i]).principal == 0) continue;
                if (!_repay(i, 0, true)) {
                    _fail("an honest borrower could not repay in full");
                }
            }
        } else {
            _settleAllDefaults();
        }

        _everyoneLeaves();

        if (vault.memberCount() != 0) _fail("members left in the circle after the wind-down");
        if (vault.totalShares() != 0) _fail("shares left after the wind-down");
        if (vault.totalAssets() != 0) _fail("assets left after the last member");
        if (vault.loansOutstanding() != 0) _fail("loans left after the wind-down");
        if (vault.exitQueueLength() != 0) _fail("exit queue not empty");

        // Every refused payout can be pulled once the wallet accepts again.
        for (uint256 i = 0; i < wallets.length; ++i) {
            wallets[i].setMode(HostileWallet.Mode.Accept);
        }
        address[] memory r = receivers();
        for (uint256 i = 0; i < r.length; ++i) {
            uint256 w = vault.withdrawable(r[i]);
            if (w == 0) continue;
            uint256 before = _balanceOf(r[i]);
            bool ok;
            if (r[i] == HEIR) {
                vm.prank(HEIR);
                (ok,) = address(vault).call(abi.encodeCall(CircleVault.withdraw, ()));
            } else {
                ok = _call(r[i], 0, abi.encodeCall(CircleVault.withdraw, ()));
            }
            if (!ok) _fail("withdraw failed for a wallet that accepts");
            if (_balanceOf(r[i]) <= before) _fail("withdraw paid nothing");
        }
        uint256 left = token ? usdt.balanceOf(address(vault)) : address(vault).balance;
        if (left != donated) _fail("vault holds money nobody can claim");
    }

    /// @dev Warp past every voting window, then finalize what can be finalized.
    function _closeAllVotes() internal {
        vm.warp(block.timestamp + 15 days);
        for (uint256 round = 0; round < 3; ++round) {
            uint256 n = vault.openRequestCount();
            if (n != 0) {
                (uint256[] memory ids,) = vault.openRequestsPage(0, n);
                for (uint256 i = 0; i < ids.length; ++i) {
                    try vault.finalize(ids[i]) {} catch {}
                }
            }
            (uint256[] memory lids,) = ILoanBookViews(address(vault)).openLoanRequestsPage(0, 100);
            for (uint256 i = 0; i < lids.length; ++i) {
                try vault.finalizeLoan(lids[i]) {} catch {}
            }
            (uint256[] memory pids,) = vault.openProposalsPage(0, 20);
            for (uint256 i = 0; i < pids.length; ++i) {
                try vault.finalizeProposal(pids[i]) {} catch {}
            }
        }
    }

    /// @dev Borrowers walk away: wait until every loan can be marked in default, mark it, then
    ///      settle it (at once if dissolved, else by a member vote). The voters pay up first and
    ///      leave the exit queue so they can vote.
    function _settleAllDefaults() internal {
        bool any;
        for (uint256 i = 0; i < actors.length; ++i) {
            if (ILoanBookViews(address(vault)).loanOf(actors[i]).principal != 0) any = true;
        }
        if (!any) return;
        // Third tenor of the longest allowed tenor (24 months) ends after 72 months; missed
        // interest defaults far sooner. Every non-borrower keeps paying meanwhile.
        for (uint256 m = 0; m < 8; ++m) {
            vm.warp(block.timestamp + 31 days);
            if (!vault.dissolved()) payAll();
        }
        for (uint256 i = 0; i < actors.length; ++i) {
            LoanBook.Loan memory ln = ILoanBookViews(address(vault)).loanOf(actors[i]);
            if (ln.principal == 0 || ln.defaulted) continue;
            _call(actors[i], 0, abi.encodeCall(CircleVault.markDefault, (actors[i])));
        }
        for (uint256 i = 0; i < actors.length; ++i) {
            address b = actors[i];
            LoanBook.Loan memory ln = ILoanBookViews(address(vault)).loanOf(b);
            if (ln.principal == 0) continue;
            if (!ln.defaulted) {
                _fail("a loan could not be marked in default");
                continue;
            }
            if (vault.dissolved()) {
                // No vote once dissolved: anyone settles.
                vm.prank(HEIR);
                (bool ok,) = address(vault).call(abi.encodeCall(CircleVault.proposeSettle, (b)));
                if (!ok) _fail("settle after dissolve refused");
                continue;
            }
            // Voters come back from the queue and pay up, one proposes, all vote yes.
            for (uint256 k = 0; k < actors.length; ++k) {
                address v = actors[k];
                if (v == b || v == ln.guarantor) continue;
                if (vault.exitOf(v).requestedAt != 0) {
                    _call(v, 0, abi.encodeCall(CircleVault.cancelExit, ()));
                }
            }
            payAll();
            bool proposed;
            for (uint256 k = 0; k < actors.length && !proposed; ++k) {
                proposed = _call(actors[k], 0, abi.encodeCall(CircleVault.proposeSettle, (b)));
            }
            if (proposed) {
                voteLoanAll(0, 0);
                vm.warp(block.timestamp + 15 days);
                (uint256[] memory lids,) =
                    ILoanBookViews(address(vault)).openLoanRequestsPage(0, 100);
                for (uint256 k = 0; k < lids.length; ++k) {
                    try vault.finalizeLoan(lids[k]) {} catch {}
                }
            }
            if (ILoanBookViews(address(vault)).loanOf(b).principal != 0) {
                // No member left who could propose (a small circle where everyone else is
                // tied to a default or gone), or the vote failed. After the grace anyone
                // settles with no vote (ADR 0062, RT-FS-01).
                vm.warp(block.timestamp + (LoanBook.SETTLE_GRACE_MONTHS + 1) * 31 days);
                vm.prank(HEIR);
                (bool ok,) = address(vault).call(abi.encodeCall(CircleVault.proposeSettle, (b)));
                if (!ok || ILoanBookViews(address(vault)).loanOf(b).principal != 0) {
                    _fail("a defaulted loan could not be settled");
                }
            }
        }
    }

    /// @dev Every member leaves: exits (or dissolution claims), then batches until done.
    function _everyoneLeaves() internal {
        if (vault.dissolved()) {
            for (uint256 pass = 0; pass < 3; ++pass) {
                for (uint256 i = 0; i < actors.length; ++i) {
                    if (vault.isMember(actors[i])) claimDissolution(i);
                }
            }
            // An exit queued before the dissolve (or a nominee claim) may still be live.
            vm.warp(block.timestamp + 121 days);
            for (uint256 k = 0; k < 10 && vault.exitQueueLength() != 0; ++k) {
                try vault.processExits(60) {} catch {}
            }
            return;
        }
        for (uint256 i = 0; i < actors.length; ++i) {
            address a = actors[i];
            if (!vault.isMember(a) || vault.exitOf(a).requestedAt != 0) continue;
            Membership.Member memory m = vault.memberOf(a);
            bool ok = _call(a, 0, abi.encodeCall(CircleVault.requestExit, ()));
            if (!ok && !m.frozen && m.loanTies == 0) {
                _fail("an untied member could not ask to exit");
            }
        }
        // Longest notice (90 days) and any nominee-claim notice are over.
        vm.warp(block.timestamp + 121 days);
        for (uint256 k = 0; k < 20 && vault.exitQueueLength() != 0; ++k) {
            uint256[] memory before = _stakes();
            try vault.processExits(60) returns (uint256 paid) {
                nExitsPaid += paid;
            } catch {
                _fail("processExits reverted during the wind-down");
            }
            _checkStakes(before, address(0), "windDown processExits");
            if (vault.exitsWaiting() != 0 && vault.loansOutstanding() == 0) {
                _fail("an exit waits for cash while no loans are out");
            }
        }
    }
}
