// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

interface IERC20Approve {
    function approve(address spender, uint256 amount) external returns (bool);
    function allowance(address owner, address spender) external view returns (uint256);
}

/**
 * S-USDT-12 (ADR 0059): does Avalanche C-Chain USDt let an owner change a non-zero allowance
 * straight to another non-zero value? Tether's Ethereum USDT reverts `approve(x)` while the
 * allowance is not zero, so a wallet that approved one payment and later needs a bigger approval
 * would be stuck unless it approves 0 first.
 *
 * Runs only against a C-Chain fork: set AVAX_FORK_RPC (for example the public
 * https://api.avax.network/ext/bc/C/rpc). Without it the test is reported as skipped.
 * First run 2026-12-07 at block ~102,494,407 (implementation 0xBA2a995Bd4ab9e605454cCEf88169352cd5F75A6
 * behind the proxy): every approve below succeeded.
 */
contract AvalancheUsdtApproveForkTest is Test {
    /// Tether USDt on C-Chain mainnet (43114), the only USDT the deploy script accepts (ADR 0050).
    address internal constant USDT = 0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7;

    function test_S_USDT_12_reapproveOverNonZeroAllowance() public {
        string memory rpc = vm.envOr("AVAX_FORK_RPC", string(""));
        if (bytes(rpc).length == 0) {
            vm.skip(true, "set AVAX_FORK_RPC to run the C-Chain fork test");
            return;
        }
        vm.createSelectFork(rpc);
        assertEq(block.chainid, 43_114, "not C-Chain mainnet");
        assertGt(USDT.code.length, 0, "USDt not deployed here");

        // Fresh addresses: no balance needed to approve.
        address owner = makeAddr("fork-owner");
        address vault = makeAddr("fork-vault");
        IERC20Approve token = IERC20Approve(USDT);

        vm.startPrank(owner);
        assertTrue(token.approve(vault, 52e6));
        assertEq(token.allowance(owner, vault), 52e6);

        // Non-zero to a different non-zero value, with no reset to 0 in between.
        assertTrue(token.approve(vault, 75e6));
        assertEq(token.allowance(owner, vault), 75e6);

        // Down again, and to 0, also work.
        assertTrue(token.approve(vault, 1e6));
        assertEq(token.allowance(owner, vault), 1e6);
        assertTrue(token.approve(vault, 0));
        assertEq(token.allowance(owner, vault), 0);
        vm.stopPrank();
    }
}
