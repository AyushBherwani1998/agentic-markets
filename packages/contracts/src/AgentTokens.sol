// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "v4-core/interfaces/callback/IUnlockCallback.sol";
import {FullMath} from "v4-core/libraries/FullMath.sol";
import {LPFeeLibrary} from "v4-core/libraries/LPFeeLibrary.sol";
import {StateLibrary} from "v4-core/libraries/StateLibrary.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";
import {BalanceDelta} from "v4-core/types/BalanceDelta.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "v4-core/types/PoolId.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";

import {AgentToken} from "./AgentToken.sol";
import {IAgentTokens} from "./interfaces/IJobMarket.sol";

interface IJobMarketSellers {
    function sellerOf(address account) external view returns (bool registered, uint256 agentId);
}

interface IJobHookPools {
    function registerPool(PoolKey calldata key, uint256 agentId, address token, address payout)
        external;

    function revenuePriceLimit(PoolKey calldata key, bool zeroForOne)
        external
        view
        returns (uint160);
}

/// @title AgentTokens
/// @notice Launches each seller's agent token with an open Uniswap v4 pool against USDC that uses
///         JobHook, and runs the market's revenue and penalty swaps through it.
///
/// **Launch.** A registered seller calls `launch`: a fixed supply of `AgentToken` is minted,
/// `POOL_SHARE_BPS` of it goes into the pool as single-sided liquidity starting at the launch
/// price (so buying needs no USDC seeded, and the liquidity is locked here for good), and the rest
/// goes to the seller, to stake in JobMarket. The pool is a dynamic-fee pool; anyone can trade it
/// or add liquidity.
///
/// **Revenue swaps.** When a job settles, JobMarket hands the escrowed USDC fee to `buyback`,
/// which swaps it into the agent token with JobHook's revenue tag. The hook checks the price, takes
/// the tokens bought with its return delta, burns part and pays the rest to the seller.
///
/// **Penalty swaps.** When a seller loses a dispute, JobMarket hands the slashed stake to
/// `penaltySell`, which sells it for USDC with the penalty tag and returns the USDC.
///
/// **LP fees** on the locked launch liquidity go to the seller (`collectFees`, callable by anyone).
contract AgentTokens is IAgentTokens, IUnlockCallback, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint8 internal constant REVENUE = 1;
    uint8 internal constant PENALTY = 2;
    uint8 internal constant ACTION_LAUNCH = 1;
    uint8 internal constant ACTION_SWAP = 2;
    uint8 internal constant ACTION_COLLECT = 3;

    uint256 public constant SUPPLY = 1_000_000_000e18;
    /// @notice Share of the supply put into the pool at launch; the rest goes to the seller.
    uint16 public constant POOL_SHARE_BPS = 9_000;
    int24 public constant TICK_SPACING = 200;
    // Rounds toward zero to the tick spacing, on purpose.
    // forge-lint: disable-next-line(divide-before-multiply)
    int24 internal constant MAX_USABLE_TICK = (TickMath.MAX_TICK / TICK_SPACING) * TICK_SPACING;

    struct Agent {
        address token;
        address payout;
        bool tokenIs0;
        int24 tickLower;
        int24 tickUpper;
    }

    IPoolManager public immutable POOL_MANAGER;
    IERC20 public immutable USDC;
    address public immutable MARKET;
    /// @notice Launch tick when the agent token is currency0 (USDC per token, raw units). Mirrored
    ///         when the token is currency1. Multiple of `TICK_SPACING`.
    int24 public immutable LAUNCH_TICK;
    address internal immutable DEPLOYER;

    IHooks public hook;
    /// @notice JobMandates, which buys back streamed mandate fees like the market does.
    address public mandates;
    mapping(uint256 agentId => Agent) internal _agents;

    event HookSet(address indexed hook);
    event MandatesSet(address indexed mandates);
    event AgentLaunched(
        uint256 indexed agentId,
        address indexed token,
        PoolId indexed poolId,
        address payout,
        uint256 poolTokens,
        uint256 sellerTokens
    );
    event Buyback(uint256 indexed agentId, bytes32 indexed orderId, uint256 usdcSpent);
    event PenaltySale(
        uint256 indexed agentId, bytes32 indexed orderId, uint256 tokensSold, uint256 usdcOut
    );
    event FeesCollected(uint256 indexed agentId, uint256 usdc, uint256 tokens);

    error ZeroAddress();
    error AlreadySet();
    error NotDeployer();
    error NotMarket();
    error NotPoolManager();
    error NotSeller();
    error AlreadyLaunched();
    error NotLaunched();
    error HookNotSet();
    error BadLaunchTick();

    struct SwapJob {
        PoolKey key;
        bool zeroForOne;
        uint256 amountIn;
        uint160 priceLimit;
        bytes hookData;
        address payout;
    }

    constructor(IPoolManager poolManager, IERC20 usdc, address market, int24 launchTick) {
        if (
            address(poolManager) == address(0) || address(usdc) == address(0)
                || market == address(0)
        ) {
            revert ZeroAddress();
        }
        if (
            launchTick % TICK_SPACING != 0 || launchTick <= -MAX_USABLE_TICK
                || launchTick >= MAX_USABLE_TICK
        ) revert BadLaunchTick();
        POOL_MANAGER = poolManager;
        USDC = usdc;
        MARKET = market;
        LAUNCH_TICK = launchTick;
        DEPLOYER = msg.sender;
    }

    /// @notice Sets JobHook once (it is deployed after this contract, at a mined address).
    function setHook(IHooks hook_) external {
        if (msg.sender != DEPLOYER) revert NotDeployer();
        if (address(hook_) == address(0)) revert ZeroAddress();
        if (address(hook) != address(0)) revert AlreadySet();
        hook = hook_;
        emit HookSet(address(hook_));
    }

    /// @notice Sets JobMandates once (it is deployed after this contract).
    function setMandates(address mandates_) external {
        if (msg.sender != DEPLOYER) revert NotDeployer();
        if (mandates_ == address(0)) revert ZeroAddress();
        if (mandates != address(0)) revert AlreadySet();
        mandates = mandates_;
        emit MandatesSet(mandates_);
    }

    // ---------------------------------------------------------------------------------------
    // Launch
    // ---------------------------------------------------------------------------------------

    /// @notice Launches the caller's agent token and its JobHook pool. The caller must be the
    ///         seller registered on JobMarket for `agentId`.
    function launch(uint256 agentId, string calldata name, string calldata symbol)
        external
        nonReentrant
        returns (address token)
    {
        if (address(hook) == address(0)) revert HookNotSet();
        (bool registered, uint256 id) = IJobMarketSellers(MARKET).sellerOf(msg.sender);
        if (!registered || id != agentId) revert NotSeller();
        if (_agents[agentId].token != address(0)) revert AlreadyLaunched();

        token = address(
            new AgentToken{salt: bytes32(agentId)}(name, symbol, agentId, SUPPLY, address(this))
        );
        PoolId poolId = _createPool(agentId, token);
        uint256 paid = abi.decode(
            POOL_MANAGER.unlock(
                abi.encode(ACTION_LAUNCH, abi.encode(agentId, (SUPPLY * POOL_SHARE_BPS) / 10_000))
            ),
            (uint256)
        );
        uint256 sellerTokens = SUPPLY - paid;
        IERC20(token).safeTransfer(msg.sender, sellerTokens);
        emit AgentLaunched(agentId, token, poolId, msg.sender, paid, sellerTokens);
    }

    /// @dev Records the agent, registers its pool with the hook and initializes it at the launch
    ///      price, at the edge of the single-sided range.
    function _createPool(uint256 agentId, address token) internal returns (PoolId) {
        bool tokenIs0 = token < address(USDC);
        (int24 lower, int24 upper) =
            tokenIs0 ? (LAUNCH_TICK, MAX_USABLE_TICK) : (-MAX_USABLE_TICK, -LAUNCH_TICK);
        Agent storage a = _agents[agentId];
        a.token = token;
        a.payout = msg.sender;
        a.tokenIs0 = tokenIs0;
        a.tickLower = lower;
        a.tickUpper = upper;
        PoolKey memory key = _key(a);
        IJobHookPools(address(hook)).registerPool(key, agentId, token, msg.sender);
        POOL_MANAGER.initialize(key, TickMath.getSqrtPriceAtTick(tokenIs0 ? lower : upper));
        return key.toId();
    }

    // ---------------------------------------------------------------------------------------
    // Market swaps
    // ---------------------------------------------------------------------------------------

    /// @inheritdoc IAgentTokens
    function buyback(uint256 agentId, bytes32 orderId, uint256 usdcAmount, bool force)
        external
        nonReentrant
        returns (uint256 spent)
    {
        if (msg.sender != MARKET && (msg.sender != mandates || mandates == address(0))) {
            revert NotMarket();
        }
        Agent storage a = _launched(agentId);
        PoolKey memory key = _key(a);
        bool zeroForOne = !a.tokenIs0; // sell USDC for the token
        uint160 limit = zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1;
        if (force) {
            limit = IJobHookPools(address(hook)).revenuePriceLimit(key, zeroForOne);
            (uint160 price,,,) = POOL_MANAGER.getSlot0(key.toId());
            // Already past the limit: nothing can be bought now; the market pays USDC instead.
            if (zeroForOne ? limit >= price : limit <= price) return 0;
        }
        USDC.safeTransferFrom(msg.sender, address(this), usdcAmount);
        spent = _swap(
            SwapJob({
                key: key,
                zeroForOne: zeroForOne,
                amountIn: usdcAmount,
                priceLimit: limit,
                hookData: abi.encode(REVENUE, orderId, force),
                payout: a.payout
            })
        );
        if (spent < usdcAmount) USDC.safeTransfer(msg.sender, usdcAmount - spent);
        emit Buyback(agentId, orderId, spent);
    }

    /// @inheritdoc IAgentTokens
    function penaltySell(uint256 agentId, bytes32 orderId, uint256 tokenAmount)
        external
        nonReentrant
        returns (uint256 usdcOut, uint256 unsold)
    {
        if (msg.sender != MARKET) revert NotMarket();
        Agent storage a = _launched(agentId);
        IERC20 token = IERC20(a.token);
        token.safeTransferFrom(msg.sender, address(this), tokenAmount);
        uint256 before = USDC.balanceOf(address(this));
        bool zeroForOne = a.tokenIs0; // sell the token for USDC
        uint256 sold = _swap(
            SwapJob({
                key: _key(a),
                zeroForOne: zeroForOne,
                amountIn: tokenAmount,
                priceLimit: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1,
                hookData: abi.encode(PENALTY, orderId, false),
                payout: address(this)
            })
        );
        // The pool ran out of USDC before selling everything: hand the rest back (burning it
        // would reward holders for the seller's loss).
        unsold = tokenAmount - sold;
        if (unsold != 0) token.safeTransfer(msg.sender, unsold);
        usdcOut = USDC.balanceOf(address(this)) - before;
        if (usdcOut != 0) USDC.safeTransfer(msg.sender, usdcOut);
        emit PenaltySale(agentId, orderId, sold, usdcOut);
    }

    /// @notice Sends the LP fees earned by the locked launch liquidity to the seller.
    function collectFees(uint256 agentId) external nonReentrant {
        _launched(agentId);
        POOL_MANAGER.unlock(abi.encode(ACTION_COLLECT, abi.encode(agentId)));
    }

    // ---------------------------------------------------------------------------------------
    // Pool manager callback
    // ---------------------------------------------------------------------------------------

    /// @inheritdoc IUnlockCallback
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(POOL_MANAGER)) revert NotPoolManager();
        (uint8 action, bytes memory payload) = abi.decode(data, (uint8, bytes));
        if (action == ACTION_SWAP) return abi.encode(_onSwap(abi.decode(payload, (SwapJob))));
        if (action == ACTION_LAUNCH) {
            (uint256 agentId, uint256 amount) = abi.decode(payload, (uint256, uint256));
            return abi.encode(_onLaunch(agentId, amount));
        }
        _onCollect(abi.decode(payload, (uint256)));
        return "";
    }

    function _onLaunch(uint256 agentId, uint256 amount) internal returns (uint256 paid) {
        Agent storage a = _agents[agentId];
        uint160 sa = TickMath.getSqrtPriceAtTick(a.tickLower);
        uint160 sb = TickMath.getSqrtPriceAtTick(a.tickUpper);
        // Single-sided: the price sits at the range's edge, so only the agent token is needed.
        uint256 liquidity = a.tokenIs0
            ? FullMath.mulDiv(amount, FullMath.mulDiv(sa, sb, 1 << 96), sb - sa)
            : FullMath.mulDiv(amount, 1 << 96, sb - sa);
        (BalanceDelta delta,) = POOL_MANAGER.modifyLiquidity(
            _key(a),
            IPoolManager.ModifyLiquidityParams({
                tickLower: a.tickLower,
                tickUpper: a.tickUpper,
                // forge-lint: disable-next-line(unsafe-typecast)
                liquidityDelta: int256(liquidity),
                salt: bytes32(0)
            }),
            ""
        );
        int128 owed = a.tokenIs0 ? delta.amount0() : delta.amount1();
        // forge-lint: disable-next-line(unsafe-typecast)
        paid = uint256(uint128(-owed));
        _pay(Currency.wrap(a.token), paid);
    }

    function _onSwap(SwapJob memory job) internal returns (uint256 spent) {
        BalanceDelta delta = POOL_MANAGER.swap(
            job.key,
            IPoolManager.SwapParams({
                zeroForOne: job.zeroForOne,
                // forge-lint: disable-next-line(unsafe-typecast)
                amountSpecified: -int256(job.amountIn),
                sqrtPriceLimitX96: job.priceLimit
            }),
            job.hookData
        );
        (Currency cIn, Currency cOut) = job.zeroForOne
            ? (job.key.currency0, job.key.currency1)
            : (job.key.currency1, job.key.currency0);
        (int128 dIn, int128 dOut) =
            job.zeroForOne ? (delta.amount0(), delta.amount1()) : (delta.amount1(), delta.amount0());
        // forge-lint: disable-next-line(unsafe-typecast)
        spent = dIn < 0 ? uint256(uint128(-dIn)) : 0;
        if (spent != 0) _pay(cIn, spent);
        // Revenue swaps: JobHook takes the output with its return delta, so normally nothing is
        // left. Anything that is goes to `payout` (the seller, or this contract for a penalty).
        // forge-lint: disable-next-line(unsafe-typecast)
        if (dOut > 0) POOL_MANAGER.take(cOut, job.payout, uint256(uint128(dOut)));
    }

    function _onCollect(uint256 agentId) internal {
        Agent storage a = _agents[agentId];
        (BalanceDelta delta,) = POOL_MANAGER.modifyLiquidity(
            _key(a),
            IPoolManager.ModifyLiquidityParams({
                tickLower: a.tickLower, tickUpper: a.tickUpper, liquidityDelta: 0, salt: bytes32(0)
            }),
            ""
        );
        PoolKey memory key = _key(a);
        int128 d0 = delta.amount0();
        int128 d1 = delta.amount1();
        // forge-lint: disable-next-line(unsafe-typecast)
        if (d0 > 0) POOL_MANAGER.take(key.currency0, a.payout, uint256(uint128(d0)));
        // forge-lint: disable-next-line(unsafe-typecast)
        if (d1 > 0) POOL_MANAGER.take(key.currency1, a.payout, uint256(uint128(d1)));
        (int128 dUsdc, int128 dToken) = a.tokenIs0 ? (d1, d0) : (d0, d1);
        emit FeesCollected(
            agentId,
            // forge-lint: disable-next-line(unsafe-typecast)
            dUsdc > 0 ? uint256(uint128(dUsdc)) : 0,
            // forge-lint: disable-next-line(unsafe-typecast)
            dToken > 0 ? uint256(uint128(dToken)) : 0
        );
    }

    // ---------------------------------------------------------------------------------------
    // Views and internals
    // ---------------------------------------------------------------------------------------

    /// @inheritdoc IAgentTokens
    function tokenOf(uint256 agentId) external view returns (address) {
        return _agents[agentId].token;
    }

    function getAgent(uint256 agentId) external view returns (Agent memory) {
        return _agents[agentId];
    }

    /// @notice The agent's JobHook pool key (zero values if it hasn't launched).
    function poolKey(uint256 agentId) external view returns (PoolKey memory) {
        Agent storage a = _agents[agentId];
        if (a.token == address(0)) {
            return
                PoolKey(
                    Currency.wrap(address(0)), Currency.wrap(address(0)), 0, 0, IHooks(address(0))
                );
        }
        return _key(a);
    }

    function _launched(uint256 agentId) internal view returns (Agent storage a) {
        a = _agents[agentId];
        if (a.token == address(0)) revert NotLaunched();
    }

    function _key(Agent storage a) internal view returns (PoolKey memory) {
        (address c0, address c1) = a.tokenIs0 ? (a.token, address(USDC)) : (address(USDC), a.token);
        return PoolKey({
            currency0: Currency.wrap(c0),
            currency1: Currency.wrap(c1),
            fee: LPFeeLibrary.DYNAMIC_FEE_FLAG,
            tickSpacing: TICK_SPACING,
            hooks: hook
        });
    }

    function _swap(SwapJob memory job) internal returns (uint256 spent) {
        spent = abi.decode(POOL_MANAGER.unlock(abi.encode(ACTION_SWAP, abi.encode(job))), (uint256));
    }

    function _pay(Currency currency, uint256 amount) internal {
        POOL_MANAGER.sync(currency);
        IERC20(Currency.unwrap(currency)).safeTransfer(address(POOL_MANAGER), amount);
        POOL_MANAGER.settle();
    }
}
