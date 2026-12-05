// One order's activity: JobMarket's on-chain events merged with the seller
// agent's signed log, in time order. Pure helpers plus one chain reader.

import { decodeEventLog, type Hex, type PublicClient } from "viem";
import type { AgentLogEntry } from "../agent-logs/protocol.ts";
import { formatAmount, type Token } from "../bazaar.ts";
import { JOB_MARKET_DEPLOY_BLOCK, jobhookContracts, jobMarketAbi } from "./contracts.ts";

export type ChainEvent = {
  kind: "created" | "fee" | "filled" | "settled" | "cancelled" | "expired" | "disputed" | "resolved";
  text: string;
  timestamp: number;
  txHash: Hex;
  blockNumber: bigint;
  logIndex: number;
};

export type TimelineItem =
  | ({ source: "chain" } & ChainEvent)
  | { source: "agent"; text: string; level: string; timestamp: number; seq: number; txHash: Hex | null; seller: string };

type Decoded = ReturnType<typeof decodeEventLog<typeof jobMarketAbi>>;

/** Plain-language line for one JobMarket event about this order. */
export function describeEvent(e: Decoded, tokens: { tokenIn: Token; tokenOut: Token }, seller: string): Pick<ChainEvent, "kind" | "text"> | null {
  const a = e.args as Record<string, unknown>;
  switch (e.eventName) {
    case "OrderCreated":
      return { kind: "created", text: `You placed the order (fee ${formatAmount(a.fee as bigint, tokens.tokenIn)}).` };
    case "FeeDeposited":
      return { kind: "fee", text: `JobRouter escrowed the ${formatAmount(a.fee as bigint, tokens.tokenIn)} fee.` };
    case "OrderFilled":
      return {
        kind: "filled",
        text: `Filled through JobHook: ${formatAmount(a.amountIn as bigint, tokens.tokenIn)} in, ${formatAmount(a.amountOut as bigint, tokens.tokenOut)} out to you. The fee is held until ${new Date(Number(a.challengeEnds) * 1000).toLocaleString()}.`,
      };
    case "OrderSettled":
      return { kind: "settled", text: `Settled: the ${formatAmount(a.fee as bigint, tokens.tokenIn)} fee went to ${seller}.` };
    case "OrderCancelled":
      return { kind: "cancelled", text: "You cancelled the order." };
    case "OrderExpired":
      return { kind: "expired", text: "The deadline passed without a fill; the order closed and no funds moved." };
    case "DisputeOpened":
      return { kind: "disputed", text: "You opened a dispute; settlement waits for the ruling." };
    case "DisputeResolved":
      return {
        kind: "resolved",
        text: a.buyerWins
          ? `Dispute resolved for you${a.byDefault ? " (no ruling in time)" : ""}: fee refunded${(a.slashed as bigint) > 0n ? ", plus compensation from the seller's bond" : ""}.`
          : `Dispute resolved for ${seller}: the fee and your dispute bond went to the seller.`,
      };
    default:
      return null;
  }
}

/** All JobMarket events for `orderId` (orderId is every event's first indexed topic). */
export async function readOrderEvents(
  client: PublicClient,
  orderId: Hex,
  fromBlock: bigint,
  tokens: { tokenIn: Token; tokenOut: Token },
  seller: string,
): Promise<ChainEvent[]> {
  const logs = await client.request({
    method: "eth_getLogs",
    params: [
      {
        address: jobhookContracts.jobMarket,
        topics: [null, orderId],
        fromBlock: `0x${(fromBlock < JOB_MARKET_DEPLOY_BLOCK ? JOB_MARKET_DEPLOY_BLOCK : fromBlock).toString(16)}`,
        toBlock: "latest",
      },
    ],
  });
  const blocks = new Map<string, number>();
  await Promise.all(
    [...new Set(logs.map((l) => l.blockNumber!))].map(async (n) => {
      const b = await client.getBlock({ blockNumber: BigInt(n) });
      blocks.set(n, Number(b.timestamp));
    }),
  );
  const out: ChainEvent[] = [];
  for (const log of logs) {
    let decoded: Decoded;
    try {
      decoded = decodeEventLog({ abi: jobMarketAbi, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
    } catch {
      continue;
    }
    const d = describeEvent(decoded, tokens, seller);
    if (!d) continue;
    out.push({
      ...d,
      timestamp: blocks.get(log.blockNumber!) ?? 0,
      txHash: log.transactionHash!,
      blockNumber: BigInt(log.blockNumber!),
      logIndex: Number(log.logIndex),
    });
  }
  return out;
}

/** Chain events and the agent's log, oldest first. Chain events win ties (they caused the agent's reaction). */
export function mergeTimeline(chain: ChainEvent[], logs: AgentLogEntry[], seller: string): TimelineItem[] {
  const items: TimelineItem[] = [
    ...chain.map((e) => ({ source: "chain" as const, ...e })),
    ...logs.map((l) => ({
      source: "agent" as const,
      text: l.message,
      level: l.level,
      timestamp: l.timestamp,
      seq: l.seq,
      txHash: l.txHash,
      seller,
    })),
  ];
  const rank = (i: TimelineItem) => (i.source === "chain" ? 0 : 1);
  return items.sort((x, y) => x.timestamp - y.timestamp || rank(x) - rank(y) || (x.source === "agent" && y.source === "agent" ? x.seq - y.seq : 0));
}
