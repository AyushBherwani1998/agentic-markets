import type { Address, Hex, PublicClient } from "viem";
import type { Outcome } from "../abis.ts";
import type { SellerContracts } from "../addresses.ts";
import type { JobCall } from "./calls.ts";
import type { StoredDelegation } from "./delegation.ts";
import type { OrderTerms } from "./terms.ts";

/**
 * The only part of a JobHook seller that is the seller's own. Everything else
 * (executors, ENS records, the kill switch, signed logs, the HTTP API, and
 * redeeming the buyer's delegation) is protocol and comes from createSellerAgent.
 *
 * v2 (docs/design-v2.md): the buyer delegates to their executor, and the seller runs
 * calls from the buyer's account through that delegation. A strategy decides which
 * orders to take, when to act, and which calls to run (`decide` returns them; build them
 * with swapCalls / vaultDepositCalls). It may call any contract (there is no venue registry),
 * but it cannot act outside the terms: the buyer's caveats and JobMarketEnforcer revert any
 * execution that spends more than `amountIn`, delivers less than `minAmountOut`, sends ETH, or
 * lands after the deadline.
 *
 * Mandates (position management over time, JobMandates): a strategy with `manage` also serves
 * them. The buyer's mandate delegation is redeemed again on every run that `manage` returns calls
 * for, at least `minInterval` apart, until the mandate ends or is cancelled. List a price per day
 * with `pnpm seller:onboard --mandate-fee <usdc/day>`.
 */
export interface Strategy {
  /** Short name, shown in /health and the agent's logs, e.g. "patient-limit". */
  name: string;
  /**
   * Order outcomes this seller takes (default [0], swaps). The runtime refuses any other
   * outcome at /spawn and at attach, before spending gas.
   */
  outcomes?: readonly Outcome[];
  /**
   * What /health advertises so the web app can route intents, e.g. ["swap"] or ["yield"].
   * Default: from `outcomes` (0 → "swap", 1 → "yield").
   */
  services?: readonly string[];
  /**
   * Optional: called on POST /spawn before the seller spends gas on an
   * executor. Return a reason (string) to refuse the order, or nothing to take it.
   */
  accept?(request: SpawnRequest, ctx: AcceptContext): AcceptResult | Promise<AcceptResult>;
  /**
   * Called for every open order on each tick until it fills or its deadline passes.
   * Return `{ fill: true, calls }` to run `calls` from the buyer's account now, or
   * `{ fill: false }` to wait. A `note` is written to the signed activity log whenever
   * it changes, so the buyer (and a dispute) can see why; keep notes to a few stable
   * states rather than live numbers.
   */
  decide(order: Order, market: Market): Decision | Promise<Decision>;
  /**
   * Mandates: called for each active mandate attached to one of this seller's executors, once its
   * `minInterval` since the last run has passed (the first run may happen at once). Return the
   * calls to run from the buyer's account now (one batch, one run), or null when there is
   * nothing to do this tick. Each run may move at most `mandate.cap` of the asset out of the
   * buyer's idle balance, and any drop of the buyer's total value (idle + the vaults the run
   * calls) is charged to the mandate's loss budget (`maxLoss - lossUsed` left). Without `manage`
   * the seller doesn't take mandates (POST /spawn without terms answers 422).
   */
  manage?(mandate: Mandate, ctx: ManageContext): Promise<JobCall[] | null> | JobCall[] | null;
  /**
   * Optional: called when a mandate is attached (POST /executors/:label/mandate), after the
   * on-chain checks. Return a reason to refuse it (e.g. an asset the strategy can't manage).
   */
  acceptMandate?(mandate: Mandate, ctx: AcceptContext): AcceptResult | Promise<AcceptResult>;
  /**
   * Informational: the price per day (USDC, e.g. "2.40") this seller intends to list for
   * mandates. Listing happens on chain with `pnpm seller:onboard --mandate-fee`; /health shows it.
   */
  mandateFeePerDay?: string;
  /** Tick interval in ms (default 15 000). */
  pollMs?: number;
}

