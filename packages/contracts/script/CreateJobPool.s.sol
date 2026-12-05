// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {FixedPoint96} from "v4-core/libraries/FixedPoint96.sol";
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

interface IWETH9 {
    function deposit() external payable;
}

/// @notice Creates the USDC/WETH job pool with JobHook (fee 0.3%, tick spacing 60) at the
///         Chainlink ETH/USD price, and optionally seeds liquidity in a ±POOL_RANGE_TICKS band.
///
///   forge script script/CreateJobPool.s.sol --rpc-url $SEPOLIA_RPC_URL --broadcast --skip-simulation --slow
///
/// Env: DEPLOYER_PRIVATE_KEY; JOBHOOK (default: deployments/sepolia/jobhook-contracts.json);
/// optional POOL_ETH_PRICE (whole USDC per ETH, instead of Chainlink), SEED_USDC (USDC base units
/// to add as liquidity; 0 = none, the default), POOL_RANGE_TICKS (default 6000, about ±80%),
/// LIQUIDITY_ROUTER (reuse a deployed PoolModifyLiquidityTest). Seeding wraps the ETH it needs.
///
/// Liquidity goes through v4-core's PoolModifyLiquidityTest helper, which is fine for a testnet
/// seed. A production pool would add liquidity through the v4 PositionManager instead.
contract CreateJobPool is Script {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint24 internal constant FEE = 3000;
    int24 internal constant TICK_SPACING = 60;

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
        uint256 seedUsdc = vm.envOr("SEED_USDC", uint256(0));
        if (seedUsdc != 0) _seed(manager, key, current, seedUsdc, vm.addr(pk));
        vm.stopBroadcast();

        console2.log("hook:", address(key.hooks));
        console2.log("pool id:");
        console2.logBytes32(PoolId.unwrap(id));
        _write(key, id);
    }

    /// @notice The job pool: USDC/WETH, 0.3%, tick spacing 60, with JobHook.
    function poolKey() public view returns (PoolKey memory) {
        address hook = vm.envOr("JOBHOOK", _deployedHook());
        require(hook != address(0), "set JOBHOOK or run DeployJobHook first");
        address usdc = vm.envOr("USDC", JobHookSepolia.USDC);
        address weth = vm.envOr("WETH", JobHookSepolia.WETH);
        require(usdc < weth, "expects USDC as currency0");
        return PoolKey({
            currency0: Currency.wrap(usdc),
            currency1: Currency.wrap(weth),
            fee: FEE,
            tickSpacing: TICK_SPACING,
            hooks: IHooks(hook)
        });
    }

    function _ethPrice() internal view returns (uint256 price) {
        price = vm.envOr("POOL_ETH_PRICE", uint256(0));
        if (price == 0) price = _chainlinkEthUsd();
    }

    /// @notice sqrtPriceX96 for USDC (6 decimals, currency0) / WETH (18 decimals, currency1) at
    ///         `ethUsd` whole USDC per ETH: price = 1e18 / (ethUsd * 1e6) WETH wei per USDC unit.
    function sqrtPriceForEthUsd(uint256 ethUsd) public pure returns (uint160) {
        require(ethUsd > 0 && ethUsd < 1e9, "bad ETH price");
        return uint160(Math.sqrt(FullMath.mulDiv(1e12, 1 << 192, ethUsd)));
    }

    struct Seed {
        int24 lower;
        int24 upper;
        uint256 liquidity;
        uint256 wethNeeded;
    }

    /// @dev Liquidity that uses `seedUsdc` of currency0 across ±POOL_RANGE_TICKS around the
    ///      current price, and the WETH it pairs with (plus 1% headroom).
    function seedAmounts(uint160 sqrtPrice, uint256 seedUsdc) public view returns (Seed memory p) {
        int24 range = int24(int256(vm.envOr("POOL_RANGE_TICKS", uint256(6000))));
        int24 tick = TickMath.getTickAtSqrtPrice(sqrtPrice);
        p.lower = ((tick - range) / TICK_SPACING) * TICK_SPACING;
        p.upper = ((tick + range) / TICK_SPACING) * TICK_SPACING;
        uint160 sqrtA = TickMath.getSqrtPriceAtTick(p.lower);
        uint160 sqrtB = TickMath.getSqrtPriceAtTick(p.upper);
        p.liquidity = FullMath.mulDiv(
            FullMath.mulDiv(seedUsdc, sqrtPrice, FixedPoint96.Q96), sqrtB, sqrtB - sqrtPrice
        );
        p.wethNeeded = FullMath.mulDiv(p.liquidity, sqrtPrice - sqrtA, FixedPoint96.Q96) * 101 / 100;
    }

    function _seed(
        IPoolManager manager,
        PoolKey memory key,
        uint160 sqrtPrice,
        uint256 seedUsdc,
        address lp
    ) internal {
        Seed memory p = seedAmounts(sqrtPrice, seedUsdc);
        address helper = vm.envOr("LIQUIDITY_ROUTER", address(0));
        if (helper == address(0)) helper = address(new PoolModifyLiquidityTest(manager));
        _fundAndApprove(key, helper, lp, seedUsdc, p.wethNeeded);
        PoolModifyLiquidityTest(helper)
            .modifyLiquidity(
                key,
                IPoolManager.ModifyLiquidityParams({
                    tickLower: p.lower,
                    tickUpper: p.upper,
                    // Fits: bounded by seedUsdc, itself bounded by the LP's USDC balance.
                    // forge-lint: disable-next-line(unsafe-typecast)
                    liquidityDelta: int256(p.liquidity),
                    salt: 0
                }),
                ""
            );
        console2.log("seeded liquidity:", p.liquidity);
        console2.log("liquidity router:", helper);
    }

    function _fundAndApprove(
        PoolKey memory key,
        address helper,
        address lp,
        uint256 usdc,
        uint256 weth
    ) internal {
        address wethToken = Currency.unwrap(key.currency1);
        uint256 have = IERC20(wethToken).balanceOf(lp);
        if (have < weth) IWETH9(wethToken).deposit{value: weth - have}();
        IERC20(Currency.unwrap(key.currency0)).approve(helper, usdc);
        IERC20(wethToken).approve(helper, weth);
    }

    function _chainlinkEthUsd() internal view returns (uint256) {
        (, int256 answer,, uint256 updatedAt,) = IChainlinkFeed(
                vm.envOr("CHAINLINK_ETH_USD", JobHookSepolia.CHAINLINK_ETH_USD)
            ).latestRoundData();
        require(answer > 0 && block.timestamp - updatedAt < 1 days, "stale Chainlink price");
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint256(answer) / 1e8;
    }

    function _deployedHook() internal view returns (address) {
        string memory path =
            string.concat(vm.projectRoot(), "/deployments/sepolia/jobhook-contracts.json");
        if (!vm.exists(path)) return address(0);
        return vm.parseJsonAddress(vm.readFile(path), ".JobHook");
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
            json, string.concat(vm.projectRoot(), "/deployments/sepolia/jobhook-pool.json")
        );
    }
}
