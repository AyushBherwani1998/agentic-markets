// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {JobHookSubnameRegistrar} from "../src/JobHookSubnameRegistrar.sol";
import {IPermissionedRegistry, IRegistry} from "../src/interfaces/ens/IENSv2.sol";
import {EnsNameLib} from "../src/libraries/EnsNameLib.sol";

/// @dev Records register() calls and, like PermissionedRegistry, calls the ERC-1155 receiver hook
///      on contract owners.
contract MockRegistry {
    struct Registration {
        address owner;
        address resolver;
        uint256 roleBitmap;
        uint64 expiry;
    }

    mapping(uint256 => Registration) public registrations;
    mapping(uint256 => IPermissionedRegistry.Status) public statusOf;

    function register(
        string calldata label,
        address owner,
        IRegistry,
        address resolver,
        uint256 roleBitmap,
        uint64 expiry
    ) external returns (uint256 tokenId) {
        tokenId = uint256(keccak256(bytes(label)));
        require(statusOf[tokenId] == IPermissionedRegistry.Status.AVAILABLE, "taken");
        statusOf[tokenId] = IPermissionedRegistry.Status.REGISTERED;
        registrations[tokenId] = Registration(owner, resolver, roleBitmap, expiry);
        if (owner.code.length > 0) {
            ReentrantClaimer(owner).onERC1155Received(msg.sender, address(0), tokenId, 1, "");
        }
    }

    function getStatus(uint256 id) external view returns (IPermissionedRegistry.Status) {
        return statusOf[id];
    }

    function setStatus(string calldata label, IPermissionedRegistry.Status s) external {
        statusOf[uint256(keccak256(bytes(label)))] = s;
    }
}

contract ReentrantClaimer {
    JobHookSubnameRegistrar internal immutable registrar;
    bytes public reentryError;

    constructor(JobHookSubnameRegistrar r) {
        registrar = r;
    }

    function claim(string calldata label) external {
        registrar.claim(label, address(0));
    }

    function onERC1155Received(address, address, uint256, uint256, bytes calldata)
        external
        returns (bytes4)
    {
        try registrar.claim("second", address(0)) {}
        catch (bytes memory err) {
            reentryError = err;
        }
        return this.onERC1155Received.selector;
    }
}

