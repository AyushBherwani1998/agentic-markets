import { parseAbi } from "viem";

// Minimal ABIs for the calls onboarding makes. ENSv2 signatures match
// packages/contracts/src/interfaces/ens/IENSv2.sol (contracts-v2 v1.0.1);
// ERC-8004 matches erc-8004/erc-8004-contracts IdentityRegistryUpgradeable.

export const identityRegistryAbi = parseAbi([
  "function register(string agentURI) returns (uint256 agentId)",
  "function setAgentURI(uint256 agentId, string newURI)",
  "function tokenURI(uint256 agentId) view returns (string)",
  "function ownerOf(uint256 agentId) view returns (address)",
  "function balanceOf(address owner) view returns (uint256)",
  "function isAuthorizedOrOwner(address spender, uint256 agentId) view returns (bool)",
  "function approve(address to, uint256 agentId)",
  "function getApproved(uint256 agentId) view returns (address)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
]);

export const ethRegistrarAbi = parseAbi([
  "function commit(bytes32 commitment)",
  "function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256 tokenId)",
  "function commitmentAt(bytes32 commitment) view returns (uint64)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
  "function isAvailable(string label) view returns (bool)",
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)",
  "function MIN_COMMITMENT_AGE() view returns (uint64)",
  "function MAX_COMMITMENT_AGE() view returns (uint64)",
]);

/** ETHRegistry and UserRegistry (both PermissionedRegistry). */
export const registryAbi = parseAbi([
  "function getOwner(uint256 anyId) view returns (address)",
  "function getExpiry(uint256 anyId) view returns (uint64)",
  "function getResolver(string label) view returns (address)",
  "function getSubregistry(string label) view returns (address)",
  "function getParent() view returns (address parent, string label)",
  "function setResolver(uint256 anyId, address resolver)",
  "function setSubregistry(uint256 anyId, address registry)",
  "function setParent(address parent, string label)",
  "function hasRootRoles(uint256 roleBitmap, address account) view returns (bool)",
  "function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry) returns (uint256 tokenId)",
  "function grantRoles(uint256 anyId, uint256 roleBitmap, address account) returns (bool)",
  "function hasRoles(uint256 anyId, uint256 roleBitmap, address account) view returns (bool)",
  "function getTokenId(uint256 anyId) view returns (uint256)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function latestOwnerOf(uint256 tokenId) view returns (address)",
  "function renew(uint256 anyId, uint64 newExpiry)",
]);

const grantTuple = "(address account, uint256 roleBitmap)[]";

export const userRegistryAbi = parseAbi([
  `function initialize(${grantTuple} grants)`,
]);

export const verifiableFactoryAbi = parseAbi([
  "function deployProxy(address implementation, uint256 salt, bytes data) returns (address proxy)",
  "function predictProxyAddress(address deployer, uint256 salt) view returns (address proxy)",
  "function verifyContract(address proxy) view returns (address implementation)",
]);

export const permissionedResolverAbi = parseAbi([
  `function initialize(${grantTuple} grants, bytes[] calls)`,
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
  "function setText(bytes name, string key, string value)",
  "function multicall(bytes[] data) returns (bytes[] results)",
  // ENSv2 resolvers have no plain getters: every read goes through resolve() (ENSIP-10).
  "function resolve(bytes name, bytes data) view returns (bytes)",
  "function hasRootRoles(uint256 roleBitmap, address account) view returns (bool)",
]);

export const reverseRegistrarAbi = parseAbi([
  "function setName(string name) returns (bytes32 node)",
]);

export const erc20Abi = parseAbi([
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function mint(address to, uint256 amount)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
]);

/** IJobMarket.OrderStatus, by position. */
export const ORDER_STATUS = ["None", "Open", "Filled", "Settled", "Refunded", "Cancelled", "Disputed", "Expired"] as const;

/** IJobMarket.Outcome: what an order's result is measured in. */
export const OUTCOME = { Balance: 0, VaultValue: 1 } as const;
export type Outcome = (typeof OUTCOME)[keyof typeof OUTCOME];

const orderTuple =
  "(address buyer, uint64 deadline, uint8 status, uint8 outcome, address executor, uint64 filledAt, address tokenIn, uint64 challengeEnds, address tokenOut, uint64 disputeEnds, uint128 amountIn, uint128 minAmountOut, uint128 fee, uint128 amountOut, uint128 disputeBond, uint256 agentId, uint256 executorTokenId, bytes32 termsHash, bytes32 delegationHash)";

