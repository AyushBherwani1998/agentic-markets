import { encodeFunctionData, type Hex } from "viem";
import { jobMarketAbi, ORDER_STATUS } from "../abis.ts";
import { serialized, setStatus, type ExecutorContext } from "./executor.ts";
import { FillNotPossible } from "./filler.ts";
import type { ExecutorStatus } from "./log-protocol.ts";
import { normalizeDecision, type Filler, type Market, type Order, type PriceFeed, type Strategy } from "./strategy.ts";

/** Order statuses the watcher still acts on. A reverted fill is retried. */
const OPEN: ReadonlySet<ExecutorStatus> = new Set(["waiting", "reverted"]);
const DEFAULT_POLL_MS = 15_000;

export type WatcherOptions = {
  strategy: Strategy;
  priceFeed?: PriceFeed;
  filler?: Filler;
};

/** Open orders this agent can act on: attached, terms known, executor active. */
export function openOrders(ctx: ExecutorContext): { label: string; order: Order }[] {
  const out: { label: string; order: Order }[] = [];
  for (const rec of ctx.store.all()) {
    if (rec.status !== "active") continue;
    for (const [orderId, o] of Object.entries(rec.orders)) {
      if (!OPEN.has(o.status)) continue;
      const tHash = o.termsHash ?? rec.lastTermsHash;
      const terms = tHash && ctx.store.terms(tHash);
      if (!tHash || !terms) continue;
      out.push({
        label: rec.label,
        order: {
          orderId: orderId as Hex,
          buyer: rec.buyer,
          executor: rec.executor,
          executorName: rec.name,
          label: rec.label,
          executorSalt: rec.salt,
          delegation: o.delegation,
          terms,
          termsHash: tHash,
          delegationHash: o.delegationHash,
          attachedAt: o.attachedAt,
        },
      });
    }
  }
  return out;
}

/** Filled orders whose fee this agent hasn't settled yet. */
export function filledOrders(ctx: ExecutorContext): { label: string; orderId: Hex; tokenIn: Hex }[] {
  const out: { label: string; orderId: Hex; tokenIn: Hex }[] = [];
  for (const rec of ctx.store.all()) {
    for (const [orderId, o] of Object.entries(rec.orders)) {
      if (o.status !== "filled") continue;
      const terms = (o.termsHash ?? rec.lastTermsHash) && ctx.store.terms((o.termsHash ?? rec.lastTermsHash)!);
      if (terms) out.push({ label: rec.label, orderId: orderId as Hex, tokenIn: terms.tokenIn });
    }
  }
  return out;
}

/** JobMarket's on-chain status for an order → what the agent records (undefined: still fillable). */
const CLOSED: Partial<Record<(typeof ORDER_STATUS)[number], ExecutorStatus>> = {
  Cancelled: "cancelled",
  Expired: "expired",
  Filled: "filled",
  Settled: "settled",
  Refunded: "settled",
};

/**
 * Runs the strategy against every open order, one tick at a time:
 *   - closed on JobMarket (cancelled by the buyer, expired, already filled or settled): recorded and dropped;
 *   - past its deadline: status `expired` (written once);
 *   - otherwise asks `strategy.shouldFill`; a changed `note` goes to the signed log;
 *   - on a fill decision: `filler.fill`, then status `filled` (or `reverted`, retried next tick).
 * Then a settle pass: each filled order whose challenge window has passed is settled, and the
 * fee claimed. Without a filler it logs fill decisions once per order and keeps watching.
 */
export class Watcher {
  private readonly ctx: ExecutorContext;
  private readonly opts: WatcherOptions;
  private readonly notes = new Map<string, string>();
  private readonly announced = new Set<string>();
  /** Consecutive failed fills per order, and when to try again (Unix ms). */
  private readonly failures = new Map<string, { count: number; retryAt: number }>();
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopped = false;

  constructor(ctx: ExecutorContext, opts: WatcherOptions) {
    this.ctx = ctx;
    this.opts = opts;
  }

  start() {
    this.stopped = false;
    const loop = async () => {
      this.running = this.tick().catch((e: unknown) => {
        console.error(`watcher: ${e instanceof Error ? e.message : e}`);
      });
      await this.running;
      if (!this.stopped) this.timer = setTimeout(loop, this.opts.strategy.pollMs ?? DEFAULT_POLL_MS);
    };
    void loop();
    return this;
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }

  /** One pass over the open orders, then the settle pass. Exposed for tests. */
  async tick() {
    const orders = openOrders(this.ctx);
    const filled = filledOrders(this.ctx);
    if (!orders.length && !filled.length) return;
    const now = (await this.ctx.publicClient.getBlock()).timestamp;
    for (const { label, order } of orders) {
      if (this.stopped) return;
      await this.check(label, order, now).catch((e: unknown) => {
        void this.ctx.log.error(`${order.executorName}: ${e instanceof Error ? e.message.split("\n")[0] : e}`, { orderId: order.orderId });
      });
    }
    for (const f of filled) {
      if (this.stopped) return;
      await this.settle(f, now).catch((e: unknown) => {
        void this.ctx.log.error(`Settling ${f.orderId.slice(0, 10)}…: ${e instanceof Error ? e.message.split("\n")[0] : e}`, { orderId: f.orderId });
      });
    }
  }

  /** The order on JobMarket, or null when the agent runs without one (tests). */
  private readOrder(orderId: Hex) {
    if (!this.ctx.jobMarket) return Promise.resolve(null);
    return this.ctx.publicClient.readContract({ address: this.ctx.jobMarket, abi: jobMarketAbi, functionName: "getOrder", args: [orderId] });
  }

