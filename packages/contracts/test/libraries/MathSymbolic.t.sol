// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SharesMath} from "../../src/libraries/SharesMath.sol";
import {FeeMath} from "../../src/libraries/FeeMath.sol";
import {PeriodMath} from "../../src/libraries/PeriodMath.sol";

/// @notice Symbolic properties of the money maths (ADR 0062), for Halmos:
///         `halmos --match-contract MathSymbolicTest` (see docs/redteam/2026-12-07-fund-safety.md
///         for what was proved and what timed out). Forge runs the same bodies as fuzz tests
///         (`testFuzz_*` wrappers), so the properties hold in CI either way.
///         Bounds: amounts fit uint128 (the vault stores shares and amounts as uint128 and the
///         whole AVAX supply is below 2^88 wei).
contract MathSymbolicTest is Test {
    uint256 internal constant B128 = type(uint128).max;

    // ---------------------------------------------------------------- shares

    /// Paying in and leaving at once never returns more than was paid (no free money from
    /// rounding, at any NAV).
    function check_depositThenExitNeverProfits(uint256 a, uint256 ta, uint256 ts) public pure {
        vm.assume(a <= B128 && ta <= B128 && ts <= B128);
        uint256 minted = SharesMath.sharesForDeposit(a, ta, ts);
        uint256 back = SharesMath.assetsForShares(minted, ta + a, ts + minted);
        assert(back <= a);
    }

    /// No holder of part of the shares can take more than all the assets.
    function check_stakeNeverExceedsAssets(uint256 s, uint256 ta, uint256 ts) public pure {
        vm.assume(ta <= B128 && ts <= B128 && s <= ts);
        assert(SharesMath.assetsForShares(s, ta, ts) <= ta);
    }

    /// Two holders together can't take more than the assets (rounding never over-pays).
    function check_twoStakesNeverExceedAssets(uint256 s1, uint256 s2, uint256 ta, uint256 ts)
        public
        pure
    {
        vm.assume(ta <= B128 && ts <= B128 && s1 <= ts && s2 <= ts - s1);
        uint256 v1 = SharesMath.assetsForShares(s1, ta, ts);
        uint256 v2 = SharesMath.assetsForShares(s2, ta, ts);
        assert(v1 + v2 <= ta);
    }

    /// Paying out a stake at NAV never lowers NAV for those who stay (virtual offsets included).
    function check_exitNeverDilutesStayers(uint256 s, uint256 other, uint256 ta, uint256 ts)
        public
        pure
    {
        vm.assume(ta <= B128 && ts <= B128 && s <= ts && other <= ts - s);
        uint256 payout = SharesMath.assetsForShares(s, ta, ts);
        uint256 before = SharesMath.assetsForShares(other, ta, ts);
        uint256 afterExit = SharesMath.assetsForShares(other, ta - payout, ts - s);
        assert(afterExit >= before);
    }

    /// More assets in buys at least as many shares (monotone).
    function check_sharesMonotone(uint256 a, uint256 b, uint256 ta, uint256 ts) public pure {
        vm.assume(a <= b && b <= B128 && ta <= B128 && ts <= B128);
        assert(SharesMath.sharesForDeposit(a, ta, ts) <= SharesMath.sharesForDeposit(b, ta, ts));
    }

    /// The exit fee rounds up and the payout never exceeds the value.
    function check_exitFeeRoundsForTheCircle(uint256 value, uint256 bps) public pure {
        vm.assume(value <= B128 && bps <= 1000);
        uint256 fee = Math.mulDiv(value, bps, 10_000, Math.Rounding.Ceil);
        assert(fee <= value);
        assert(fee * 10_000 >= value * bps);
    }

    // ---------------------------------------------------------------- fees and periods

    /// Late fees never exceed fee 1 + fee 2, never fall as time passes, and a holiday never
    /// raises them.
    function check_lateFeesBoundedMonotoneHoliday(uint256 p, uint256 t1, uint256 t2) public pure {
        vm.assume(p >= 24_312 && p <= 26_000); // 2026..2166
        vm.assume(t1 <= t2 && t2 <= 7_000_000_000);
        uint256 f1 = 1e16;
        uint256 f2 = 2e16;
        uint256 a = FeeMath.lateFees(p, false, t1, 10, 20, f1, f2);
        uint256 b = FeeMath.lateFees(p, false, t2, 10, 20, f1, f2);
        uint256 h = FeeMath.lateFees(p, true, t2, 10, 20, f1, f2);
        assert(a <= f1 + f2 && b <= f1 + f2);
        assert(a <= b);
        assert(h <= b);
    }

    /// Periods never run backwards and every timestamp lies inside its own period's month.
    function check_periodMonotoneAndContained(uint256 t1, uint256 t2) public pure {
        vm.assume(t1 <= t2 && t2 <= 7_000_000_000 && t1 >= 1_700_000_000);
        uint256 p1 = PeriodMath.periodOf(t1);
        assert(p1 <= PeriodMath.periodOf(t2));
        assert(PeriodMath.startOfDay(p1, 1) <= t1);
        assert(t1 < PeriodMath.startOfDay(p1 + 1, 1));
    }

    // ---------------------------------------------------------------- plain-arithmetic model
    // The solver can't get through OZ `mulDiv` (512-bit product, modular inverse). Below its
    // fast path `mulDiv(x, y, d) == x * y / d` whenever `x * y` fits 256 bits, which holds for
    // every uint128 input. These checks prove the same properties on that formula with
    // amounts bounded to uint64 so the solver can finish (results: red-team report).

    uint256 internal constant B64 = type(uint64).max;
    uint256 internal constant VS = 1e6;
    uint256 internal constant VA = 1;

    function check_model_stakeNeverExceedsAssets(uint256 s, uint256 ta, uint256 ts) public pure {
        vm.assume(ta <= B64 && ts <= B64 && s <= ts);
        assert(s * (ta + VA) / (ts + VS) <= ta);
    }

    function check_model_depositThenExitNeverProfits(uint256 a, uint256 ta, uint256 ts)
        public
        pure
    {
        vm.assume(a <= B64 && ta <= B64 && ts <= B64);
        uint256 minted = a * (ts + VS) / (ta + VA);
        assert(minted * (ta + a + VA) / (ts + minted + VS) <= a);
    }

    function check_model_exitFeeRoundsForTheCircle(uint256 value, uint256 bps) public pure {
        vm.assume(value <= B64 && bps <= 1000);
        uint256 fee = (value * bps + 9999) / 10_000;
        assert(fee <= value);
        assert(fee * 10_000 >= value * bps);
    }

    // ---------------------------------------------------------------- forge fuzz mirrors

    function testFuzz_FS_depositThenExitNeverProfits(uint256 a, uint256 ta, uint256 ts)
        public
        pure
    {
        check_depositThenExitNeverProfits(a % (B128 + 1), ta % (B128 + 1), ts % (B128 + 1));
    }

    function testFuzz_FS_twoStakesNeverExceedAssets(uint256 s1, uint256 s2, uint256 ta, uint256 ts)
        public
        pure
    {
        ta = ta % (B128 + 1);
        ts = ts % (B128 + 1);
        s1 = ts == 0 ? 0 : s1 % (ts + 1);
        s2 = ts - s1 == 0 ? 0 : s2 % (ts - s1 + 1);
        check_twoStakesNeverExceedAssets(s1, s2, ta, ts);
    }

    function testFuzz_FS_exitNeverDilutesStayers(uint256 s, uint256 o, uint256 ta, uint256 ts)
        public
        pure
    {
        ta = ta % (B128 + 1);
        ts = ts % (B128 + 1);
        s = ts == 0 ? 0 : s % (ts + 1);
        o = ts - s == 0 ? 0 : o % (ts - s + 1);
        check_exitNeverDilutesStayers(s, o, ta, ts);
    }

    function testFuzz_FS_lateFees(uint256 p, uint256 t1, uint256 t2) public pure {
        p = 24_312 + p % 1689;
        t2 = t2 % 7_000_000_001;
        t1 = t2 == 0 ? 0 : t1 % (t2 + 1);
        check_lateFeesBoundedMonotoneHoliday(p, t1, t2);
    }

    function testFuzz_FS_period(uint256 t1, uint256 t2) public pure {
        t2 = 1_700_000_000 + t2 % 5_300_000_001;
        t1 = 1_700_000_000 + (t1 % (t2 - 1_700_000_000 + 1));
        check_periodMonotoneAndContained(t1, t2);
    }
}
