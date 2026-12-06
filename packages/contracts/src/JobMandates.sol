// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {JobMarket} from "./JobMarket.sol";
import {IAgentTokens, IJobMarket} from "./interfaces/IJobMarket.sol";
import {IJobMandates} from "./interfaces/IJobMandates.sol";
import {IPermissionedRegistry} from "./interfaces/ens/IENSv2.sol";

/// @title JobMandates
/// @notice Position management over time: a buyer hires a seller to keep managing a position
///         (for example, keep USDC in the best approved vault) until a set end, instead of one
///         job.
///
/// **Mandates.** The buyer's smart account creates a mandate for a JobMarket seller and prepays
/// its fee here: `feePerDay` (the seller's listed price) for the mandate's duration. The buyer
/// delegates to their executor with a JobMarketEnforcer caveat whose terms are `0x01`, and the
/// mandate records that delegation's hash. The delegation can be redeemed again and again while
/// the mandate is active. JobMarketEnforcer checks each run: it may call any contract, but it
/// may move at most `cap` of the asset out of the buyer's idle balance, and the buyer's total
/// value (idle asset + value in the vaults the run calls) must not drop. Any drop (vault
/// rounding, fees, slippage) is charged to `maxLoss`, a budget for the whole mandate, and a run
/// that would exceed it reverts. Runs are at least `minInterval` apart.
///
/// **Fees stream.** The fee is earned linearly over the mandate's duration. Anyone can `collect`
/// the earned part, which buys the seller's agent token through its JobHook pool (a revenue
/// swap, like a settled job). The buyer can cancel at any time and gets back the part not yet
/// earned; anyone can cancel for the buyer once the seller is no longer active.
///
/// Sellers are JobMarket's sellers: the same registration, bond, stake and ENS checks apply.
/// There are no disputes: the buyer's worst case is the loss budget they signed, and cancelling
/// stops the fee. See docs/design-v2.md.
contract JobMandates is IJobMandates, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Status {
        None,
        Active,
        Cancelled
    }

    struct Mandate {
        address buyer;
        uint64 start;
        uint64 ends;
        address executor;
        /// When the buyer (or anyone, for an inactive seller) cancelled; 0 if not cancelled.
        uint64 cancelledAt;
        address asset;
        uint32 minInterval;
        uint32 runs;
        Status status;
        /// Most of `asset` a single run may move out of the buyer's idle balance.
        uint128 cap;
        /// Total value the runs may lose, over the whole mandate, in `asset`.
        uint128 maxLoss;
        uint128 lossUsed;
        /// Prepaid fee, in USDC, earned linearly from `start` to `ends`.
        uint128 fee;
        uint128 feeCollected;
        uint64 lastRun;
        uint64 lastCollect;
        uint256 agentId;
        uint256 executorTokenId;
        bytes32 delegationHash;
    }

    struct CreateMandateParams {
        uint256 agentId;
        /// The buyer's executor smart account, owner of `executorTokenId`.
        address executor;
        uint256 executorTokenId;
        /// ERC-20 the position is kept in (the vaults' asset), USDC for the demo vaults.
        address asset;
        uint128 cap;
        uint128 maxLoss;
        /// Unix seconds.
        uint64 ends;
        uint32 minInterval;
        /// `DelegationManager.getDelegationHash` of the buyer's delegation to the executor.
        bytes32 delegationHash;
        /// Upper bound on the prepaid fee, in USDC.
        uint128 maxFee;
    }

    uint64 public constant MIN_DURATION = 10 minutes;
    uint64 public constant MAX_DURATION = 90 days;

    JobMarket public immutable MARKET;
    IERC20 public immutable USDC;
    IAgentTokens public immutable AGENT_TOKENS;
    /// @notice The JobMarketEnforcer whose `afterHook` reports runs.
    address public immutable ENFORCER;

    /// @notice A seller's price for a mandate, in USDC per day (0 = not offered).
    mapping(uint256 agentId => uint128) public feePerDay;
    mapping(bytes32 mandateId => Mandate) internal _mandates;
    /// @dev keccak256(buyer, delegationHash) => the mandate recorded for it.
    mapping(bytes32 key => bytes32 mandateId) internal _mandateOf;
    mapping(address buyer => uint256) public nonces;
    /// @notice Runs per agent, across all its mandates.
    mapping(uint256 agentId => uint256) public agentRuns;
    /// @notice Credited payouts, withdrawn with `claim`.
    mapping(address token => mapping(address account => uint256)) public claimable;

    event MandatesListed(uint256 indexed agentId, uint128 feePerDay);
    event MandateCreated(
        bytes32 indexed mandateId,
        uint256 indexed agentId,
        address indexed buyer,
        address executor,
        uint256 executorTokenId,
        address asset,
        uint128 cap,
        uint128 maxLoss,
        uint64 ends,
        uint32 minInterval,
        bytes32 delegationHash,
        uint128 fee
    );
    /// @notice A run passed every check. `valueBefore` / `valueAfter`: the buyer's total value.
    event MandateRun(
        bytes32 indexed mandateId,
        uint256 indexed agentId,
        uint256 valueBefore,
        uint256 valueAfter,
        uint128 lossUsed,
        uint32 runs
    );
    event MandateCancelled(bytes32 indexed mandateId, uint128 refund);
    /// @notice `amount` of the earned fee left escrow: `boughtBack` USDC bought the agent token,
    ///         the rest was credited to the seller in USDC.
    event FeeCollected(
        bytes32 indexed mandateId, uint256 indexed agentId, uint128 amount, uint256 boughtBack
    );
    event Claimed(address indexed token, address indexed account, uint256 amount);

    error ZeroAddress();
    error NotEnforcer();
    error NotSeller();
    error NotBuyer();
    error MarketPaused();
    error FeeTooHigh(uint128 feePerDay);
    error NotOffered(uint256 agentId);
    error SellerNotActive(uint256 agentId);
    error InvalidMandate();
    error ExecutorNotOwner();
    error DelegationUsed();
    error FeeAboveMax(uint256 fee, uint128 maxFee);
    error NotActive(bytes32 mandateId);
    error UnknownDelegation();
    error TooSoon(uint64 nextRun);
    error LossBudgetExceeded(uint256 lossUsed, uint128 maxLoss);
    error NothingToCollect();
    error TransferShortfall(uint256 expected, uint256 received);
    error NothingToClaim();

    constructor(JobMarket market, IAgentTokens agentTokens, address enforcer) {
        if (
            address(market) == address(0) || address(agentTokens) == address(0)
                || enforcer == address(0)
        ) revert ZeroAddress();
        MARKET = market;
        USDC = market.BOND_TOKEN();
        AGENT_TOKENS = agentTokens;
        ENFORCER = enforcer;
    }

    // ---------------------------------------------------------------------------------------
    // Sellers
    // ---------------------------------------------------------------------------------------

    /// @notice A JobMarket seller offers (or re-prices) mandates at `fee` USDC per day; 0 stops
    ///         offering them. Running mandates keep the fee they were created with.
    function listMandates(uint128 fee) external {
        (bool registered, uint256 agentId) = MARKET.sellerOf(msg.sender);
        if (!registered) revert NotSeller();
        (,, uint128 maxFee,,,,,,,,) = MARKET.config();
        if (fee > maxFee) revert FeeTooHigh(fee);
        feePerDay[agentId] = fee;
        emit MandatesListed(agentId, fee);
    }

    // ---------------------------------------------------------------------------------------
    // Mandates
    // ---------------------------------------------------------------------------------------

    /// @notice Creates a mandate and escrows its whole fee (approve `quote` of USDC first). The
    ///         caller is the buyer: the smart account whose delegation (`delegationHash`) to
    ///         `executor` lets the seller manage the position.
    function createMandate(CreateMandateParams calldata p)
        external
        nonReentrant
        returns (bytes32 mandateId)
    {
        if (MARKET.paused()) revert MarketPaused();
        if (!MARKET.isSellerActive(p.agentId)) revert SellerNotActive(p.agentId);
        uint128 price = feePerDay[p.agentId];
        if (price == 0) revert NotOffered(p.agentId);
        if (
            p.asset == address(0) || p.cap == 0 || p.executor == address(0)
                || p.delegationHash == bytes32(0) || p.ends < block.timestamp + MIN_DURATION
                || p.ends > block.timestamp + MAX_DURATION
                || p.minInterval > p.ends - block.timestamp
        ) revert InvalidMandate();
        bytes32 key = _delegationKey(msg.sender, p.delegationHash);
        if (_mandateOf[key] != bytes32(0)) revert DelegationUsed();
        JobMarket.Seller memory s = MARKET.getSeller(p.agentId);
        if (IPermissionedRegistry(s.executorRegistry).ownerOf(p.executorTokenId) != p.executor) {
            revert ExecutorNotOwner();
        }
        uint256 fee = quote(p.agentId, p.ends - uint64(block.timestamp));
        if (fee > p.maxFee) revert FeeAboveMax(fee, p.maxFee);

        mandateId =
            keccak256(abi.encode(block.chainid, address(this), msg.sender, nonces[msg.sender]++));
        Mandate storage m = _mandates[mandateId];
        m.buyer = msg.sender;
        m.start = uint64(block.timestamp);
        m.ends = p.ends;
        m.executor = p.executor;
        m.asset = p.asset;
        m.minInterval = p.minInterval;
        m.status = Status.Active;
        m.cap = p.cap;
        m.maxLoss = p.maxLoss;
        // fee <= p.maxFee, a uint128.
        // forge-lint: disable-next-line(unsafe-typecast)
        m.fee = uint128(fee);
        m.lastCollect = uint64(block.timestamp);
        m.agentId = p.agentId;
        m.executorTokenId = p.executorTokenId;
        m.delegationHash = p.delegationHash;
        _mandateOf[key] = mandateId;

        _pull(msg.sender, fee);
        _emitCreated(mandateId, m);
    }

    /// @notice Ends a mandate now. The buyer may cancel at any time; anyone may once the seller
    ///         is no longer active. The fee not yet earned is credited back to the buyer; the
    ///         earned part stays collectable by the seller.
    function cancelMandate(bytes32 mandateId) external {
        Mandate storage m = _mandates[mandateId];
        if (m.status != Status.Active || block.timestamp >= m.ends) revert NotActive(mandateId);
        if (msg.sender != m.buyer && MARKET.isSellerActive(m.agentId)) revert NotBuyer();
        uint128 refund = m.fee - _earned(m);
        m.status = Status.Cancelled;
        m.cancelledAt = uint64(block.timestamp);
        // The refund leaves the fee: what's earned is all that remains to collect.
        m.fee -= refund;
        _credit(address(USDC), m.buyer, refund);
        emit MandateCancelled(mandateId, refund);
    }

    /// @notice Anyone releases the fee earned so far: it buys the seller's agent token through
    ///         its JobHook pool (a revenue swap). The swap reverts if the pool price is off its
    ///         recent average (a front-run), so collecting retries in a later block; once
    ///         JobMarket's `settleGrace` has passed since the last collect, it buys up to a price
    ///         limit instead.
    function collect(bytes32 mandateId) external nonReentrant {
        Mandate storage m = _mandates[mandateId];
        uint128 amount = _earned(m) - m.feeCollected;
        if (amount == 0) revert NothingToCollect();
        m.feeCollected += amount;
        (,,,,, uint32 settleGrace,,,,,) = MARKET.config();
        bool force = block.timestamp >= uint256(m.lastCollect) + settleGrace;
        m.lastCollect = uint64(block.timestamp);

        address account = MARKET.getSeller(m.agentId).account;
        uint256 spent;
        if (AGENT_TOKENS.tokenOf(m.agentId) != address(0)) {
            USDC.forceApprove(address(AGENT_TOKENS), amount);
            spent = AGENT_TOKENS.buyback(m.agentId, mandateId, amount, force);
            USDC.forceApprove(address(AGENT_TOKENS), 0);
            if (spent > amount) revert TransferShortfall(amount, spent);
        }
        // A seller that exited (no account) forfeits the unspent part to the buyer.
        _credit(address(USDC), account == address(0) ? m.buyer : account, amount - spent);
        emit FeeCollected(mandateId, m.agentId, amount, spent);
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
    // Enforcer
    // ---------------------------------------------------------------------------------------

    /// @inheritdoc IJobMandates
    function onManaged(
        address delegator,
        bytes32 delegationHash,
        uint256 valueBefore,
        uint256 valueAfter
    ) external {
        if (msg.sender != ENFORCER) revert NotEnforcer();
        bytes32 mandateId = _mandateOf[_delegationKey(delegator, delegationHash)];
        if (mandateId == bytes32(0)) revert UnknownDelegation();
        Mandate storage m = _mandates[mandateId];
        if (!_isActive(m)) revert NotActive(mandateId);
        if (m.runs != 0 && block.timestamp < uint256(m.lastRun) + m.minInterval) {
            revert TooSoon(m.lastRun + m.minInterval);
        }
        if (valueAfter < valueBefore) {
            uint256 lossUsed = uint256(m.lossUsed) + (valueBefore - valueAfter);
            if (lossUsed > m.maxLoss) revert LossBudgetExceeded(lossUsed, m.maxLoss);
            // At most maxLoss, a uint128.
            // forge-lint: disable-next-line(unsafe-typecast)
            m.lossUsed = uint128(lossUsed);
        }
        m.lastRun = uint64(block.timestamp);
        ++m.runs;
        ++agentRuns[m.agentId];
        emit MandateRun(mandateId, m.agentId, valueBefore, valueAfter, m.lossUsed, m.runs);
    }

    // ---------------------------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------------------------

    /// @inheritdoc IJobMandates
    function executionTerms(address delegator, bytes32 delegationHash)
        external
        view
        returns (IJobMarket.ExecutionTerms memory t)
    {
        bytes32 mandateId = _mandateOf[_delegationKey(delegator, delegationHash)];
        Mandate storage m = _mandates[mandateId];
        t.orderId = mandateId;
        if (mandateId == bytes32(0)) return t;
        JobMarket.Seller memory s = MARKET.getSeller(m.agentId);
        t.status = _isActive(m)
            ? IJobMarket.OrderStatus.Open
            : m.status == Status.Cancelled
                ? IJobMarket.OrderStatus.Cancelled
                : IJobMarket.OrderStatus.Expired;
        t.outcome = IJobMarket.Outcome.VaultValue;
        t.buyer = m.buyer;
        t.executor = m.executor;
        t.tokenIn = m.asset;
        t.tokenOut = m.asset;
        t.amountIn = m.cap;
        t.deadline = m.ends;
        t.sellerActive = MARKET.isSellerActive(m.agentId);
        t.sellerAccount = s.account;
        t.sellerLabel = s.label;
        t.sellerResolver = s.resolver;
        t.executorRegistry = s.executorRegistry;
        t.executorTokenId = m.executorTokenId;
    }

    /// @notice The fee for a mandate of `duration` seconds with the seller's current price.
    function quote(uint256 agentId, uint64 duration) public view returns (uint256) {
        return (uint256(feePerDay[agentId]) * duration) / 1 days;
    }

    function getMandate(bytes32 mandateId) external view returns (Mandate memory) {
        return _mandates[mandateId];
    }

    /// @notice The mandate `buyer` recorded for its delegation `delegationHash` (zero if none).
    function mandateOf(address buyer, bytes32 delegationHash) external view returns (bytes32) {
        return _mandateOf[_delegationKey(buyer, delegationHash)];
    }

    /// @notice Fee earned so far and not yet collected.
    function collectable(bytes32 mandateId) external view returns (uint128) {
        Mandate storage m = _mandates[mandateId];
        return _earned(m) - m.feeCollected;
    }

    function isActive(bytes32 mandateId) external view returns (bool) {
        return _isActive(_mandates[mandateId]);
    }

    // ---------------------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------------------

    function _isActive(Mandate storage m) internal view returns (bool) {
        return m.status == Status.Active && block.timestamp < m.ends;
    }

    /// @dev Fee earned by now (or by the cancel time). After a cancel `fee` is already only the
    ///      earned part.
    function _earned(Mandate storage m) internal view returns (uint128) {
        if (m.status == Status.None) return 0;
        if (m.status == Status.Cancelled) return m.fee;
        uint256 t = block.timestamp < m.ends ? block.timestamp : m.ends;
        // <= fee, a uint128.
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint128((uint256(m.fee) * (t - m.start)) / (m.ends - m.start));
    }

    function _emitCreated(bytes32 mandateId, Mandate storage m) internal {
        emit MandateCreated(
            mandateId,
            m.agentId,
            m.buyer,
            m.executor,
            m.executorTokenId,
            m.asset,
            m.cap,
            m.maxLoss,
            m.ends,
            m.minInterval,
            m.delegationHash,
            m.fee
        );
    }

    function _delegationKey(address buyer, bytes32 delegationHash) internal pure returns (bytes32) {
        return keccak256(abi.encode(buyer, delegationHash));
    }

    function _credit(address token, address account, uint256 amount) internal {
        if (amount != 0) claimable[token][account] += amount;
    }

    /// @dev Pulls exactly `amount` of USDC; rejects fee-on-transfer shortfalls.
    function _pull(address from, uint256 amount) internal {
        if (amount == 0) return;
        uint256 before = USDC.balanceOf(address(this));
        USDC.safeTransferFrom(from, address(this), amount);
        uint256 received = USDC.balanceOf(address(this)) - before;
        if (received != amount) revert TransferShortfall(amount, received);
    }
}
