import type { Hex } from "viem";
import { setStatus, type ExecutorContext } from "./executor.ts";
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

/**
 * Runs the strategy against every open order, one tick at a time:
 *   - past its deadline: status `expired` (written once);
 *   - otherwise asks `strategy.shouldFill`; a changed `note` goes to the signed log;
 *   - on a fill decision: `filler.fill`, then status `filled` (or `reverted`, retried next tick).
 * Without a filler (JobRouter isn't deployed yet) it logs the decision once per order and keeps watching.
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

  /** One pass over the open orders. Exposed for tests. */
  async tick() {
    const orders = openOrders(this.ctx);
    if (!orders.length) return;
    const now = (await this.ctx.publicClient.getBlock()).timestamp;
    for (const { label, order } of orders) {
      if (this.stopped) return;
      await this.check(label, order, now).catch((e: unknown) => {
        void this.ctx.log.error(`${order.executorName}: ${e instanceof Error ? e.message.split("\n")[0] : e}`, { orderId: order.orderId });
      });
    }
  }

  private async check(label: string, order: Order, now: bigint) {
    const { ctx } = this;
    const { strategy, priceFeed, filler } = this.opts;
    const key = order.orderId.toLowerCase();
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
        void ctx.log.warn(`${strategy.name} would fill ${order.executorName} now; no filler configured (JobRouter isn't deployed yet)`, { orderId: order.orderId });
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
      const count = (failed?.count ?? 0) + 1;
      const backoff = Math.min(2 ** count * (strategy.pollMs ?? DEFAULT_POLL_MS), 10 * 60_000);
      this.failures.set(key, { count, retryAt: Date.now() + backoff });
      void ctx.log.error(`Fill reverted for ${order.executorName}: ${reason} (retry in ${Math.round(backoff / 1000)}s)`, { orderId: order.orderId });
      // Each status write costs gas: write `reverted` once per run of failures.
      if (count === 1) await setStatus(ctx, label, order.orderId, "reverted", reason);
    }
  }
}
