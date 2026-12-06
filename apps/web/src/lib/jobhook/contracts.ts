// JobHook v2 contracts on Sepolia, and the buyer's hire delegation.
// Shared by the browser and the server routes; no React or server-only imports.
//
// The hire delegation's caveats are the ones the Sepolia fork test
// (packages/contracts/test/fork/JobFlowFork.t.sol) runs against the real enforcers.

import { getSmartAccountsEnvironment, ROOT_AUTHORITY } from "@metamask/smart-accounts-kit";
import {
  encodeAbiParameters,
  encodePacked,
  getAddress,
  isAddress,
  isAddressEqual,
  keccak256,
  parseAbi,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { chain } from "../chain.ts";
import { ensEnv } from "../env.ts";

function addressOr(value: string | undefined, fallback: Address): Address {
  const v = value?.trim();
  return v && isAddress(v) ? getAddress(v) : fallback;
}

function blockOr(value: string | undefined, fallback: bigint): bigint {
  const v = value?.trim();
  return v && /^\d+$/.test(v) ? BigInt(v) : fallback;
}

// ---- v2 defaults -------------------------------------------------------------------------
// DeployJobHook v2 on Sepolia
// (packages/contracts/deployments/sepolia/jobhook-contracts.json, "version": "2").
const V2_DEFAULTS = {
  jobMarket: "0xA3b36Fa7Bc6656BEF5BcF694924Ccb80fd30BbA3",
  agentTokens: "0xf17f1E4580efCC6EE127cd27b954F1E70Ef0B300",
  jobHook: "0x5e7Ef5f739E9512a0062Aa723Dc35AeC6cda60c4",
  jobMarketEnforcer: "0x01E66F52dBeF24b80378ab44BC363F761F16FFb4",
  jobMandates: "0xEf18FE2526c2F27154A5fEE3AE3A0cf103E1db12",
  /** DemoVaultA, DemoVaultB and CompoundUSDCVault (real Compound III yield on Circle USDC). */
  demoVaults: "0x3183694776132B4bbd59Cccd7aa54D554Fa6D918,0x7AeE1565399311636b57420BfbC8B5499745b936,0x77DE942F6C59bC24382700c02eF96172D73EDb75",
  /** Block the v2 JobMarket was deployed in: order and seller history is read from here. */
  deployBlock: 12280453n,
} as const;
// -------------------------------------------------------------------------------------------

// NEXT_PUBLIC_* must be literal process.env accesses to be inlined at build time.
export const jobhookContracts = {
  jobMarket: addressOr(process.env.NEXT_PUBLIC_JOB_MARKET, V2_DEFAULTS.jobMarket),
  agentTokens: addressOr(process.env.NEXT_PUBLIC_AGENT_TOKENS, V2_DEFAULTS.agentTokens),
  jobHook: addressOr(process.env.NEXT_PUBLIC_JOB_HOOK, V2_DEFAULTS.jobHook),
  jobMarketEnforcer: addressOr(process.env.NEXT_PUBLIC_JOB_MARKET_ENFORCER, V2_DEFAULTS.jobMarketEnforcer),
  jobMandates: addressOr(process.env.NEXT_PUBLIC_JOB_MANDATES, V2_DEFAULTS.jobMandates),
} as const;

/** Block JobMarket was deployed in: order history is read from here. */
export const JOB_MARKET_DEPLOY_BLOCK = blockOr(process.env.NEXT_PUBLIC_JOB_MARKET_DEPLOY_BLOCK, V2_DEFAULTS.deployBlock);

/** Third-party contracts on Sepolia used by the web app. */
export const SEPOLIA = {
  USDC: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238" as Address,
  /** Uniswap v4 StateView: pool prices (getSlot0). */
  STATE_VIEW: "0xE1Dd9c3fA50EDB962E442f60DfBc432e24537E4C" as Address,
};

const ENV_NAME: Record<keyof typeof jobhookContracts, string> = {
  jobMarket: "NEXT_PUBLIC_JOB_MARKET",
  agentTokens: "NEXT_PUBLIC_AGENT_TOKENS",
  jobHook: "NEXT_PUBLIC_JOB_HOOK",
  jobMarketEnforcer: "NEXT_PUBLIC_JOB_MARKET_ENFORCER",
  jobMandates: "NEXT_PUBLIC_JOB_MANDATES",
};

export class JobHookNotDeployedError extends Error {
  constructor(missing: string[]) {
    super(`JobHook v2 isn't deployed yet (no address for ${missing.join(", ")}).`);
    this.name = "JobHookNotDeployedError";
  }
}

/** Throws JobHookNotDeployedError when any of these addresses is still the zero address. */
export function requireDeployed(...names: (keyof typeof jobhookContracts)[]): void {
  const missing = names.filter((n) => isAddressEqual(jobhookContracts[n], zeroAddress)).map((n) => ENV_NAME[n]);
  if (missing.length) throw new JobHookNotDeployedError(missing);
}

export const isDeployed = () => !isAddressEqual(jobhookContracts.jobMarket, zeroAddress);

/** JobMandates (position management over time) is configured. */
export const mandatesDeployed = () => !isAddressEqual(jobhookContracts.jobMandates, zeroAddress);

/**
 * ERC-4626 vaults the web app shows a buyer's position in: the Sepolia deployment's vaults (DemoVaultA,
 * DemoVaultB and CompoundUSDCVault), plus any extra ones in NEXT_PUBLIC_DEMO_VAULTS, comma-separated. The env
 * adds to the defaults instead of replacing them, so an outdated value can't hide a known vault. Display only:
 * on chain, any vault of the asset counts, and the enforcer measures the vaults each run calls.
 */
export const DEMO_VAULTS: Address[] = [
  ...new Set(
    `${V2_DEFAULTS.demoVaults},${process.env.NEXT_PUBLIC_DEMO_VAULTS ?? ""}`
      .split(",")
      .map((v) => v.trim())
      .filter((v) => isAddress(v))
      .map((v) => getAddress(v)),
  ),
];

// ---- ABIs ---------------------------------------------------------------------------------

const ORDER_TUPLE =
  "(address buyer, uint64 deadline, uint8 status, uint8 outcome, address executor, uint64 filledAt, address tokenIn, uint64 challengeEnds, address tokenOut, uint64 disputeEnds, uint128 amountIn, uint128 minAmountOut, uint128 fee, uint128 amountOut, uint128 disputeBond, uint256 agentId, uint256 executorTokenId, bytes32 termsHash, bytes32 delegationHash)";
const SELLER_TUPLE =
  "(address account, bool listed, bool delisted, uint64 exitAt, uint128 fee, uint128 bond, uint128 stake, uint32 settledJobs, uint32 disputesLost, uint32 activeOrders, address resolver, address executorRegistry, string label)";

export const jobMarketAbi = parseAbi([
  "function createOrder((uint256 agentId, address executor, uint256 executorTokenId, uint8 outcome, address tokenIn, address tokenOut, uint128 amountIn, uint128 minAmountOut, uint64 deadline, bytes32 delegationHash, uint128 maxFee) p) returns (bytes32 orderId)",
  "function cancelOrder(bytes32 orderId)",
  "function expireOrder(bytes32 orderId)",
  "function settle(bytes32 orderId)",
  "function claim(address token)",
  "function claimable(address token, address account) view returns (uint256)",
  "function quoteFee(uint256 agentId) view returns (uint128)",
  "function orderOf(address buyer, bytes32 delegationHash) view returns (bytes32)",
  "function sellerOf(address account) view returns (bool registered, uint256 agentId)",
  "function isSellerActive(uint256 agentId) view returns (bool)",
  "function termsHash(uint8 outcome, address tokenIn, address tokenOut, uint128 amountIn, uint128 minAmountOut, uint64 deadline) pure returns (bytes32)",
  `function getSeller(uint256 agentId) view returns (${SELLER_TUPLE})`,
  `function getOrder(bytes32 orderId) view returns (${ORDER_TUPLE})`,
  "function executionTerms(address delegator, bytes32 delegationHash) view returns ((bytes32 orderId, uint8 status, uint8 outcome, address buyer, address executor, address tokenIn, address tokenOut, uint128 amountIn, uint128 minAmountOut, uint64 deadline, bool sellerActive, address sellerAccount, string sellerLabel, address sellerResolver, address executorRegistry, uint256 executorTokenId))",
  "event SellerRegistered(uint256 indexed agentId, address indexed account, string label, address resolver, address executorRegistry, uint128 bond)",
  "event OrderCreated(bytes32 indexed orderId, uint256 indexed agentId, address indexed buyer, address executor, uint256 executorTokenId, bytes32 termsHash, bytes32 delegationHash, uint128 fee)",
  "event OrderCancelled(bytes32 indexed orderId)",
  "event OrderExpired(bytes32 indexed orderId)",
  "event OrderFilled(bytes32 indexed orderId, uint256 amountIn, uint256 amountOut, uint64 challengeEnds)",
  "event OrderSettled(bytes32 indexed orderId, uint256 indexed agentId, uint128 fee, uint256 boughtBack)",
  "event StakeSlashed(bytes32 indexed orderId, uint256 indexed agentId, uint128 amount, uint256 usdcToBuyer)",
  "event DisputeOpened(bytes32 indexed orderId, address indexed buyer, uint128 bond, bytes32 evidenceHash)",
  "event DisputeResolved(bytes32 indexed orderId, bool buyerWins, uint128 slashed, bool byDefault)",
  "event Claimed(address indexed token, address indexed account, uint256 amount)",
]);

export const agentTokensAbi = parseAbi([
  "function tokenOf(uint256 agentId) view returns (address)",
  "function poolKey(uint256 agentId) view returns ((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks))",
  "function getAgent(uint256 agentId) view returns ((address token, address payout, bool tokenIs0, int24 tickLower, int24 tickUpper))",
  "event AgentLaunched(uint256 indexed agentId, address indexed token, bytes32 indexed poolId, address payout, uint256 poolTokens, uint256 sellerTokens)",
]);

export const jobHookAbi = parseAbi([
  "function stats(uint256 agentId) view returns (uint128 revenueUsdc, uint128 penaltyUsdc, uint128 tokensBurned, uint64 revenueSwaps, uint64 penaltySwaps)",
  "function averagePrice((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) key) view returns (uint160)",
  "event RevenueSwap(bytes32 indexed poolId, uint256 indexed agentId, bytes32 indexed orderId, uint256 usdcIn, uint256 tokensOut, uint256 burned, uint256 toSeller)",
  "event PenaltySwap(bytes32 indexed poolId, uint256 indexed agentId, bytes32 indexed orderId, uint256 tokensIn, uint256 usdcOut)",
  "error PriceOffAverage(uint160 price, uint160 average)",
]);

const MANDATE_TUPLE =
  "(address buyer, uint64 start, uint64 ends, address executor, uint64 cancelledAt, address asset, uint32 minInterval, uint32 runs, uint8 status, uint128 cap, uint128 maxLoss, uint128 lossUsed, uint128 fee, uint128 feeCollected, uint64 lastRun, uint64 lastCollect, uint256 agentId, uint256 executorTokenId, bytes32 delegationHash)";

/** JobMandates: a seller manages a buyer's position until a set end, for a prepaid fee per day. */
export const jobMandatesAbi = parseAbi([
  "function createMandate((uint256 agentId, address executor, uint256 executorTokenId, address asset, uint128 cap, uint128 maxLoss, uint64 ends, uint32 minInterval, bytes32 delegationHash, uint128 maxFee) p) returns (bytes32 mandateId)",
  "function cancelMandate(bytes32 mandateId)",
  "function collect(bytes32 mandateId)",
  "function claim(address token)",
  `function getMandate(bytes32 mandateId) view returns (${MANDATE_TUPLE})`,
  "function mandateOf(address buyer, bytes32 delegationHash) view returns (bytes32)",
  "function collectable(bytes32 mandateId) view returns (uint128)",
  "function isActive(bytes32 mandateId) view returns (bool)",
  "function quote(uint256 agentId, uint64 duration) view returns (uint256)",
  "function feePerDay(uint256 agentId) view returns (uint128)",
  "function agentRuns(uint256 agentId) view returns (uint256)",
  "function claimable(address token, address account) view returns (uint256)",
  "event MandatesListed(uint256 indexed agentId, uint128 feePerDay)",
  "event MandateCreated(bytes32 indexed mandateId, uint256 indexed agentId, address indexed buyer, address executor, uint256 executorTokenId, address asset, uint128 cap, uint128 maxLoss, uint64 ends, uint32 minInterval, bytes32 delegationHash, uint128 fee)",
  "event MandateRun(bytes32 indexed mandateId, uint256 indexed agentId, uint256 valueBefore, uint256 valueAfter, uint128 lossUsed, uint32 runs)",
  "event MandateCancelled(bytes32 indexed mandateId, uint128 refund)",
  "event FeeCollected(bytes32 indexed mandateId, uint256 indexed agentId, uint128 amount, uint256 boughtBack)",
  "event Claimed(address indexed token, address indexed account, uint256 amount)",
  "error NotOffered(uint256 agentId)",
  "error SellerNotActive(uint256 agentId)",
  "error InvalidMandate()",
  "error ExecutorNotOwner()",
  "error DelegationUsed()",
  "error FeeAboveMax(uint256 fee, uint128 maxFee)",
  "error NotActive(bytes32 mandateId)",
  "error NotBuyer()",
  "error NothingToCollect()",
  "error NothingToClaim()",
]);

/** JobMandates.Status, by position. */
export const MANDATE_STATUS = ["None", "Active", "Cancelled"] as const;

export const demoVaultAbi = parseAbi([
  "function apyBps() view returns (uint16)",
  "function asset() view returns (address)",
  "function name() view returns (string)",
  "function convertToAssets(uint256 shares) view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
]);

export const stateViewAbi = parseAbi([
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
]);

/** IJobMarket.OrderStatus, by position. */
export const ORDER_STATUS = ["None", "Open", "Filled", "Settled", "Refunded", "Cancelled", "Disputed", "Expired"] as const;

/** IJobMarket.Outcome: 0 the buyer's balance of tokenOut, 1 the value of the buyer's vault shares. */
export const OUTCOME = { Balance: 0, VaultValue: 1 } as const;
export type Outcome = (typeof OUTCOME)[keyof typeof OUTCOME];

const ethRegistryAbi = parseAbi(["function getOwner(uint256 anyId) view returns (address)"]);
/** The seller's executor registry (ENSv2 UserRegistry): the buyer's kill switch. */
export const executorRegistryAbi = parseAbi([
  "function unregister(uint256 anyId)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function getTokenId(uint256 anyId) view returns (uint256)",
]);
export const erc20Abi = parseAbi([
  "function balanceOf(address account) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function symbol() view returns (string)",
  "function totalSupply() view returns (uint256)",
]);

// ---- terms --------------------------------------------------------------------------------

export type OrderTerms = {
  outcome: Outcome;
  tokenIn: Address;
  /** Balance: the token received (address(0) = native ETH). VaultValue: the vaults' asset. */
  tokenOut: Address;
  amountIn: bigint;
  minAmountOut: bigint;
  deadline: bigint;
};

/** JobMarket.termsHash: keccak256(abi.encode(uint8 outcome, tokenIn, tokenOut, uint256 amountIn, uint256 minAmountOut, uint64 deadline)). */
export const termsHash = (t: OrderTerms): Hex =>
  keccak256(
    encodeAbiParameters(
      [{ type: "uint8" }, { type: "address" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint64" }],
      [t.outcome, t.tokenIn, t.tokenOut, t.amountIn, t.minAmountOut, t.deadline],
    ),
  );

// ---- sellers ------------------------------------------------------------------------------

export type SellerQuote = { agentId: bigint; active: boolean; fee: bigint; account: Address };

/**
 * The seller behind `<label>.eth` on JobMarket and its flat fee per job (USDC, 6 decimals):
 * the name's ENSv2 owner is the seller account JobMarket registered.
 */
export async function readSellerQuote(client: PublicClient, name: string): Promise<SellerQuote> {
  requireDeployed("jobMarket");
  const label = name.replace(/\.eth$/, "");
  const account = await client.readContract({
    address: ensEnv.ethRegistry,
    abi: ethRegistryAbi,
    functionName: "getOwner",
    args: [BigInt(keccak256(toHex(label)))],
  });
  const market = { address: jobhookContracts.jobMarket, abi: jobMarketAbi } as const;
  const [registered, agentId] = await client.readContract({ ...market, functionName: "sellerOf", args: [account] });
  if (!registered) throw new Error(`${name} isn't registered on JobMarket`);
  const [active, fee] = await Promise.all([
    client.readContract({ ...market, functionName: "isSellerActive", args: [agentId] }),
    client.readContract({ ...market, functionName: "quoteFee", args: [agentId] }),
  ]);
  return { agentId, active, fee, account };
}

// ---- the hire delegation ------------------------------------------------------------------

/** The buyer's root delegation for one order (unsigned). JSON-safe: salt is hex. */
export type OrderDelegation = {
  delegate: Address;
  delegator: Address;
  authority: Hex;
  caveats: { enforcer: Address; terms: Hex; args: Hex }[];
  salt: Hex;
  signature: Hex;
};

/** Caveat enforcers of the MetaMask Delegation Framework v1.3 on this chain. */
export function frameworkEnforcers() {
  const e = getSmartAccountsEnvironment(chain.id).caveatEnforcers;
  const need = (name: string, v: string | undefined) => {
    if (!v) throw new Error(`${name} missing from the Smart Accounts environment`);
    return getAddress(v);
  };
  return {
    erc20BalanceChange: need("ERC20BalanceChangeEnforcer", e.ERC20BalanceChangeEnforcer),
    nativeBalanceChange: need("NativeBalanceChangeEnforcer", e.NativeBalanceChangeEnforcer),
    timestamp: need("TimestampEnforcer", e.TimestampEnforcer),
    limitedCalls: need("LimitedCallsEnforcer", e.LimitedCallsEnforcer),
    redeemer: need("RedeemerEnforcer", e.RedeemerEnforcer),
  };
}

/**
 * The hire delegation, buyer → executor:
 * JobMarketEnforcer (empty terms: ties it to the order, measures the result and reports it; any
 * contract may be called, no ETH may be sent);
 * ERC20BalanceChange: at most `amountIn` of `tokenIn` leaves the buyer (0x01 ‖ token ‖ buyer ‖ amount);
 * Balance orders only: at least `minAmountOut` arrives, as ERC20BalanceChange (0x00 ‖ tokenOut ‖ buyer ‖ min)
 * or NativeBalanceChange for ETH (0x00 ‖ buyer ‖ min);
 * Timestamp(0, deadline); LimitedCalls(1); Redeemer(executor).
 */
export function hireDelegation({
  buyer,
  executor,
  terms,
  salt,
}: {
  buyer: Address;
  executor: Address;
  terms: OrderTerms;
  salt: Hex;
}): OrderDelegation {
  requireDeployed("jobMarketEnforcer");
  const e = frameworkEnforcers();
  const caveat = (enforcer: Address, t: Hex) => ({ enforcer, terms: t, args: "0x" as Hex });
  const caveats = [
    caveat(jobhookContracts.jobMarketEnforcer, "0x"),
    caveat(e.erc20BalanceChange, encodePacked(["bool", "address", "address", "uint256"], [true, terms.tokenIn, buyer, terms.amountIn])),
  ];
  if (terms.outcome === OUTCOME.Balance) {
    caveats.push(
      isAddressEqual(terms.tokenOut, zeroAddress)
        ? caveat(e.nativeBalanceChange, encodePacked(["bool", "address", "uint256"], [false, buyer, terms.minAmountOut]))
        : caveat(e.erc20BalanceChange, encodePacked(["bool", "address", "address", "uint256"], [false, terms.tokenOut, buyer, terms.minAmountOut])),
    );
  }
  caveats.push(
    caveat(e.timestamp, encodePacked(["uint128", "uint128"], [0n, terms.deadline])),
    caveat(e.limitedCalls, encodePacked(["uint256"], [1n])),
    caveat(e.redeemer, encodePacked(["address"], [executor])),
  );
  return { delegate: getAddress(executor), delegator: getAddress(buyer), authority: ROOT_AUTHORITY, caveats, salt, signature: "0x" };
}

/** True when the delegation carries the JobMarketEnforcer caveat (without it, a fill never reaches the market). */
export const hasMarketCaveat = (d: Pick<OrderDelegation, "caveats">) =>
  d.caveats.some((c) => isAddress(c.enforcer) && isAddressEqual(c.enforcer, jobhookContracts.jobMarketEnforcer));

// ---- the mandate delegation ---------------------------------------------------------------

/** JobMarketEnforcer caveat terms for a mandate (an order's are empty). */
export const MANDATE_ENFORCER_TERMS: Hex = "0x01";

export type MandateDelegationTerms = {
  /** ERC-20 the position is kept in (USDC for the demo vaults). */
  asset: Address;
  /** Most of `asset` one run may move out of the buyer's idle balance. */
  cap: bigint;
  /** Unix seconds: the mandate's end (createMandate's `ends`). */
  ends: bigint;
};

/**
 * The mandate delegation, buyer → executor, redeemable many times until `ends` or a cancel
 * (packages/contracts/test/fork/JobFlowFork.t.sol, test_fork_mandateManagesThePositionOverTime):
 * JobMarketEnforcer (terms 0x01: ties it to the mandate; each run's loss goes to its budget);
 * ERC20BalanceChange: at most `cap` of `asset` leaves the buyer per run (0x01 ‖ asset ‖ buyer ‖ cap);
 * Timestamp(0, ends); Redeemer(executor). No LimitedCalls.
 */
export function mandateDelegation({
  buyer,
  executor,
  terms,
  salt,
}: {
  buyer: Address;
  executor: Address;
  terms: MandateDelegationTerms;
  salt: Hex;
}): OrderDelegation {
  requireDeployed("jobMarketEnforcer");
  const e = frameworkEnforcers();
  const caveat = (enforcer: Address, t: Hex) => ({ enforcer, terms: t, args: "0x" as Hex });
  const caveats = [
    caveat(jobhookContracts.jobMarketEnforcer, MANDATE_ENFORCER_TERMS),
    caveat(e.erc20BalanceChange, encodePacked(["bool", "address", "address", "uint256"], [true, terms.asset, buyer, terms.cap])),
    caveat(e.timestamp, encodePacked(["uint128", "uint128"], [0n, terms.ends])),
    caveat(e.redeemer, encodePacked(["address"], [executor])),
  ];
  return { delegate: getAddress(executor), delegator: getAddress(buyer), authority: ROOT_AUTHORITY, caveats, salt, signature: "0x" };
}

/** True when the delegation carries the JobMarketEnforcer caveat with the mandate terms 0x01. */
export const hasMandateCaveat = (d: Pick<OrderDelegation, "caveats">) =>
  d.caveats.some(
    (c) =>
      isAddress(c.enforcer) &&
      isAddressEqual(c.enforcer, jobhookContracts.jobMarketEnforcer) &&
      typeof c.terms === "string" &&
      c.terms.toLowerCase() === MANDATE_ENFORCER_TERMS,
  );
