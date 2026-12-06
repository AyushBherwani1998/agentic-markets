// One order's activity: JobMarket's and JobHook's on-chain events merged with the seller
// agent's signed log, in time order. Pure helpers plus one chain reader.

import { decodeEventLog, type Hex, type PublicClient } from "viem";
import type { AgentLogEntry } from "../agent-logs/protocol.ts";
import { formatAmount, formatUsdc, type OrderOutcome, type Token } from "../bazaar.ts";
import { formatTokens } from "./agent-token.ts";
import { JOB_MARKET_DEPLOY_BLOCK, jobHookAbi, jobhookContracts, jobMarketAbi } from "./contracts.ts";

export type ChainEvent = {
  kind: "created" | "filled" | "settled" | "slashed" | "cancelled" | "expired" | "disputed" | "resolved";
  text: string;
  timestamp: number;
  txHash: Hex;
  blockNumber: bigint;
  logIndex: number;
};

export type TimelineItem =
  | ({ source: "chain" } & ChainEvent)
  | { source: "agent"; text: string; level: string; timestamp: number; seq: number; txHash: Hex | null; seller: string };

/** A decoded event, loosely typed: JobMarket's or JobHook's. */
export type DecodedEvent = { eventName: string; args: Record<string, unknown> };

/** What describeEvent needs to know about the order. */
export type EventContext = {
  tokenIn: Token;
  tokenOut: Token;
  outcome: OrderOutcome;
  seller: string;
  /** The agent token's symbol, when known. */
  tokenSymbol?: string;
  /** JobHook.RevenueSwap from the same transaction as OrderSettled, if any. */
  revenueSwap?: { tokensOut: bigint; burned: bigint };
  /** JobHook.PenaltySwap from the same transaction as StakeSlashed, if any. */
  penaltySwap?: { tokensIn: bigint; usdcOut: bigint };
};

const pct = (part: bigint, whole: bigint) => (whole === 0n ? 0 : Math.round(Number((part * 1000n) / whole) / 10));

/** Plain-language line for one JobMarket event about this order (JobHook swaps are folded into settle/slash). */
export function describeEvent(e: DecodedEvent, ctx: EventContext): Pick<ChainEvent, "kind" | "text"> | null {
  const a = e.args;
  const { seller } = ctx;
  const symbol = ctx.tokenSymbol ?? "its agent token";
  switch (e.eventName) {
    case "OrderCreated":
      return { kind: "created", text: `You placed the order; the ${formatUsdc(a.fee as bigint)} fee is held by JobMarket.` };
    case "OrderFilled": {
      const challengeEnds = new Date(Number(a.challengeEnds) * 1000).toLocaleString();
      const got =
        ctx.outcome === 1
          ? `vault shares worth ${formatAmount(a.amountOut as bigint, ctx.tokenOut)} for you`
          : `${formatAmount(a.amountOut as bigint, ctx.tokenOut)} out to you`;
      return {
        kind: "filled",
        text: `Done, checked by your delegation: ${formatAmount(a.amountIn as bigint, ctx.tokenIn)} in, ${got}. The fee is held until ${challengeEnds}.`,
      };
    }
    case "OrderSettled": {
      const fee = a.fee as bigint;
      const boughtBack = (a.boughtBack as bigint | undefined) ?? fee;
      const rest = fee > boughtBack ? ` ${formatUsdc(fee - boughtBack)} went to ${seller} in USDC.` : "";
      if (boughtBack === 0n) return { kind: "settled", text: `Settled: the ${formatUsdc(fee)} fee was paid to ${seller} in USDC.` };
      const swap = ctx.revenueSwap;
      const bought = swap
        ? `bought ${formatTokens(swap.tokensOut)} ${symbol} for ${seller}; ${pct(swap.burned, swap.tokensOut)}% burned`
        : `bought ${symbol} for ${seller}; 30% burned`;
      return { kind: "settled", text: `Settled: the ${formatUsdc(boughtBack)} fee ${bought}.${rest}` };
    }
    case "StakeSlashed": {
      const sold = ctx.penaltySwap ? ` ${formatTokens(ctx.penaltySwap.tokensIn)} were sold into the pool.` : "";
      return {
        kind: "slashed",
        text: `${seller} lost the dispute: ${formatTokens(a.amount as bigint)} ${symbol} of its stake was slashed.${sold} ${formatUsdc(a.usdcToBuyer as bigint)} went to you.`,
      };
    }
    case "OrderCancelled":
      return { kind: "cancelled", text: "You cancelled the order. Nothing left your account, and the fee was credited back to you (Claim it)." };
    case "OrderExpired":
      return { kind: "expired", text: "The deadline passed without a fill. Nothing left your account, and the fee was credited back to you (Claim it)." };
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

type RawLog = { address: Hex; data: Hex; topics: Hex[]; blockNumber: Hex | null; transactionHash: Hex | null; logIndex: Hex | null };

function decode(log: RawLog): DecodedEvent | null {
  const abi = log.address.toLowerCase() === jobhookContracts.jobHook.toLowerCase() ? jobHookAbi : jobMarketAbi;
  try {
    const d = decodeEventLog({ abi, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
    return { eventName: d.eventName, args: d.args as unknown as Record<string, unknown> };
  } catch {
    return null;
  }
}

/**
 * All JobMarket events for `orderId` (orderId is every event's first indexed topic), plus
 * JobHook's RevenueSwap / PenaltySwap for it (orderId is their third indexed topic).
 */
export async function readOrderEvents(
  client: PublicClient,
  orderId: Hex,
  fromBlock: bigint,
  ctx: Omit<EventContext, "revenueSwap" | "penaltySwap">,
): Promise<ChainEvent[]> {
  const from = `0x${(fromBlock < JOB_MARKET_DEPLOY_BLOCK ? JOB_MARKET_DEPLOY_BLOCK : fromBlock).toString(16)}` as Hex;
  const [marketLogs, hookLogs] = await Promise.all([
    client.request({
      method: "eth_getLogs",
      params: [{ address: jobhookContracts.jobMarket, topics: [null, orderId], fromBlock: from, toBlock: "latest" }],
    }),
    client
      .request({
        method: "eth_getLogs",
        params: [{ address: jobhookContracts.jobHook, topics: [null, null, null, orderId], fromBlock: from, toBlock: "latest" }],
      })
      .catch(() => []),
  ]);
  const swaps = new Map<string, DecodedEvent>();
  for (const log of hookLogs as RawLog[]) {
    const d = decode(log);
    if (d && log.transactionHash) swaps.set(`${d.eventName}:${log.transactionHash}`, d);
  }

  const logs = marketLogs as RawLog[];
  const blocks = new Map<string, number>();
  await Promise.all(
    [...new Set(logs.map((l) => l.blockNumber!))].map(async (n) => {
      const b = await client.getBlock({ blockNumber: BigInt(n) });
      blocks.set(n, Number(b.timestamp));
    }),
  );
  const out: ChainEvent[] = [];
  for (const log of logs) {
    const decoded = decode(log);
    if (!decoded) continue;
    const rev = swaps.get(`RevenueSwap:${log.transactionHash}`)?.args;
    const pen = swaps.get(`PenaltySwap:${log.transactionHash}`)?.args;
    const d = describeEvent(decoded, {
      ...ctx,
      revenueSwap: rev ? { tokensOut: rev.tokensOut as bigint, burned: rev.burned as bigint } : undefined,
      penaltySwap: pen ? { tokensIn: pen.tokensIn as bigint, usdcOut: pen.usdcOut as bigint } : undefined,
    });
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
