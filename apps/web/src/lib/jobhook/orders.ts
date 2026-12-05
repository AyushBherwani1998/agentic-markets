// A buyer's order history, read straight from JobMarket (no indexer):
// OrderCreated is indexed by buyer, so one filtered log query finds every order
// the buyer's smart account placed; getOrder gives each one's current state.

import type { Address, Hex, PublicClient } from "viem";
import { TOKENS, type Token } from "../bazaar.ts";
import { JOB_MARKET_DEPLOY_BLOCK, jobhookContracts, jobMarketAbi, ORDER_STATUS } from "./contracts.ts";

export type OrderView = {
  orderId: Hex;
  seller: string;
  agentId: bigint;
  /** JobMarket status; an Open order past its deadline shows as Expired. */
  status: (typeof ORDER_STATUS)[number];
  tokenIn: Token;
  tokenOut: Token;
  amountIn: bigint;
  minAmountOut: bigint;
  amountOut: bigint;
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

/** Public RPCs cap eth_getLogs ranges; read in windows this size. */
const LOG_WINDOW = 40_000n;

const tokenFor = (address: Address): Token =>
  Object.values(TOKENS).find((t) => t.address.toLowerCase() === address.toLowerCase()) ?? {
    symbol: "WETH",
    address,
    decimals: 18,
  };

/** Every order `buyer` placed on JobMarket, newest first. */
export async function readBuyerOrders(client: PublicClient, buyer: Address): Promise<OrderView[]> {
  const latest = await client.getBlockNumber();
  const created = [];
  for (let from = JOB_MARKET_DEPLOY_BLOCK; from <= latest; from += LOG_WINDOW) {
    // The last window ends at "latest": a load-balanced RPC can answer getLogs from a node
    // a block behind the one that gave `latest`, and rejects a range past its head.
    const to = from + LOG_WINDOW - 1n < latest ? from + LOG_WINDOW - 1n : ("latest" as const);
    created.push(
      ...(await client.getContractEvents({
        address: jobhookContracts.jobMarket,
        abi: jobMarketAbi,
        eventName: "OrderCreated",
        args: { buyer },
        fromBlock: from,
        toBlock: to,
      })),
    );
  }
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
        transactionHash: log.transactionHash,
        blockNumber: log.blockNumber,
      };
    })
    .sort((a, b) => (a.blockNumber < b.blockNumber ? 1 : -1));
}

/** Orders grouped by seller (the "agents you hired"), most recent activity first. */
export function groupBySeller(orders: OrderView[]): { seller: string; orders: OrderView[] }[] {
  const groups = new Map<string, OrderView[]>();
  for (const o of orders) groups.set(o.seller, [...(groups.get(o.seller) ?? []), o]);
  return [...groups.entries()].map(([seller, list]) => ({ seller, orders: list }));
}