/** JobMarket v2 (packages/contracts/src/JobMarket.sol): what onboarding and the agent use. */
export const jobMarketAbi = parseAbi([
  "function registerSeller(uint256 agentId, string label, address resolver, address executorRegistry)",
  "function listService(uint128 fee)",
  "function unlistService()",
  "function addStake(uint128 amount)",
  "function sellerOf(address account) view returns (bool registered, uint256 agentId)",
  "function isSellerActive(uint256 agentId) view returns (bool)",
  "function getSeller(uint256 agentId) view returns ((address account, bool listed, bool delisted, uint64 exitAt, uint128 fee, uint128 bond, uint128 stake, uint32 settledJobs, uint32 disputesLost, uint32 activeOrders, address resolver, address executorRegistry, string label))",
  "function config() view returns (uint128 minBond, uint128 disputeBond, uint128 maxFee, uint128 minStake, uint16 slashStakeBps, uint32 settleGrace, uint32 windowNew, uint32 windowTrusted, uint32 trustedAfter, uint32 disputeTimeout, uint32 exitDelay)",
  "function quoteFee(uint256 agentId) view returns (uint128)",
  "function settle(bytes32 orderId)",
  "function claim(address token)",
  `function getOrder(bytes32 orderId) view returns (${orderTuple})`,
  "function orderOf(address buyer, bytes32 delegationHash) view returns (bytes32 orderId)",
  "function claimable(address token, address account) view returns (uint256)",
  "function termsHash(uint8 outcome, address tokenIn, address tokenOut, uint128 amountIn, uint128 minAmountOut, uint64 deadline) view returns (bytes32)",
  "event OrderFilled(bytes32 indexed orderId, uint256 amountIn, uint256 amountOut, uint64 challengeEnds)",
  "event OrderSettled(bytes32 indexed orderId, uint256 indexed agentId, uint128 fee, uint256 boughtBack)",
]);

/** AgentTokens (packages/contracts/src/AgentTokens.sol): one token per seller, with its JobHook pool. */
export const agentTokensAbi = parseAbi([
  "function launch(uint256 agentId, string name, string symbol) returns (address token)",
  "function tokenOf(uint256 agentId) view returns (address)",
  "function poolKey(uint256 agentId) view returns ((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks))",
  "event AgentLaunched(uint256 indexed agentId, address indexed token, bytes32 indexed poolId, address payout, uint256 poolTokens, uint256 sellerTokens)",
]);

/**
 * JobMarketEnforcer: the caveat on every hire delegation. It has no venue registry: any contract
 * may be called from the buyer's account (no ETH), and the result is checked. Its caveat terms are
 * empty for a one-off JobMarket order and `0x01` for a JobMandates mandate.
 */
export const jobMarketEnforcerAbi = parseAbi([
  "function mandates() view returns (address)",
  "function MARKET() view returns (address)",
  "error CheckFailed(bytes32 orderId, uint8 check)",
  "error SpentTooMuch(uint256 spent, uint128 amountIn)",
  "error ReceivedTooLittle(uint256 received, uint128 minAmountOut)",
  "error ValueNotAllowed()",
  "error UnsupportedMode(bytes32 mode)",
  "error BadTerms()",
]);

/** JobMarketEnforcer caveat terms for a mandate delegation. */
export const MANDATE_CAVEAT_TERMS = "0x01" as const;

/** JobMandates.Status, by position. */
export const MANDATE_STATUS = ["None", "Active", "Cancelled"] as const;

const mandateTuple =
  "(address buyer, uint64 start, uint64 ends, address executor, uint64 cancelledAt, address asset, uint32 minInterval, uint32 runs, uint8 status, uint128 cap, uint128 maxLoss, uint128 lossUsed, uint128 fee, uint128 feeCollected, uint64 lastRun, uint64 lastCollect, uint256 agentId, uint256 executorTokenId, bytes32 delegationHash)";

/**
 * JobMandates (packages/contracts/src/JobMandates.sol): position management over time. A seller
 * lists a price per day; a buyer creates a mandate whose delegation the seller redeems many times
 * until it ends or is cancelled; the prepaid fee streams and anyone `collect`s the earned part.
 */
