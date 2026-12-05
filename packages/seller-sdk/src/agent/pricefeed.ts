import { encodeAbiParameters, keccak256, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import { sepoliaContracts, uniswapV4Sepolia } from "../addresses.ts";
import type { PriceFeed } from "./strategy.ts";
import type { OrderTerms } from "./terms.ts";

/**
 * Prices a JobHook order from its Uniswap v4 job pool.
 *
 * Uniswap's V4Quoter can't quote a job pool: it simulates a swap, and JobHook
 * reverts every swap not sent by JobRouter. So this reads the pool's state from
 * StateView (sqrtPriceX96, in-range liquidity, fees) and applies v4's swap math
 * for the active liquidity: exact while the swap stays inside the current
 * liquidity band (true for the job pool's single wide position), and an
 * estimate if it would cross into a band with different liquidity.
 */

export const Q96 = 1n << 96n;
const MAX_FEE_PIPS = 1_000_000n;

/** v4 PoolKey: currencies sorted by address. */
export type PoolKey = { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address };

/** The job pool for a token pair: 0.3%, tick spacing 60, JobHook (packages/contracts/script/CreateJobPool.s.sol). */
export function jobPoolKey(tokenA: Address, tokenB: Address, hooks: Address = sepoliaContracts.jobHook!, fee = 3000, tickSpacing = 60): PoolKey {
  const [currency0, currency1] = tokenA.toLowerCase() < tokenB.toLowerCase() ? [tokenA, tokenB] : [tokenB, tokenA];
  return { currency0, currency1, fee, tickSpacing, hooks };
}

export const poolId = (k: PoolKey): Hex =>
  keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }],
      [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks],
    ),
  );

/** v4 ProtocolFeeLibrary.calculateSwapFee: protocol fee applied first, then the LP fee on the rest (pips). */
export function swapFeePips(protocolFee: number, lpFee: number, zeroForOne: boolean): bigint {
  const p = BigInt(zeroForOne ? protocolFee & 0xfff : (protocolFee >> 12) & 0xfff);
  const lp = BigInt(lpFee);
  return p + lp - (p * lp) / MAX_FEE_PIPS;
}

/**
 * Exact-input output for liquidity `liquidity` at `sqrtPriceX96`, after the fee (v4 SqrtPriceMath,
 * one liquidity band). zeroForOne: currency0 in, price moves down.
 */
export function quoteExactInput(args: {
  sqrtPriceX96: bigint;
  liquidity: bigint;
  amountIn: bigint;
  zeroForOne: boolean;
  feePips: bigint;
}): bigint {
  const { sqrtPriceX96: p, liquidity: l, zeroForOne } = args;
  if (l === 0n || p === 0n || args.amountIn === 0n) return 0n;
  const amountIn = (args.amountIn * (MAX_FEE_PIPS - args.feePips)) / MAX_FEE_PIPS;
  if (zeroForOne) {
    // getNextSqrtPriceFromAmount0RoundingUp: sqrtQ = L·Q96·P / (L·Q96 + Δx·P)
    const numerator = l << 96n;
    const q = (numerator * p + (numerator + amountIn * p) - 1n) / (numerator + amountIn * p);
    // getAmount1Delta (round down): L·(P − Q) / Q96
    return (l * (p - q)) / Q96;
  }
  // getNextSqrtPriceFromAmount1RoundingDown: sqrtQ = P + Δy·Q96 / L
  const q = p + (amountIn << 96n) / l;
  // getAmount0Delta (round down): L·Q96·(Q − P) / (Q·P)
  return ((l << 96n) * (q - p)) / q / p;
}

const stateViewAbi = parseAbi([
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
  "function getLiquidity(bytes32 poolId) view returns (uint128 liquidity)",
]);

export type JobPoolQuote = { amountOut: bigint; sqrtPriceX96: bigint; liquidity: bigint; feePips: bigint };

/** Reads the job pool for the order's pair and quotes `terms.amountIn` (null if the pool doesn't exist or is empty). */
export async function quoteJobPool(
  client: PublicClient,
  terms: Pick<OrderTerms, "tokenIn" | "tokenOut" | "amountIn">,
  opts: { stateView?: Address; hooks?: Address; fee?: number; tickSpacing?: number } = {},
): Promise<JobPoolQuote | null> {
  const key = jobPoolKey(terms.tokenIn, terms.tokenOut, opts.hooks, opts.fee, opts.tickSpacing);
  const id = poolId(key);
  const sv = { address: opts.stateView ?? uniswapV4Sepolia.stateView, abi: stateViewAbi } as const;
  const [[sqrtPriceX96, , protocolFee, lpFee], liquidity] = await Promise.all([
    client.readContract({ ...sv, functionName: "getSlot0", args: [id] }),
    client.readContract({ ...sv, functionName: "getLiquidity", args: [id] }),
  ]);
  if (sqrtPriceX96 === 0n || liquidity === 0n) return null;
  const zeroForOne = terms.tokenIn.toLowerCase() === key.currency0.toLowerCase();
  const feePips = swapFeePips(protocolFee, lpFee, zeroForOne);
  return {
    amountOut: quoteExactInput({ sqrtPriceX96, liquidity, amountIn: terms.amountIn, zeroForOne, feePips }),
    sqrtPriceX96,
    liquidity,
    feePips,
  };
}

/** A PriceFeed for createSellerAgent: what the order's amountIn would get from its job pool right now. */
export function jobPoolPriceFeed(opts: { stateView?: Address; hooks?: Address; fee?: number; tickSpacing?: number } = {}): PriceFeed {
  return async (terms, client) => (await quoteJobPool(client, terms, opts))?.amountOut ?? null;
}
