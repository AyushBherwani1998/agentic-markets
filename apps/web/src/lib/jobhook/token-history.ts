// An agent token's price history, from its Uniswap v4 pool: the launch price (PoolManager
// Initialize), then the price after every swap (PoolManager Swap). Swaps JobHook tagged as revenue
// buys or penalty sales (RevenueSwap / PenaltySwap, same transaction) are marked as such.

import { parseAbi, type Address, type Hex, type PublicClient } from "viem";
import { tokenPriceUsdc } from "./agent-token.ts";
import { jobHookAbi, jobhookContracts } from "./contracts.ts";
import { logWindows } from "./logs.ts";

/** Uniswap v4 PoolManager on Sepolia. */
export const POOL_MANAGER: Address = "0xE03A1074c86CFeDd5C142C4F04F1a1536e203543";

export const poolManagerAbi = parseAbi([
  "event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)",
  "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)",
]);

export type PricePointKind = "launch" | "trade" | "revenue" | "penalty";

export type PricePoint = {
  block: bigint;
  /** Unix seconds (exact at the ends, interpolated between). */
  time: number;
  /** USDC per token after this event. */
  priceUsdc: number;
  kind: PricePointKind;
  tx?: Hex;
};

/** One raw pool event, before timestamps. */
export type RawPoolEvent = {
  block: bigint;
  logIndex: number;
  sqrtPriceX96: bigint;
  kind: PricePointKind;
  tx?: Hex;
};

/**
 * Orders raw events and converts prices; tags each swap whose transaction also emitted a JobHook
 * revenue or penalty event. Pure, for tests.
 */
export function buildPricePoints(
  events: RawPoolEvent[],
  tokenIs0: boolean,
  tagged: { revenue: Set<string>; penalty: Set<string> },
  timeOf: (block: bigint) => number,
): PricePoint[] {
  return [...events]
    .sort((a, b) => (a.block === b.block ? a.logIndex - b.logIndex : a.block < b.block ? -1 : 1))
    .map((e) => {
      const tx = e.tx?.toLowerCase();
      const kind: PricePointKind =
        e.kind !== "trade" || !tx ? e.kind : tagged.penalty.has(tx) ? "penalty" : tagged.revenue.has(tx) ? "revenue" : "trade";
      return { block: e.block, time: timeOf(e.block), priceUsdc: tokenPriceUsdc(e.sqrtPriceX96, tokenIs0), kind, tx: e.tx };
    });
}

/** Block → time by linear interpolation between two known blocks (Sepolia's blocks are ~12 s). */
export function blockClock(a: { block: bigint; time: number }, b: { block: bigint; time: number }) {
  const span = Number(b.block - a.block);
  const perBlock = span > 0 ? (b.time - a.time) / span : 12;
  return (block: bigint) => Math.round(a.time + Number(block - a.block) * perBlock);
}

type PoolLog = { blockNumber: bigint | null; logIndex: number | null; transactionHash: Hex | null; args: { sqrtPriceX96?: bigint } };
const raw1 = (l: PoolLog, kind: "launch" | "trade"): RawPoolEvent => ({
  block: l.blockNumber ?? 0n,
  logIndex: l.logIndex ?? 0,
  sqrtPriceX96: l.args.sqrtPriceX96 ?? 0n,
  kind,
  tx: l.transactionHash ?? undefined,
});

/** The token's price history since launch (at most the latest `limit` swaps, plus the launch). */
export async function readTokenHistory(
  client: PublicClient,
  token: { poolId: Hex; tokenIs0: boolean; launchBlock?: string },
  opts: { fromBlock?: bigint; limit?: number } = {},
): Promise<PricePoint[]> {
  const from = token.launchBlock ? BigInt(token.launchBlock) : opts.fromBlock;
  const latest = await client.getBlock({ blockTag: "latest" });
  const windows = logWindows(latest.number, from);
  const pm = { address: POOL_MANAGER, abi: poolManagerAbi } as const;
  const hook = { address: jobhookContracts.jobHook, abi: jobHookAbi } as const;
  const [inits, swaps, revenue, penalty] = await Promise.all([
    Promise.all(windows.map((w) => client.getContractEvents({ ...pm, eventName: "Initialize", args: { id: token.poolId }, ...w }))),
    Promise.all(windows.map((w) => client.getContractEvents({ ...pm, eventName: "Swap", args: { id: token.poolId }, ...w }))),
    Promise.all(windows.map((w) => client.getContractEvents({ ...hook, eventName: "RevenueSwap", args: { poolId: token.poolId }, ...w }))),
    Promise.all(windows.map((w) => client.getContractEvents({ ...hook, eventName: "PenaltySwap", args: { poolId: token.poolId }, ...w }))),
  ]);
  const limit = opts.limit ?? 300;
  const raw: RawPoolEvent[] = [
    ...inits.flat().map((l) => raw1(l, "launch")),
    ...swaps
      .flat()
      .slice(-limit)
      .map((l) => raw1(l, "trade")),
  ];
  if (!raw.length) return [];
  const tagged = {
    revenue: new Set(revenue.flat().map((l) => (l.transactionHash ?? "").toLowerCase())),
    penalty: new Set(penalty.flat().map((l) => (l.transactionHash ?? "").toLowerCase())),
  };
  const first = raw.reduce((m, e) => (e.block < m ? e.block : m), raw[0].block);
  const firstBlock = await client.getBlock({ blockNumber: first });
  const clock = blockClock(
    { block: first, time: Number(firstBlock.timestamp) },
    { block: latest.number, time: Number(latest.timestamp) },
  );
  return buildPricePoints(raw, token.tokenIs0, tagged, clock);
}
