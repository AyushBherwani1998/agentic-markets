// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {FullMath} from "v4-core/libraries/FullMath.sol";
import {StateLibrary} from "v4-core/libraries/StateLibrary.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";
import {PoolModifyLiquidityTest} from "v4-core/test/PoolModifyLiquidityTest.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "v4-core/types/PoolId.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";

import {JobHookSepolia} from "./base/JobHookSepolia.sol";

interface IChainlinkFeed {
    function latestRoundData()
        external
        view
        returns (uint80, int256 answer, uint256, uint256 updatedAt, uint80);
}

/// @notice Creates an ordinary, hookless ETH/USDC v4 pool (fee 0.15%, tick spacing 30: a tier no other Sepolia ETH/USDC pool uses) at the
///         Chainlink ETH/USD price, as one more venue seller agents can route to, and optionally
///         seeds it with ETH only: single-sided liquidity just above the current price, which is
///         what buyers swapping USDC for ETH consume. Sepolia's existing ETH/USDC pools trade far
///         from the real price; this one gives agents a sane quote to compare against.
///
///   forge script script/CreateEthPool.s.sol --rpc-url $SEPOLIA_RPC_URL --broadcast --skip-simulation --slow
///
/// Env: DEPLOYER_PRIVATE_KEY; optional POOL_ETH_PRICE (whole USDC per ETH, instead of Chainlink),
/// SEED_ETH (wei to add as liquidity; 0 = none, the default), POOL_RANGE_TICKS (default 6000,
/// about +80% above the price), LIQUIDITY_ROUTER (reuse a deployed PoolModifyLiquidityTest).
contract CreateEthPool is Script {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint24 internal constant FEE = 1500;
    int24 internal constant TICK_SPACING = 30;

    function run() external {
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        IPoolManager manager = IPoolManager(vm.envOr("POOL_MANAGER", JobHookSepolia.POOL_MANAGER));
        PoolKey memory key = poolKey();
        PoolId id = key.toId();

        vm.startBroadcast(pk);
        (uint160 current,,,) = manager.getSlot0(id);
        if (current == 0) {
            uint256 ethPrice = _ethPrice();
            current = sqrtPriceForEthUsd(ethPrice);
            manager.initialize(key, current);
            console2.log("pool initialized at ETH price (USDC):", ethPrice);
        } else {
            console2.log("pool already initialized");
        }
        uint256 seedEth = vm.envOr("SEED_ETH", uint256(0));
        if (seedEth != 0) _seed(manager, key, current, seedEth);
        vm.stopBroadcast();

        console2.log("pool id:");
        console2.logBytes32(PoolId.unwrap(id));
        _write(key, id);
    }

    /// @notice Native ETH (currency0) / USDC, 0.15%, tick spacing 30, no hook.
    function poolKey() public view returns (PoolKey memory) {
        return PoolKey({
            currency0: Currency.wrap(address(0)),
            currency1: Currency.wrap(vm.envOr("USDC", JobHookSepolia.USDC)),
            fee: FEE,
            tickSpacing: TICK_SPACING,
            hooks: IHooks(address(0))
        });
    }

    /// @notice sqrtPriceX96 for ETH (18 decimals, currency0) / USDC (6 decimals, currency1) at
    ///         `ethUsd` whole USDC per ETH: price = ethUsd * 1e6 / 1e18 USDC units per wei.
    function sqrtPriceForEthUsd(uint256 ethUsd) public pure returns (uint160) {
        require(ethUsd > 0 && ethUsd < 1e9, "bad ETH price");
        return uint160(Math.sqrt(FullMath.mulDiv(ethUsd, 1 << 192, 1e12)));
    }

    /// @dev ETH-only liquidity from one tick spacing above the price up to POOL_RANGE_TICKS.
    function seedRange(uint160 sqrtPrice) public view returns (int24 lower, int24 upper) {
        int24 range = int24(int256(vm.envOr("POOL_RANGE_TICKS", uint256(6000))));
        int24 tick = TickMath.getTickAtSqrtPrice(sqrtPrice);
        int24 floor = tick >= 0 ? tick / TICK_SPACING : (tick - TICK_SPACING + 1) / TICK_SPACING;
        lower = (floor + 1) * TICK_SPACING;
        // forge-lint: disable-next-line(divide-before-multiply)
        upper = lower + (range / TICK_SPACING) * TICK_SPACING;
    }

    function _seed(IPoolManager manager, PoolKey memory key, uint160 sqrtPrice, uint256 seedEth)
        internal
    {
        (int24 lower, int24 upper) = seedRange(sqrtPrice);
        uint160 sa = TickMath.getSqrtPriceAtTick(lower);
        uint160 sb = TickMath.getSqrtPriceAtTick(upper);
        // Token0 only (the range is above the price): L = amount0 * sa * sb / (Q96 * (sb - sa)),
        // minus 0.1% so rounding never asks for more than SEED_ETH.
        uint256 liquidity =
            FullMath.mulDiv(seedEth, FullMath.mulDiv(sa, sb, 1 << 96), sb - sa) * 999 / 1000;
        address helper = vm.envOr("LIQUIDITY_ROUTER", address(0));
        if (helper == address(0)) helper = address(new PoolModifyLiquidityTest(manager));
        PoolModifyLiquidityTest(helper).modifyLiquidity{value: seedEth}(
            key,
            IPoolManager.ModifyLiquidityParams({
                tickLower: lower,
                tickUpper: upper,
                // Bounded by seedEth.
                // forge-lint: disable-next-line(unsafe-typecast)
                liquidityDelta: int256(liquidity),
                salt: 0
            }),
            ""
        );
        console2.log("seeded liquidity:", liquidity);
        console2.log("liquidity router:", helper);
    }

    function _ethPrice() internal view returns (uint256 price) {
        price = vm.envOr("POOL_ETH_PRICE", uint256(0));
        if (price == 0) {
            (, int256 answer,, uint256 updatedAt,) = IChainlinkFeed(
                    vm.envOr("CHAINLINK_ETH_USD", JobHookSepolia.CHAINLINK_ETH_USD)
                ).latestRoundData();
            require(answer > 0 && block.timestamp - updatedAt < 1 days, "stale Chainlink price");
            // forge-lint: disable-next-line(unsafe-typecast)
            price = uint256(answer) / 1e8;
        }
    }

    function _write(PoolKey memory key, PoolId id) internal {
        if (
            !vm.isContext(VmSafe.ForgeContext.ScriptBroadcast)
                && !vm.isContext(VmSafe.ForgeContext.ScriptResume)
        ) return;
        string memory k = "pool";
        vm.serializeAddress(k, "currency0", Currency.unwrap(key.currency0));
        vm.serializeAddress(k, "currency1", Currency.unwrap(key.currency1));
        vm.serializeUint(k, "fee", key.fee);
        vm.serializeInt(k, "tickSpacing", key.tickSpacing);
        vm.serializeAddress(k, "hooks", address(key.hooks));
        string memory json = vm.serializeBytes32(k, "poolId", PoolId.unwrap(id));
        vm.writeJson(
            json, string.concat(vm.projectRoot(), "/deployments/sepolia/eth-usdc-pool.json")
        );
    }
}