  /** After the challenge window: settle (the fee goes to the seller's claimable balance), then claim it. */
  private async settle(f: { label: string; orderId: Hex; tokenIn: Hex }, now: bigint) {
    const { ctx } = this;
    const o = await this.readOrder(f.orderId);
    if (!o || !ctx.jobMarket) return;
    const status = ORDER_STATUS[o.status];
    if (status === "Settled" || status === "Refunded") {
      await setStatus(ctx, f.label, f.orderId, "settled");
      return;
    }
    if (status !== "Filled" || now < o.challengeEnds) return; // disputed, or still inside the window
    const market = ctx.jobMarket;
    const send = (data: Hex, intent: string) =>
      serialized(async () => {
        const hash = await ctx.signer.sendTransaction({ to: market, data }, intent);
        const receipt = await ctx.publicClient.waitForTransactionReceipt({ hash });
        if (receipt.status !== "success") throw new Error(`transaction ${hash} reverted`);
        return hash;
      });
    const settled = await send(encodeFunctionData({ abi: jobMarketAbi, functionName: "settle", args: [f.orderId] }), "Settle a filled order");
    void ctx.log.action(`Settled order ${f.orderId.slice(0, 10)}…: the fee is released`, { orderId: f.orderId, txHash: settled });
    await setStatus(ctx, f.label, f.orderId, "settled", `fee ${o.fee}`);
    const claimable = await ctx.publicClient.readContract({
      address: market,
      abi: jobMarketAbi,
      functionName: "claimable",
      args: [f.tokenIn, ctx.signer.address],
    });
    if (claimable > 0n) {
      const claimed = await send(encodeFunctionData({ abi: jobMarketAbi, functionName: "claim", args: [f.tokenIn] }), "Claim fees");
      void ctx.log.info(`Claimed ${claimable} of ${f.tokenIn} in fees`, { txHash: claimed });
    }
  }

  private async check(label: string, order: Order, now: bigint) {
    const { ctx } = this;
    const { strategy, priceFeed, filler } = this.opts;
    const key = order.orderId.toLowerCase();
    // JobMarket is the source of truth: the buyer may have cancelled, or the order closed.
    const onChain = await this.readOrder(order.orderId);
    const closed = onChain ? CLOSED[ORDER_STATUS[onChain.status]] : undefined;
    if (closed) {
      void ctx.log.info(`Order ${order.orderId.slice(0, 10)}… is ${ORDER_STATUS[onChain!.status].toLowerCase()} on JobMarket; no longer watching it`, { orderId: order.orderId });
      await setStatus(ctx, label, order.orderId, closed);
      return;
    }
    if (now > order.terms.deadline) {
      await setStatus(ctx, label, order.orderId, "expired");
      return;
    }

    let quoted: Promise<bigint | null> | undefined;
    const market: Market = {
      now,
      secondsLeft: order.terms.deadline - now,
      publicClient: ctx.publicClient,
      quote: () => (quoted ??= priceFeed ? priceFeed(order.terms, ctx.publicClient).catch(() => null) : Promise.resolve(null)),
    };
    const decision = normalizeDecision(await strategy.shouldFill(order, market));
    if (decision.note && this.notes.get(key) !== decision.note) {
      this.notes.set(key, decision.note);
      void ctx.log.info(`${strategy.name}: ${decision.note}`, { orderId: order.orderId });
    }
    if (!decision.fill) return;
    const failed = this.failures.get(key);
    if (failed && Date.now() < failed.retryAt) return;

    if (!filler) {
      if (!this.announced.has(key)) {
        this.announced.add(key);
        void ctx.log.warn(`${strategy.name} would fill ${order.executorName} now; no filler configured (PIMLICO_API_KEY)`, { orderId: order.orderId });
      }
      return;
    }

    void ctx.log.action(`${strategy.name}: filling ${order.executorName}`, { orderId: order.orderId });
    try {
      const res = await filler.fill(order);
      const detail = res.amountOut === undefined ? undefined : `${res.amountOut} vs limit ${order.terms.minAmountOut}`;
      void ctx.log.action(`Filled ${order.executorName}${detail ? `: ${detail}` : ""}`, { orderId: order.orderId, txHash: res.txHash });
      this.failures.delete(key);
      await setStatus(ctx, label, order.orderId, "filled", detail);
    } catch (e) {
      const reason = e instanceof Error ? e.message.split("\n")[0] : String(e);
      if (e instanceof FillNotPossible) {
        // Retrying won't help (no delegation, wrong executor): say so once, check again in an hour.
        this.failures.set(key, { count: 99, retryAt: Date.now() + 60 * 60_000 });
        void ctx.log.warn(`Can't fill ${order.executorName}: ${reason}`, { orderId: order.orderId });
        return;
      }
      const count = (failed?.count ?? 0) + 1;
      const backoff = Math.min(2 ** count * (strategy.pollMs ?? DEFAULT_POLL_MS), 10 * 60_000);
      this.failures.set(key, { count, retryAt: Date.now() + backoff });
      void ctx.log.error(`Fill reverted for ${order.executorName}: ${reason} (retry in ${Math.round(backoff / 1000)}s)`, { orderId: order.orderId });
      // Each status write costs gas: write `reverted` once per run of failures.
      if (count === 1) await setStatus(ctx, label, order.orderId, "reverted", reason);
    }
  }
}
