// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {Hooks} from "v4-core/libraries/Hooks.sol";
import {PoolModifyLiquidityTest} from "v4-core/test/PoolModifyLiquidityTest.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {JobHook} from "../../src/JobHook.sol";
import {JobHookRecords} from "../../src/JobHookRecords.sol";
import {JobMarket} from "../../src/JobMarket.sol";
import {JobRouter} from "../../src/JobRouter.sol";
import {SellerVerifier} from "../../src/SellerVerifier.sol";
import {Caveat, Delegation, IDelegationManager} from "../../src/interfaces/IDelegationManager.sol";
import {IJobMarketRouter} from "../../src/interfaces/IJobMarket.sol";
import {IIdentityRegistry} from "../../src/interfaces/IERC8004.sol";
import {
    IPermissionedRegistry,
    IVerifiableFactory,
    ResolverRolesLib
} from "../../src/interfaces/ens/IENSv2.sol";
import {AgentRegistrationLib} from "../../src/libraries/AgentRegistrationLib.sol";
import {EnsNameLib} from "../../src/libraries/EnsNameLib.sol";
import {MockEthRegistry} from "../mocks/JobHookMocks.sol";
import {
    MockDelegationManager,
    MockIdentityRegistry,
    MockPermissionedResolver,
    MockSmartAccount,
    MockUserRegistry,
    MockVerifiableFactory
} from "../mocks/JobMarketMocks.sol";

