import { encodeAbiParameters, getAddress, isAddress, keccak256, zeroAddress, type Address, type Hex, type PublicClient } from "viem";
import { v4QuoterAbi } from "../abis.ts";
import { sepoliaContracts } from "../addresses.ts";
import type { PoolKey } from "./calls.ts";
import type { PriceFeed } from "./strategy.ts";
import type { OrderTerms } from "./terms.ts";

/**
 * The venue finder: quotes every candidate Uniswap v4 pool for a swap with the V4Quoter and picks
 * the one that returns the most. A seller's whole edge on a swap order is routing, and the
 * enforcer lets it swap on any pool through JobSwapAdapter, so this matters: Sepolia's older
 * native ETH/USDC pools trade far from the real ETH price.
 */

const SEPOLIA_USDC: Address = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const SEPOLIA_WETH: Address = "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14";

const hookless = (currency0: Address, currency1: Address, fee: number, tickSpacing: number): PoolKey => ({
  currency0,
  currency1,
  fee,
  tickSpacing,
  hooks: zeroAddress,
});

/**
 * Hookless v4 pools on Sepolia worth quoting: native ETH/USDC at the four standard tiers, the
 * 0.15% venue pool `script/CreateEthPool.s.sol` creates at the Chainlink price, and USDC/WETH.
 */
export const SEPOLIA_SWAP_CANDIDATES: readonly PoolKey[] = [
  hookless(zeroAddress, SEPOLIA_USDC, 100, 1),
  hookless(zeroAddress, SEPOLIA_USDC, 500, 10),
  hookless(zeroAddress, SEPOLIA_USDC, 3000, 60),
  hookless(zeroAddress, SEPOLIA_USDC, 10000, 200),
  hookless(zeroAddress, SEPOLIA_USDC, 1500, 30),
  hookless(SEPOLIA_USDC, SEPOLIA_WETH, 3000, 60),
  hookless(SEPOLIA_USDC, SEPOLIA_WETH, 10000, 200),
];

export const poolId = (k: PoolKey): Hex =>
  keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }],
      [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks],
    ),
  );

/** A PoolKey for two tokens, sorted (native ETH is the zero address, so it is always currency0). */
export function sortedPoolKey(tokenA: Address, tokenB: Address, fee: number, tickSpacing: number, hooks: Address = zeroAddress): PoolKey {
  const [currency0, currency1] = tokenA.toLowerCase() < tokenB.toLowerCase() ? [tokenA, tokenB] : [tokenB, tokenA];
  return { currency0, currency1, fee, tickSpacing, hooks };
}

/**
 * Parses extra candidates from config: `;`-separated `tokenA:tokenB:fee:tickSpacing[:hooks]`,
 * e.g. `0x0000000000000000000000000000000000000000:0x1c7D…7238:2500:50`.
 */
export function parsePoolList(spec: string | undefined): PoolKey[] {
  if (!spec?.trim()) return [];
  return spec
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const [a, b, fee, ts, hooks] = entry.split(":").map((x) => x.trim());
      if (!isAddress(a) || !isAddress(b) || !/^\d+$/.test(fee ?? "") || !/^-?\d+$/.test(ts ?? "") || (hooks && !isAddress(hooks))) {
        throw new Error(`bad pool "${entry}": expected tokenA:tokenB:fee:tickSpacing[:hooks]`);
      }
      return sortedPoolKey(getAddress(a), getAddress(b), Number(fee), Number(ts), hooks ? getAddress(hooks) : zeroAddress);
    });
}

export type PoolQuote = { poolKey: PoolKey; zeroForOne: boolean; amountOut: bigint; gasEstimate: bigint };
export type SkippedPool = { poolKey: PoolKey; reason: string };
export type SwapRoute = PoolQuote & {
  /** Every pool that quoted, best first. */
  quotes: PoolQuote[];
  /** Pools that matched the pair but couldn't quote (not initialized, no liquidity for this size). */
  skipped: SkippedPool[];
};

export type BestSwapRouteOptions = {
  /** Replace the default candidates (SEPOLIA_SWAP_CANDIDATES). */
  candidates?: readonly PoolKey[];
  /** Quote these too (e.g. from config, see parsePoolList). */
  extraCandidates?: readonly PoolKey[];
  /** V4Quoter (default: Sepolia's). */
  quoter?: Address;
};

const same = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase();
const key = (k: PoolKey) => poolId(k);

/**
 * Quotes `amountIn` of `tokenIn` → `tokenOut` (the zero address = native ETH) on every candidate
 * pool for that pair, in parallel, and returns the best by output with every quote. A pool is
 * skipped when its quote fails or returns nothing: the quoter reverts for a pool that isn't
 * initialized, has no liquidity, or can't absorb the full amount (the adapter would revert there
 * too). Active liquidity of zero alone isn't a skip: a single-sided pool like the venue pool can
 * sit just outside its range and still fill. Null when no pool quotes.
 */
export async function bestSwapRoute(
  client: PublicClient,
  args: { tokenIn: Address; tokenOut: Address; amountIn: bigint },
  opts: BestSwapRouteOptions = {},
): Promise<SwapRoute | null> {
  const quoter = opts.quoter ?? sepoliaContracts.v4Quoter!;
  const seen = new Set<Hex>();
  const pools = [...(opts.candidates ?? SEPOLIA_SWAP_CANDIDATES), ...(opts.extraCandidates ?? [])].filter((k) => {
    const pair = (same(k.currency0, args.tokenIn) && same(k.currency1, args.tokenOut)) || (same(k.currency1, args.tokenIn) && same(k.currency0, args.tokenOut));
    if (!pair || seen.has(key(k))) return false;
    seen.add(key(k));
    return true;
  });
  const quotes: PoolQuote[] = [];
  const skipped: SkippedPool[] = [];
  await Promise.all(
    pools.map(async (poolKey) => {
      const zeroForOne = same(poolKey.currency0, args.tokenIn);
      try {
        const { result } = await client.simulateContract({
          address: quoter,
          abi: v4QuoterAbi,
          functionName: "quoteExactInputSingle",
          args: [{ poolKey, zeroForOne, exactAmount: args.amountIn, hookData: "0x" }],
        });
        const [amountOut, gasEstimate] = result;
        if (amountOut === 0n) skipped.push({ poolKey, reason: "quotes zero" });
        else quotes.push({ poolKey, zeroForOne, amountOut, gasEstimate });
      } catch (e) {
        const msg = (e as { shortMessage?: string }).shortMessage ?? (e instanceof Error ? e.message : String(e));
        skipped.push({ poolKey, reason: msg.split("\n")[0] });
      }
    }),
  );
  if (!quotes.length) return null;
  quotes.sort((a, b) => (a.amountOut === b.amountOut ? 0 : a.amountOut > b.amountOut ? -1 : 1));
  return { ...quotes[0], quotes, skipped };
}

/** "0.15% (30)" style label for logs. */
export const describePool = (k: PoolKey) =>
  `${k.fee / 10_000}% pool (tick spacing ${k.tickSpacing}${k.hooks === zeroAddress ? "" : `, hook ${k.hooks.slice(0, 8)}…`})`;

/**
 * A PriceFeed for createSellerAgent (`market.quote()`): what the order's amountIn would get on the
 * best candidate pool right now. Swap orders only (outcome 0); null otherwise.
 */
export function bestRoutePriceFeed(opts: BestSwapRouteOptions = {}): PriceFeed {
  return async (terms: OrderTerms, client: PublicClient) =>
    terms.outcome === 0 ? ((await bestSwapRoute(client, terms, opts))?.amountOut ?? null) : null;
}
