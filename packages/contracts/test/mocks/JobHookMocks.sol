// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "v4-core/interfaces/callback/IUnlockCallback.sol";
import {BalanceDelta} from "v4-core/types/BalanceDelta.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

import {IJobMarket} from "../../src/interfaces/IJobMarket.sol";

/// @dev JobMarket stand-in: terms are set by the test; onFill is hook-only and marks the
///      order filled, like the real market will.
contract MockJobMarket is IJobMarket {
    address public hook;
    mapping(bytes32 => FillTerms) internal _terms;

    struct Fill {
        uint256 amountIn;
        uint256 amountOut;
    }

    mapping(bytes32 => Fill) public fills;

    error NotHook();

    function setHook(address hook_) external {
        hook = hook_;
    }

    function setTerms(bytes32 orderId, FillTerms memory t) external {
        _terms[orderId] = t;
    }

    function fillTerms(bytes32 orderId) external view returns (FillTerms memory) {
        return _terms[orderId];
    }

    function onFill(bytes32 orderId, uint256 amountIn, uint256 amountOut) external {
        if (msg.sender != hook) revert NotHook();
        _terms[orderId].status = OrderStatus.Filled;
        fills[orderId] = Fill(amountIn, amountOut);
    }
}

/// @dev The ENSv2 ETHRegistry views JobHook reads.
contract MockEthRegistry {
    mapping(uint256 => address) public owners;
    mapping(bytes32 => address) public resolvers;
    mapping(bytes32 => address) public subregistries;

    function set(string memory label, address owner, address resolver, address subregistry)
        external
    {
        bytes32 h = keccak256(bytes(label));
        owners[uint256(h)] = owner;
        resolvers[h] = resolver;
        subregistries[h] = subregistry;
    }

    function getOwner(uint256 labelId) external view returns (address) {
        return owners[labelId];
    }

    function getResolver(string calldata label) external view returns (address) {
        return resolvers[keccak256(bytes(label))];
    }

    function getSubregistry(string calldata label) external view returns (address) {
        return subregistries[keccak256(bytes(label))];
    }
}

/// @dev The ENSv2 executor registry view JobHook reads: ownerOf(tokenId), which is zero for an
///      expired name or a stale token id.
contract MockExecutorRegistry {
    mapping(uint256 => address) public owners;

    function setOwner(uint256 tokenId, address owner) external {
        owners[tokenId] = owner;
    }

    function ownerOf(uint256 tokenId) external view returns (address) {
        return owners[tokenId];
    }
}

/// @dev Minimal stand-in for JobRouter: swaps with the order id as hookData and settles with
///      its own token balance. The real JobRouter also checks the caller is the order's
///      executor and redeems the buyer's delegation.
contract TestJobRouter is IUnlockCallback {
    IPoolManager public immutable manager;

    struct Call {
        PoolKey key;
        IPoolManager.SwapParams params;
        bytes hookData;
    }

    constructor(IPoolManager manager_) {
        manager = manager_;
    }

    function swap(PoolKey memory key, IPoolManager.SwapParams memory params, bytes memory hookData)
        external
        returns (BalanceDelta)
    {
        return abi.decode(manager.unlock(abi.encode(Call(key, params, hookData))), (BalanceDelta));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(manager), "not manager");
        Call memory c = abi.decode(data, (Call));
        BalanceDelta delta = manager.swap(c.key, c.params, c.hookData);
        _settle(c.key.currency0, delta.amount0());
        _settle(c.key.currency1, delta.amount1());
        return abi.encode(delta);
    }

    function _settle(Currency currency, int128 amount) internal {
        if (amount < 0) {
            manager.sync(currency);
            // forge-lint: disable-next-line(unsafe-typecast)
            MockERC20(Currency.unwrap(currency)).transfer(address(manager), uint128(-amount));
            manager.settle();
        } else if (amount > 0) {
            // forge-lint: disable-next-line(unsafe-typecast)
            manager.take(currency, address(this), uint128(amount));
        }
    }
}
