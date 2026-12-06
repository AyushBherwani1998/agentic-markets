// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";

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
///         JobMarket order. It is the only caveat JobHook adds to the framework's own
///         (Timestamp, LimitedCalls, ERC20BalanceChange) in a hire delegation.
///
/// `beforeHook`, before the seller's calls run from the buyer's account:
/// - the delegator recorded this delegation for an open, unexpired order (orders are keyed by
///   delegator and delegation hash), and the order's executor is redeeming it;
/// - the seller is active (bonded, staked, listed) and its ENS names still check out, and the
///   executor's subname is still the pinned one (the buyer's kill switch: revoke it and every
///   execution reverts);
/// - every call is an approved venue call (`allowedCall[target][selector]`), or an ERC-20
///   `approve` to an approved spender, with no ETH sent. Single calls and batches are both
///   accepted, unlike the framework's AllowedTargets/AllowedMethods enforcers, because real jobs
///   need an approve and an action;
/// - it records the buyer's balances.
///
/// `afterHook`: measures what the buyer spent (`tokenIn`, at most `amountIn`) and gained (the
/// order's outcome, at least `minAmountOut`), and reports both to `JobMarket.onExecuted`, which
/// starts the challenge window.
///
/// The owner curates the venues and vaults: an outcome check is only as good as the contracts it
/// trusts (a fake vault could report fake value). See docs/design-v2.md.
contract JobMarketEnforcer is Ownable2Step {
    bytes4 internal constant APPROVE = IERC20.approve.selector;
    uint256 public constant MAX_VAULTS = 16;

    IJobMarket public immutable MARKET;
    address public immutable DELEGATION_MANAGER;
    /// @notice ENSv2 `.eth` registry, where sellers' names live.
    IPermissionedRegistry public immutable ETH_REGISTRY;

    /// @notice Calls a seller may make from the buyer's account.
    mapping(address target => mapping(bytes4 selector => bool)) public allowedCall;
    /// @notice Contracts the buyer's tokens may be approved to. Each must only ever pull from
    ///         `msg.sender`, so a leftover allowance can't be used outside an execution.
    mapping(address spender => bool) public approvedSpender;
    /// @notice ERC-4626 vaults counted by the VaultValue outcome.
    address[] internal _vaults;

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

    event CallAllowed(address indexed target, bytes4 indexed selector, bool allowed);
    event SpenderApproved(address indexed spender, bool approved);
    event VaultAdded(address indexed vault);
    event VaultRemoved(address indexed vault);

    error ZeroAddress();
    error NotDelegationManager();
    error CheckFailed(bytes32 orderId, Check check);
    error UnsupportedMode(bytes32 mode);
    error CallNotAllowed(address target, bytes4 selector);
    error SpenderNotApproved(address spender);
    error ValueNotAllowed();
    error NotMeasured();
    error SpentTooMuch(uint256 spent, uint128 amountIn);
    error ReceivedTooLittle(uint256 received, uint128 minAmountOut);
    error TooManyVaults();
    error VaultExists();
    error VaultMissing();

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

    // ---------------------------------------------------------------------------------------
    // Venue registry (owner)
    // ---------------------------------------------------------------------------------------

    function setAllowedCall(address target, bytes4 selector, bool allowed) external onlyOwner {
        if (target == address(0)) revert ZeroAddress();
        allowedCall[target][selector] = allowed;
        emit CallAllowed(target, selector, allowed);
    }

    function setApprovedSpender(address spender, bool approved) external onlyOwner {
        if (spender == address(0)) revert ZeroAddress();
        approvedSpender[spender] = approved;
        emit SpenderApproved(spender, approved);
    }

    function addVault(address vault) external onlyOwner {
        if (vault == address(0)) revert ZeroAddress();
        if (_vaults.length >= MAX_VAULTS) revert TooManyVaults();
        for (uint256 i; i < _vaults.length; ++i) {
            if (_vaults[i] == vault) revert VaultExists();
        }
        _vaults.push(vault);
        emit VaultAdded(vault);
    }

    function removeVault(address vault) external onlyOwner {
        uint256 n = _vaults.length;
        for (uint256 i; i < n; ++i) {
            if (_vaults[i] == vault) {
                _vaults[i] = _vaults[n - 1];
                _vaults.pop();
                emit VaultRemoved(vault);
                return;
            }
        }
        revert VaultMissing();
    }

    function vaults() external view returns (address[] memory) {
        return _vaults;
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
        bytes calldata,
        bytes calldata,
        bytes32 mode,
        bytes calldata executionCallData,
        bytes32 delegationHash,
        address delegator,
        address redeemer
    ) external {
        if (msg.sender != DELEGATION_MANAGER) revert NotDelegationManager();
        // Keyed by the delegator: an order someone else recorded for this hash never matches.
        IJobMarket.ExecutionTerms memory t = MARKET.executionTerms(delegator, delegationHash);
        if (t.orderId == bytes32(0) || t.status != IJobMarket.OrderStatus.Open) {
            revert CheckFailed(t.orderId, Check.Order);
        }
        if (block.timestamp > t.deadline) revert CheckFailed(t.orderId, Check.Expired);
        if (delegator != t.buyer) revert CheckFailed(t.orderId, Check.Delegator);
        if (redeemer != t.executor) revert CheckFailed(t.orderId, Check.Redeemer);
        if (!t.sellerActive) revert CheckFailed(t.orderId, Check.SellerInactive);
        _checkEns(t);
        _checkExecutions(mode, executionCallData);

        _tstore(delegationHash, 0, _balance(t.tokenIn, t.buyer));
        _tstore(delegationHash, 1, _outcome(t));
        _tstore(delegationHash, 2, 1);
    }

    function afterHook(
        bytes calldata,
        bytes calldata,
        bytes32,
        bytes calldata,
        bytes32 delegationHash,
        address delegator,
        address
    ) external {
        if (msg.sender != DELEGATION_MANAGER) revert NotDelegationManager();
        if (_tload(delegationHash, 2) != 1) revert NotMeasured();
        _tstore(delegationHash, 2, 0);
        IJobMarket.ExecutionTerms memory t = MARKET.executionTerms(delegator, delegationHash);

        uint256 inBefore = _tload(delegationHash, 0);
        uint256 inAfter = _balance(t.tokenIn, t.buyer);
        uint256 spent = inAfter >= inBefore ? 0 : inBefore - inAfter;
        if (spent > t.amountIn) revert SpentTooMuch(spent, t.amountIn);

        uint256 outBefore = _tload(delegationHash, 1);
        uint256 outAfter = _outcome(t);
        uint256 received = outAfter > outBefore ? outAfter - outBefore : 0;
        if (received < t.minAmountOut) revert ReceivedTooLittle(received, t.minAmountOut);

        MARKET.onExecuted(delegator, delegationHash, spent, received);
    }

    // ---------------------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------------------

    /// @dev Mode byte 0 is the ERC-7579 call type (0x00 single, 0x01 batch), byte 1 the exec
    ///      type (0x00 default: revert on failure). Nothing else is accepted.
    function _checkExecutions(bytes32 mode, bytes calldata data) internal view {
        bytes1 callType = mode[0];
        if (mode[1] != 0x00 || (callType != 0x00 && callType != 0x01)) {
            revert UnsupportedMode(mode);
        }
        if (callType == 0x00) {
            // abi.encodePacked(target, value, callData)
            _checkCall(address(bytes20(data[:20])), uint256(bytes32(data[20:52])), data[52:]);
        } else {
            Execution[] memory calls = abi.decode(data, (Execution[]));
            for (uint256 i; i < calls.length; ++i) {
                _checkCallMem(calls[i].target, calls[i].value, calls[i].callData);
            }
        }
    }

    function _checkCall(address target, uint256 value, bytes calldata callData) internal view {
        if (value != 0) revert ValueNotAllowed();
        bytes4 selector = callData.length >= 4 ? bytes4(callData[:4]) : bytes4(0);
        if (selector == APPROVE && callData.length >= 36) {
            address spender = address(uint160(uint256(bytes32(callData[4:36]))));
            if (!approvedSpender[spender]) revert SpenderNotApproved(spender);
            return;
        }
        if (!allowedCall[target][selector]) revert CallNotAllowed(target, selector);
    }

    function _checkCallMem(address target, uint256 value, bytes memory callData) internal view {
        if (value != 0) revert ValueNotAllowed();
        bytes4 selector;
        bytes32 word;
        if (callData.length >= 4) {
            assembly {
                selector := mload(add(callData, 32))
            }
        }
        if (selector == APPROVE && callData.length >= 36) {
            assembly {
                word := mload(add(callData, 36))
            }
            address spender = address(uint160(uint256(word)));
            if (!approvedSpender[spender]) revert SpenderNotApproved(spender);
            return;
        }
        if (!allowedCall[target][selector]) revert CallNotAllowed(target, selector);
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

    function _outcome(IJobMarket.ExecutionTerms memory t) internal view returns (uint256 value) {
        if (t.outcome == IJobMarket.Outcome.Balance) return _balance(t.tokenOut, t.buyer);
        uint256 n = _vaults.length;
        for (uint256 i; i < n; ++i) {
            IERC4626 v = IERC4626(_vaults[i]);
            if (v.asset() != t.tokenOut) continue;
            uint256 shares = v.balanceOf(t.buyer);
            if (shares != 0) value += v.convertToAssets(shares);
        }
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