export const jobMandatesAbi = parseAbi([
  "function listMandates(uint128 fee)",
  "function feePerDay(uint256 agentId) view returns (uint128)",
  "function quote(uint256 agentId, uint64 duration) view returns (uint256)",
  `function getMandate(bytes32 mandateId) view returns (${mandateTuple})`,
  "function mandateOf(address buyer, bytes32 delegationHash) view returns (bytes32)",
  "function collectable(bytes32 mandateId) view returns (uint128)",
  "function isActive(bytes32 mandateId) view returns (bool)",
  "function agentRuns(uint256 agentId) view returns (uint256)",
  "function claimable(address token, address account) view returns (uint256)",
  "function nonces(address buyer) view returns (uint256)",
  "function MIN_DURATION() view returns (uint64)",
  "function MAX_DURATION() view returns (uint64)",
  "function createMandate((uint256 agentId, address executor, uint256 executorTokenId, address asset, uint128 cap, uint128 maxLoss, uint64 ends, uint32 minInterval, bytes32 delegationHash, uint128 maxFee) p) returns (bytes32 mandateId)",
  "function cancelMandate(bytes32 mandateId)",
  "function collect(bytes32 mandateId)",
  "function claim(address token)",
  "event MandatesListed(uint256 indexed agentId, uint128 feePerDay)",
  "event MandateCreated(bytes32 indexed mandateId, uint256 indexed agentId, address indexed buyer, address executor, uint256 executorTokenId, address asset, uint128 cap, uint128 maxLoss, uint64 ends, uint32 minInterval, bytes32 delegationHash, uint128 fee)",
  "event MandateRun(bytes32 indexed mandateId, uint256 indexed agentId, uint256 valueBefore, uint256 valueAfter, uint128 lossUsed, uint32 runs)",
  "event MandateCancelled(bytes32 indexed mandateId, uint128 refund)",
  "event FeeCollected(bytes32 indexed mandateId, uint256 indexed agentId, uint128 amount, uint256 boughtBack)",
  "event Claimed(address indexed token, address indexed account, uint256 amount)",
  "error NotSeller()",
  "error FeeTooHigh(uint128 feePerDay)",
  "error NotActive(bytes32 mandateId)",
  "error UnknownDelegation()",
  "error TooSoon(uint64 nextRun)",
  "error LossBudgetExceeded(uint256 lossUsed, uint128 maxLoss)",
  "error NothingToCollect()",
  "error NothingToClaim()",
]);

const poolKeyTuple = "(address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks)";

/** JobSwapAdapter: exact-input swap on any v4 pool; pulls from and pays msg.sender (the buyer's account). */
export const jobSwapAdapterAbi = parseAbi([
  `function swapExactIn(${poolKeyTuple} key, bool zeroForOne, uint128 amountIn, uint128 minAmountOut, bytes hookData) returns (uint256 amountOut)`,
  "event Swapped(address indexed account, bytes32 indexed poolId, bool zeroForOne, uint256 amountIn, uint256 amountOut)",
]);

/** DemoVault: a plain ERC-4626 vault with a displayed rate (`apyBps`, DemoVault only). */
export const demoVaultAbi = parseAbi([
  "function name() view returns (string)",
  "function asset() view returns (address)",
  "function apyBps() view returns (uint16)",
  "function deposit(uint256 assets, address receiver) returns (uint256 shares)",
  "function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)",
  "function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)",
  "function balanceOf(address account) view returns (uint256)",
  "function convertToAssets(uint256 shares) view returns (uint256)",
  "function previewRedeem(uint256 shares) view returns (uint256)",
  "function maxDeposit(address receiver) view returns (uint256)",
]);

/** Any ERC-4626 vault: what the enforcer values (`asset()`, `balanceOf`, `convertToAssets`). */
export const erc4626Abi = demoVaultAbi;

/** Uniswap v4 V4Quoter. Not a view: call it with eth_call (simulateContract). */
export const v4QuoterAbi = parseAbi([
  `function quoteExactInputSingle((${poolKeyTuple} poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData) params) returns (uint256 amountOut, uint256 gasEstimate)`,
]);

/** MetaMask DelegationManager (Delegation Framework v1.3). */
export const delegationManagerAbi = parseAbi([
  "function redeemDelegations(bytes[] permissionContexts, bytes32[] modes, bytes[] executionCallDatas)",
]);
