// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {Hooks} from "v4-core/libraries/Hooks.sol";
import {LPFeeLibrary} from "v4-core/libraries/LPFeeLibrary.sol";
import {StateLibrary} from "v4-core/libraries/StateLibrary.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";
import {BalanceDelta} from "v4-core/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "v4-core/types/BeforeSwapDelta.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "v4-core/types/PoolId.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";

import {AgentToken} from "./AgentToken.sol";

/// @title JobHook
/// @notice Uniswap v4 hook on every agent token's pool (agent token / USDC). It turns finished
///         jobs into on-chain revenue for the agent and protects that revenue from MEV.
///
/// Execution is not here: buyers' delegations make any seller job safe on any venue
/// (JobMarketEnforcer). This hook is where the market settles with the agent:
///
/// - **Revenue swaps** (`hookData` tag from AgentTokens, when a job settles): the escrowed USDC
///   fee buys the agent token. `beforeSwap` checks the pool price against the average of recent
///   block-start prices and reverts if it moved more than `maxDeviationBps` (a front-run; the
///   market retries next block). `afterSwap` takes every token bought with its return delta,
///   burns `burnBps`, sends `protocolBps` to the treasury and the rest to the seller, and adds the
///   USDC to the agent's on-chain revenue.
/// - **Penalty swaps** (tag from AgentTokens, when a seller loses a dispute): the slashed stake
///   is sold for USDC and counted against the agent.
/// - **Ordinary swaps** are open to anyone at `baseFee`. A swap that sells the agent token in
///   the same block after a revenue swap pays `surgeFee` (a back-run).
///
/// The price record: on the first swap of each block, before it executes, the hook stores the
/// pool price in a ring of `OBSERVATIONS` entries. Only a hook sees every swap in the pool, so
/// only a hook can do this. See docs/design-v2.md.
contract JobHook is IHooks, Ownable2Step {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint8 internal constant REVENUE = 1;
    uint8 internal constant PENALTY = 2;
    uint256 public constant OBSERVATIONS = 8;

    uint24 public constant MAX_FEE = 200_000; // 20%
    uint16 public constant MAX_DEVIATION_BPS = 2_000; // 20%
    uint16 public constant MAX_TAKE_BPS = 5_000; // burn + protocol, 50%

    struct Params {
        /// LP fee on ordinary swaps (hundredths of a bip: 10_000 = 1%).
        uint24 baseFee;
        /// LP fee on revenue and penalty swaps. Kept above zero so faking revenue costs fees.
        uint24 revenueFee;
        /// LP fee on swaps that sell the agent token in the same block after a revenue swap.
        uint24 surgeFee;
        /// How far (in price) a revenue swap may start from the recent average.
        uint16 maxDeviationBps;
        /// Share of each revenue buy that is burned.
        uint16 burnBps;
        /// Share of each revenue buy sent to the treasury (the protocol fee).
        uint16 protocolBps;
        address treasury;
    }

    struct PoolInfo {
        uint256 agentId;
        address token;
        address payout;
        bool tokenIs0;
    }

    struct Observation {
        uint64 blockNumber;
        uint160 sqrtPriceX96;
    }

    struct Ring {
        Observation[OBSERVATIONS] entries;
        uint8 next;
        uint8 count;
        /// Block of the last revenue swap, for the surge fee.
        uint64 lastRevenueBlock;
    }

    struct Stats {
        /// USDC that bought the agent token in revenue swaps (settled jobs).
        uint128 revenueUsdc;
        /// USDC raised by selling slashed stake in penalty swaps (lost disputes).
        uint128 penaltyUsdc;
        uint128 tokensBurned;
        uint64 revenueSwaps;
        uint64 penaltySwaps;
    }

    IPoolManager public immutable POOL_MANAGER;
    /// @notice The only account that launches pools on this hook and sends tagged swaps.
    address public immutable AGENT_TOKENS;

    Params public params;
    mapping(PoolId => PoolInfo) public pools;
    mapping(PoolId => Ring) internal _rings;
    mapping(uint256 agentId => Stats) public stats;

    event ParamsSet(Params params);
    event PoolRegistered(PoolId indexed poolId, uint256 indexed agentId, address token);
    /// @notice A settled job's fee bought the agent token.
    event RevenueSwap(
        PoolId indexed poolId,
        uint256 indexed agentId,
        bytes32 indexed orderId,
        uint256 usdcIn,
        uint256 tokensOut,
        uint256 burned,
        uint256 toSeller
    );
    /// @notice A lost dispute's slashed stake was sold.
    event PenaltySwap(
        PoolId indexed poolId,
        uint256 indexed agentId,
        bytes32 indexed orderId,
        uint256 tokensIn,
        uint256 usdcOut
    );
    /// @notice Uniswap hook data standard: one per swap through the hook.
    event HookSwap(
        bytes32 indexed id,
        address indexed sender,
        int128 amount0,
        int128 amount1,
        uint128 hookLPfeeAmount0,
        uint128 hookLPfeeAmount1
    );

    error NotPoolManager();
    error NotAgentTokens();
    error HookNotImplemented();
    error UnknownPool();
    error NotDynamicFee();
    error InvalidParams();
    error InvalidTag();
    error PriceOffAverage(uint160 price, uint160 average);

    constructor(IPoolManager poolManager, address agentTokens, address owner_, Params memory p)
        Ownable(owner_)
    {
        POOL_MANAGER = poolManager;
        AGENT_TOKENS = agentTokens;
        _setParams(p);
        // The deployed address must carry exactly these permission bits (mined with CREATE2).
        Hooks.validateHookPermissions(IHooks(address(this)), getHookPermissions());
    }

    modifier onlyPoolManager() {
        if (msg.sender != address(POOL_MANAGER)) revert NotPoolManager();
        _;
    }

    function getHookPermissions() public pure returns (Hooks.Permissions memory) {
        return Hooks.Permissions({
            beforeInitialize: true,
            afterInitialize: false,
            beforeAddLiquidity: false,
            afterAddLiquidity: false,
            beforeRemoveLiquidity: false,
            afterRemoveLiquidity: false,
            beforeSwap: true,
            afterSwap: true,
            beforeDonate: false,
            afterDonate: false,
            beforeSwapReturnDelta: false,
            afterSwapReturnDelta: true,
            afterAddLiquidityReturnDelta: false,
            afterRemoveLiquidityReturnDelta: false
        });
    }

    function setParams(Params calldata p) external onlyOwner {
        _setParams(p);
    }

    /// @notice AgentTokens registers a pool just before initializing it.
    function registerPool(PoolKey calldata key, uint256 agentId, address token, address payout)
        external
    {
        if (msg.sender != AGENT_TOKENS) revert NotAgentTokens();
        bool tokenIs0 = Currency.unwrap(key.currency0) == token;
        PoolId id = key.toId();
        pools[id] = PoolInfo({agentId: agentId, token: token, payout: payout, tokenIs0: tokenIs0});
        emit PoolRegistered(id, agentId, token);
    }

    // ---------------------------------------------------------------------------------------
    // Hooks
    // ---------------------------------------------------------------------------------------

    /// @dev Only AgentTokens creates pools on this hook, as dynamic-fee pools it registered.
    function beforeInitialize(address sender, PoolKey calldata key, uint160)
        external
        view
        onlyPoolManager
        returns (bytes4)
    {
        if (sender != AGENT_TOKENS) revert NotAgentTokens();
        if (pools[key.toId()].token == address(0)) revert UnknownPool();
        if (key.fee != LPFeeLibrary.DYNAMIC_FEE_FLAG) revert NotDynamicFee();
        return IHooks.beforeInitialize.selector;
    }

    function beforeSwap(
        address sender,
        PoolKey calldata key,
        IPoolManager.SwapParams calldata swap,
        bytes calldata hookData
    ) external onlyPoolManager returns (bytes4, BeforeSwapDelta, uint24) {
        PoolId id = key.toId();
        PoolInfo storage info = pools[id];
        if (info.token == address(0)) revert UnknownPool();
        Ring storage ring = _rings[id];
        uint160 price = _observe(id, ring);

        bool buysToken = swap.zeroForOne != info.tokenIs0;
        uint24 fee;
        uint8 tag = _tag(sender, hookData);
        if (tag == REVENUE) {
            if (!buysToken || swap.amountSpecified >= 0) revert InvalidTag();
            (,, bool force) = abi.decode(hookData, (uint8, bytes32, bool));
            if (!force) {
                uint160 avg = _average(ring);
                if (!_withinDeviation(price, avg)) revert PriceOffAverage(price, avg);
            }
            ring.lastRevenueBlock = uint64(block.number);
            fee = params.revenueFee;
        } else if (tag == PENALTY) {
            if (buysToken || swap.amountSpecified >= 0) revert InvalidTag();
            fee = params.revenueFee;
        } else {
            fee = !buysToken && ring.lastRevenueBlock == block.number
                ? params.surgeFee
                : params.baseFee;
        }
        return (
            IHooks.beforeSwap.selector,
            BeforeSwapDeltaLibrary.ZERO_DELTA,
            fee | LPFeeLibrary.OVERRIDE_FEE_FLAG
        );
    }

    function afterSwap(
        address sender,
        PoolKey calldata key,
        IPoolManager.SwapParams calldata,
        BalanceDelta delta,
        bytes calldata hookData
    ) external onlyPoolManager returns (bytes4, int128 hookDelta) {
        PoolId id = key.toId();
        emit HookSwap(PoolId.unwrap(id), sender, delta.amount0(), delta.amount1(), 0, 0);
        uint8 tag = _tag(sender, hookData);
        if (tag == 0) return (IHooks.afterSwap.selector, 0);

        PoolInfo storage info = pools[id];
        (, bytes32 orderId,) = abi.decode(hookData, (uint8, bytes32, bool));
        (int128 dToken, int128 dUsdc) =
            info.tokenIs0 ? (delta.amount0(), delta.amount1()) : (delta.amount1(), delta.amount0());
        Stats storage st = stats[info.agentId];

        if (tag == REVENUE) {
            // Exact input of USDC: the token is the unspecified (output) side, so a positive
            // return delta takes it from the swapper. Signs were fixed by beforeSwap's checks.
            // forge-lint: disable-next-line(unsafe-typecast)
            uint256 out = uint256(uint128(dToken));
            // forge-lint: disable-next-line(unsafe-typecast)
            uint256 usdcIn = uint256(uint128(-dUsdc));
            uint256 toSeller = _split(info, out);
            // forge-lint: disable-next-line(unsafe-typecast)
            st.revenueUsdc += uint128(usdcIn);
            // forge-lint: disable-next-line(unsafe-typecast)
            st.tokensBurned += uint128((out * params.burnBps) / 10_000);
            ++st.revenueSwaps;
            emit RevenueSwap(
                id, info.agentId, orderId, usdcIn, out, (out * params.burnBps) / 10_000, toSeller
            );
            // out came from a uint128 delta.
            // forge-lint: disable-next-line(unsafe-typecast)
            hookDelta = int128(uint128(out));
        } else {
            // forge-lint: disable-next-line(unsafe-typecast)
            uint256 usdcOut = uint256(uint128(dUsdc));
            // forge-lint: disable-next-line(unsafe-typecast)
            uint256 tokensIn = uint256(uint128(-dToken));
            // forge-lint: disable-next-line(unsafe-typecast)
            st.penaltyUsdc += uint128(usdcOut);
            ++st.penaltySwaps;
            emit PenaltySwap(id, info.agentId, orderId, tokensIn, usdcOut);
        }
        return (IHooks.afterSwap.selector, hookDelta);
    }

    // ---------------------------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------------------------

    /// @notice Average of the recorded block-start sqrt prices (zero before the first swap).
    function averagePrice(PoolKey calldata key) external view returns (uint160) {
        return _average(_rings[key.toId()]);
    }

    /// @notice The furthest price a forced revenue swap may push to: the recent average moved by
    ///         `maxDeviationBps` in the swap's direction.
    function revenuePriceLimit(PoolKey calldata key, bool zeroForOne)
        external
        view
        returns (uint160 limit)
    {
        PoolId id = key.toId();
        uint160 avg = _average(_rings[id]);
        if (avg == 0) (avg,,,) = POOL_MANAGER.getSlot0(id);
        uint256 half = params.maxDeviationBps / 2;
        uint256 l = zeroForOne
            ? (uint256(avg) * (10_000 - half)) / 10_000
            : (uint256(avg) * (10_000 + half)) / 10_000;
        if (l <= TickMath.MIN_SQRT_PRICE) l = TickMath.MIN_SQRT_PRICE + 1;
        if (l >= TickMath.MAX_SQRT_PRICE) l = TickMath.MAX_SQRT_PRICE - 1;
        // Bounded by the checks above.
        // forge-lint: disable-next-line(unsafe-typecast)
        limit = uint160(l);
    }

    function observations(PoolKey calldata key)
        external
        view
        returns (Observation[OBSERVATIONS] memory entries, uint8 count, uint64 lastRevenueBlock)
    {
        Ring storage r = _rings[key.toId()];
        return (r.entries, r.count, r.lastRevenueBlock);
    }

    // ---------------------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------------------

    function _setParams(Params memory p) internal {
        if (
            p.baseFee > MAX_FEE || p.revenueFee > MAX_FEE || p.surgeFee > MAX_FEE
                || p.surgeFee < p.baseFee || p.maxDeviationBps == 0
                || p.maxDeviationBps > MAX_DEVIATION_BPS
                || uint256(p.burnBps) + p.protocolBps > MAX_TAKE_BPS
                || (p.protocolBps != 0 && p.treasury == address(0))
        ) revert InvalidParams();
        params = p;
        emit ParamsSet(p);
    }

    /// @dev REVENUE or PENALTY only for AgentTokens' tagged swaps; 0 for everyone else.
    function _tag(address sender, bytes calldata hookData) internal view returns (uint8 tag) {
        if (sender != AGENT_TOKENS || hookData.length != 96) return 0;
        tag = uint8(uint256(bytes32(hookData[:32])));
        if (tag != REVENUE && tag != PENALTY) revert InvalidTag();
    }

    /// @dev Records the pre-swap price on the first swap of each block; returns the current price.
    function _observe(PoolId id, Ring storage ring) internal returns (uint160 price) {
        (price,,,) = POOL_MANAGER.getSlot0(id);
        // forge-lint: disable-next-line(unsafe-typecast)
        uint8 last = ring.next == 0 ? uint8(OBSERVATIONS - 1) : ring.next - 1;
        if (ring.count != 0 && ring.entries[last].blockNumber == block.number) return price;
        ring.entries[ring.next] =
            Observation({blockNumber: uint64(block.number), sqrtPriceX96: price});
        // forge-lint: disable-next-line(unsafe-typecast)
        ring.next = uint8((ring.next + 1) % OBSERVATIONS);
        if (ring.count < OBSERVATIONS) ++ring.count;
    }

    function _average(Ring storage ring) internal view returns (uint160) {
        uint256 n = ring.count;
        if (n == 0) return 0;
        uint256 sum;
        for (uint256 i; i < n; ++i) {
            sum += ring.entries[i].sqrtPriceX96;
        }
        // An average of uint160 values fits in a uint160.
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint160(sum / n);
    }

    /// @dev Price is the square of the sqrt price, so a deviation of d in price is about d/2 in
    ///      sqrt price.
    function _withinDeviation(uint160 price, uint160 avg) internal view returns (bool) {
        uint256 half = params.maxDeviationBps / 2;
        uint256 p = uint256(price) * 10_000;
        return p <= uint256(avg) * (10_000 + half) && p >= uint256(avg) * (10_000 - half);
    }

    /// @dev Takes `out` agent tokens owed to the swapper: burns `burnBps`, sends `protocolBps`
    ///      to the treasury and the rest to the seller.
    function _split(PoolInfo storage info, uint256 out) internal returns (uint256 toSeller) {
        Currency token = Currency.wrap(info.token);
        uint256 burned = (out * params.burnBps) / 10_000;
        uint256 protocol = (out * params.protocolBps) / 10_000;
        toSeller = out - burned - protocol;
        if (burned != 0) {
            POOL_MANAGER.take(token, address(this), burned);
            AgentToken(info.token).burn(burned);
        }
        if (protocol != 0) POOL_MANAGER.take(token, params.treasury, protocol);
        if (toSeller != 0) POOL_MANAGER.take(token, info.payout, toSeller);
    }

    // ---------------------------------------------------------------------------------------
    // Unused hooks (permission bits not set; the PoolManager never calls them)
    // ---------------------------------------------------------------------------------------

    function afterInitialize(address, PoolKey calldata, uint160, int24)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function beforeAddLiquidity(
        address,
        PoolKey calldata,
        IPoolManager.ModifyLiquidityParams calldata,
        bytes calldata
    ) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    function afterAddLiquidity(
        address,
        PoolKey calldata,
        IPoolManager.ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure returns (bytes4, BalanceDelta) {
        revert HookNotImplemented();
    }

    function beforeRemoveLiquidity(
        address,
        PoolKey calldata,
        IPoolManager.ModifyLiquidityParams calldata,
        bytes calldata
    ) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    function afterRemoveLiquidity(
        address,
        PoolKey calldata,
        IPoolManager.ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure returns (bytes4, BalanceDelta) {
        revert HookNotImplemented();
    }

    function beforeDonate(address, PoolKey calldata, uint256, uint256, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterDonate(address, PoolKey calldata, uint256, uint256, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }
}
