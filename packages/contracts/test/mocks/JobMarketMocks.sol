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

/// @dev ERC-7579 execution (delegation-framework src/utils/Types.sol).
struct MockExecution {
    address target;
    uint256 value;
    bytes callData;
}

/// @dev The buyer's smart account: runs single or batch executions for the (mock)
///      DelegationManager only, like a DeleGator's `executeFromExecutor`.
contract MockSmartAccount {
    address public immutable DELEGATION_MANAGER;

    constructor(address delegationManager) {
        DELEGATION_MANAGER = delegationManager;
    }

    receive() external payable {}

    function executeFromExecutor(bytes32 mode, bytes calldata data) external {
        require(msg.sender == DELEGATION_MANAGER, "not DM");
        if (mode[0] == 0x01) {
            MockExecution[] memory calls = abi.decode(data, (MockExecution[]));
            for (uint256 i; i < calls.length; ++i) {
                _call(calls[i].target, calls[i].value, calls[i].callData);
            }
        } else {
            _call(address(bytes20(data[:20])), uint256(bytes32(data[20:52])), data[52:]);
        }
    }

    function _call(address target, uint256 value, bytes memory data) internal {
        (bool ok, bytes memory ret) = target.call{value: value}(data);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
    }
}

/// @dev DelegationManager stand-in with the parts JobMarketEnforcer relies on: the caller is the
///      leaf's delegate, nothing is disabled, a hire delegation redeems once (like the
///      LimitedCalls(1) caveat it carries; a mandate's, whose caveat terms are 0x01, redeems again),
///      and every caveat's `beforeHook` runs before the execution and `afterHook` after it, with
///      the delegation hash, root delegator and redeemer. The root delegator's account runs the
///      execution. The framework's own enforcers are covered by the Sepolia fork test.
contract MockDelegationManager {
    bytes32 public constant ROOT_AUTHORITY = bytes32(type(uint256).max);

    mapping(bytes32 => bool) public disabledDelegations;
    mapping(bytes32 => bool) public used;

    error NotDelegate();
    error Disabled();
    error AlreadyUsed();

    function _isMandate(Delegation memory d) internal pure returns (bool) {
        for (uint256 i; i < d.caveats.length; ++i) {
            bytes memory t = d.caveats[i].terms;
            if (t.length == 1 && t[0] == 0x01) return true;
        }
        return false;
    }

    function disable(bytes32 h) external {
        disabledDelegations[h] = true;
    }

    function getDelegationHash(Delegation calldata d) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                d.delegate, d.delegator, d.authority, keccak256(abi.encode(d.caveats)), d.salt
            )
        );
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
        Delegation[] memory chain = abi.decode(permissionContexts[0], (Delegation[]));
        require(chain.length == 1, "root only");
        Delegation memory d = chain[0];
        if (d.delegate != msg.sender) revert NotDelegate();
        bytes32 h = this.getDelegationHash(d);
        if (disabledDelegations[h]) revert Disabled();
        if (!_isMandate(d)) {
            if (used[h]) revert AlreadyUsed();
            used[h] = true;
        }

        for (uint256 i; i < d.caveats.length; ++i) {
            IMockEnforcer(d.caveats[i].enforcer)
                .beforeHook(
                    d.caveats[i].terms,
                    d.caveats[i].args,
                    modes[0],
                    executionCallDatas[0],
                    h,
                    d.delegator,
                    msg.sender
                );
        }
        MockSmartAccount(payable(d.delegator)).executeFromExecutor(modes[0], executionCallDatas[0]);
        for (uint256 i = d.caveats.length; i > 0; --i) {
            IMockEnforcer(d.caveats[i - 1].enforcer)
                .afterHook(
                    d.caveats[i - 1].terms,
                    d.caveats[i - 1].args,
                    modes[0],
                    executionCallDatas[0],
                    h,
                    d.delegator,
                    msg.sender
                );
        }
    }
}

interface IMockEnforcer {
    function beforeHook(
        bytes calldata,
        bytes calldata,
        bytes32,
        bytes calldata,
        bytes32,
        address,
        address
    ) external;

    function afterHook(
        bytes calldata,
        bytes calldata,
        bytes32,
        bytes calldata,
        bytes32,
        address,
        address
    ) external;
}
