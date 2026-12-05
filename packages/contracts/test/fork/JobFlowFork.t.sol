// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console2} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {FullMath} from "v4-core/libraries/FullMath.sol";
import {Hooks} from "v4-core/libraries/Hooks.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";
import {PoolModifyLiquidityTest} from "v4-core/test/PoolModifyLiquidityTest.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";

import {JobHook} from "../../src/JobHook.sol";
import {JobHookRecords} from "../../src/JobHookRecords.sol";
import {JobMarket} from "../../src/JobMarket.sol";
import {JobRouter} from "../../src/JobRouter.sol";
import {SellerVerifier} from "../../src/SellerVerifier.sol";
import {Caveat, Delegation, IDelegationManager} from "../../src/interfaces/IDelegationManager.sol";
import {IJobMarket, IJobMarketRouter} from "../../src/interfaces/IJobMarket.sol";
import {IIdentityRegistry} from "../../src/interfaces/IERC8004.sol";
import {
    Grant,
    IPermissionedRegistry,
    IPermissionedResolver,
    IRegistry,
    IUserRegistry,
    IVerifiableFactory,
    RegistryRolesLib,
    ResolverRolesLib
} from "../../src/interfaces/ens/IENSv2.sol";
import {AgentRegistrationLib} from "../../src/libraries/AgentRegistrationLib.sol";
import {EnsNameLib} from "../../src/libraries/EnsNameLib.sol";
import {EnsSepolia} from "../../script/base/EnsSepolia.sol";
import {JobHookEnsSetup} from "../../script/base/JobHookEnsSetup.sol";
import {JobHookSepolia} from "../../script/base/JobHookSepolia.sol";

interface IIdentityRegister {
    function register(string calldata agentURI) external returns (uint256 agentId);
}

interface IWETH {
    function deposit() external payable;
}

