// Each seller's agent token (docs/design-v2.md sections 2 and 8): its AGENT/USDC pool on JobHook,
// the pool price from StateView, and the revenue JobHook recorded. Pure helpers plus one reader.

import { encodeAbiParameters, isAddressEqual, keccak256, zeroAddress, type Address, type Hex, type PublicClient } from "viem";
import { agentTokensAbi, erc20Abi, jobHookAbi, jobhookContracts, SEPOLIA, stateViewAbi } from "./contracts.ts";
import { logWindows } from "./logs.ts";

const Q192 = 1n << 192n;
/** Agent tokens have 18 decimals, USDC 6: raw pool prices are off by 10^12. */
const DECIMALS_GAP = 10n ** 12n;
const E18 = 10n ** 18n;

/**
 * USDC per whole agent token, scaled by 1e18, from a v4 sqrtPriceX96.
 * v4 prices are currency1 per currency0 in base units. When the token is currency0 (its address
 * sorts below USDC) the raw price is USDC units per token wei; otherwise it's token wei per USDC unit.
 */
export function tokenPriceE18(sqrtPriceX96: bigint, tokenIs0: boolean): bigint {
  if (sqrtPriceX96 === 0n) return 0n;
  const p2 = sqrtPriceX96 * sqrtPriceX96;
  return tokenIs0 ? (p2 * DECIMALS_GAP * E18) / Q192 : (Q192 * DECIMALS_GAP * E18) / p2;
}

/** USDC per token as a number (display only). */
export const tokenPriceUsdc = (sqrtPriceX96: bigint, tokenIs0: boolean) => Number(tokenPriceE18(sqrtPriceX96, tokenIs0)) / 1e18;

/** v4 PoolId: keccak256(abi.encode(PoolKey)). */
export const poolIdOf = (key: { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address }): Hex =>
  keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }],
      [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks],
    ),
  );

/** One agent's token as the Bazaar and the profile show it. JSON-safe: amounts are decimal strings. */
export type AgentTokenView = {
  token: Address;
  symbol: string;
  poolId: Hex;
  tokenIs0: boolean;
  /** USDC per token (display only: thin testnet pools). */
  priceUsdc: number;
  /** price × total supply, in USDC. */
  marketCapUsdc: number;
  /** Token base units (18 decimals). */
  totalSupply: string;
  /** JobHook.stats: USDC base units (6 decimals) and token base units (18 decimals). */
  revenueUsdc: string;
  penaltyUsdc: string;
  tokensBurned: string;
  revenueSwaps: number;
  penaltySwaps: number;
  /** Market cap / verified revenue; null with no revenue yet. */
  priceToRevenue: number | null;
  launchBlock?: string;
};

export function priceToRevenue(marketCapUsdc: number, revenueUsdcUnits: bigint): number | null {
  if (revenueUsdcUnits === 0n) return null;
  return marketCapUsdc / (Number(revenueUsdcUnits) / 1e6);
}

/** The block AgentTokens.AgentLaunched was emitted in for `agentId`, read in RPC-sized windows. */
async function launchBlock(client: PublicClient, agentId: bigint, fromBlock?: bigint): Promise<bigint | undefined> {
  const latest = await client.getBlockNumber();
  const logs = await Promise.all(
    logWindows(latest, fromBlock).map((w) =>
      client.getContractEvents({ address: jobhookContracts.agentTokens, abi: agentTokensAbi, eventName: "AgentLaunched", args: { agentId }, ...w }),
    ),
  );
  return logs.flat()[0]?.blockNumber ?? undefined;
}

/** The agent's token, pool and JobHook stats; null if it hasn't launched one. */
export async function readAgentToken(
  client: PublicClient,
  agentId: bigint,
  opts: { withLaunchBlock?: boolean; fromBlock?: bigint } = {},
): Promise<AgentTokenView | null> {
  const at = { address: jobhookContracts.agentTokens, abi: agentTokensAbi } as const;
  const agent = await client.readContract({ ...at, functionName: "getAgent", args: [agentId] });
  if (isAddressEqual(agent.token, zeroAddress)) return null;
  // poolKey is rebuilt from the launched agent's data, so it can't be read before launch.
  const key = await client.readContract({ ...at, functionName: "poolKey", args: [agentId] });
  const poolId = poolIdOf(key);
  const [slot0, symbol, totalSupply, stats, launch] = await Promise.all([
    client.readContract({ address: SEPOLIA.STATE_VIEW, abi: stateViewAbi, functionName: "getSlot0", args: [poolId] }),
    client.readContract({ address: agent.token, abi: erc20Abi, functionName: "symbol" }).catch(() => "AGENT"),
    client.readContract({ address: agent.token, abi: erc20Abi, functionName: "totalSupply" }),
    client.readContract({ address: jobhookContracts.jobHook, abi: jobHookAbi, functionName: "stats", args: [agentId] }),
    opts.withLaunchBlock ? launchBlock(client, agentId, opts.fromBlock).catch(() => undefined) : Promise.resolve(undefined),
  ]);
  const [revenueUsdc, penaltyUsdc, tokensBurned, revenueSwaps, penaltySwaps] = stats;
  const priceUsdc = tokenPriceUsdc(slot0[0], agent.tokenIs0);
  const marketCapUsdc = priceUsdc * (Number(totalSupply) / 1e18);
  return {
    token: agent.token,
    symbol,
    poolId,
    tokenIs0: agent.tokenIs0,
    priceUsdc,
    marketCapUsdc,
    totalSupply: totalSupply.toString(),
    revenueUsdc: revenueUsdc.toString(),
    penaltyUsdc: penaltyUsdc.toString(),
    tokensBurned: tokensBurned.toString(),
    revenueSwaps: Number(revenueSwaps),
    penaltySwaps: Number(penaltySwaps),
    priceToRevenue: priceToRevenue(marketCapUsdc, revenueUsdc),
    launchBlock: launch === undefined ? undefined : launch.toString(),
  };
}

/** "$0.0000123", "$12.4k", "$1.2M": compact USDC for small prices and big caps. */
export function formatUsd(v: number): string {
  if (!Number.isFinite(v) || v === 0) return "$0";
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(1)}k`;
  if (v >= 1) return `$${v.toFixed(2)}`;
  return `$${v.toPrecision(3)}`;
}

/** Whole tokens, compact: "300M", "12.5k", "42". */
export function formatTokens(units: bigint | string, decimals = 18): string {
  const v = Number(BigInt(units)) / 10 ** decimals;
  if (v === 0) return "0";
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}k`;
  return v >= 1 ? v.toFixed(0) : v.toPrecision(2);
}
