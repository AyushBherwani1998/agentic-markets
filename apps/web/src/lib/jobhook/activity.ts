// One order's (or mandate's) activity, in time order, from three sources:
// - on-chain: JobMarket's, JobMandates' and JobHook's events;
// - the seller agent (e.g. fairfill.eth): its EIP-712 signed log;
// - the buyer's executor (e.g. ayush.fairfill.eth): the `jobhook.order.<id>.*` records the agent
//   writes on the executor's ENS name (status milestones, the permission, the signed log's hash).
// Pure helpers plus chain readers.

import { decodeEventLog, parseAbi, type Hex, type PublicClient } from "viem";
import type { AgentLogEntry } from "../agent-logs/protocol.ts";
import { formatAmount, formatUsdc, type OrderOutcome, type Token } from "../bazaar.ts";
import { formatTokens } from "./agent-token.ts";
import { JOB_MARKET_DEPLOY_BLOCK, jobHookAbi, jobhookContracts, jobMandatesAbi, jobMarketAbi } from "./contracts.ts";

export type ChainEvent = {
  kind:
    | "created"
    | "filled"
    | "settled"
    | "slashed"
    | "cancelled"
    | "expired"
    | "disputed"
    | "resolved"
    | "mandate-created"
    | "mandate-run"
    | "mandate-cancelled"
    | "fee-collected";
  text: string;
  timestamp: number;
  txHash: Hex;
  blockNumber: bigint;
  logIndex: number;
};

/** A write to one of the order's records on the executor's ENS name. */
export type RecordEvent = {
  /** The executor's ENS name, e.g. ayush.fairfill.eth. */
  name: string;
  key: string;
  value: string;
  text: string;
  timestamp: number;
  txHash: Hex;
  blockNumber: bigint;
  logIndex: number;
};

export type TimelineItem =
  | ({ source: "chain" } & ChainEvent)
  | { source: "agent"; text: string; level: string; timestamp: number; seq: number; txHash: Hex | null; seller: string }
  | ({ source: "record" } & RecordEvent);

/** ENSv2 PermissionedResolver: emitted on every text record write. */
export const resolverTextAbi = parseAbi([
  "event TextUpdated(uint256 indexed resource, string indexed keyHash, string key, string value)",
]);

const STATUS_WORDS: Record<string, string> = {
  spawned: "set up",
  waiting: "waiting for the right moment",
  filled: "filled",
  reverted: "a fill attempt reverted",
  revoked: "revoked by you",
  expired: "expired",
  settled: "settled",
  cancelled: "cancelled",
  active: "active",
  ended: "ended",
};

/** The record keys of one order (`jobhook.order.<id>.*`) or mandate (`jobhook.mandate.<id>.*`). */
export function recordKeys(kind: "order" | "mandate", id: Hex): string[] {
  const base = `jobhook.${kind}.${id.toLowerCase()}`;
  return [`${base}.status`, `${base}.permission`, `${base}.logHash`];
}

/** Plain-language line for one record write, or null for keys we don't show. */
export function describeRecord(key: string, value: string): string | null {
  const field = key.slice(key.lastIndexOf(".") + 1);
  if (field === "status") {
    const [status, ...rest] = value.trim().split(/\s+/);
    const detail = rest.join(" ");
    return `Status: ${STATUS_WORDS[status] ?? status}${detail ? ` · ${detail}` : ""}`;
  }
  if (field === "permission") return "Published the permission you signed";
  if (field === "logHash") return `Anchored the agent's signed log for this order (hash ${value.slice(0, 10)}…)`;
  return null;
}

/** The order's (or mandate's) record writes on its executor's ENS name, oldest first. */
export async function readExecutorRecords(
  client: PublicClient,
  executorName: string,
  keys: string[],
  fromBlock: bigint = JOB_MARKET_DEPLOY_BLOCK,
): Promise<RecordEvent[]> {
  const resolver = await client.getEnsResolver({ name: executorName });
  const logs = await client.getContractEvents({
    address: resolver,
    abi: resolverTextAbi,
    eventName: "TextUpdated",
    args: { keyHash: keys },
    fromBlock,
  });
  const times = new Map<string, number>();
  await Promise.all(
    [...new Set(logs.map((l) => l.blockNumber!))].map(async (n) => {
      const b = await client.getBlock({ blockNumber: n });
      times.set(n.toString(), Number(b.timestamp));
    }),
  );
  return logs.flatMap((l) => {
    const key = l.args.key ?? "";
    const value = l.args.value ?? "";
    const text = describeRecord(key, value);
    if (!text || !keys.includes(key)) return [];
    return [
      {
        name: executorName,
        key,
        value,
        text,
        timestamp: times.get(l.blockNumber!.toString()) ?? 0,
        txHash: l.transactionHash!,
        blockNumber: l.blockNumber!,
        logIndex: l.logIndex!,
      },
    ];
  });
}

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

/** What describeMandateEvent needs to know about the mandate. */
export type MandateEventContext = {
  asset: Token;
  seller: string;
  tokenSymbol?: string;
  /** JobHook.RevenueSwap from the same transaction as FeeCollected, if any. */
  revenueSwap?: { tokensOut: bigint; burned: bigint };
};

