// A buyer's order history, read straight from JobMarket (no indexer):
// OrderCreated is indexed by buyer, so one filtered log query finds every order
// the buyer's smart account placed; getOrder gives each one's current state.

import type { Address, Hex, PublicClient } from "viem";
import { TOKENS, type OrderOutcome, type Token } from "../bazaar.ts";
import { jobhookContracts, jobMarketAbi, ORDER_STATUS, requireDeployed, SEPOLIA } from "./contracts.ts";
import { logWindows } from "./logs.ts";

export type OrderView = {
  orderId: Hex;
  seller: string;
  agentId: bigint;
  /** JobMarket status; an Open order past its deadline shows as Expired. */
  status: (typeof ORDER_STATUS)[number];
  /** Past its deadline but still Open on chain: `expireOrder` closes it and credits the fee back. */
  unclosed: boolean;
  /** 0 Balance (tokenOut arrives), 1 VaultValue (vault shares worth at least minAmountOut of tokenOut). */
  outcome: OrderOutcome;
  tokenIn: Token;
  tokenOut: Token;
  amountIn: bigint;
  minAmountOut: bigint;
  /** What the enforcer measured: tokens received, or vault value gained for VaultValue orders. */
  amountOut: bigint;
  /** Flat fee in USDC base units, escrowed at createOrder. */
  fee: bigint;
  /** Unix seconds. */
  deadline: number;
  challengeEnds: number;
  executor: Address;
  /** The executor's ENS subname token pinned at createOrder (the kill switch checks it). */
  executorTokenId: bigint;
  transactionHash: Hex;
  blockNumber: bigint;
};

/** The fee token: JobMarket's bond token, Circle USDC. */
export const FEE_TOKEN: Token = TOKENS.USDC;

export const tokenFor = (address: Address): Token =>
  Object.values(TOKENS).find((t) => t.address.toLowerCase() === address.toLowerCase()) ?? {
    symbol: `${address.slice(0, 6)}…`,
    address,
    decimals: 18,
  };

/** Every order `buyer` placed on JobMarket, newest first. */
export async function readBuyerOrders(client: PublicClient, buyer: Address): Promise<OrderView[]> {
  requireDeployed("jobMarket");
  const latest = await client.getBlockNumber();
  const created = (
    await Promise.all(
      logWindows(latest).map((w) =>
        client.getContractEvents({ address: jobhookContracts.jobMarket, abi: jobMarketAbi, eventName: "OrderCreated", args: { buyer }, ...w }),
      ),
    )
  ).flat();
  if (!created.length) return [];

  const market = { address: jobhookContracts.jobMarket, abi: jobMarketAbi } as const;
  const agentIds = [...new Set(created.map((l) => l.args.agentId!))];
  const [orders, sellers, block] = await Promise.all([
    Promise.all(created.map((l) => client.readContract({ ...market, functionName: "getOrder", args: [l.args.orderId!] }))),
    Promise.all(agentIds.map((id) => client.readContract({ ...market, functionName: "getSeller", args: [id] }))),
    client.getBlock(),
  ]);
  const sellerName = new Map(agentIds.map((id, i) => [id, sellers[i].label ? `${sellers[i].label}.eth` : `agent #${id}`]));
  const now = Number(block.timestamp);

  return created
    .map((log, i) => {
      const o = orders[i];
      const status = ORDER_STATUS[o.status] ?? "None";
      return {
        orderId: log.args.orderId!,
        seller: sellerName.get(log.args.agentId!)!,
        agentId: log.args.agentId!,
        status: status === "Open" && now > Number(o.deadline) ? ("Expired" as const) : status,
        unclosed: status === "Open" && now > Number(o.deadline),
        outcome: (o.outcome === 1 ? 1 : 0) as OrderOutcome,
        tokenIn: tokenFor(o.tokenIn),
        tokenOut: tokenFor(o.tokenOut),
        amountIn: o.amountIn,
        minAmountOut: o.minAmountOut,
        amountOut: o.amountOut,
        fee: o.fee,
        deadline: Number(o.deadline),
        challengeEnds: Number(o.challengeEnds),
        executor: o.executor,
        executorTokenId: o.executorTokenId,
        transactionHash: log.transactionHash!,
        // Mined logs only ("latest" never returns pending ones); typed nullable by viem.
        blockNumber: log.blockNumber ?? 0n,
      };
    })
    .sort((a, b) => (a.blockNumber < b.blockNumber ? 1 : -1));
}

/** USDC credited to `account` on JobMarket (refunds of cancelled or expired orders, dispute payouts). */
export async function readClaimable(client: PublicClient, account: Address): Promise<bigint> {
  requireDeployed("jobMarket");
  return client.readContract({
    address: jobhookContracts.jobMarket,
    abi: jobMarketAbi,
    functionName: "claimable",
    args: [SEPOLIA.USDC, account],
  });
}

/** Orders grouped by seller (the "agents you hired"), most recent activity first. */
export function groupBySeller(orders: OrderView[]): { seller: string; orders: OrderView[] }[] {
  const groups = new Map<string, OrderView[]>();
  for (const o of orders) groups.set(o.seller, [...(groups.get(o.seller) ?? []), o]);
  return [...groups.entries()].map(([seller, list]) => ({ seller, orders: list }));
}
