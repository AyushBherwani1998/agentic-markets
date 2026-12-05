// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Currency} from "v4-core/types/Currency.sol";

import {JobHookRecords} from "./JobHookRecords.sol";
import {SellerVerifier} from "./SellerVerifier.sol";
import {IJobMarket, IJobMarketRouter} from "./interfaces/IJobMarket.sol";
import {IPermissionedRegistry} from "./interfaces/ens/IENSv2.sol";

/// @title JobMarket
/// @notice Sellers, orders, fee escrow, settlement and disputes for JobHook.
///
/// **Sellers** register with their ERC-8004 agentId and their own ENSv2 `.eth` name, after
/// `SellerVerifier` checks the name, its resolver and executor registry, and the market locks a bond. They list one
/// service, a limit order, with a fee in basis points.
///
/// **Orders.** A buyer's smart account creates an order for a seller: exact `amountIn` of
/// `tokenIn` for at least `minAmountOut` of `tokenOut` before `deadline`, filled only by the
/// buyer's executor (pinned by its ENS subname token) and paid from the buyer's ERC-7710
/// delegation (pinned by its hash). JobRouter redeems the delegation, escrows the fee here and
/// swaps through the job pool; JobHook checks the swap and calls `onFill`.
///
/// **Settlement.** The fee stays in escrow for a challenge window that shortens once the seller
/// has enough settled jobs. After the window anyone can `settle`. Inside it the buyer can open a
/// bonded dispute; the dispute resolver (a DisputeModule, or a trusted account until one exists)
/// rules for either side, slashing the seller's bond when the buyer wins. If nobody rules in
/// time, the buyer gets the fee and bond back and nobody is slashed.
///
/// **Payouts are pulled.** Fees, refunds, bonds and slashes are credited to the recipient and
/// withdrawn with `claim`, so one failing transfer can't block anyone else.
///
/// **Score records.** After each settled or lost job the market writes `jobhook.fills`,
/// `jobhook.disputes` and `jobhook.score` to the seller's ENS name through `JobHookRecords`.
///
/// See docs/design.md, sections 5.1 to 5.6.
contract JobMarket is IJobMarketRouter, Ownable2Step, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ---------------------------------------------------------------------------------------
    // Types
    // ---------------------------------------------------------------------------------------

    struct Deps {
        /// Seller bonds and dispute bonds (Circle USDC on Sepolia).
        IERC20 bondToken;
        /// Identity and ENS checks run at registration.
        SellerVerifier verifier;
        /// Writer of the `jobhook.*` score records.
        JobHookRecords records;
    }

    struct Config {
        /// Bond locked at registration; a seller below it is inactive until it tops up.
        uint128 minBond;
        /// Bond a buyer posts to open a dispute (in the bond token).
        uint128 disputeBond;
        /// Highest fee a seller may list.
        uint16 maxFeeBps;
        /// Challenge window for sellers with fewer than `trustedAfter` settled jobs.
        uint32 windowNew;
        /// Challenge window once the seller has `trustedAfter` settled jobs.
        uint32 windowTrusted;
        uint32 trustedAfter;
        /// How long the dispute resolver has to rule before the default applies.
        uint32 disputeTimeout;
        /// Wait between `requestExit` and `withdrawBond`.
        uint32 exitDelay;
    }

    struct Seller {
        address account;
        uint16 feeBps;
        bool listed;
        /// Delisted by the owner (governance); the seller can still exit.
        bool delisted;
        uint64 exitAt;
        uint128 bond;
        uint32 settledJobs;
        uint32 disputesLost;
        /// Orders that are open, filled or disputed. A seller can't withdraw while any remain.
        uint32 activeOrders;
        address resolver;
        address executorRegistry;
        string label;
    }

    struct Order {
        address buyer;
        uint64 deadline;
        OrderStatus status;
        bool feeFunded;
        address executor;
        uint64 filledAt;
        address tokenIn;
        uint64 challengeEnds;
        address tokenOut;
        uint64 disputeEnds;
        uint128 amountIn;
        uint128 minAmountOut;
        uint128 fee;
        uint128 amountOut;
        uint128 disputeBond;
        uint256 agentId;
        uint256 executorTokenId;
        bytes32 termsHash;
        bytes32 delegationHash;
    }

    struct CreateOrderParams {
        uint256 agentId;
        /// The buyer's executor smart account, owner of `executorTokenId`.
        address executor;
        /// Token id of `<label>.<seller>.eth` in the seller's executor registry, read after the
        /// buyer's revoke right was granted (granting regenerates it).
        uint256 executorTokenId;
        address tokenIn;
        address tokenOut;
        uint128 amountIn;
        uint128 minAmountOut;
        uint64 deadline;
        /// `DelegationManager.getDelegationHash` of the buyer's root delegation.
        bytes32 delegationHash;
        /// Upper bound on the fee, in `tokenIn`: protects the buyer from a fee change.
        uint128 maxFee;
    }

    // ---------------------------------------------------------------------------------------
    // Constants and immutables
    // ---------------------------------------------------------------------------------------

    uint16 public constant MAX_FEE_BPS_CAP = 1_000; // 10%
    uint64 public constant MAX_ORDER_DURATION = 30 days;
    uint32 public constant MIN_WINDOW = 10 minutes;
    uint32 public constant MAX_WINDOW = 30 days;

    IERC20 public immutable BOND_TOKEN;
    SellerVerifier public immutable VERIFIER;
    JobHookRecords public immutable RECORDS;

    // ---------------------------------------------------------------------------------------
    // Storage
    // ---------------------------------------------------------------------------------------

    /// @inheritdoc IJobMarketRouter
    address public hook;
    address public router;
    address public disputeResolver;
    Config public config;

    mapping(uint256 agentId => Seller) internal _sellers;
    /// @dev agentId + 1 (0 = not a seller), so agentId 0 is usable.
    mapping(address account => uint256) internal _sellerKey;
    mapping(bytes32 orderId => Order) internal _orders;
    mapping(address buyer => uint256) public nonces;
    /// @notice Credited payouts, withdrawn with `claim`.
    mapping(address token => mapping(address account => uint256)) public claimable;

    // ---------------------------------------------------------------------------------------
    // Events
    // ---------------------------------------------------------------------------------------

    event HookSet(address indexed hook);
    event RouterSet(address indexed router);
    event DisputeResolverSet(address indexed resolver);
    event ConfigSet(Config config);

    event SellerRegistered(
        uint256 indexed agentId,
        address indexed account,
        string label,
        address resolver,
        address executorRegistry,
        uint128 bond
    );
    event ServiceListed(uint256 indexed agentId, uint16 feeBps);
    event ServiceUnlisted(uint256 indexed agentId);
    event BondAdded(uint256 indexed agentId, uint128 amount, uint128 bond);
    event ExitRequested(uint256 indexed agentId, uint64 exitAt);
    event BondWithdrawn(uint256 indexed agentId, address indexed account, uint128 amount);
    event SellerDelisted(uint256 indexed agentId, string reason);
    event SellerRelisted(uint256 indexed agentId);
    event ScoreRecordsFailed(uint256 indexed agentId);

    event OrderCreated(
        bytes32 indexed orderId,
        uint256 indexed agentId,
        address indexed buyer,
        address executor,
        uint256 executorTokenId,
        bytes32 termsHash,
        bytes32 delegationHash,
        uint128 fee
    );
    event OrderCancelled(bytes32 indexed orderId);
    event OrderExpired(bytes32 indexed orderId);
    event FeeDeposited(bytes32 indexed orderId, address token, uint128 fee);
    event OrderFilled(
        bytes32 indexed orderId, uint256 amountIn, uint256 amountOut, uint64 challengeEnds
    );
    event OrderSettled(bytes32 indexed orderId, uint256 indexed agentId, uint128 fee);
    event DisputeOpened(
        bytes32 indexed orderId, address indexed buyer, uint128 bond, bytes32 evidenceHash
    );
    event DisputeResolved(bytes32 indexed orderId, bool buyerWins, uint128 slashed, bool byDefault);
    event Claimed(address indexed token, address indexed account, uint256 amount);

    // ---------------------------------------------------------------------------------------
    // Errors
    // ---------------------------------------------------------------------------------------

    error ZeroAddress();
    error AlreadySet();
    error InvalidConfig();
    error NotHook();
    error NotRouter();
    error NotDisputeResolver();
    error NotBuyer();
    error NotSeller();
    error AlreadySeller();
    error AgentIdTaken(uint256 agentId);
    error FeeTooHigh(uint16 feeBps);
    error SellerNotActive(uint256 agentId);
    error Exiting();
    error NotExiting();
    error ExitNotReady(uint64 exitAt, uint32 activeOrders);
    error InvalidOrder();
    error ExecutorNotOwner();
    error FeeAboveMax(uint256 fee, uint128 maxFee);
    error WrongStatus(OrderStatus status);
    error AlreadyFunded();
    error FeeNotFunded();
    error FillMismatch();
    error NotExpired();
    error WindowOpen(uint64 challengeEnds);
    error WindowClosed(uint64 challengeEnds);
    error DisputeOpen(uint64 disputeEnds);
    error DisputeExpired(uint64 disputeEnds);
    error TransferShortfall(uint256 expected, uint256 received);
    error NothingToClaim();

    // ---------------------------------------------------------------------------------------
    // Setup
    // ---------------------------------------------------------------------------------------

    constructor(address owner_, Deps memory deps, Config memory config_) Ownable(owner_) {
        if (
            address(deps.bondToken) == address(0) || address(deps.verifier) == address(0)
                || address(deps.records) == address(0)
        ) revert ZeroAddress();
        // The verifier's records-writer check must be about the writer this market uses.
        if (deps.verifier.RECORDS() != address(deps.records)) revert InvalidConfig();
        BOND_TOKEN = deps.bondToken;
        VERIFIER = deps.verifier;
        RECORDS = deps.records;
        _setConfig(config_);
        disputeResolver = owner_;
        emit DisputeResolverSet(owner_);
    }

    /// @notice Sets the hook once. The hook's constructor fixes this market, so they deploy as a pair.
    function setHook(address hook_) external onlyOwner {
        if (hook_ == address(0)) revert ZeroAddress();
        if (hook != address(0)) revert AlreadySet();
        hook = hook_;
        emit HookSet(hook_);
    }

    /// @notice Sets the router once. The hook only accepts swaps from the router it was built with.
    function setRouter(address router_) external onlyOwner {
        if (router_ == address(0)) revert ZeroAddress();
        if (router != address(0)) revert AlreadySet();
        router = router_;
        emit RouterSet(router_);
    }

    /// @notice The account (or DisputeModule) that rules on disputes.
    function setDisputeResolver(address resolver) external onlyOwner {
        if (resolver == address(0)) revert ZeroAddress();
        disputeResolver = resolver;
        emit DisputeResolverSet(resolver);
    }

    /// @notice Changes market parameters. Fills already made keep their challenge window;
    ///         raising `minBond` makes sellers below it inactive until they top up.
    function setConfig(Config calldata config_) external onlyOwner {
        _setConfig(config_);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    /// @notice Governance delist: the seller can't take new orders or fills. Open orders fail at
    ///         the hook; filled ones still settle or go to dispute.
    function delistSeller(uint256 agentId, string calldata reason) external onlyOwner {
        Seller storage s = _seller(agentId);
        s.delisted = true;
        emit SellerDelisted(agentId, reason);
    }

    function relistSeller(uint256 agentId) external onlyOwner {
        Seller storage s = _seller(agentId);
        s.delisted = false;
        emit SellerRelisted(agentId);
    }

    // ---------------------------------------------------------------------------------------
    // Sellers
    // ---------------------------------------------------------------------------------------

    /// @notice Registers the caller as a seller and locks `config.minBond` of the bond token
    ///         (approve it first). `SellerVerifier.verify` must pass for the caller (identity,
    ///         name, resolver roles, ENSIP-25 link, executor registry; docs/design.md section 5.1).
    ///         Then resets the `jobhook.*` records the seller could have planted at deployment.
    function registerSeller(
        uint256 agentId,
        string calldata label,
        address resolver,
        address executorRegistry
    ) external whenNotPaused nonReentrant {
        if (_sellerKey[msg.sender] != 0) revert AlreadySeller();
        if (_sellers[agentId].account != address(0)) revert AgentIdTaken(agentId);
        VERIFIER.verify(msg.sender, agentId, label, resolver, executorRegistry);

        uint128 bond = config.minBond;
        _pull(BOND_TOKEN, msg.sender, bond);

        Seller storage s = _sellers[agentId];
        s.account = msg.sender;
        s.bond = bond;
        s.resolver = resolver;
        s.executorRegistry = executorRegistry;
        s.label = label;
        _sellerKey[msg.sender] = agentId + 1;

        // Must succeed: the verifier checked JobHookRecords' role on this resolver.
        (string[] memory keys, string[] memory values) = _scoreRecords(0, 0);
        RECORDS.writeRecords(resolver, _dnsName(label), keys, values);

        emit SellerRegistered(agentId, msg.sender, label, resolver, executorRegistry, bond);
    }

    /// @notice Lists (or re-prices) the seller's limit-order service.
    function listService(uint16 feeBps) external whenNotPaused {
        (uint256 agentId, Seller storage s) = _callerSeller();
        if (s.exitAt != 0) revert Exiting();
        if (feeBps > config.maxFeeBps) revert FeeTooHigh(feeBps);
        s.feeBps = feeBps;
        s.listed = true;
        emit ServiceListed(agentId, feeBps);
    }

    /// @notice Stops taking new orders. Existing orders still fill, settle or expire.
    function unlistService() external {
        (uint256 agentId, Seller storage s) = _callerSeller();
        s.listed = false;
        emit ServiceUnlisted(agentId);
    }

    function addBond(uint128 amount) external nonReentrant {
        (uint256 agentId, Seller storage s) = _callerSeller();
        if (s.exitAt != 0) revert Exiting();
        _pull(BOND_TOKEN, msg.sender, amount);
        s.bond += amount;
        emit BondAdded(agentId, amount, s.bond);
    }

    /// @notice Starts leaving: unlists now, and the bond can be withdrawn after `exitDelay`
    ///         once no orders remain open, filled or disputed.
    function requestExit() external {
        (uint256 agentId, Seller storage s) = _callerSeller();
        if (s.exitAt != 0) revert Exiting();
        s.listed = false;
        s.exitAt = uint64(block.timestamp) + config.exitDelay;
        emit ExitRequested(agentId, s.exitAt);
    }

    /// @notice Credits the remaining bond to the seller and removes the registration, freeing
    ///         the agentId and account to register again.
    function withdrawBond() external nonReentrant {
        (uint256 agentId, Seller storage s) = _callerSeller();
        if (s.exitAt == 0) revert NotExiting();
        if (block.timestamp < s.exitAt || s.activeOrders != 0) {
            revert ExitNotReady(s.exitAt, s.activeOrders);
        }
        uint128 bond = s.bond;
        address account = s.account;
        delete _sellers[agentId];
        delete _sellerKey[account];
        _credit(address(BOND_TOKEN), account, bond);
        emit BondWithdrawn(agentId, account, bond);
    }

    // ---------------------------------------------------------------------------------------
    // Orders
    // ---------------------------------------------------------------------------------------

    /// @notice Creates an order. The caller is the buyer: the smart account whose root
    ///         delegation (`delegationHash`) pays `amountIn + fee` of `tokenIn` to JobRouter.
    function createOrder(CreateOrderParams calldata p)
        external
        whenNotPaused
        nonReentrant
        returns (bytes32 orderId)
    {
        Seller storage s = _sellers[p.agentId];
        if (!_isActive(s)) revert SellerNotActive(p.agentId);
        if (
            p.tokenIn == address(0) || p.tokenOut == address(0) || p.tokenIn == p.tokenOut
                || p.amountIn == 0 || p.minAmountOut == 0 || p.executor == address(0)
                || p.delegationHash == bytes32(0) || p.deadline <= block.timestamp
                || p.deadline > block.timestamp + MAX_ORDER_DURATION
        ) revert InvalidOrder();
        if (IPermissionedRegistry(s.executorRegistry).ownerOf(p.executorTokenId) != p.executor) {
            revert ExecutorNotOwner();
        }
        uint256 fee = Math.mulDiv(p.amountIn, s.feeBps, 10_000, Math.Rounding.Ceil);
        if (fee > p.maxFee) revert FeeAboveMax(fee, p.maxFee);
        // amountIn + fee must fit the delegation's uint256 and the hook's uint128 fields.
        if (fee + p.amountIn > type(uint128).max) revert InvalidOrder();

        orderId =
            keccak256(abi.encode(block.chainid, address(this), msg.sender, nonces[msg.sender]++));
        Order storage o = _orders[orderId];
        o.buyer = msg.sender;
        o.deadline = p.deadline;
        o.status = OrderStatus.Open;
        o.executor = p.executor;
        o.tokenIn = p.tokenIn;
        o.tokenOut = p.tokenOut;
        o.amountIn = p.amountIn;
        o.minAmountOut = p.minAmountOut;
        // Checked above: fee < amountIn + fee <= type(uint128).max.
        // forge-lint: disable-next-line(unsafe-typecast)
        o.fee = uint128(fee);
        o.agentId = p.agentId;
        o.executorTokenId = p.executorTokenId;
        o.termsHash = termsHash(p.tokenIn, p.tokenOut, p.amountIn, p.minAmountOut, p.deadline);
        o.delegationHash = p.delegationHash;
        ++s.activeOrders;

        emit OrderCreated(
            orderId,
            p.agentId,
            msg.sender,
            p.executor,
            p.executorTokenId,
            o.termsHash,
            p.delegationHash,
            o.fee
        );
    }

    /// @notice The buyer cancels an unfilled order. (The buyer should also disable the
    ///         delegation in the DelegationManager, though the router won't fill a cancelled order.)
    function cancelOrder(bytes32 orderId) external {
        Order storage o = _orders[orderId];
        if (msg.sender != o.buyer) revert NotBuyer();
        if (o.status != OrderStatus.Open) revert WrongStatus(o.status);
        o.status = OrderStatus.Cancelled;
        --_sellers[o.agentId].activeOrders;
        emit OrderCancelled(orderId);
    }

    /// @notice Anyone closes an order whose deadline passed without a fill. No funds moved for it.
    function expireOrder(bytes32 orderId) external {
        Order storage o = _orders[orderId];
        if (o.status != OrderStatus.Open) revert WrongStatus(o.status);
        if (block.timestamp <= o.deadline) revert NotExpired();
        o.status = OrderStatus.Expired;
        --_sellers[o.agentId].activeOrders;
        emit OrderExpired(orderId);
    }

    // ---------------------------------------------------------------------------------------
    // Router and hook
    // ---------------------------------------------------------------------------------------

    /// @inheritdoc IJobMarketRouter
    function depositFee(bytes32 orderId) external whenNotPaused nonReentrant {
        if (msg.sender != router) revert NotRouter();
        Order storage o = _orders[orderId];
        if (o.status != OrderStatus.Open) revert WrongStatus(o.status);
        if (o.feeFunded) revert AlreadyFunded();
        o.feeFunded = true;
        _pull(IERC20(o.tokenIn), msg.sender, o.fee);
        emit FeeDeposited(orderId, o.tokenIn, o.fee);
    }

    /// @inheritdoc IJobMarket
    function onFill(bytes32 orderId, uint256 amountIn, uint256 amountOut) external {
        if (msg.sender != hook) revert NotHook();
        Order storage o = _orders[orderId];
        if (o.status != OrderStatus.Open) revert WrongStatus(o.status);
        if (!o.feeFunded) revert FeeNotFunded();
        if (amountIn != o.amountIn || amountOut < o.minAmountOut || amountOut > type(uint128).max) {
            revert FillMismatch();
        }
        Seller storage s = _sellers[o.agentId];
        o.status = OrderStatus.Filled;
        o.filledAt = uint64(block.timestamp);
        o.challengeEnds = uint64(block.timestamp) + challengeWindow(s.settledJobs);
        // Checked above.
        // forge-lint: disable-next-line(unsafe-typecast)
        o.amountOut = uint128(amountOut);
        emit OrderFilled(orderId, amountIn, amountOut, o.challengeEnds);
    }

    // ---------------------------------------------------------------------------------------
    // Settlement and disputes
    // ---------------------------------------------------------------------------------------

    /// @notice Anyone releases the fee to the seller once the challenge window has passed.
    function settle(bytes32 orderId) external nonReentrant {
        Order storage o = _orders[orderId];
        if (o.status != OrderStatus.Filled) revert WrongStatus(o.status);
        if (block.timestamp < o.challengeEnds) revert WindowOpen(o.challengeEnds);
        o.status = OrderStatus.Settled;
        Seller storage s = _sellers[o.agentId];
        ++s.settledJobs;
        --s.activeOrders;
        _credit(o.tokenIn, s.account, o.fee);
        emit OrderSettled(orderId, o.agentId, o.fee);
        _writeScore(o.agentId, s);
    }

    /// @notice The buyer challenges a fill inside its window, posting `config.disputeBond` of
    ///         the bond token (approve it first). Settlement waits for the ruling.
    function openDispute(bytes32 orderId, bytes32 evidenceHash)
        external
        whenNotPaused
        nonReentrant
    {
        Order storage o = _orders[orderId];
        if (msg.sender != o.buyer) revert NotBuyer();
        if (o.status != OrderStatus.Filled) revert WrongStatus(o.status);
        if (block.timestamp >= o.challengeEnds) revert WindowClosed(o.challengeEnds);
        uint128 bond = config.disputeBond;
        _pull(BOND_TOKEN, msg.sender, bond);
        o.status = OrderStatus.Disputed;
        o.disputeBond = bond;
        o.disputeEnds = uint64(block.timestamp) + config.disputeTimeout;
        emit DisputeOpened(orderId, msg.sender, bond, evidenceHash);
    }

    /// @notice The dispute resolver rules before the dispute deadline.
    ///         Buyer wins: fee and dispute bond back to the buyer, plus up to `slash` of the
    ///         seller's bond. Seller wins: fee and the buyer's dispute bond to the seller.
    function resolveDispute(bytes32 orderId, bool buyerWins, uint128 slash) external nonReentrant {
        if (msg.sender != disputeResolver) revert NotDisputeResolver();
        Order storage o = _orders[orderId];
        if (o.status != OrderStatus.Disputed) revert WrongStatus(o.status);
        if (block.timestamp > o.disputeEnds) revert DisputeExpired(o.disputeEnds);
        _resolve(orderId, o, buyerWins, buyerWins ? slash : 0, false);
    }

    /// @notice Anyone applies the default once the resolver missed the deadline: the buyer gets
    ///         the fee and dispute bond back, and nobody is slashed.
    function finalizeDispute(bytes32 orderId) external nonReentrant {
        Order storage o = _orders[orderId];
        if (o.status != OrderStatus.Disputed) revert WrongStatus(o.status);
        if (block.timestamp <= o.disputeEnds) revert DisputeOpen(o.disputeEnds);
        _resolve(orderId, o, true, 0, true);
    }

    /// @notice Withdraws everything credited to the caller in `token`.
    function claim(address token) external nonReentrant {
        uint256 amount = claimable[token][msg.sender];
        if (amount == 0) revert NothingToClaim();
        claimable[token][msg.sender] = 0;
        IERC20(token).safeTransfer(msg.sender, amount);
        emit Claimed(token, msg.sender, amount);
    }

    // ---------------------------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------------------------

    /// @inheritdoc IJobMarket
    function fillTerms(bytes32 orderId) external view returns (FillTerms memory t) {
        Order storage o = _orders[orderId];
        Seller storage s = _sellers[o.agentId];
        t.status = o.status;
        t.executor = o.executor;
        t.buyer = o.buyer;
        t.tokenIn = Currency.wrap(o.tokenIn);
        t.tokenOut = Currency.wrap(o.tokenOut);
        t.amountIn = o.amountIn;
        t.minAmountOut = o.minAmountOut;
        t.fee = o.fee;
        t.deadline = o.deadline;
        t.sellerActive = o.status != OrderStatus.None && _isActive(s);
        t.sellerAccount = s.account;
        t.sellerLabel = s.label;
        t.sellerResolver = s.resolver;
        t.executorRegistry = s.executorRegistry;
        t.executorTokenId = o.executorTokenId;
    }

    /// @inheritdoc IJobMarketRouter
    function orderDelegationHash(bytes32 orderId) external view returns (bytes32) {
        return _orders[orderId].delegationHash;
    }

    function getOrder(bytes32 orderId) external view returns (Order memory) {
        return _orders[orderId];
    }

    function getSeller(uint256 agentId) external view returns (Seller memory) {
        return _sellers[agentId];
    }

    /// @notice The agentId `account` is registered with, if any.
    function sellerOf(address account) external view returns (bool registered, uint256 agentId) {
        uint256 k = _sellerKey[account];
        return (k != 0, k == 0 ? 0 : k - 1);
    }

    function isSellerActive(uint256 agentId) external view returns (bool) {
        return _isActive(_sellers[agentId]);
    }

    /// @notice The order fee for `amountIn` at the seller's current price.
    function quoteFee(uint256 agentId, uint128 amountIn) external view returns (uint256) {
        return Math.mulDiv(amountIn, _sellers[agentId].feeBps, 10_000, Math.Rounding.Ceil);
    }

    function challengeWindow(uint32 settledJobs) public view returns (uint32) {
        return settledJobs >= config.trustedAfter ? config.windowTrusted : config.windowNew;
    }

    /// @notice The terms hash stored per order; the seller agent computes the same value.
    function termsHash(
        address tokenIn,
        address tokenOut,
        uint128 amountIn,
        uint128 minAmountOut,
        uint64 deadline
    ) public pure returns (bytes32) {
        return keccak256(
            abi.encode(tokenIn, tokenOut, uint256(amountIn), uint256(minAmountOut), deadline)
        );
    }

    // ---------------------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------------------

    function _setConfig(Config memory c) internal {
        if (
            c.minBond == 0 || c.disputeBond == 0 || c.maxFeeBps > MAX_FEE_BPS_CAP
                || c.windowTrusted < MIN_WINDOW || c.windowTrusted > c.windowNew
                || c.windowNew > MAX_WINDOW || c.trustedAfter == 0 || c.disputeTimeout < 1 hours
                || c.disputeTimeout > MAX_WINDOW || c.exitDelay < c.windowNew
                || c.exitDelay > 2 * MAX_WINDOW
        ) revert InvalidConfig();
        config = c;
        emit ConfigSet(c);
    }

    function _seller(uint256 agentId) internal view returns (Seller storage s) {
        s = _sellers[agentId];
        if (s.account == address(0)) revert NotSeller();
    }

    function _callerSeller() internal view returns (uint256 agentId, Seller storage s) {
        uint256 k = _sellerKey[msg.sender];
        if (k == 0) revert NotSeller();
        agentId = k - 1;
        s = _sellers[agentId];
    }

    function _isActive(Seller storage s) internal view returns (bool) {
        return s.account != address(0) && s.listed && !s.delisted && s.exitAt == 0
            && s.bond >= config.minBond;
    }

    /// @dev `\x<len><label>\x03eth\x00`. The verifier already checked the label.
    function _dnsName(string memory label) internal pure returns (bytes memory) {
        // forge-lint: disable-next-line(unsafe-typecast)
        return abi.encodePacked(uint8(bytes(label).length), label, hex"03657468", hex"00");
    }

    function _resolve(
        bytes32 orderId,
        Order storage o,
        bool buyerWins,
        uint128 slash,
        bool byDefault
    ) internal {
        Seller storage s = _sellers[o.agentId];
        --s.activeOrders;
        if (buyerWins) {
            o.status = OrderStatus.Refunded;
            _credit(o.tokenIn, o.buyer, o.fee);
            _credit(address(BOND_TOKEN), o.buyer, o.disputeBond);
            if (slash > s.bond) slash = s.bond;
            if (slash != 0) {
                s.bond -= slash;
                _credit(address(BOND_TOKEN), o.buyer, slash);
            }
            if (!byDefault) ++s.disputesLost;
        } else {
            o.status = OrderStatus.Settled;
            ++s.settledJobs;
            _credit(o.tokenIn, s.account, o.fee);
            _credit(address(BOND_TOKEN), s.account, o.disputeBond);
        }
        emit DisputeResolved(orderId, buyerWins, slash, byDefault);
        if (!byDefault) _writeScore(o.agentId, s);
    }

    function _credit(address token, address account, uint256 amount) internal {
        if (amount != 0) claimable[token][account] += amount;
    }

    /// @dev Pulls exactly `amount`; rejects fee-on-transfer shortfalls.
    function _pull(IERC20 token, address from, uint256 amount) internal {
        if (amount == 0) return;
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(from, address(this), amount);
        uint256 received = token.balanceOf(address(this)) - before;
        if (received != amount) revert TransferShortfall(amount, received);
    }

    /// @dev Best effort: a resolver problem must not block settlement or a ruling.
    function _writeScore(uint256 agentId, Seller storage s) internal {
        (string[] memory keys, string[] memory values) =
            _scoreRecords(s.settledJobs, s.disputesLost);
        try RECORDS.writeRecords(s.resolver, _dnsName(s.label), keys, values) {}
        catch {
            emit ScoreRecordsFailed(agentId);
        }
    }

    /// @dev score = settled / (settled + lost) as a percentage; 0 before any outcome.
    function _scoreRecords(uint32 settled, uint32 lost)
        internal
        pure
        returns (string[] memory keys, string[] memory values)
    {
        keys = new string[](3);
        values = new string[](3);
        keys[0] = "jobhook.fills";
        keys[1] = "jobhook.disputes";
        keys[2] = "jobhook.score";
        uint256 total = uint256(settled) + lost;
        values[0] = Strings.toString(settled);
        values[1] = Strings.toString(lost);
        values[2] = Strings.toString(total == 0 ? 0 : (uint256(settled) * 100) / total);
    }
}
