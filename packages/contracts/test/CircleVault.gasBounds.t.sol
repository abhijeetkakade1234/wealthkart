// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {CircleVault} from "../src/CircleVault.sol";
import {CircleFactory} from "../src/CircleFactory.sol";
import {Rules} from "../src/modules/Rules.sol";
import {ILoanBookViews} from "../src/interfaces/ILoanBookViews.sol";
import {CircleVaultBase} from "./CircleVault.base.sol";
import {TestUSDT} from "./helpers/MockUSDT.sol";
import {HostileWallet} from "./helpers/HostileWallet.sol";

/// @notice Gas at the bounds (ADR 0062, S-FS-GAS-*): every function that loops, measured on a
///         full circle (50 members, the most open requests, a queue of 49 exits whose wallets
///         burn the whole payout gas), with storage made cold first. Each must stay under
///         8M gas, about half of Avalanche C-Chain's 15M block, so no loop can ever price a
///         member out of their money.
contract CircleVaultGasBoundsTest is CircleVaultBase {
    uint256 internal constant LIMIT = 8_000_000;

    function _full(bool token, bool burners)
        internal
        returns (CircleVault v, address[] memory m, TestUSDT t)
    {
        CircleFactory fac = factory;
        CircleVault.Config memory c = _cfg();
        if (token) {
            t = new TestUSDT();
            fac = new CircleFactory(type(CircleVault).creationCode, address(t));
            c.asset = CircleVault.Asset.USDT;
            c.installment = 50e6;
            c.fee1 = 1e6;
            c.fee2 = 1e6;
            c.rules = Rules.defaults(50e6);
        }
        m = new address[](50);
        address[] memory inv = new address[](49);
        for (uint256 i = 0; i < 50; ++i) {
            if (burners && i > 0) {
                m[i] = address(new HostileWallet(address(this), HostileWallet.Mode.BurnGas));
            } else {
                m[i] = _actor(string.concat("gas_member", vm.toString(i)));
            }
            if (i > 0) inv[i - 1] = m[i];
            if (token) t.mint(m[i], 1e12);
        }
        vm.prank(m[0]);
        uint256 g = gasleft();
        v = CircleVault(payable(fac.createCircle(c, inv)));
        uint256 used = g - gasleft();
        emit log_named_uint("createCircle, 49 invitees", used);
        assertLt(used, 15_000_000, "creation fits a block");
        for (uint256 i = 0; i < 50; ++i) {
            if (i > 0) _do(m[i], address(v), 0, abi.encodeCall(CircleVault.acceptInvite, ()));
            if (token) {
                _do(m[i], address(t), 0, abi.encodeCall(t.approve, (address(v), type(uint256).max)));
            }
            uint256 value = token ? 0 : uint256(v.installment());
            _do(m[i], address(v), value, abi.encodeCall(CircleVault.contribute, ()));
        }
    }

    function _do(address who, address target, uint256 value, bytes memory data) internal {
        if (who.code.length != 0) {
            vm.deal(address(this), address(this).balance + value);
            HostileWallet(payable(who)).exec{value: value}(target, value, data);
        } else {
            vm.prank(who);
            (bool ok, bytes memory ret) = target.call{value: value}(data);
            if (!ok) {
                assembly {
                    revert(add(ret, 32), mload(ret))
                }
            }
        }
    }

    /// @dev 49 members (all but the creator) take a 24-byte name and ask to exit.
    function _queue49(CircleVault v, address[] memory m) internal {
        for (uint256 i = 1; i < 50; ++i) {
            string memory n =
                string.concat("exit_member_long_name_", i < 10 ? "0" : "", vm.toString(i));
            _do(m[i], address(v), 0, abi.encodeCall(CircleVault.setDisplayName, (n)));
            _do(m[i], address(v), 0, abi.encodeCall(CircleVault.requestExit, ()));
        }
        vm.warp(block.timestamp + 31 days);
    }

    function _measure(address target, bytes memory data, address token)
        internal
        returns (uint256 used)
    {
        vm.cool(target);
        if (token != address(0)) vm.cool(token);
        uint256 g = gasleft();
        (bool ok, bytes memory ret) = target.call(data);
        used = g - gasleft();
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    /// S-FS-GAS-01 AVAX: one `processExits(50)` pays a queue of 49 exits whose wallets burn
    ///      all the payout gas (each payout lands in `withdrawable`), under the bound.
    function test_S_FS_GAS_01_processExitsFullQueueAvax() public {
        (CircleVault v, address[] memory m,) = _full(false, true);
        _queue49(v, m);
        uint256 used =
            _measure(address(v), abi.encodeCall(CircleVault.processExits, (50)), address(0));
        emit log_named_uint("processExits(50), 49 gas-burning exits", used);
        assertEq(v.exitQueueLength(), 0, "all settled in one call");
        assertLt(used, LIMIT);
    }

    /// S-FS-GAS-02 USDT: the same queue with token payouts (capped at 100k each).
    function test_S_FS_GAS_02_processExitsFullQueueUsdt() public {
        (CircleVault v, address[] memory m, TestUSDT t) = _full(true, false);
        _queue49(v, m);
        uint256 used =
            _measure(address(v), abi.encodeCall(CircleVault.processExits, (50)), address(t));
        emit log_named_uint("processExits(50), 49 USDT exits", used);
        assertEq(v.exitQueueLength(), 0);
        assertLt(used, LIMIT);
    }

    /// S-FS-GAS-03 The last member in a queue of 49 collects their own exit (`claimExit` settles
    ///      the 48 ahead first), and the keeper's view and batch stay bounded.
    function test_S_FS_GAS_03_claimExitBehind48AndUpkeep() public {
        (CircleVault v, address[] memory m,) = _full(false, true);
        _queue49(v, m);
        vm.cool(address(v));
        uint256 g = gasleft();
        (bool needed,) = v.checkUpkeep("");
        emit log_named_uint("checkUpkeep (view), 49 queued", g - gasleft());
        assertTrue(needed);
        uint256 snap = vm.snapshotState();
        uint256 used =
            _measure(address(v), abi.encodeCall(CircleVault.performUpkeep, ("")), address(0));
        emit log_named_uint("performUpkeep (20 exits)", used);
        assertLt(used, LIMIT);
        vm.revertToState(snap);
        vm.cool(address(v));
        g = gasleft();
        HostileWallet(payable(m[49])).exec(address(v), 0, abi.encodeCall(CircleVault.claimExit, ()));
        used = g - gasleft();
        emit log_named_uint("claimExit by the 49th in the queue", used);
        assertLt(used, LIMIT);
        assertEq(v.exitQueueLength(), 0);
    }

    /// S-FS-GAS-04 The most open requests a circle allows (20 join requests, one loan request
    ///      per member, 10 proposals): votes stay O(1) and the paginated reads stay bounded.
    function test_S_FS_GAS_04_maxOpenRequestsStayBounded() public {
        (CircleVault v, address[] memory m,) = _full(false, false);
        // Free seats for 20 applicants: 20 members leave.
        for (uint256 i = 30; i < 50; ++i) {
            _do(m[i], address(v), 0, abi.encodeCall(CircleVault.requestExit, ()));
        }
        vm.warp(block.timestamp + 31 days);
        v.processExits(50);
        for (uint256 i = 0; i < 20; ++i) {
            address a = _actor(string.concat("applicant", vm.toString(i)));
            vm.prank(a);
            v.requestToJoin(string.concat("applicant_", vm.toString(i)), m[i % 10]);
        }
        assertEq(v.openRequestCount(), 20);
        // 29 loan requests (everyone but the creator).
        for (uint256 i = 1; i < 30; ++i) {
            vm.prank(m[i]);
            v.requestLoan(0.01 ether, false, address(0));
        }
        uint256 g = gasleft();
        v.openRequestsPage(0, 20);
        emit log_named_uint("openRequestsPage(0,20) view", g - gasleft());
        g = gasleft();
        ILoanBookViews(address(v)).openLoanRequestsPage(0, 50);
        emit log_named_uint("openLoanRequestsPage(0,50) view", g - gasleft());
        g = gasleft();
        v.membersPage(0, 1000);
        emit log_named_uint("membersPage(0,1000) view", g - gasleft());
        assertLt(g - gasleft(), LIMIT);
        vm.cool(address(v));
        g = gasleft();
        vm.prank(m[0]);
        v.vote(20, true);
        emit log_named_uint("vote on the 20th open request", g - gasleft());
        assertLt(g - gasleft(), 500_000);
    }

    /// S-FS-GAS-05 Years of neglect cost nothing extra: a loan unpaid for 6 years and a member
    ///      10 years behind are priced in O(1).
    function test_S_FS_GAS_05_longGapsAreO1() public {
        for (uint256 i = 0; i < 12; ++i) {
            _pay(members[i]);
        }
        vm.prank(members[2]);
        uint256 id = vault.requestLoan(0.5 ether, false, address(0));
        for (uint256 i = 0; i < 12; ++i) {
            if (!vault.canVoteLoan(id, members[i])) continue;
            vm.prank(members[i]);
            vault.voteLoan(id, true);
        }
        vm.warp(block.timestamp + 6 * 365 days);
        (uint256 interest, uint256 fees,) = vault.interestDue(members[2]);
        vm.cool(address(vault));
        uint256 g = gasleft();
        vm.prank(members[2]);
        vault.payInterest{value: interest + fees}();
        emit log_named_uint("payInterest after 6 years", g - gasleft());
        assertLt(g - gasleft(), 500_000);
        vm.warp(block.timestamp + 4 * 365 days);
        (, uint256 amount,,) = vault.amountDue(members[5]);
        vm.cool(address(vault));
        g = gasleft();
        vm.prank(members[5]);
        vault.contribute{value: amount}();
        emit log_named_uint("contribute 10 years behind", g - gasleft());
        assertLt(g - gasleft(), 500_000);
    }

    /// S-FS-GAS-06 Dissolving a full circle: each of the 50 claims is O(1).
    function test_S_FS_GAS_06_dissolveFullCircle() public {
        (CircleVault v, address[] memory m,) = _full(false, false);
        vm.prank(m[0]);
        uint256 pid = v.proposeDissolve();
        for (uint256 i = 1; i < 50 && !v.dissolved(); ++i) {
            vm.prank(m[i]);
            v.voteProposal(pid, true);
        }
        assertTrue(v.dissolved());
        uint256 worst;
        for (uint256 i = 0; i < 50; ++i) {
            vm.cool(address(v));
            uint256 g = gasleft();
            vm.prank(m[i]);
            v.claimDissolution();
            uint256 used = g - gasleft();
            if (used > worst) worst = used;
        }
        emit log_named_uint("worst claimDissolution of 50", worst);
        assertLt(worst, 500_000);
        assertEq(address(v).balance, 0, "every wei paid out");
        assertEq(v.memberCount(), 0);
    }
}
