// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";

import {IJobMandates} from "./interfaces/IJobMandates.sol";
import {IJobMarket} from "./interfaces/IJobMarket.sol";
import {IPermissionedRegistry} from "./interfaces/ens/IENSv2.sol";

/// @dev ERC-7579 execution, as the MetaMask Delegation Framework encodes a batch.
struct Execution {
    address target;
    uint256 value;
    bytes callData;
}

/// @title JobMarketEnforcer
/// @notice MetaMask Delegation Framework caveat enforcer that ties a buyer's delegation to a
///         JobMarket order or a JobMandates mandate, and checks the result of every execution.
///         It is the only caveat JobHook adds to the framework's own (Timestamp, LimitedCalls,
///         ERC20BalanceChange, Redeemer) in a hire delegation.
///
/// **Any venue.** There is no allowlist: the seller may call any contract, with any calldata,
/// from the buyer's account (no ETH may be sent). What protects the buyer is the result check.
///
/// `beforeHook`, before the seller's calls run:
/// - the delegator recorded this delegation for an open, unexpired order or mandate (keyed by
///   delegator and delegation hash), and its executor is redeeming it;
/// - the seller is active (bonded, staked, listed), its ENS names still check out, and the
///   executor's subname is still the pinned one (the buyer's kill switch: revoke it and every
///   execution reverts);
/// - it records the buyer's balances.
///
/// `afterHook` measures the result:
/// - **Order** (empty caveat terms): the buyer spent at most `amountIn` of `tokenIn` and gained at
///   least `minAmountOut` of the outcome, then reports both to `JobMarket.onExecuted`.
/// - **Mandate** (caveat terms `0x01`): the buyer's idle asset dropped by at most the cap, and
///   their total value (idle asset + vault value) before and after goes to
///   `JobMandates.onManaged`, which charges any drop to the mandate's loss budget.
///
/// **Vault value** (the VaultValue outcome, and mandates): the value in the asset of the buyer's
/// shares in the vaults this execution calls. Every call target that answers ERC-4626 `asset()`
/// with the order's asset counts as a vault and is valued with `convertToAssets`; vaults the
/// execution doesn't call can't change during it. A vault reports its own value, so a fake vault
/// can fake a result. See docs/design-v2.md.
contract JobMarketEnforcer is Ownable2Step {
    /// @dev What a measured execution is, in transient storage.
    uint256 internal constant KIND_ORDER = 1;
    uint256 internal constant KIND_MANDATE = 2;

    IJobMarket public immutable MARKET;
    address public immutable DELEGATION_MANAGER;
    /// @notice ENSv2 `.eth` registry, where sellers' names live.
    IPermissionedRegistry public immutable ETH_REGISTRY;

    /// @notice JobMandates, whose delegations carry the caveat terms `0x01`.
    IJobMandates public mandates;

    /// @notice Which check failed in `beforeHook`.
    enum Check {
        Order,
        Expired,
        Delegator,
        Redeemer,
        SellerInactive,
        SellerOwner,
        SellerResolver,
        ExecutorRegistry,
        ExecutorName
    }

    event MandatesSet(address indexed mandates);

    error ZeroAddress();
    error AlreadySet();
    error NotDelegationManager();
    error BadTerms();
    error CheckFailed(bytes32 orderId, Check check);
    error UnsupportedMode(bytes32 mode);
    error ValueNotAllowed();
    error NotMeasured();
    error SpentTooMuch(uint256 spent, uint128 amountIn);
    error ReceivedTooLittle(uint256 received, uint128 minAmountOut);

    constructor(
        address owner_,
        IJobMarket market,
        address delegationManager,
        IPermissionedRegistry ethRegistry
    ) Ownable(owner_) {
        if (
            address(market) == address(0) || delegationManager == address(0)
                || address(ethRegistry) == address(0)
        ) revert ZeroAddress();
        MARKET = market;
        DELEGATION_MANAGER = delegationManager;
        ETH_REGISTRY = ethRegistry;
    }

    /// @notice Sets JobMandates once. Its constructor fixes this enforcer.
    function setMandates(IJobMandates mandates_) external onlyOwner {
        if (address(mandates_) == address(0)) revert ZeroAddress();
        if (address(mandates) != address(0)) revert AlreadySet();
        mandates = mandates_;
        emit MandatesSet(address(mandates_));
    }

    // ---------------------------------------------------------------------------------------
    // ICaveatEnforcer
    // ---------------------------------------------------------------------------------------

    function beforeAllHook(
        bytes calldata,
        bytes calldata,
        bytes32,
        bytes calldata,
        bytes32,
        address,
        address
    ) external pure {}

    function afterAllHook(
        bytes calldata,
        bytes calldata,
        bytes32,
        bytes calldata,
        bytes32,
        address,
        address
    ) external pure {}

    function beforeHook(
        bytes calldata terms,
        bytes calldata,
        bytes32 mode,
        bytes calldata executionCallData,
        bytes32 delegationHash,
        address delegator,
        address redeemer
    ) external {
        if (msg.sender != DELEGATION_MANAGER) revert NotDelegationManager();
        bool mandate = _isMandate(terms);
        // Keyed by the delegator: an order someone else recorded for this hash never matches.
        IJobMarket.ExecutionTerms memory t = _terms(mandate, delegator, delegationHash);
        if (t.orderId == bytes32(0) || t.status != IJobMarket.OrderStatus.Open) {
            revert CheckFailed(t.orderId, Check.Order);
        }
        if (block.timestamp > t.deadline) revert CheckFailed(t.orderId, Check.Expired);
        if (delegator != t.buyer) revert CheckFailed(t.orderId, Check.Delegator);
        if (redeemer != t.executor) revert CheckFailed(t.orderId, Check.Redeemer);
        if (!t.sellerActive) revert CheckFailed(t.orderId, Check.SellerInactive);
        _checkEns(t);
        address[] memory targets = _targets(mode, executionCallData);

        uint256 idle = _balance(t.tokenIn, t.buyer);
        _tstore(delegationHash, 0, idle);
        if (mandate) {
            _tstore(delegationHash, 1, idle + _vaultValue(t.tokenOut, t.buyer, targets));
        } else {
            _tstore(delegationHash, 1, _outcome(t, targets));
        }
        _tstore(delegationHash, 2, mandate ? KIND_MANDATE : KIND_ORDER);
    }

    function afterHook(
        bytes calldata,
        bytes calldata,
        bytes32 mode,
        bytes calldata executionCallData,
        bytes32 delegationHash,
        address delegator,
        address
    ) external {
        if (msg.sender != DELEGATION_MANAGER) revert NotDelegationManager();
        uint256 kind = _tload(delegationHash, 2);
        if (kind == 0) revert NotMeasured();
        _tstore(delegationHash, 2, 0);
        bool mandate = kind == KIND_MANDATE;
        IJobMarket.ExecutionTerms memory t = _terms(mandate, delegator, delegationHash);
        address[] memory targets = _targets(mode, executionCallData);

        uint256 idleBefore = _tload(delegationHash, 0);
        uint256 idleAfter = _balance(t.tokenIn, t.buyer);
        uint256 spent = idleAfter >= idleBefore ? 0 : idleBefore - idleAfter;
        if (spent > t.amountIn) revert SpentTooMuch(spent, t.amountIn);

        if (mandate) {
            uint256 valueAfter = idleAfter + _vaultValue(t.tokenOut, t.buyer, targets);
            mandates.onManaged(delegator, delegationHash, _tload(delegationHash, 1), valueAfter);
            return;
        }
        uint256 outBefore = _tload(delegationHash, 1);
        uint256 outAfter = _outcome(t, targets);
        uint256 received = outAfter > outBefore ? outAfter - outBefore : 0;
        if (received < t.minAmountOut) revert ReceivedTooLittle(received, t.minAmountOut);

        MARKET.onExecuted(delegator, delegationHash, spent, received);
    }

    // ---------------------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------------------

    /// @dev Empty terms: a one-off JobMarket order. `0x01`: a JobMandates mandate.
    function _isMandate(bytes calldata terms) internal view returns (bool) {
        if (terms.length == 0) return false;
        if (terms.length != 1 || terms[0] != 0x01 || address(mandates) == address(0)) {
            revert BadTerms();
        }
        return true;
    }

    function _terms(bool mandate, address delegator, bytes32 delegationHash)
        internal
        view
        returns (IJobMarket.ExecutionTerms memory)
    {
        return mandate
            ? mandates.executionTerms(delegator, delegationHash)
            : MARKET.executionTerms(delegator, delegationHash);
    }

    /// @dev The distinct call targets of the execution. Mode byte 0 is the ERC-7579 call type
    ///      (0x00 single, 0x01 batch), byte 1 the exec type (0x00 default: revert on failure).
    ///      Nothing else is accepted, and no call may send ETH (native ETH isn't measured unless
    ///      it is the outcome).
    function _targets(bytes32 mode, bytes calldata data)
        internal
        pure
        returns (address[] memory targets)
    {
        bytes1 callType = mode[0];
        if (mode[1] != 0x00 || (callType != 0x00 && callType != 0x01)) {
            revert UnsupportedMode(mode);
        }
        if (callType == 0x00) {
            // abi.encodePacked(target, value, callData)
            if (uint256(bytes32(data[20:52])) != 0) revert ValueNotAllowed();
            targets = new address[](1);
            targets[0] = address(bytes20(data[:20]));
            return targets;
        }
        Execution[] memory calls = abi.decode(data, (Execution[]));
        targets = new address[](calls.length);
        uint256 n;
        for (uint256 i; i < calls.length; ++i) {
            if (calls[i].value != 0) revert ValueNotAllowed();
            address target = calls[i].target;
            bool seen;
            for (uint256 j; j < n; ++j) {
                if (targets[j] == target) {
                    seen = true;
                    break;
                }
            }
            if (!seen) targets[n++] = target;
        }
        assembly {
            mstore(targets, n)
        }
    }

    /// @dev Seller: still owns `<label>.eth` (unexpired) and still points it at the resolver and
    ///      executor registry it registered with. Executor: the pinned subname token is still the
    ///      current one, unexpired and owned by the executor. ENSv2's `ownerOf` returns zero for
    ///      an expired name or a stale token id (unregistered, re-registered or regenerated).
    function _checkEns(IJobMarket.ExecutionTerms memory t) internal view {
        uint256 labelId = uint256(keccak256(bytes(t.sellerLabel)));
        if (t.sellerAccount == address(0) || ETH_REGISTRY.getOwner(labelId) != t.sellerAccount) {
            revert CheckFailed(t.orderId, Check.SellerOwner);
        }
        if (ETH_REGISTRY.getResolver(t.sellerLabel) != t.sellerResolver) {
            revert CheckFailed(t.orderId, Check.SellerResolver);
        }
        if (
            t.executorRegistry == address(0)
                || address(ETH_REGISTRY.getSubregistry(t.sellerLabel)) != t.executorRegistry
        ) revert CheckFailed(t.orderId, Check.ExecutorRegistry);
        if (IPermissionedRegistry(t.executorRegistry).ownerOf(t.executorTokenId) != t.executor) {
            revert CheckFailed(t.orderId, Check.ExecutorName);
        }
    }

    function _outcome(IJobMarket.ExecutionTerms memory t, address[] memory targets)
        internal
        view
        returns (uint256)
    {
        if (t.outcome == IJobMarket.Outcome.Balance) return _balance(t.tokenOut, t.buyer);
        return _vaultValue(t.tokenOut, t.buyer, targets);
    }

    /// @dev Value in `asset` of `account`'s shares in the call targets that are ERC-4626 vaults
    ///      of `asset` (`asset()` answers it). Other targets are skipped.
    function _vaultValue(address asset, address account, address[] memory targets)
        internal
        view
        returns (uint256 value)
    {
        for (uint256 i; i < targets.length; ++i) {
            if (!_isVaultOf(targets[i], asset)) continue;
            IERC4626 v = IERC4626(targets[i]);
            uint256 shares = v.balanceOf(account);
            if (shares != 0) value += v.convertToAssets(shares);
        }
    }

    function _isVaultOf(address target, address asset) internal view returns (bool) {
        if (target.code.length == 0) return false;
        (bool ok, bytes memory ret) =
            target.staticcall(abi.encodeWithSelector(IERC4626.asset.selector));
        return ok && ret.length == 32 && abi.decode(ret, (address)) == asset;
    }

    function _balance(address token, address account) internal view returns (uint256) {
        return token == address(0) ? account.balance : IERC20(token).balanceOf(account);
    }

    function _slot(bytes32 delegationHash, uint256 i) internal pure returns (bytes32) {
        return keccak256(abi.encode(delegationHash, i, "JobMarketEnforcer"));
    }

    function _tstore(bytes32 delegationHash, uint256 i, uint256 value) internal {
        bytes32 slot = _slot(delegationHash, i);
        assembly {
            tstore(slot, value)
        }
    }

    function _tload(bytes32 delegationHash, uint256 i) internal view returns (uint256 value) {
        bytes32 slot = _slot(delegationHash, i);
        assembly {
            value := tload(slot)
        }
    }
}