/// @notice The full JobHook stack on a real v4 PoolManager: JobMarket, JobRouter, JobHook,
///         JobHookRecords and SellerVerifier are the real contracts. ENSv2, ERC-8004 and the
///         delegation framework are stand-ins (the Sepolia fork test uses the real ones).
abstract contract JobStack is Test {
    uint160 internal constant SQRT_PRICE_1_1 = 79228162514264337593543950336;
    uint256 internal constant AGENT_ID = 11749;
    string internal constant LABEL = "trader-agent";
    uint256 internal constant EXECUTOR_TOKEN_ID = 0xe1;
    uint16 internal constant FEE_BPS = 30;
    uint128 internal constant MIN_BOND = 10e18;
    uint128 internal constant DISPUTE_BOND = 5e18;
    uint32 internal constant WINDOW_NEW = 1 days;
    uint32 internal constant WINDOW_TRUSTED = 1 hours;
    uint32 internal constant TRUSTED_AFTER = 3;
    uint32 internal constant DISPUTE_TIMEOUT = 2 days;
    uint32 internal constant EXIT_DELAY = 2 days;

    address internal owner = makeAddr("owner");
    address internal seller = makeAddr("seller");
    address internal executor = makeAddr("executor");
    address internal stranger = makeAddr("stranger");
    address internal resolverImpl = makeAddr("PermissionedResolverImpl");
    address internal registryImpl = makeAddr("UserRegistryImpl");

    IPoolManager internal manager;
    PoolModifyLiquidityTest internal liquidityRouter;
    MockERC20 internal usdc; // bond token, and the order's tokenIn
    MockERC20 internal weth; // the order's tokenOut
    PoolKey internal key;

    MockIdentityRegistry internal identity;
    MockEthRegistry internal ethRegistry;
    MockVerifiableFactory internal factory;
    MockPermissionedResolver internal resolver;
    MockUserRegistry internal executorRegistry;
    MockDelegationManager internal dm;
    MockSmartAccount internal buyer;

    JobHookRecords internal records;
    SellerVerifier internal verifier;
    JobMarket internal market;
    JobRouter internal router;
    JobHook internal hook;
    uint256 internal saltNonce;

    function setUp() public virtual {
        manager = IPoolManager(
            deployCode("out/PoolManager.sol/PoolManager.json", abi.encode(address(this)))
        );
        liquidityRouter = new PoolModifyLiquidityTest(manager);
        usdc = new MockERC20("USD Coin", "USDC", 18);
        weth = new MockERC20("Wrapped Ether", "WETH", 18);

        identity = new MockIdentityRegistry();
        ethRegistry = new MockEthRegistry();
        factory = new MockVerifiableFactory();
        resolver = new MockPermissionedResolver();
        executorRegistry = new MockUserRegistry();
        dm = new MockDelegationManager();

        records = new JobHookRecords(owner);
        verifier = new SellerVerifier(
            IIdentityRegistry(address(identity)),
            IPermissionedRegistry(address(ethRegistry)),
            IVerifiableFactory(address(factory)),
            resolverImpl,
            registryImpl,
            address(records)
        );
        market = new JobMarket(
            owner,
            JobMarket.Deps({
                bondToken: IERC20(address(usdc)), verifier: verifier, records: records
            }),
            defaultConfig()
        );
        router = new JobRouter(
            manager, IJobMarketRouter(address(market)), IDelegationManager(address(dm))
        );
        address hookAddress = address(
            uint160(Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG) | (uint160(0x4444) << 144)
        );
        deployCodeTo(
            "JobHook.sol:JobHook",
            abi.encode(manager, address(market), address(router), address(ethRegistry)),
            hookAddress
        );
        hook = JobHook(hookAddress);

        vm.startPrank(owner);
        market.setHook(address(hook));
        market.setRouter(address(router));
        records.setMarket(address(market));
        vm.stopPrank();

        key = _poolKey(address(hook));
        _initPool(key);

        _setUpSellerEns();
        buyer = new MockSmartAccount(address(dm));
        usdc.mint(address(buyer), 1_000e18);
    }

    function defaultConfig() internal pure returns (JobMarket.Config memory) {
        return JobMarket.Config({
            minBond: MIN_BOND,
            disputeBond: DISPUTE_BOND,
            maxFeeBps: 500,
            windowNew: WINDOW_NEW,
            windowTrusted: WINDOW_TRUSTED,
            trustedAfter: TRUSTED_AFTER,
            disputeTimeout: DISPUTE_TIMEOUT,
            exitDelay: EXIT_DELAY
        });
    }

    // ---------------------------------------------------------------------------------------
    // Pool
    // ---------------------------------------------------------------------------------------

    function _poolKey(address hooks) internal view returns (PoolKey memory) {
        (address a, address b) = address(usdc) < address(weth)
            ? (address(usdc), address(weth))
            : (address(weth), address(usdc));
        return PoolKey({
            currency0: Currency.wrap(a),
            currency1: Currency.wrap(b),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(hooks)
        });
    }

    function _initPool(PoolKey memory k) internal {
        manager.initialize(k, SQRT_PRICE_1_1);
        usdc.mint(address(this), 1e24);
        weth.mint(address(this), 1e24);
        usdc.approve(address(liquidityRouter), type(uint256).max);
        weth.approve(address(liquidityRouter), type(uint256).max);
        liquidityRouter.modifyLiquidity(
            k,
            IPoolManager.ModifyLiquidityParams({
                tickLower: -6000, tickUpper: 6000, liquidityDelta: 1e22, salt: 0
            }),
            ""
        );
    }

    // ---------------------------------------------------------------------------------------
    // Seller
    // ---------------------------------------------------------------------------------------

    /// @dev A seller set up the way onboarding leaves it: identity, name, resolver with the role
    ///      split and ENSIP-25 record, executor registry, and the executor's subname.
    function _setUpSellerEns() internal {
        identity.setAuthorized(AGENT_ID, seller, true);
        ethRegistry.set(LABEL, seller, address(resolver), address(executorRegistry));
        factory.setImpl(address(resolver), resolverImpl);
        factory.setImpl(address(executorRegistry), registryImpl);
        resolver.setRootRoles(seller, ResolverRolesLib.ROLE_SET_ADDRESS);
        resolver.setRootRoles(
            address(records), ResolverRolesLib.ROLE_SET_TEXT | ResolverRolesLib.ROLE_SET_TEXT_ADMIN
        );
        resolver.setTextByNode(sellerNode(), registrationKey(), "1");
        resolver.setTextByNode(sellerNode(), "jobhook.score", "999"); // planted, must be reset
        executorRegistry.setOwner(EXECUTOR_TOKEN_ID, executor);
        usdc.mint(seller, 100e18);
    }

    function sellerNode() internal pure returns (bytes32) {
        return EnsNameLib.namehash(string.concat(LABEL, ".eth"));
    }

    function registrationKey() internal view returns (string memory) {
        return AgentRegistrationLib.key(block.chainid, address(identity), AGENT_ID);
    }

    function _registerSeller() internal {
        vm.startPrank(seller);
        usdc.approve(address(market), MIN_BOND);
        market.registerSeller(AGENT_ID, LABEL, address(resolver), address(executorRegistry));
        market.listService(FEE_BPS);
        vm.stopPrank();
    }

    // ---------------------------------------------------------------------------------------
    // Orders
    // ---------------------------------------------------------------------------------------

    function _rootDelegation(address delegate, uint256 salt)
        internal
        view
        returns (Delegation memory d)
    {
        d.delegate = delegate;
        d.delegator = address(buyer);
        d.authority = dm.ROOT_AUTHORITY();
        d.caveats = new Caveat[](0);
        d.salt = salt;
    }

    function _context(Delegation memory root) internal pure returns (bytes memory) {
        Delegation[] memory chain = new Delegation[](1);
        chain[0] = root;
        return abi.encode(chain);
    }

    function _params(uint128 amountIn, uint128 minAmountOut, bytes32 delegationHash)
        internal
        view
        returns (JobMarket.CreateOrderParams memory)
    {
        return JobMarket.CreateOrderParams({
            agentId: AGENT_ID,
            executor: executor,
            executorTokenId: EXECUTOR_TOKEN_ID,
            tokenIn: address(usdc),
            tokenOut: address(weth),
            amountIn: amountIn,
            minAmountOut: minAmountOut,
            deadline: uint64(block.timestamp + 1 days),
            delegationHash: delegationHash,
            maxFee: type(uint128).max
        });
    }

    /// @dev Creates an order paid by a fresh root delegation from the buyer to the router.
    function _order(uint128 amountIn, uint128 minAmountOut)
        internal
        returns (bytes32 orderId, bytes memory context)
    {
        Delegation memory root = _rootDelegation(address(router), ++saltNonce);
        context = _context(root);
        // Compute arguments before pranking: vm.prank applies to the next external call.
        JobMarket.CreateOrderParams memory p =
            _params(amountIn, minAmountOut, dm.getDelegationHash(root));
        vm.prank(address(buyer));
        orderId = market.createOrder(p);
    }

    function _fill(bytes32 orderId, bytes memory context) internal returns (uint256) {
        vm.prank(executor);
        return router.fill(orderId, key, context);
    }
}