contract JobHookSubnameRegistrarTest is Test {
    MockRegistry internal registry;
    JobHookSubnameRegistrar internal registrar;
    address internal admin = makeAddr("jobhook-unit-admin");
    address internal alice = makeAddr("jobhook-unit-alice");
    address internal bob = makeAddr("jobhook-unit-bob");
    address internal resolver = makeAddr("jobhook-unit-resolver");

    function setUp() public {
        registry = new MockRegistry();
        registrar = new JobHookSubnameRegistrar(
            IPermissionedRegistry(address(registry)), "jobhook.eth", admin
        );
    }

    function test_claimMintsToCallerWithOwnerRolesAndNoExpiry() public {
        uint256 expectedId = uint256(keccak256("alice"));
        vm.expectEmit(address(registrar));
        emit JobHookSubnameRegistrar.NameClaimed(
            alice, expectedId, "alice", "alice.jobhook.eth", resolver
        );
        vm.prank(alice);
        uint256 tokenId = registrar.claim("alice", resolver);

        assertEq(tokenId, expectedId);
        (address owner, address res, uint256 roles, uint64 expiry) = registry.registrations(tokenId);
        assertEq(owner, alice);
        assertEq(res, resolver);
        assertEq(roles, registrar.OWNER_ROLES());
        assertEq(expiry, type(uint64).max);
        assertEq(registrar.labelOf(alice), "alice");
        assertEq(registrar.nameOf(alice), "alice.jobhook.eth");
        assertEq(registrar.nameOf(bob), "");
        assertFalse(registrar.available("alice"));
    }

    function test_ownerRolesAreNotTransferable() public view {
        uint256 canTransferAdmin = (uint256(1) << 28) << 128;
        uint256 unregister = uint256(1) << 12;
        assertEq(registrar.OWNER_ROLES() & canTransferAdmin, 0);
        assertEq(registrar.OWNER_ROLES() & unregister, 0);
    }

    function test_oneNamePerAccount() public {
        vm.startPrank(alice);
        registrar.claim("alice", resolver);
        vm.expectRevert(
            abi.encodeWithSelector(JobHookSubnameRegistrar.AlreadyClaimed.selector, alice, "alice")
        );
        registrar.claim("alice2", resolver);
        vm.stopPrank();
    }

    function test_takenLabelReverts() public {
        vm.prank(alice);
        registrar.claim("alice", resolver);
        vm.prank(bob);
        vm.expectRevert(
            abi.encodeWithSelector(JobHookSubnameRegistrar.LabelUnavailable.selector, "alice")
        );
        registrar.claim("alice", resolver);
    }

    function test_reservedOrNonAvailableStatusIsUnavailable() public {
        registry.setStatus("held", IPermissionedRegistry.Status.RESERVED);
        assertFalse(registrar.available("held"));
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(JobHookSubnameRegistrar.LabelUnavailable.selector, "held")
        );
        registrar.claim("held", resolver);
    }

    function test_setReserved() public {
        string[] memory labels = new string[](2);
        labels[0] = "admin";
        labels[1] = "support";
        vm.prank(admin);
        registrar.setReserved(labels, true);
        assertFalse(registrar.available("admin"));
        assertTrue(registrar.isReserved(keccak256("support")));

        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(JobHookSubnameRegistrar.LabelUnavailable.selector, "admin")
        );
        registrar.claim("admin", resolver);

        vm.prank(admin);
        registrar.setReserved(labels, false);
        assertTrue(registrar.available("admin"));
    }

    function test_onlyOwnerAdmin() public {
        string[] memory labels = new string[](1);
        labels[0] = "x";
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(JobHookSubnameRegistrar.Unauthorized.selector, alice)
        );
        registrar.setReserved(labels, true);

        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(JobHookSubnameRegistrar.Unauthorized.selector, alice)
        );
        registrar.transferOwnership(alice);

        vm.prank(admin);
        registrar.transferOwnership(bob);
        assertEq(registrar.owner(), bob);
    }

    function test_validLabels() public view {
        assertTrue(registrar.isValidLabel("abc"));
        assertTrue(registrar.isValidLabel("a-b-c"));
        assertTrue(registrar.isValidLabel("123"));
        assertTrue(registrar.isValidLabel("trader-agent-7"));
        assertTrue(registrar.isValidLabel("abcdefghijklmnopqrstuvwxyz012345"));
    }

    function test_invalidLabels() public view {
        string[11] memory bad = [
            "",
            "ab",
            "abcdefghijklmnopqrstuvwxyz0123456",
            "-abc",
            "abc-",
            "a--b",
            "Alice",
            "a_b",
            "a b",
            "a.b",
            unicode"café"
        ];
        for (uint256 i; i < bad.length; ++i) {
            assertFalse(registrar.isValidLabel(bad[i]), bad[i]);
            assertFalse(registrar.available(bad[i]), bad[i]);
        }
    }

    function test_invalidLabelReverts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(JobHookSubnameRegistrar.InvalidLabel.selector, "Al"));
        registrar.claim("Al", resolver);
    }

    function test_reentrantClaimFromReceiverHookFails() public {
        ReentrantClaimer claimer = new ReentrantClaimer(registrar);
        claimer.claim("first");
        assertEq(registrar.labelOf(address(claimer)), "first");
        assertEq(
            claimer.reentryError(),
            abi.encodeWithSelector(
                JobHookSubnameRegistrar.AlreadyClaimed.selector, address(claimer), "first"
            )
        );
        assertTrue(registrar.available("second"));
    }

    function test_constructorRejectsZeroAddresses() public {
        vm.expectRevert(JobHookSubnameRegistrar.ZeroAddress.selector);
        new JobHookSubnameRegistrar(IPermissionedRegistry(address(0)), "jobhook.eth", admin);
        vm.expectRevert(JobHookSubnameRegistrar.ZeroAddress.selector);
        new JobHookSubnameRegistrar(
            IPermissionedRegistry(address(registry)), "jobhook.eth", address(0)
        );
    }
}

contract EnsNameLibTest is Test {
    function test_namehash() public pure {
        assertEq(EnsNameLib.namehash(""), bytes32(0));
        assertEq(
            EnsNameLib.namehash("eth"),
            0x93cdeb708b7545dc668eb9280176169d1c33cfd8ed6f04690a0bcc88a93fc4ae
        );
        assertEq(
            EnsNameLib.namehash("foo.eth"),
            0xde9b09fd7c5f901e23a3f19fecc54828e9c848539801e86591bd9801b019f84f
        );
    }

    function test_dnsEncode() public pure {
        assertEq(
            EnsNameLib.dnsEncode("alice.jobhook.eth"), hex"05616c696365076a6f62686f6f6b0365746800"
        );
        assertEq(EnsNameLib.dnsEncode("eth"), hex"0365746800");
        assertEq(EnsNameLib.dnsEncode(""), hex"00");
    }
}
