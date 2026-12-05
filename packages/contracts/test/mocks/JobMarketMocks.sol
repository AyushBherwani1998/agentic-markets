// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Delegation} from "../../src/interfaces/IDelegationManager.sol";
import {ResolverRolesLib} from "../../src/interfaces/ens/IENSv2.sol";

/// @dev ERC-8004 IdentityRegistry stand-in.
contract MockIdentityRegistry {
    mapping(uint256 => mapping(address => bool)) public authorized;

    function setAuthorized(uint256 agentId, address account, bool ok) external {
        authorized[agentId][account] = ok;
    }

    function isAuthorizedOrOwner(address spender, uint256 agentId) external view returns (bool) {
        return authorized[agentId][spender];
    }

    function ownerOf(uint256) external pure returns (address) {
        return address(0);
    }
}

/// @dev ENS VerifiableFactory stand-in: which implementation a proxy runs.
contract MockVerifiableFactory {
    mapping(address => address) public impls;

    function setImpl(address proxy, address impl) external {
        impls[proxy] = impl;
    }

    function verifyContract(address proxy) external view returns (address) {
        return impls[proxy];
    }
}

/// @dev PermissionedResolver stand-in: root roles, text records by node, and setText by
///      DNS-encoded name gated on ROLE_SET_TEXT (like Enhanced Access Control at the root).
contract MockPermissionedResolver {
    mapping(address => uint256) public rootRoles;
    mapping(bytes32 => mapping(string => string)) internal _text;

    error Unauthorized();

    function setRootRoles(address account, uint256 roles) external {
        rootRoles[account] = roles;
    }

    function setTextByNode(bytes32 node, string calldata key, string calldata value) external {
        _text[node][key] = value;
    }

    function hasRootRoles(uint256 roleBitmap, address account) external view returns (bool) {
        return rootRoles[account] & roleBitmap == roleBitmap;
    }

    function setText(bytes calldata name, string calldata key, string calldata value) external {
        if (rootRoles[msg.sender] & ResolverRolesLib.ROLE_SET_TEXT == 0) revert Unauthorized();
        _text[dnsNamehash(name)][key] = value;
    }

    /// @dev Like the real PermissionedResolver: no direct getter, reads go through `resolve`.
    function resolve(bytes calldata, bytes calldata data) external view returns (bytes memory) {
        require(bytes4(data[:4]) == bytes4(keccak256("text(bytes32,string)")), "unsupported");
        (bytes32 node, string memory key) = abi.decode(data[4:], (bytes32, string));
        return abi.encode(_text[node][key]);
    }

    function textOf(bytes32 node, string calldata key) external view returns (string memory) {
        return _text[node][key];
    }

    /// @dev Namehash of a DNS-encoded name.
    function dnsNamehash(bytes calldata name) public pure returns (bytes32) {
        return _hashFrom(name, 0);
    }

    function _hashFrom(bytes calldata name, uint256 offset) internal pure returns (bytes32) {
        uint256 len = uint8(name[offset]);
        if (len == 0) return bytes32(0);
        bytes32 rest = _hashFrom(name, offset + 1 + len);
        return keccak256(abi.encodePacked(rest, keccak256(name[offset + 1:offset + 1 + len])));
    }
}

/// @dev Executor UserRegistry stand-in: ownerOf(tokenId) and root roles.
contract MockUserRegistry {
    mapping(uint256 => address) public owners;
    mapping(address => uint256) public rootRoles;

    function setOwner(uint256 tokenId, address owner) external {
        owners[tokenId] = owner;
    }

    function setRootRoles(address account, uint256 roles) external {
        rootRoles[account] = roles;
    }

    function ownerOf(uint256 tokenId) external view returns (address) {
        return owners[tokenId];
    }

    function hasRootRoles(uint256 roleBitmap, address account) external view returns (bool) {
        return rootRoles[account] & roleBitmap == roleBitmap;
    }
}

/// @dev The buyer's smart account: runs calls for the (mock) DelegationManager only.
contract MockSmartAccount {
    address public immutable DELEGATION_MANAGER;

    constructor(address delegationManager) {
        DELEGATION_MANAGER = delegationManager;
    }

    function executeFromExecutor(address target, uint256 value, bytes calldata data) external {
        require(msg.sender == DELEGATION_MANAGER, "not DM");
        (bool ok, bytes memory ret) = target.call{value: value}(data);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
    }
}

/// @dev DelegationManager stand-in with the checks JobRouter relies on: the caller is the leaf's
///      delegate, the chain links by authority, nothing is disabled, each delegation redeems once
///      (like a LimitedCalls(1) caveat), and an optional cap on the ERC-20 transfer amount (like
///      ERC20TransferAmountEnforcer). The root delegator's account runs the single execution.
///      Caveat enforcers themselves are covered by the Sepolia fork test.
contract MockDelegationManager {
    bytes32 public constant ROOT_AUTHORITY = bytes32(type(uint256).max);

    mapping(bytes32 => bool) public disabledDelegations;
    mapping(bytes32 => bool) public used;
    mapping(bytes32 => uint256) public maxTransfer;

    error NotDelegate();
    error BrokenChain();
    error Disabled();
    error AlreadyUsed();
    error AmountTooHigh();

    function disable(bytes32 h) external {
        disabledDelegations[h] = true;
    }

    function setMaxTransfer(bytes32 h, uint256 amount) external {
        maxTransfer[h] = amount;
    }

    function getDelegationHash(Delegation calldata d) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                d.delegate, d.delegator, d.authority, keccak256(abi.encode(d.caveats)), d.salt
            )
        );
    }

    function getDomainHash() external pure returns (bytes32) {
        return keccak256("mock");
    }

    function redeemDelegations(
        bytes[] calldata permissionContexts,
        bytes32[] calldata modes,
        bytes[] calldata executionCallDatas
    ) external {
        require(
            permissionContexts.length == 1 && modes.length == 1 && executionCallDatas.length == 1,
            "batch"
        );
        require(modes[0] == bytes32(0), "mode");
        Delegation[] memory chain = abi.decode(permissionContexts[0], (Delegation[]));
        if (chain[0].delegate != msg.sender) revert NotDelegate();
        for (uint256 i; i < chain.length; ++i) {
            bytes32 h = this.getDelegationHash(chain[i]);
            if (disabledDelegations[h]) revert Disabled();
            if (used[h]) revert AlreadyUsed();
            used[h] = true;
            bytes32 expectedAuthority =
                i + 1 < chain.length ? this.getDelegationHash(chain[i + 1]) : ROOT_AUTHORITY;
            if (chain[i].authority != expectedAuthority) revert BrokenChain();
            if (i + 1 < chain.length && chain[i + 1].delegate != chain[i].delegator) {
                revert BrokenChain();
            }
        }

        bytes calldata exec = executionCallDatas[0];
        address target = address(bytes20(exec[:20]));
        uint256 value = uint256(bytes32(exec[20:52]));
        bytes calldata data = exec[52:];
        bytes32 rootHash = this.getDelegationHash(chain[chain.length - 1]);
        uint256 cap = maxTransfer[rootHash];
        if (cap != 0) {
            (, uint256 amount) = abi.decode(data[4:], (address, uint256));
            if (amount > cap) revert AmountTooHigh();
        }
        MockSmartAccount(chain[chain.length - 1].delegator).executeFromExecutor(target, value, data);
    }
}
