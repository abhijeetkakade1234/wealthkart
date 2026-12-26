// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {CircleVault} from "../src/CircleVault.sol";
import {LoanBook} from "../src/modules/LoanBook.sol";
import {Rules} from "../src/modules/Rules.sol";
import {ILoanBookViews} from "../src/interfaces/ILoanBookViews.sol";
import {CircleVaultBase} from "./CircleVault.base.sol";

/// @notice S-FS-LIFE-01 (ADR 0062): a G1-like circle lives eight years in AVAX, then dissolves.
///         Twelve founders pay monthly (some late, some on holidays), borrow with guarantors,
///         pay interest and repay; one borrower defaults and the circle settles it by vote;
///         a member leaves, an outsider joins, the rules change; finally the circle dissolves
///         and everyone claims. No AVAX is created or lost: what the wallets hold at the end
///         plus the vault equals what they held at the start, at every month-end the vault
///         balance equals its books, and the vault ends at exactly zero.
contract CircleVaultG1LifecycleTest is CircleVaultBase {
    address[] internal people;
    uint256 internal startTotal;
    uint256 internal loansMade;
    uint256 internal loansRepaid;
    uint256 internal latePayments;
    uint256 internal holidays;
    bool internal settled;

    function _h(uint256 a, uint256 b) internal pure returns (uint256) {
        return uint256(keccak256(abi.encode(a, b)));
    }

    function _total() internal view returns (uint256 s) {
        for (uint256 i = 0; i < people.length; ++i) {
            s += people[i].balance;
        }
    }

    function _books() internal view {
        uint256 w;
        for (uint256 i = 0; i < people.length; ++i) {
            w += vault.withdrawable(people[i]);
        }
        assertEq(
            address(vault).balance,
            vault.totalAssets() - vault.loansOutstanding() + w,
            "month-end: balance == books"
        );
        assertEq(_total() + address(vault).balance, startTotal, "no AVAX created or lost");
    }

    function _voteLoan(uint256 id) internal {
        for (uint256 i = 0; i < people.length; ++i) {
            if (!vault.canVoteLoan(id, people[i])) continue;
            vm.prank(people[i]);
            vault.voteLoan(id, true);
        }
    }

    function _payMonth(uint256 month, uint256 y, uint256 mo, address defaulter) internal {
        // Day 3: holidays are declared; day 5: on-time payers; day 25: late payers.
        for (uint256 i = 0; i < people.length; ++i) {
            address a = people[i];
            if (!vault.isMember(a) || a == defaulter) continue;
            if (_h(month, i) % 29 == 0 && vault.holidaysUsed(a, vault.currentPeriod() / 12) < 3) {
                _warpTo(y, mo, 3, 0, 0, 0);
                (,,, bool due) = vault.amountDue(a);
                if (due) {
                    vm.prank(a);
                    try vault.declareHoliday() {
                        ++holidays;
                    } catch {}
                }
            }
        }
        _warpTo(y, mo, 5, 12, 0, 0);
        for (uint256 i = 0; i < people.length; ++i) {
            address a = people[i];
            if (!vault.isMember(a) || a == defaulter || _h(month, i) % 7 == 0) continue;
            if (vault.holidayFor(a, vault.currentPeriod())) continue;
            _payUpTo(a);
            _serviceLoan(a);
        }
        _warpTo(y, mo, 25, 12, 0, 0);
        for (uint256 i = 0; i < people.length; ++i) {
            address a = people[i];
            if (!vault.isMember(a) || a == defaulter) continue;
            (,, uint256 fees, bool due) = vault.amountDue(a);
            if (due && fees != 0) ++latePayments;
            _payUpTo(a);
            _serviceLoan(a);
        }
    }

    function _payUpTo(address a) internal {
        for (uint256 k = 0; k < 3; ++k) {
            (,,, bool due) = vault.amountDue(a);
            if (!due) return;
            _pay(a);
        }
    }

    function _serviceLoan(address b) internal {
        LoanBook.Loan memory ln = ILoanBookViews(address(vault)).loanOf(b);
        if (ln.principal == 0) return;
        (uint256 interest, uint256 fees,) = vault.interestDue(b);
        if (interest + fees != 0) {
            vm.prank(b);
            vault.payInterest{value: interest + fees}();
        }
        // Repay in full after five months.
        if (vault.currentPeriod() >= uint256(ln.disbursedPeriod) + 5) {
            uint256 payoff = vault.payoffDue(b);
            vm.prank(b);
            vault.repay{value: payoff}();
            ++loansRepaid;
        }
    }

    function _tryLoan(uint256 month, address defaulter) internal returns (address b) {
        if (vault.exitsWaiting() != 0) return address(0);
        for (uint256 k = 0; k < people.length; ++k) {
            address cand = people[(month + k) % people.length];
            address g = people[(month + k + 5) % people.length];
            if (cand == defaulter || g == defaulter || !vault.isMember(cand)) continue;
            if (!vault.isMember(g)) continue;
            if (ILoanBookViews(address(vault)).loanOf(cand).principal != 0) continue;
            uint256 amount = (vault.stakeOf(cand) + vault.stakeOf(g)) / 2;
            uint256 lendable = vault.lendableCash();
            if (amount > lendable) amount = lendable;
            if (amount == 0) continue;
            vm.prank(cand);
            try vault.requestLoan(amount, false, g) returns (uint256 id) {
                vm.prank(g);
                try vault.acceptGuarantee(cand) {
                    _voteLoan(id);
                } catch {
                    vm.prank(cand);
                    vault.cancelLoanRequest();
                    continue;
                }
                if (ILoanBookViews(address(vault)).loanOf(cand).principal != 0) {
                    ++loansMade;
                    return cand;
                }
            } catch {}
        }
    }

    function test_S_FS_LIFE_01_eightYearsThenDissolveEveryWeiAccounted() public {
        for (uint256 i = 0; i < 12; ++i) {
            people.push(members[i]);
        }
        address newcomer = _actor("newcomer");
        people.push(newcomer);
        startTotal = _total();

        address defaulter;
        uint256 y = 2026;
        uint256 mo = 12;
        for (uint256 month = 0; month < 96; ++month) {
            _payMonth(month, y, mo, defaulter);

            if (month % 4 == 1) {
                address b = _tryLoan(month, defaulter);
                // The loan taken in year three is never serviced again.
                if (month >= 30 && defaulter == address(0) && !settled) defaulter = b;
            }
            if (defaulter != address(0) && !settled) {
                LoanBook.Loan memory ln = ILoanBookViews(address(vault)).loanOf(defaulter);
                if (!ln.defaulted) {
                    try vault.markDefault(defaulter) {} catch {}
                } else {
                    // The circle settles by vote: the borrower's, then the guarantor's shares.
                    address proposer = defaulter == people[0] ? people[1] : people[0];
                    if (proposer == ln.guarantor) proposer = people[2];
                    vm.prank(proposer);
                    uint256 sid = vault.proposeSettle(defaulter);
                    _voteLoan(sid);
                    if (ILoanBookViews(address(vault)).loanOf(defaulter).principal == 0) {
                        settled = true;
                        defaulter = address(0);
                    }
                }
            }
            if (month == 20) {
                vm.prank(people[11]);
                vault.requestExit();
            }
            if (month == 40) {
                vm.prank(newcomer);
                uint256 rid = vault.requestToJoin("newcomer", people[0]);
                for (uint256 i = 0; i < people.length; ++i) {
                    if (!vault.canVote(rid, people[i])) continue;
                    vm.prank(people[i]);
                    vault.vote(rid, true);
                }
                assertTrue(vault.isMember(newcomer), "newcomer admitted");
            }
            if (month == 50) {
                Rules.Params memory r = vault.rules();
                r.reserveBps = 2500; // safer: a bigger reserve
                vm.prank(people[0]);
                uint256 pid = vault.proposeRuleChange(r);
                for (uint256 i = 1; i < people.length; ++i) {
                    if (!vault.canVoteProposal(pid, people[i])) continue;
                    vm.prank(people[i]);
                    vault.voteProposal(pid, true);
                }
            }
            vault.processExits(10);
            _books();
            mo += 1;
            if (mo == 13) {
                mo = 1;
                y += 1;
            }
        }
        assertFalse(vault.isMember(people[11]), "the leaver was paid");
        assertTrue(settled, "the default was settled by vote");
        assertGt(loansMade, 10, "a lending circle");
        assertGt(loansRepaid, 5);
        assertGt(latePayments, 0);
        assertEq(vault.rules().reserveBps, 2500, "rule change applied");

        // Wind down: open requests are withdrawn, loans are repaid, the circle votes to
        // dissolve, everyone claims.
        for (uint256 i = 0; i < people.length; ++i) {
            address b = people[i];
            if (vault.pendingLoanOf(b) != 0) {
                vm.prank(b);
                vault.cancelLoanRequest();
            }
            if (ILoanBookViews(address(vault)).loanOf(b).principal == 0) continue;
            (uint256 interest, uint256 fees,) = vault.interestDue(b);
            if (interest + fees != 0) {
                vm.prank(b);
                vault.payInterest{value: interest + fees}();
            }
            uint256 payoff = vault.payoffDue(b);
            vm.prank(b);
            vault.repay{value: payoff}();
        }
        vm.prank(people[0]);
        uint256 dis = vault.proposeDissolve();
        for (uint256 i = 1; i < people.length && !vault.dissolved(); ++i) {
            if (!vault.canVoteProposal(dis, people[i])) continue;
            vm.prank(people[i]);
            vault.voteProposal(dis, true);
        }
        assertTrue(vault.dissolved(), "dissolved");
        for (uint256 i = 0; i < people.length; ++i) {
            if (!vault.isMember(people[i])) continue;
            vm.prank(people[i]);
            vault.claimDissolution();
        }
        assertEq(vault.memberCount(), 0, "everyone claimed");
        assertEq(vault.totalAssets(), 0);
        assertEq(vault.totalShares(), 0);
        assertEq(address(vault).balance, 0, "vault ends at exactly zero");
        assertEq(_total(), startTotal, "every wei is back in a wallet");
        emit log_named_uint("loans made", loansMade);
        emit log_named_uint("loans repaid", loansRepaid);
        emit log_named_uint("late payments", latePayments);
        emit log_named_uint("holidays", holidays);
    }
}
