# packages/contracts/test/libraries

**What's here:** unit and fuzz tests for `src/libraries`.
**Open this when:** changing library math.

**Key files**

- `PeriodMath.t.sol`, `SharesMath.t.sol`, `DisplayName.t.sol`
- `MathSymbolic.t.sol`: Halmos `check_*` properties of shares, fees and periods, with `testFuzz_FS_*` mirrors so forge checks them too (ADR 0062)
