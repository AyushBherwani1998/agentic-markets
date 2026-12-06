import { encodeAbiParameters, getAddress, isAddress, keccak256, zeroAddress, type Address, type Hex } from "viem";
import type { Outcome } from "../abis.ts";

/**
 * A JobHook order's terms (docs/design-v2.md section 3). They are fixed by the
 * protocol, not by the seller: JobMarketEnforcer checks every execution against
 * them, so every seller accepts the same shape. The terms hash is the one
 * JobMarket.createOrder stores (JobMarket.termsHash).
 */
export type OrderTerms = {
  /** What the result is measured in: 0 Balance (tokenOut balance), 1 VaultValue (approved vaults). */
  outcome: Outcome;
  /** ERC-20 the buyer spends; at most `amountIn` of it may leave the buyer's account. */
  tokenIn: Address;
  /** Balance: the token received (the zero address for native ETH). VaultValue: the vaults' asset. */
  tokenOut: Address;
  /** The most of tokenIn the execution may spend (the order notional; the fee is separate). */
  amountIn: bigint;
  /** The buyer's tokenOut balance (or vault value) must rise by at least this much. */
  minAmountOut: bigint;
  /** Unix seconds; the delegation's Timestamp caveat and the enforcer check it. */
  deadline: bigint;
};

/** OrderTerms as JSON: bigints are decimal strings, outcome a number. */
export type SerializedTerms = {
  outcome?: number;
  tokenIn: Address;
  tokenOut: Address;
  amountIn: string;
  minAmountOut: string;
  deadline: string;
};

export const MAX_ORDER_SECONDS = 30n * 24n * 60n * 60n;
const MAX_UINT128 = (1n << 128n) - 1n;

/** keccak256(abi.encode(uint8 outcome, tokenIn, tokenOut, uint256 amountIn, uint256 minAmountOut, uint64 deadline)). */
export const termsHash = (t: OrderTerms): Hex =>
  keccak256(
    encodeAbiParameters(
      [{ type: "uint8" }, { type: "address" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint64" }],
      [t.outcome, t.tokenIn, t.tokenOut, t.amountIn, t.minAmountOut, t.deadline],
    ),
  );

export const serializeTerms = (t: OrderTerms): SerializedTerms => ({
  outcome: t.outcome,
  tokenIn: t.tokenIn,
  tokenOut: t.tokenOut,
  amountIn: t.amountIn.toString(),
  minAmountOut: t.minAmountOut.toString(),
  deadline: t.deadline.toString(),
});

/** Terms stored before v2 have no outcome: they were swaps (Balance). */
export const deserializeTerms = (t: SerializedTerms): OrderTerms => ({
  outcome: (t.outcome ?? 0) as Outcome,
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

const uint128 = (v: unknown, field: string): bigint => {
  const n = uint(v, field);
  if (n > MAX_UINT128) throw new HttpError(400, `${field} doesn't fit in uint128`);
  return n;
};

/** 0 (Balance) or 1 (VaultValue), as a number or a decimal string. */
export const parseOutcome = (v: unknown, field = "terms.outcome"): Outcome => {
  if (v === 0 || v === 1 || v === "0" || v === "1") return Number(v) as Outcome;
  throw new HttpError(400, `${field} must be 0 (Balance) or 1 (VaultValue)`);
};

/** Validates terms sent to POST /spawn (outcome required); the deadline must be within 30 days. */
export function parseTerms(v: unknown, nowSeconds: bigint): OrderTerms {
  if (typeof v !== "object" || v === null) throw new HttpError(400, "terms must be an object");
  const t = v as Record<string, unknown>;
  const terms: OrderTerms = {
    outcome: parseOutcome(t.outcome),
    tokenIn: parseAddress(t.tokenIn, "terms.tokenIn"),
    tokenOut: parseAddress(t.tokenOut, "terms.tokenOut"),
    amountIn: uint128(t.amountIn, "terms.amountIn"),
    minAmountOut: uint128(t.minAmountOut, "terms.minAmountOut"),
    deadline: uint(t.deadline, "terms.deadline"),
  };
  if (terms.amountIn === 0n) throw new HttpError(400, "terms.amountIn must be > 0");
  if (terms.tokenIn === zeroAddress) throw new HttpError(400, "terms.tokenIn must be an ERC-20 (native ETH can't be spent)");
  if (terms.outcome === 1 && terms.tokenOut === zeroAddress) throw new HttpError(400, "terms.tokenOut must be the vaults' asset for outcome 1");
  if (terms.deadline <= nowSeconds) throw new HttpError(400, "terms.deadline is in the past");
  if (terms.deadline > nowSeconds + MAX_ORDER_SECONDS) throw new HttpError(400, "terms.deadline is more than 30 days out");
  return terms;
}