/** A mandate attached to one of this seller's executors (JobMandates.getMandate plus the executor). */
export type Mandate = {
  mandateId: Hex;
  agentId: bigint;
  buyer: Address;
  /** The buyer's executor smart account: the delegate, and the only account allowed to redeem. */
  executor: Address;
  executorName: string;
  label: string;
  executorSalt: Hex;
  /** The buyer's signed mandate delegation (JobMarketEnforcer caveat terms 0x01). */
  delegation?: StoredDelegation;
  delegationHash: Hex;
  /** ERC-20 the position is kept in (the vaults' asset). */
  asset: Address;
  /** Most of `asset` a single run may move out of the buyer's idle balance. */
  cap: bigint;
  /** Loss budget for the whole mandate, in `asset`, and how much of it is used. */
  maxLoss: bigint;
  lossUsed: bigint;
  /** Unix seconds. */
  start: bigint;
  ends: bigint;
  /** Seconds between runs. */
  minInterval: bigint;
  runs: number;
  /** Unix seconds of the last run (0 before the first). */
  lastRun: bigint;
  /** Unix ms when the mandate was attached to this agent. */
  attachedAt: number;
};

export type ManageContext = {
  /** Latest block timestamp (Unix seconds). */
  now: bigint;
  /** Seconds until the mandate ends. */
  secondsLeft: bigint;
  publicClient: PublicClient;
  contracts: SellerContracts;
  /** Writes `text` to the signed activity log when it differs from the last note for this mandate. */
  note(text: string): void;
};

export type AcceptResult = string | undefined | void;
export type Decision =
  | false
  | { fill: false; note?: string }
  | {
      fill: true;
      /** Run from the buyer's account, as one batch, through the buyer's delegation. */
      calls: JobCall[];
      note?: string;
    };

export type SpawnRequest = { buyer: Address; terms: OrderTerms };
export type AcceptContext = { now: bigint; publicClient: PublicClient; sellerName: string; contracts: SellerContracts };

/** An order attached to one of this seller's executors, still open. */
export type Order = {
  orderId: Hex;
  buyer: Address;
  /** The buyer's executor smart account: the delegate, and the only account allowed to redeem. */
  executor: Address;
  /** Its ENS name, e.g. "ayush.trader-agent.eth". */
  executorName: string;
  /** The executor's label in the seller's registry, e.g. "ayush". */
  label: string;
  /** CREATE2 salt of the executor smart account (it sends the redemption as this account). */
  executorSalt: Hex;
  /** The buyer's signed delegation to the executor, from attach: what the executor redeems. */
  delegation?: StoredDelegation;
  terms: OrderTerms;
  termsHash: Hex;
  delegationHash?: Hex;
  /** Unix ms when the order was attached. */
  attachedAt: number;
};

export type Market = {
  /** Latest block timestamp (Unix seconds). */
  now: bigint;
  /** Seconds until the order's deadline. */
  secondsLeft: bigint;
  publicClient: PublicClient;
  /** The JobHook contracts this agent runs against (Sepolia defaults plus env overrides). */
  contracts: SellerContracts;
  /**
   * tokenOut the order's amountIn would get right now, from the agent's price
   * feed (createSellerAgent's `priceFeed`). Null when there is no feed or no price.
   */
  quote(): Promise<bigint | null>;
};

/** Expected tokenOut for `terms.amountIn` of `terms.tokenIn`, or null if unknown. */
export type PriceFeed = (terms: OrderTerms, publicClient: PublicClient) => Promise<bigint | null>;

/**
 * Runs a strategy's calls: redeems the buyer's delegation from the order's executor
 * (docs/seller-protocol.md section 6). The runtime ships `delegationFiller` (Pimlico user
 * operations); a seller can plug in its own.
 */
export interface Filler {
  fill(order: Order, calls: JobCall[]): Promise<{ txHash: Hex; amountOut?: bigint }>;
  /** One mandate run: redeems the buyer's mandate delegation from its executor. Optional: without it mandates are only logged. */
  manage?(mandate: Mandate, calls: JobCall[]): Promise<{ txHash: Hex }>;
}

export type NormalizedDecision = { fill: false; note?: string } | { fill: true; calls: JobCall[]; note?: string };

export const normalizeDecision = (d: Decision): NormalizedDecision => {
  if (d === false) return { fill: false };
  const note = d.note?.trim() || undefined;
  return d.fill ? { fill: true, calls: d.calls, note } : { fill: false, note };
};

/** Outcomes a strategy takes (default: swaps only). */
export const strategyOutcomes = (s: Pick<Strategy, "outcomes">): readonly Outcome[] => s.outcomes ?? [0];

const SERVICE: Record<Outcome, string> = { 0: "swap", 1: "yield" };

/** What /health advertises. */
export const strategyServices = (s: Pick<Strategy, "outcomes" | "services">): string[] =>
  s.services ? [...s.services] : [...new Set(strategyOutcomes(s).map((o) => SERVICE[o]))];

export const OUTCOME_NAMES: Record<Outcome, string> = { 0: "Balance (swap)", 1: "VaultValue (yield)" };