/// @notice The whole job on a Sepolia fork, against the real deployed infrastructure: Uniswap v4
///         PoolManager, MetaMask DelegationManager and caveat enforcers, a MetaMask Hybrid smart
///         account as the buyer, ENSv2 names, resolvers and registries, ERC-8004 identity, and
///         Circle USDC / WETH. Only our contracts are new. Nothing is broadcast.
///
///   SEPOLIA_RPC_URL=... forge test --match-path test/fork/JobFlowFork.t.sol -vv
///
/// Skipped without SEPOLIA_RPC_URL (or a Sepolia --fork-url).
contract JobFlowForkTest is Test, JobHookEnsSetup {
    IPoolManager constant POOL_MANAGER = IPoolManager(JobHookSepolia.POOL_MANAGER);
    IDelegationManager constant DM = IDelegationManager(JobHookSepolia.DELEGATION_MANAGER);
    IERC20 constant USDC = IERC20(JobHookSepolia.USDC);
    IERC20 constant WETH = IERC20(JobHookSepolia.WETH);

    uint128 constant AMOUNT_IN = 100e6; // 100 USDC
    uint128 constant MIN_OUT = 0.03e18; // pool seeded at 3,000 USDC/ETH, so ~0.0332 WETH
    uint16 constant FEE_BPS = 30;
    uint128 constant FEE = 0.3e6;

    EnsConfig internal cfg;
    string internal label;
    uint256 internal agentId;
    IPermissionedResolver internal mainResolver;
    IUserRegistry internal executorRegistry;
    uint256 internal executorTokenId;

    address internal owner = makeAddr("jobhook-owner");
    address internal seller = makeAddr("jobhook-fork-seller");
    address internal executor = makeAddr("jobhook-fork-executor");
    address internal buyerSigner;
    uint256 internal buyerSignerKey;
    address internal buyer; // Hybrid smart account

    JobHookRecords internal records;
    SellerVerifier internal verifier;
    JobMarket internal market;
    JobRouter internal router;
    JobHook internal hook;
    PoolKey internal key;

    function setUp() public {
        if (block.chainid != EnsSepolia.CHAIN_ID) {
            string memory rpc = vm.envOr("SEPOLIA_RPC_URL", string(""));
            if (bytes(rpc).length == 0) {
                vm.skip(true);
                return;
            }
            vm.createSelectFork(rpc);
        }
        _deployJobHook();
        _onboardSeller();
        _createBuyerAndExecutor();
        _createPool();
    }

    // ---------------------------------------------------------------------------------------
    // Tests
    // ---------------------------------------------------------------------------------------

    function test_fork_fullJob() public {
        (bytes32 orderId, bytes memory ctx) = _order(_caveats(AMOUNT_IN + FEE), 1);
        uint256 buyerUsdc = USDC.balanceOf(buyer);

        vm.prank(executor);
        uint256 out = router.fill(orderId, key, ctx);
        console2.log("buyer received WETH (wei):", out);

        assertEq(USDC.balanceOf(buyer), buyerUsdc - AMOUNT_IN - FEE, "buyer paid amount + fee");
        assertEq(WETH.balanceOf(buyer), out, "output delivered to the buyer");
        assertGe(out, MIN_OUT, "limit respected");
        assertEq(USDC.balanceOf(address(router)), 0, "router keeps nothing");
        assertEq(uint8(market.getOrder(orderId).status), uint8(IJobMarket.OrderStatus.Filled));

        vm.warp(market.getOrder(orderId).challengeEnds);
        market.settle(orderId);
        uint256 sellerUsdc = USDC.balanceOf(seller);
        vm.prank(seller);
        market.claim(address(USDC));
        assertEq(USDC.balanceOf(seller), sellerUsdc + FEE, "seller paid the fee");

        string memory name = string.concat(label, ".eth");
        assertEq(
            verifier.readText(address(mainResolver), name, "jobhook.fills"),
            "1",
            "score record on ENS"
        );
        assertEq(verifier.readText(address(mainResolver), name, "jobhook.score"), "100");
    }

    function test_fork_realEnforcerRejectsAnUnderfundedDelegation() public {
        // The buyer's ERC20TransferAmount cap covers the notional but not the fee.
        (bytes32 orderId, bytes memory ctx) = _order(_caveats(AMOUNT_IN), 2);
        vm.prank(executor);
        vm.expectRevert();
        router.fill(orderId, key, ctx);
        assertEq(uint8(market.getOrder(orderId).status), uint8(IJobMarket.OrderStatus.Open));
    }

    function test_fork_delegationIsSingleUse() public {
        // LimitedCalls(1): even a second order recording the same delegation can't reuse it.
        Caveat[] memory caveats = _caveats(AMOUNT_IN + FEE);
        (bytes32 first, bytes memory ctx) = _order(caveats, 3);
        vm.prank(executor);
        router.fill(first, key, ctx);

        Delegation[] memory chain = abi.decode(ctx, (Delegation[]));
        JobMarket.CreateOrderParams memory p = _params(DM.getDelegationHash(chain[0]));
        vm.prank(buyer);
        bytes32 second = market.createOrder(p);
        vm.prank(executor);
        vm.expectRevert();
        router.fill(second, key, ctx);
    }

    function test_fork_killSwitchUnregisterStopsTheFill() public {
        (bytes32 orderId, bytes memory ctx) = _order(_caveats(AMOUNT_IN + FEE), 4);
        // The buyer revokes the executor's ENS subname with the role the seller granted.
        vm.prank(buyer);
        executorRegistry.unregister(executorTokenId);
        vm.prank(executor);
        vm.expectRevert();
        router.fill(orderId, key, ctx);
    }

    // ---------------------------------------------------------------------------------------
    // Setup
    // ---------------------------------------------------------------------------------------

    function _deployJobHook() internal {
        records = new JobHookRecords(owner);
        verifier = new SellerVerifier(
            IIdentityRegistry(JobHookSepolia.IDENTITY_REGISTRY),
            IPermissionedRegistry(EnsSepolia.ETH_REGISTRY),
            IVerifiableFactory(EnsSepolia.VERIFIABLE_FACTORY),
            EnsSepolia.PERMISSIONED_RESOLVER_IMPL,
            EnsSepolia.USER_REGISTRY_IMPL,
            address(records)
        );
        market = new JobMarket(
            owner,
            JobMarket.Deps({bondToken: USDC, verifier: verifier, records: records}),
            JobMarket.Config({
                minBond: 10e6,
                disputeBond: 5e6,
                maxFeeBps: 500,
                windowNew: 1 days,
                windowTrusted: 1 hours,
                trustedAfter: 10,
                disputeTimeout: 2 days,
                exitDelay: 2 days
            })
        );
        router = new JobRouter(POOL_MANAGER, IJobMarketRouter(address(market)), DM);
        address hookAddress = address(
            uint160(Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG) | (uint160(0x4a0b) << 144)
        );
        deployCodeTo(
            "JobHook.sol:JobHook",
            abi.encode(POOL_MANAGER, address(market), address(router), EnsSepolia.ETH_REGISTRY),
            hookAddress
        );
        hook = JobHook(hookAddress);
        vm.startPrank(owner);
        market.setHook(address(hook));
        market.setRouter(address(router));
        records.setMarket(address(market));
        vm.stopPrank();
    }

    /// @dev What `pnpm seller:onboard` does, with JobHookRecords holding the text role.
    function _onboardSeller() internal {
        cfg = _loadConfig();
        label = string.concat("jh-fork-seller-", vm.toString(block.number));
        cfg.parentLabel = label;
        cfg.parentName = string.concat(label, ".eth");
        vm.deal(seller, 1 ether);

        vm.startPrank(seller);
        agentId = IIdentityRegister(JobHookSepolia.IDENTITY_REGISTRY)
            .register("data:,jobhook-fork-seller");

        bytes32 secret = keccak256("jobhook fork seller");
        cfg.ethRegistrar.commit(_commitment(cfg, seller, secret));
        vm.warp(block.timestamp + cfg.ethRegistrar.MIN_COMMITMENT_AGE() + 1);
        _registerParent(cfg, seller, secret);

        executorRegistry = _deployUserRegistry(
            cfg,
            seller,
            RegistryRolesLib.ROLE_REGISTRAR | RegistryRolesLib.ROLE_UNREGISTER
                | RegistryRolesLib.ROLE_UNREGISTER_ADMIN | RegistryRolesLib.ROLE_SET_PARENT
                | RegistryRolesLib.ROLE_RENEW
        );
        _wireUserRegistry(cfg, executorRegistry);

        mainResolver = _deployMainResolver();
        cfg.ethRegistry.setResolver(uint256(EnsNameLib.labelhash(label)), address(mainResolver));

        deal(address(USDC), seller, 100e6);
        USDC.approve(address(market), 10e6);
        market.registerSeller(agentId, label, address(mainResolver), address(executorRegistry));
        market.listService(FEE_BPS);
        vm.stopPrank();
        console2.log("seller:", cfg.parentName, "agentId:", agentId);
    }

    /// @dev Main resolver with the role split from docs/design.md 5.1: the seller gets address
    ///      setters only, JobHookRecords gets the text role and its admin, and the ENSIP-25 record
    ///      is written during initialize.
    function _deployMainResolver() internal returns (IPermissionedResolver) {
        Grant[] memory grants = new Grant[](2);
        grants[0] = Grant({
            account: seller,
            roleBitmap: ResolverRolesLib.ROLE_SET_ADDRESS
                | (ResolverRolesLib.ROLE_SET_ADDRESS << 128)
        });
        grants[1] = Grant({
            account: address(records),
            roleBitmap: ResolverRolesLib.ROLE_SET_TEXT | ResolverRolesLib.ROLE_SET_TEXT_ADMIN
        });
        bytes[] memory calls = new bytes[](1);
        calls[0] = abi.encodeCall(
            IPermissionedResolver.setText,
            (
                EnsNameLib.dnsEncode(cfg.parentName),
                AgentRegistrationLib.key(block.chainid, JobHookSepolia.IDENTITY_REGISTRY, agentId),
                "1"
            )
        );
        return IPermissionedResolver(
            cfg.verifiableFactory
                .deployProxy(
                    EnsSepolia.PERMISSIONED_RESOLVER_IMPL,
                    uint256(keccak256(abi.encode("JobHook main resolver", label))),
                    abi.encodeCall(IPermissionedResolver.initialize, (grants, calls))
                )
        );
    }

    /// @dev Buyer: a real MetaMask Hybrid smart account (ERC1967 proxy to the deployed
    ///      HybridDeleGator). Executor: the address the seller registers `buyer1.<seller>.eth` to,
    ///      with the buyer's revoke right granted.
    function _createBuyerAndExecutor() internal {
        (buyerSigner, buyerSignerKey) = makeAddrAndKey("jobhook-fork-buyer-signer");
        buyer = address(
            new ERC1967Proxy(
                EnsSepolia.HYBRID_DELEGATOR_IMPL,
                abi.encodeWithSignature(
                    "initialize(address,string[],uint256[],uint256[])",
                    buyerSigner,
                    new string[](0),
                    new uint256[](0),
                    new uint256[](0)
                )
            )
        );
        deal(address(USDC), buyer, 1_000e6);

        vm.startPrank(seller);
        uint256 tokenId = executorRegistry.register(
            "buyer1",
            executor,
            IRegistry(address(0)),
            address(0),
            0,
            uint64(block.timestamp + 365 days)
        );
        executorRegistry.grantRoles(tokenId, RegistryRolesLib.ROLE_UNREGISTER, buyer);
        vm.stopPrank();
        // Granting regenerates the token id: pin the current one.
        executorTokenId = executorRegistry.getTokenId(uint256(EnsNameLib.labelhash("buyer1")));
        assertEq(executorRegistry.ownerOf(executorTokenId), executor);
    }

    /// @dev USDC/WETH pool with JobHook at 3,000 USDC per ETH, seeded with liquidity.
    function _createPool() internal {
        key = PoolKey({
            currency0: Currency.wrap(address(USDC)), // 0x1c7D… < 0xfFf9…
            currency1: Currency.wrap(address(WETH)),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        // price = WETH wei per USDC unit = 1e18 / (3000 * 1e6)
        uint160 sqrtPrice = uint160(Math.sqrt(FullMath.mulDiv(1e12, 1 << 192, 3000)));
        POOL_MANAGER.initialize(key, sqrtPrice);
        int24 tick = TickMath.getTickAtSqrtPrice(sqrtPrice);
        int24 lower = ((tick - 6000) / 60) * 60;
        int24 upper = ((tick + 6000) / 60) * 60;

        PoolModifyLiquidityTest lp = new PoolModifyLiquidityTest(POOL_MANAGER);
        deal(address(USDC), address(this), 1_000_000e6);
        vm.deal(address(this), 1_000 ether);
        IWETH(address(WETH)).deposit{value: 1_000 ether}();
        USDC.approve(address(lp), type(uint256).max);
        WETH.approve(address(lp), type(uint256).max);
        lp.modifyLiquidity(
            key,
            IPoolManager.ModifyLiquidityParams({
                tickLower: lower, tickUpper: upper, liquidityDelta: 1e15, salt: 0
            }),
            ""
        );
    }

    // ---------------------------------------------------------------------------------------
    // Orders and delegations
    // ---------------------------------------------------------------------------------------

    /// @dev The order caveats from docs/design.md 5.2, enforced by the real enforcers.
    function _caveats(uint256 cap) internal view returns (Caveat[] memory c) {
        c = new Caveat[](7);
        c[0] = Caveat(JobHookSepolia.ALLOWED_TARGETS_ENFORCER, abi.encodePacked(address(USDC)), "");
        c[1] = Caveat(
            JobHookSepolia.ALLOWED_METHODS_ENFORCER, abi.encodePacked(IERC20.transfer.selector), ""
        );
        // transfer(address to, …): `to` (offset 4) must be the router.
        c[2] = Caveat(
            JobHookSepolia.ALLOWED_CALLDATA_ENFORCER,
            abi.encodePacked(uint256(4), abi.encode(address(router))),
            ""
        );
        c[3] = Caveat(
            JobHookSepolia.ERC20_TRANSFER_AMOUNT_ENFORCER, abi.encodePacked(address(USDC), cap), ""
        );
        c[4] = Caveat(
            JobHookSepolia.TIMESTAMP_ENFORCER,
            abi.encodePacked(uint128(0), uint128(block.timestamp + 1 days)),
            ""
        );
        c[5] = Caveat(JobHookSepolia.LIMITED_CALLS_ENFORCER, abi.encodePacked(uint256(1)), "");
        c[6] = Caveat(JobHookSepolia.REDEEMER_ENFORCER, abi.encodePacked(address(router)), "");
    }

    /// @dev Signs a root delegation buyer → router and creates the order recording it.
    function _order(Caveat[] memory caveats, uint256 salt)
        internal
        returns (bytes32 orderId, bytes memory ctx)
    {
        Delegation memory d = Delegation({
            delegate: address(router),
            delegator: buyer,
            authority: DM.ROOT_AUTHORITY(),
            caveats: caveats,
            salt: salt,
            signature: ""
        });
        bytes32 h = DM.getDelegationHash(d);
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", DM.getDomainHash(), h));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(buyerSignerKey, digest);
        d.signature = abi.encodePacked(r, s, v);
        Delegation[] memory chain = new Delegation[](1);
        chain[0] = d;
        ctx = abi.encode(chain);

        JobMarket.CreateOrderParams memory p = _params(h);
        vm.prank(buyer);
        orderId = market.createOrder(p);
    }

    function _params(bytes32 delegationHash)
        internal
        view
        returns (JobMarket.CreateOrderParams memory)
    {
        return JobMarket.CreateOrderParams({
            agentId: agentId,
            executor: executor,
            executorTokenId: executorTokenId,
            tokenIn: address(USDC),
            tokenOut: address(WETH),
            amountIn: AMOUNT_IN,
            minAmountOut: MIN_OUT,
            deadline: uint64(block.timestamp + 1 days),
            delegationHash: delegationHash,
            maxFee: FEE
        });
    }
}
