import { encodeAbiParameters, getAddress, isAddress, keccak256, type Address, type Hex } from "viem";

/**
 * A JobHook order's terms. They are fixed by the protocol, not by the seller:
 * JobHook checks every fill against these fields (IJobMarket.FillTerms), so
 * every seller accepts the same shape. PROVISIONAL: the terms hash must match
 * what JobMarket.createOrder stores. Align with JobMarket.
 */
export type OrderTerms = {
  tokenIn: Address;
  tokenOut: Address;
  /** Exact input the executor swaps (the order notional, fee excluded). */
  amountIn: bigint;
  /** Limit: the fill must return at least this much tokenOut. */
  minAmountOut: bigint;
  /** Unix seconds; the delegation's Timestamp caveat and the hook enforce it. */
  deadline: bigint;
};

/** OrderTerms as JSON: bigints are decimal strings. */
export type SerializedTerms = { tokenIn: Address; tokenOut: Address; amountIn: string; minAmountOut: string; deadline: string };

export const MAX_ORDER_SECONDS = 30n * 24n * 60n * 60n;

export const termsHash = (t: OrderTerms): Hex =>
  keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint64" }],
      [t.tokenIn, t.tokenOut, t.amountIn, t.minAmountOut, t.deadline],
    ),
  );

export const serializeTerms = (t: OrderTerms): SerializedTerms => ({
  tokenIn: t.tokenIn,
  tokenOut: t.tokenOut,
  amountIn: t.amountIn.toString(),
  minAmountOut: t.minAmountOut.toString(),
  deadline: t.deadline.toString(),
});

export const deserializeTerms = (t: SerializedTerms): OrderTerms => ({
  tokenIn: t.tokenIn,
  tokenOut: t.tokenOut,
  amountIn: BigInt(t.amountIn),
  minAmountOut: BigInt(t.minAmountOut),
  deadline: BigInt(t.deadline),
});

/** A request the caller got wrong: the HTTP API answers with `status`. */
export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const parseAddress = (v: unknown, field: string): Address => {
  if (typeof v !== "string" || !isAddress(v)) throw new HttpError(400, `${field} must be an address`);
  return getAddress(v);
};

const uint = (v: unknown, field: string): bigint => {
  if ((typeof v !== "string" && typeof v !== "number") || !/^\d{1,78}$/.test(String(v))) {
    throw new HttpError(400, `${field} must be a non-negative integer (decimal string)`);
  }
  return BigInt(v);
};

/** Validates terms sent to POST /spawn; the deadline must be within 30 days. */
export function parseTerms(v: unknown, nowSeconds: bigint): OrderTerms {
  if (typeof v !== "object" || v === null) throw new HttpError(400, "terms must be an object");
  const t = v as Record<string, unknown>;
  const terms: OrderTerms = {
    tokenIn: parseAddress(t.tokenIn, "terms.tokenIn"),
    tokenOut: parseAddress(t.tokenOut, "terms.tokenOut"),
    amountIn: uint(t.amountIn, "terms.amountIn"),
    minAmountOut: uint(t.minAmountOut, "terms.minAmountOut"),
    deadline: uint(t.deadline, "terms.deadline"),
  };
  if (terms.amountIn === 0n) throw new HttpError(400, "terms.amountIn must be > 0");
  if (terms.deadline <= nowSeconds) throw new HttpError(400, "terms.deadline is in the past");
  if (terms.deadline > nowSeconds + MAX_ORDER_SECONDS) throw new HttpError(400, "terms.deadline is more than 30 days out");
  return terms;
}
