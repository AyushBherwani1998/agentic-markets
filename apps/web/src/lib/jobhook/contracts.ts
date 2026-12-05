// JobHook contracts on Sepolia, and the buyer's order delegation.
// Shared by the browser and the server routes; no React or server-only imports.
//
// Addresses: packages/contracts/deployments/sepolia/jobhook-contracts.json.
// The order delegation's caveats are the ones from docs/design.md 5.2, which the
// Sepolia fork test (packages/contracts/test/fork/JobFlowFork.t.sol) runs
// against the real enforcers.

import { getSmartAccountsEnvironment, ROOT_AUTHORITY } from "@metamask/smart-accounts-kit";
import {
  encodeAbiParameters,
  encodePacked,
  getAddress,
  isAddress,
  keccak256,
  parseAbi,
  toHex,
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

// NEXT_PUBLIC_* must be literal process.env accesses to be inlined at build time.
export const jobhookContracts = {
  jobMarket: addressOr(process.env.NEXT_PUBLIC_JOB_MARKET, "0xCeAc7edA33e14A9843522d375026AF7F3edA26d4"),
  jobRouter: addressOr(process.env.NEXT_PUBLIC_JOB_ROUTER, "0xa270abC65439e2fE646f0d7fca2811c716384a48"),
  jobHook: addressOr(process.env.NEXT_PUBLIC_JOB_HOOK, "0xc3206B03A047097db57cF72a756Dd5a4255c00C0"),
} as const;

/** Block JobMarket was deployed in: order history is read from here. */
export const JOB_MARKET_DEPLOY_BLOCK = 12277638n;

export const jobMarketAbi = parseAbi([
  "function createOrder((uint256 agentId, address executor, uint256 executorTokenId, address tokenIn, address tokenOut, uint128 amountIn, uint128 minAmountOut, uint64 deadline, bytes32 delegationHash, uint128 maxFee) p) returns (bytes32 orderId)",
  "event OrderCreated(bytes32 indexed orderId, uint256 indexed agentId, address indexed buyer, address executor, uint256 executorTokenId, bytes32 termsHash, bytes32 delegationHash, uint128 fee)",
  "event OrderCancelled(bytes32 indexed orderId)",
  "event OrderExpired(bytes32 indexed orderId)",
  "event FeeDeposited(bytes32 indexed orderId, address token, uint128 fee)",
  "event OrderFilled(bytes32 indexed orderId, uint256 amountIn, uint256 amountOut, uint64 challengeEnds)",
  "event OrderSettled(bytes32 indexed orderId, uint256 indexed agentId, uint128 fee)",
  "event DisputeOpened(bytes32 indexed orderId, address indexed buyer, uint128 bond, bytes32 evidenceHash)",
  "event DisputeResolved(bytes32 indexed orderId, bool buyerWins, uint128 slashed, bool byDefault)",
  "function cancelOrder(bytes32 orderId)",
  "function settle(bytes32 orderId)",
  "function sellerOf(address account) view returns (bool registered, uint256 agentId)",
  "function isSellerActive(uint256 agentId) view returns (bool)",
  "function quoteFee(uint256 agentId, uint128 amountIn) view returns (uint256)",
  "function getSeller(uint256 agentId) view returns ((address account, uint16 feeBps, bool listed, bool delisted, uint64 exitAt, uint128 bond, uint32 settledJobs, uint32 disputesLost, uint32 activeOrders, address resolver, address executorRegistry, string label))",
  "function getOrder(bytes32 orderId) view returns ((address buyer, uint64 deadline, uint8 status, bool feeFunded, address executor, uint64 filledAt, address tokenIn, uint64 challengeEnds, address tokenOut, uint64 disputeEnds, uint128 amountIn, uint128 minAmountOut, uint128 fee, uint128 amountOut, uint128 disputeBond, uint256 agentId, uint256 executorTokenId, bytes32 termsHash, bytes32 delegationHash))",
]);

/** IJobMarket.OrderStatus, by position. */
export const ORDER_STATUS = ["None", "Open", "Filled", "Settled", "Refunded", "Cancelled", "Disputed", "Expired"] as const;

const ethRegistryAbi = parseAbi(["function getOwner(uint256 anyId) view returns (address)"]);
/** The seller's executor registry (ENSv2 UserRegistry): the buyer's kill switch. */
export const executorRegistryAbi = parseAbi([
  "function unregister(uint256 anyId)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function getTokenId(uint256 anyId) view returns (uint256)",
]);
export const erc20Abi = parseAbi(["function balanceOf(address account) view returns (uint256)"]);

export type SellerQuote = { agentId: bigint; active: boolean; fee: bigint; account: Address };

/**
 * The seller behind `<label>.eth` on JobMarket and its fee for `amountIn`:
 * the name's ENSv2 owner is the seller account JobMarket registered.
 */
export async function readSellerQuote(client: PublicClient, name: string, amountIn: bigint): Promise<SellerQuote> {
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
    client.readContract({ ...market, functionName: "quoteFee", args: [agentId, amountIn] }),
  ]);
  return { agentId, active, fee, account };
}

/** The buyer's root delegation for one order (unsigned). JSON-safe: salt is hex. */
export type OrderDelegation = {
  delegate: Address;
  delegator: Address;
  authority: Hex;
  caveats: { enforcer: Address; terms: Hex; args: Hex }[];
  salt: Hex;
  signature: Hex;
};

/**
 * Lets JobRouter, and only JobRouter, move exactly `amount` of `token` from the
 * buyer to itself, once, before `deadline`:
 * AllowedTargets = token, AllowedMethods = transfer, AllowedCalldata recipient =
 * JobRouter, ERC20TransferAmount = amount, Timestamp = deadline, LimitedCalls = 1,
 * Redeemer = JobRouter.
 */
export function orderDelegation({
  buyer,
  token,
  amount,
  deadline,
  salt,
}: {
  buyer: Address;
  token: Address;
  amount: bigint;
  deadline: bigint;
  salt: Hex;
}): OrderDelegation {
  const e = getSmartAccountsEnvironment(chain.id).caveatEnforcers;
  const router = jobhookContracts.jobRouter;
  const caveat = (enforcer: string | undefined, terms: Hex) => {
    if (!enforcer) throw new Error("Caveat enforcer missing from the Smart Accounts environment");
    return { enforcer: getAddress(enforcer), terms, args: "0x" as Hex };
  };
  return {
    delegate: router,
    delegator: buyer,
    authority: ROOT_AUTHORITY,
    caveats: [
      caveat(e.AllowedTargetsEnforcer, encodePacked(["address"], [token])),
      caveat(e.AllowedMethodsEnforcer, encodePacked(["bytes4"], ["0xa9059cbb"])), // transfer(address,uint256)
      caveat(
        e.AllowedCalldataEnforcer,
        encodePacked(["uint256", "bytes"], [4n, encodeAbiParameters([{ type: "address" }], [router])]),
      ),
      caveat(e.ERC20TransferAmountEnforcer, encodePacked(["address", "uint256"], [token, amount])),
      caveat(e.TimestampEnforcer, encodePacked(["uint128", "uint128"], [0n, deadline])),
      caveat(e.LimitedCallsEnforcer, encodePacked(["uint256"], [1n])),
      caveat(e.RedeemerEnforcer, encodePacked(["address"], [router])),
    ],
    salt,
    signature: "0x",
  };
}
