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

import {AgentTokens} from "../../src/AgentTokens.sol";
import {DemoVault} from "../../src/DemoVault.sol";
import {JobHook} from "../../src/JobHook.sol";
import {JobHookRecords} from "../../src/JobHookRecords.sol";
import {JobMandates} from "../../src/JobMandates.sol";
import {JobMarket} from "../../src/JobMarket.sol";
import {JobMarketEnforcer, Execution} from "../../src/JobMarketEnforcer.sol";
import {JobSwapAdapter} from "../../src/JobSwapAdapter.sol";
import {SellerVerifier} from "../../src/SellerVerifier.sol";
import {Caveat, Delegation} from "../../src/interfaces/IDelegationManager.sol";
import {IAgentTokens, IJobMarket} from "../../src/interfaces/IJobMarket.sol";
import {IJobMandates} from "../../src/interfaces/IJobMandates.sol";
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

/// @notice The full JobHook v2 stack on a real v4 PoolManager: JobMarket, JobMarketEnforcer,
///         AgentTokens, JobHook, JobSwapAdapter, DemoVault, JobHookRecords and SellerVerifier are
///         the real contracts. ENSv2, ERC-8004 and the delegation framework are stand-ins (the
///         Sepolia fork test uses the real ones).
abstract contract JobStack is Test {
    uint160 internal constant SQRT_PRICE_1_1 = 79228162514264337593543950336;
    bytes32 internal constant SINGLE = bytes32(0);
    bytes32 internal constant BATCH = bytes32(uint256(1) << 248);
    uint256 internal constant AGENT_ID = 11749;
    string internal constant LABEL = "trader-agent";
    uint256 internal constant EXECUTOR_TOKEN_ID = 0xe1;
    /// 18-decimal test USDC: the launch price is 1e-5 USDC per agent token.
    int24 internal constant LAUNCH_TICK = -115_200;
    uint128 internal constant FEE = 1e18;
    uint128 internal constant MIN_BOND = 10e18;
    uint128 internal constant DISPUTE_BOND = 5e18;
    uint128 internal constant MIN_STAKE = 10_000_000e18; // 1% of the supply
    uint16 internal constant SLASH_STAKE_BPS = 5_000;
    uint32 internal constant SETTLE_GRACE = 1 hours;
    uint32 internal constant WINDOW_NEW = 1 days;
    uint32 internal constant WINDOW_TRUSTED = 1 hours;
    uint32 internal constant TRUSTED_AFTER = 3;
    uint32 internal constant DISPUTE_TIMEOUT = 2 days;
    uint32 internal constant EXIT_DELAY = 2 days;

    address internal owner = makeAddr("owner");
    address internal seller = makeAddr("seller");
    address internal executor = makeAddr("executor");
    address internal stranger = makeAddr("stranger");
    address internal treasury = makeAddr("treasury");
    address internal resolverImpl = makeAddr("PermissionedResolverImpl");
    address internal registryImpl = makeAddr("UserRegistryImpl");

    IPoolManager internal manager;
    PoolModifyLiquidityTest internal liquidityRouter;
    MockERC20 internal usdc; // bond token, fees, and the swap job's tokenIn
    MockERC20 internal weth; // the swap job's tokenOut
    PoolKey internal jobKey; // an ordinary hookless USDC/WETH pool: the swap job's venue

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
    JobMarketEnforcer internal enforcer;
    JobMandates internal mandates;
    AgentTokens internal agentTokens;
    JobHook internal hook;
    JobSwapAdapter internal adapter;
    DemoVault internal vault;
    uint256 internal saltNonce;

    function setUp() public virtual {
        manager = IPoolManager(
            deployCode("out/PoolManager.sol/PoolManager.json", abi.encode(address(this)))
        );
        liquidityRouter = new PoolModifyLiquidityTest(manager);
        address at = _usdcAt();
        if (at == address(0)) {
            usdc = new MockERC20("USD Coin", "USDC", 18);
        } else {
            deployCodeTo("MockERC20.sol:MockERC20", abi.encode("USD Coin", "USDC", uint8(18)), at);
            usdc = MockERC20(at);
        }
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
        agentTokens = new AgentTokens(manager, IERC20(address(usdc)), address(market), LAUNCH_TICK);
        address hookAddress = address(
            uint160(
                Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG
                    | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG
            ) | (uint160(0x4444) << 144)
        );
        deployCodeTo(
            "JobHook.sol:JobHook",
            abi.encode(manager, address(agentTokens), owner, defaultHookParams()),
            hookAddress
        );
        hook = JobHook(hookAddress);
        agentTokens.setHook(IHooks(hookAddress));
        enforcer = new JobMarketEnforcer(
            owner,
            IJobMarket(address(market)),
            address(dm),
            IPermissionedRegistry(address(ethRegistry))
        );
        mandates = new JobMandates(market, IAgentTokens(address(agentTokens)), address(enforcer));
        agentTokens.setMandates(address(mandates));
        adapter = new JobSwapAdapter(manager);
        vault = new DemoVault(IERC20(address(usdc)), "Demo Vault A", "dvA", 600, owner);

        vm.startPrank(owner);
        market.setEnforcer(address(enforcer));
        market.setAgentTokens(address(agentTokens));
        records.setMarket(address(market));
        enforcer.setMandates(IJobMandates(address(mandates)));
        vm.stopPrank();

        jobKey = _jobPoolKey();
        _initJobPool(jobKey);

        _setUpSellerEns();
        buyer = new MockSmartAccount(address(dm));
        usdc.mint(address(buyer), 1_000e18);
    }

    /// @dev Where to put the test USDC (0 = wherever `new` puts it). Sets which side of each
    ///      agent pool USDC is on.
    function _usdcAt() internal pure virtual returns (address) {
        return address(0);
    }

    function defaultConfig() internal pure returns (JobMarket.Config memory) {
        return JobMarket.Config({
            minBond: MIN_BOND,
            disputeBond: DISPUTE_BOND,
            maxFee: 100e18,
            minStake: MIN_STAKE,
            slashStakeBps: SLASH_STAKE_BPS,
            settleGrace: SETTLE_GRACE,
            windowNew: WINDOW_NEW,
            windowTrusted: WINDOW_TRUSTED,
            trustedAfter: TRUSTED_AFTER,
            disputeTimeout: DISPUTE_TIMEOUT,
            exitDelay: EXIT_DELAY
        });
    }

    function defaultHookParams() internal view returns (JobHook.Params memory) {
        return JobHook.Params({
            baseFee: 10_000, // 1%
            revenueFee: 3_000, // 0.3%
            surgeFee: 100_000, // 10%
            maxDeviationBps: 300, // 3%
            burnBps: 3_000,
            protocolBps: 500,
            treasury: treasury
        });
    }

    // ---------------------------------------------------------------------------------------
    // Pools
    // ---------------------------------------------------------------------------------------

    function _jobPoolKey() internal view returns (PoolKey memory) {
        (address a, address b) = address(usdc) < address(weth)
            ? (address(usdc), address(weth))
            : (address(weth), address(usdc));
        return PoolKey({
            currency0: Currency.wrap(a),
            currency1: Currency.wrap(b),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(0))
        });
    }

    function _initJobPool(PoolKey memory k) internal {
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

    /// @dev The agent's JobHook pool.
    function _agentKey() internal view returns (PoolKey memory) {
        return agentTokens.poolKey(AGENT_ID);
    }

    function _agentToken() internal view returns (MockERC20) {
        return MockERC20(agentTokens.tokenOf(AGENT_ID));
    }

    /// @dev An ordinary swap on the agent pool by `who` through the adapter (USDC in when
    ///      `buyToken`, otherwise the agent token in).
    function _trade(address who, bool buyToken, uint128 amountIn) internal returns (uint256) {
        PoolKey memory k = _agentKey();
        address tokenIn = buyToken ? address(usdc) : address(_agentToken());
        bool zeroForOne = Currency.unwrap(k.currency0) == tokenIn;
        vm.startPrank(who);
        IERC20(tokenIn).approve(address(adapter), amountIn);
        uint256 out = adapter.swapExactIn(k, zeroForOne, amountIn, 0, "");
        vm.stopPrank();
        return out;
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

    /// @dev Registers (USDC bond), launches the agent token if needed, stakes and lists.
    function _registerSeller() internal {
        vm.startPrank(seller);
        usdc.approve(address(market), MIN_BOND);
        market.registerSeller(AGENT_ID, LABEL, address(resolver), address(executorRegistry));
        if (agentTokens.tokenOf(AGENT_ID) == address(0)) {
            agentTokens.launch(AGENT_ID, "Trader Agent", "TRADER");
        }
        IERC20(agentTokens.tokenOf(AGENT_ID)).approve(address(market), MIN_STAKE);
        market.addStake(MIN_STAKE);
        market.listService(FEE);
        vm.stopPrank();
    }

    // ---------------------------------------------------------------------------------------
    // Orders
    // ---------------------------------------------------------------------------------------

    function _caveats() internal view returns (Caveat[] memory c) {
        c = new Caveat[](1);
        c[0] = Caveat({enforcer: address(enforcer), terms: "", args: ""});
    }

    function _rootDelegation(address delegate, uint256 salt)
        internal
        view
        returns (Delegation memory d)
    {
        d.delegate = delegate;
        d.delegator = address(buyer);
        d.authority = dm.ROOT_AUTHORITY();
        d.caveats = _caveats();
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
            outcome: IJobMarket.Outcome.Balance,
            tokenIn: address(usdc),
            tokenOut: address(weth),
            amountIn: amountIn,
            minAmountOut: minAmountOut,
            deadline: uint64(block.timestamp + 1 days),
            delegationHash: delegationHash,
            maxFee: type(uint128).max
        });
    }

    function _create(JobMarket.CreateOrderParams memory p) internal returns (bytes32 orderId) {
        vm.startPrank(address(buyer));
        usdc.approve(address(market), p.maxFee == type(uint128).max ? FEE : p.maxFee);
        orderId = market.createOrder(p);
        vm.stopPrank();
    }

    /// @dev Creates a swap order with a fresh delegation from the buyer to the executor.
    function _order(uint128 amountIn, uint128 minAmountOut)
        internal
        returns (bytes32 orderId, bytes memory context)
    {
        Delegation memory root = _rootDelegation(executor, ++saltNonce);
        context = _context(root);
        orderId = _create(_params(amountIn, minAmountOut, dm.getDelegationHash(root)));
    }

    /// @dev The swap job's calls, run from the buyer's account: approve the adapter, swap
    ///      `amountIn` USDC for WETH on the job pool.
    function _swapCalls(uint128 amountIn) internal view returns (bytes memory) {
        Execution[] memory calls = new Execution[](2);
        calls[0] = Execution(
            address(usdc), 0, abi.encodeCall(IERC20.approve, (address(adapter), amountIn))
        );
        bool zeroForOne = Currency.unwrap(jobKey.currency0) == address(usdc);
        calls[1] = Execution(
            address(adapter),
            0,
            abi.encodeCall(JobSwapAdapter.swapExactIn, (jobKey, zeroForOne, amountIn, 0, ""))
        );
        return abi.encode(calls);
    }

    function _redeem(bytes memory context, bytes32 mode, bytes memory executionData) internal {
        bytes[] memory contexts = new bytes[](1);
        contexts[0] = context;
        bytes32[] memory modes = new bytes32[](1);
        modes[0] = mode;
        bytes[] memory executions = new bytes[](1);
        executions[0] = executionData;
        vm.prank(executor);
        dm.redeemDelegations(contexts, modes, executions);
    }

    /// @dev The executor runs the order's swap job (the whole `amountIn`).
    function _fill(bytes32 orderId, bytes memory context) internal {
        _redeem(context, BATCH, _swapCalls(market.getOrder(orderId).amountIn));
    }
}
