// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice A contract-wallet member whose behaviour on receiving AVAX can be switched at any
///         time, for the fund-safety campaign (ADR 0062): it accepts, reverts, burns all the gas
///         it is given, or returns a huge revert payload (a "return bomb"). The owner drives it
///         with `exec`, so it can contribute, vote, borrow, exit and approve tokens like a member.
contract HostileWallet {
    enum Mode {
        Accept,
        Reject,
        BurnGas,
        ReturnBomb
    }

    address public owner;
    Mode public mode;

    error OnlyOwner();

    constructor(address owner_, Mode mode_) {
        owner = owner_;
        mode = mode_;
    }

    function setMode(Mode m) external {
        if (msg.sender != owner) revert OnlyOwner();
        mode = m;
    }

    /// @dev Tests hand the wallet from the setup contract to an invariant handler.
    function setOwner(address o) external {
        if (msg.sender != owner) revert OnlyOwner();
        owner = o;
    }

    function exec(address target, uint256 value, bytes calldata data)
        external
        payable
        returns (bytes memory)
    {
        if (msg.sender != owner) revert OnlyOwner();
        (bool ok, bytes memory ret) = target.call{value: value}(data);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
        return ret;
    }

    receive() external payable {
        Mode m = mode;
        if (m == Mode.Accept) return;
        if (m == Mode.Reject) revert("no AVAX");
        if (m == Mode.BurnGas) {
            // Spin until the call runs out of gas.
            uint256 x;
            while (true) {
                unchecked {
                    ++x;
                }
            }
        }
        // Return bomb: revert with 1 MB of data.
        assembly {
            revert(0, 1000000)
        }
    }
}
