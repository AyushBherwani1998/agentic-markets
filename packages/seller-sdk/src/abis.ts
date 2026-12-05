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
]);

/** IJobMarket.OrderStatus, by position. */
export const ORDER_STATUS = ["None", "Open", "Filled", "Settled", "Refunded", "Cancelled", "Disputed", "Expired"] as const;

/** JobRouter (packages/contracts/src/JobRouter.sol): the executor's fill call and its receipt event. */
export const jobRouterAbi = parseAbi([
  "function fill(bytes32 orderId, (address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) key, bytes permissionContext) returns (uint256 amountOut)",
  "event JobFilled(bytes32 indexed orderId, address indexed executor, address indexed buyer, uint256 amountIn, uint256 amountOut, uint256 fee)",
]);

/** JobMarket (packages/contracts/src/JobMarket.sol): what onboarding and the agent use. */
export const jobMarketAbi = parseAbi([
  "function registerSeller(uint256 agentId, string label, address resolver, address executorRegistry)",
  "function listService(uint16 feeBps)",
  "function unlistService()",
  "function sellerOf(address account) view returns (bool registered, uint256 agentId)",
  "function isSellerActive(uint256 agentId) view returns (bool)",
  "function getSeller(uint256 agentId) view returns ((address account, uint16 feeBps, bool listed, bool delisted, uint64 exitAt, uint128 bond, uint32 settledJobs, uint32 disputesLost, uint32 activeOrders, address resolver, address executorRegistry, string label))",
  "function config() view returns (uint128 minBond, uint128 disputeBond, uint16 maxFeeBps, uint32 windowNew, uint32 windowTrusted, uint32 trustedAfter, uint32 disputeTimeout, uint32 exitDelay)",
  "function settle(bytes32 orderId)",
  "function claim(address token)",
  "function getOrder(bytes32 orderId) view returns ((address buyer, uint64 deadline, uint8 status, bool feeFunded, address executor, uint64 filledAt, address tokenIn, uint64 challengeEnds, address tokenOut, uint64 disputeEnds, uint128 amountIn, uint128 minAmountOut, uint128 fee, uint128 amountOut, uint128 disputeBond, uint256 agentId, uint256 executorTokenId, bytes32 termsHash, bytes32 delegationHash))",
  "function claimable(address token, address account) view returns (uint256)",
]);