/** Plain-language line for one JobMandates event about this mandate. */
export function describeMandateEvent(e: DecodedEvent, ctx: MandateEventContext): Pick<ChainEvent, "kind" | "text"> | null {
  const a = e.args;
  const { seller, asset } = ctx;
  const symbol = ctx.tokenSymbol ?? "its agent token";
  switch (e.eventName) {
    case "MandateCreated": {
      const ends = new Date(Number(a.ends) * 1000).toLocaleString();
      return {
        kind: "mandate-created",
        text: `You hired ${seller} to manage your position until ${ends}: at most ${formatAmount(a.cap as bigint, asset)} per run, a ${formatAmount(a.maxLoss as bigint, asset)} loss budget. The ${formatUsdc(a.fee as bigint)} fee is prepaid and paid out as time passes.`,
      };
    }
    case "MandateRun": {
      const before = a.valueBefore as bigint;
      const after = a.valueAfter as bigint;
      const change =
        after === before
          ? `your total value stayed ${formatAmount(after, asset)}`
          : `your total value went ${formatAmount(before, asset)} → ${formatAmount(after, asset)}`;
      return {
        kind: "mandate-run",
        text: `Run #${String(a.runs)}, checked by your delegation: ${change}. Loss budget used: ${formatAmount(a.lossUsed as bigint, asset)}.`,
      };
    }
    case "MandateCancelled":
      return {
        kind: "mandate-cancelled",
        text: `The mandate was cancelled: ${seller} can't act anymore. ${formatUsdc(a.refund as bigint)} of unused fee was credited back to you (Claim it).`,
      };
    case "FeeCollected": {
      const amount = a.amount as bigint;
      const boughtBack = a.boughtBack as bigint;
      if (boughtBack === 0n) return { kind: "fee-collected", text: `${formatUsdc(amount)} of earned fee was paid to ${seller} in USDC.` };
      const swap = ctx.revenueSwap;
      const bought = swap
        ? `bought ${formatTokens(swap.tokensOut)} ${symbol} for ${seller}; ${pct(swap.burned, swap.tokensOut)}% burned`
        : `bought ${symbol} for ${seller}; 30% burned`;
      const rest = amount > boughtBack ? ` ${formatUsdc(amount - boughtBack)} went to ${seller} in USDC.` : "";
      return { kind: "fee-collected", text: `Earned fee collected: ${formatUsdc(boughtBack)} ${bought}.${rest}` };
    }
    default:
      return null;
  }
}

type RawLog = { address: Hex; data: Hex; topics: Hex[]; blockNumber: Hex | null; transactionHash: Hex | null; logIndex: Hex | null };

function decode(log: RawLog): DecodedEvent | null {
  const address = log.address.toLowerCase();
  const abi =
    address === jobhookContracts.jobHook.toLowerCase()
      ? jobHookAbi
      : address === jobhookContracts.jobMandates.toLowerCase()
        ? jobMandatesAbi
        : jobMarketAbi;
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
  const blocks = await blockTimes(client, logs);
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

/**
 * All JobMandates events for `mandateId` (every event's first indexed topic), with JobHook's
 * RevenueSwap for each fee collect (the mandateId is its third indexed topic).
 */
export async function readMandateEvents(
  client: PublicClient,
  mandateId: Hex,
  fromBlock: bigint,
  ctx: Omit<MandateEventContext, "revenueSwap">,
): Promise<ChainEvent[]> {
  const from = `0x${(fromBlock < JOB_MARKET_DEPLOY_BLOCK ? JOB_MARKET_DEPLOY_BLOCK : fromBlock).toString(16)}` as Hex;
  const [mandateLogs, hookLogs] = await Promise.all([
    client.request({
      method: "eth_getLogs",
      params: [{ address: jobhookContracts.jobMandates, topics: [null, mandateId], fromBlock: from, toBlock: "latest" }],
    }),
    client
      .request({
        method: "eth_getLogs",
        params: [{ address: jobhookContracts.jobHook, topics: [null, null, null, mandateId], fromBlock: from, toBlock: "latest" }],
      })
      .catch(() => []),
  ]);
  const swaps = new Map<string, DecodedEvent>();
  for (const log of hookLogs as RawLog[]) {
    const d = decode(log);
    if (d && log.transactionHash) swaps.set(`${d.eventName}:${log.transactionHash}`, d);
  }
  const logs = mandateLogs as RawLog[];
  const blocks = await blockTimes(client, logs);
  const out: ChainEvent[] = [];
  for (const log of logs) {
    const decoded = decode(log);
    if (!decoded) continue;
    const rev = swaps.get(`RevenueSwap:${log.transactionHash}`)?.args;
    const d = describeMandateEvent(decoded, {
      ...ctx,
      revenueSwap: rev ? { tokensOut: rev.tokensOut as bigint, burned: rev.burned as bigint } : undefined,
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

async function blockTimes(client: PublicClient, logs: RawLog[]): Promise<Map<string, number>> {
  const blocks = new Map<string, number>();
  await Promise.all(
    [...new Set(logs.map((l) => l.blockNumber!))].map(async (n) => {
      const b = await client.getBlock({ blockNumber: BigInt(n) });
      blocks.set(n, Number(b.timestamp));
    }),
  );
  return blocks;
}

/**
 * Chain events, the agent's log and the executor's record writes, oldest first. Chain events win
 * ties (they caused the agent's reaction), then the agent's lines, then the records it wrote.
 */
export function mergeTimeline(chain: ChainEvent[], logs: AgentLogEntry[], seller: string, records: RecordEvent[] = []): TimelineItem[] {
  const items: TimelineItem[] = [
    ...chain.map((e) => ({ source: "chain" as const, ...e })),
    ...records.map((r) => ({ source: "record" as const, ...r })),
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
  const rank = (i: TimelineItem) => (i.source === "chain" ? 0 : i.source === "agent" ? 1 : 2);
  return items.sort((x, y) => x.timestamp - y.timestamp || rank(x) - rank(y) || (x.source === "agent" && y.source === "agent" ? x.seq - y.seq : 0));
}
