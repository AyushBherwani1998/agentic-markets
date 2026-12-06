import { BaseError, ContractFunctionRevertedError, decodeErrorResult, encodeFunctionData, parseAbi, parseEventLogs, type Address, type Hex } from "viem";
import { jobMandatesAbi, jobMarketAbi, ORDER_STATUS } from "../abis.ts";
import { isDeployed, sepoliaContracts } from "../addresses.ts";
import { serialized, setStatus, updateMandate, type ExecutorContext } from "./executor.ts";
import { buildRedeemCall, delegationManagerFor, FillNotPossible } from "./filler.ts";
import type { ExecutorStatus } from "./log-protocol.ts";
import { nextRunAt, readMandate, toMandate, type OnChainMandate } from "./mandates.ts";
import type { MandateRecord } from "./store.ts";
import { normalizeDecision, strategyOutcomes, type Filler, type Mandate, type Market, type Order, type PriceFeed, type Strategy } from "./strategy.ts";

/** Order statuses the watcher still acts on. A reverted fill is retried. */
const OPEN: ReadonlySet<ExecutorStatus> = new Set(["waiting", "reverted"]);
const DEFAULT_POLL_MS = 15_000;

export type WatcherOptions = {
  strategy: Strategy;
  priceFeed?: PriceFeed;
  filler?: Filler;
  /**
   * Mandate fees: collect once at least this much USDC (6 decimals) is collectable (default
   * 1 USDC), when the mandate is over, or `collectEverySeconds` after the last collect.
   */
  collectMinUsdc?: bigint;
  /** Default one day. */
  collectEverySeconds?: bigint;
  /** DelegationManager used to simulate mandate runs (default: the kit's for the chain). */
  delegationManager?: Address;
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

/** Filled orders this agent hasn't seen settled yet. */
export function filledOrders(ctx: ExecutorContext): { label: string; orderId: Hex }[] {
  const out: { label: string; orderId: Hex }[] = [];
  for (const rec of ctx.store.all()) {
    for (const [orderId, o] of Object.entries(rec.orders)) {
      if (o.status === "filled") out.push({ label: rec.label, orderId: orderId as Hex });
    }
  }
  return out;
}

/** Errors a settle can revert with; PriceOffAverage comes from JobHook, wrapped by the PoolManager. */
const settleErrors = parseAbi([
  "error PriceOffAverage(uint160 price, uint160 average)",
  "error WrappedError(address target, bytes4 selector, bytes reason, bytes details)",
  "error WindowOpen(uint64 challengeEnds)",
  "error WrongStatus(uint8 status)",
]);

/** The revert data of a failed call or simulation, if viem exposes it. */
function revertData(e: unknown): Hex | undefined {
  if (!(e instanceof BaseError)) return undefined;
  const reverted = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
  const raw = (reverted as { raw?: Hex } | null)?.raw ?? (e.walk((x) => typeof (x as { data?: unknown }).data === "string") as { data?: Hex } | null)?.data;
  return typeof raw === "string" && raw.startsWith("0x") ? raw : undefined;
}

/**
 * True when a settle reverted because the revenue buy hit JobHook's front-run guard
 * (PriceOffAverage, possibly inside the PoolManager's WrappedError): retry in a later block.
 */
export function isPriceOffAverage(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  if (msg.includes("PriceOffAverage")) return true;
  let data = revertData(e);
  for (let depth = 0; data && depth < 4; depth++) {
    if (data.toLowerCase().includes(PRICE_OFF_AVERAGE_SELECTOR.slice(2))) return true;
    try {
      const d = decodeErrorResult({ abi: settleErrors, data });
      if (d.errorName === "PriceOffAverage") return true;
      data = d.errorName === "WrappedError" ? (d.args[2] as Hex) : undefined;
    } catch {
      return false;
    }
  }
  return false;
}

/** bytes4(keccak256("PriceOffAverage(uint160,uint160)")) */
export const PRICE_OFF_AVERAGE_SELECTOR: Hex = "0x19090119";

/** Mandates this agent still acts on: active ones (runs and fees), and over ones with fees left to collect. */
export function openMandates(ctx: ExecutorContext): { label: string; mandate: MandateRecord }[] {
  return ctx.store.mandates().filter(({ mandate }) => !mandate.settled && mandate.delegation);
}

const mandateErrors = parseAbi([
  "error TooSoon(uint64 nextRun)",
  "error LossBudgetExceeded(uint256 lossUsed, uint128 maxLoss)",
  "error NotActive(bytes32 mandateId)",
  "error UnknownDelegation()",
  "error CheckFailed(bytes32 orderId, uint8 check)",
  "error SpentTooMuch(uint256 spent, uint128 amountIn)",
  "error ValueNotAllowed()",
  "error BadTerms()",
]);

/** The JobMandates / JobMarketEnforcer error a mandate run reverted with, if it is one of theirs. */
export function mandateRevert(e: unknown): { name: string; args: readonly unknown[] } | undefined {
  const data = revertData(e);
  if (data) {
    try {
      const d = decodeErrorResult({ abi: mandateErrors, data });
      return { name: d.errorName, args: (d.args ?? []) as readonly unknown[] };
    } catch {
      /* not ours */
    }
  }
  const msg = e instanceof Error ? e.message : String(e);
  const named = /\b(TooSoon|LossBudgetExceeded|NotActive|CheckFailed)\b/.exec(msg);
  return named ? { name: named[1], args: [] } : undefined;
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
 *   - otherwise asks `strategy.decide`; a changed `note` goes to the signed log;
 *   - status `filled` after a fill (or `reverted`, retried after a backoff).
 *   - on a fill decision: `filler.fill(order, calls)` redeems the buyer's delegation from the executor.
 * Then a settle pass: each filled order whose challenge window has passed is settled (the fee
 * buys the agent token), retried while JobHook's front-run guard refuses it, and any unspent fee
 * claimed. Without a filler it logs fill decisions once per order and keeps watching.
 *
 * Mandates (JobMandates): for each attached mandate it reads the chain, records one that ended or
 * was cancelled, and otherwise asks `strategy.manage` once `minInterval` has passed since the last
 * run. Calls it returns are simulated from the executor (TooSoon, LossBudgetExceeded, NotActive
 * cost nothing and back off), then redeemed with `filler.manage`. The streamed fee is collected
 * when enough is earned or the mandate is over, retried on PriceOffAverage like settle.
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
    const mandates = openMandates(this.ctx);
    if (!orders.length && !filled.length && !mandates.length) return;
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
    for (const m of mandates) {
      if (this.stopped) return;
      await this.mandate(m.label, m.mandate, now).catch((e: unknown) => {
        void this.ctx.log.error(`Mandate ${m.mandate.mandateId.slice(0, 10)}…: ${e instanceof Error ? e.message.split("\n")[0] : e}`, { orderId: m.mandate.mandateId });
      });
    }
  }

  /** The order on JobMarket, or null when the agent runs without one (tests). */
  private readOrder(orderId: Hex) {
    if (!this.ctx.jobMarket) return Promise.resolve(null);
    return this.ctx.publicClient.readContract({ address: this.ctx.jobMarket, abi: jobMarketAbi, functionName: "getOrder", args: [orderId] });
  }

  /**
   * After the challenge window, anyone may settle: the escrowed USDC fee buys the agent token
   * through JobHook and the seller receives its share directly. The revenue buy reverts with
   * PriceOffAverage if someone bought ahead of it; that's retried on a later tick. Any part of
   * the fee left unspent is credited to the seller's claimable USDC, and claimed.
   */
  private async settle(f: { label: string; orderId: Hex }, now: bigint) {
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
    const key = `settle:${f.orderId.toLowerCase()}`;
    const failed = this.failures.get(key);
    if (failed && Date.now() < failed.retryAt) return;
    const send = (data: Hex, intent: string) =>
      serialized(async () => {
        const hash = await ctx.signer.sendTransaction({ to: market, data }, intent);
        const receipt = await ctx.publicClient.waitForTransactionReceipt({ hash });
        if (receipt.status !== "success") throw new Error(`transaction ${hash} reverted`);
        return { hash, logs: receipt.logs ?? [] };
      });
    const settleData = encodeFunctionData({ abi: jobMarketAbi, functionName: "settle", args: [f.orderId] });
    let settled: { hash: Hex; logs: Parameters<typeof parseEventLogs>[0]["logs"] };
    try {
      // Simulate first: a front-run revenue buy reverts, and a reverted transaction still costs gas.
      if (typeof ctx.publicClient.call === "function") {
        await ctx.publicClient.call({ account: ctx.signer.address, to: market, data: settleData });
      }
      settled = await send(settleData, "Settle a filled order");
    } catch (e) {
      if (!isPriceOffAverage(e)) throw e;
      const count = (failed?.count ?? 0) + 1;
      this.failures.set(key, { count, retryAt: Date.now() + (this.opts.strategy.pollMs ?? DEFAULT_POLL_MS) });
      if (count === 1) {
        void ctx.log.warn(`Settling ${f.orderId.slice(0, 10)}…: the agent-token price is off its recent average (someone bought ahead); retrying in a later block`, { orderId: f.orderId });
      }
      return;
    }
    this.failures.delete(key);
    const ev = parseEventLogs({ abi: jobMarketAbi, eventName: "OrderSettled", logs: settled.logs }).find(
      (l) => l.args.orderId.toLowerCase() === f.orderId.toLowerCase(),
    );
    const bought = ev ? `, ${ev.args.boughtBack} USDC units bought the agent token` : "";
    void ctx.log.action(`Settled order ${f.orderId.slice(0, 10)}…: fee ${o.fee} USDC units${bought}`, { orderId: f.orderId, txHash: settled.hash });
    await setStatus(ctx, f.label, f.orderId, "settled", `fee ${o.fee}`);
    const usdc = (ctx.contracts ?? sepoliaContracts).usdc;
    const claimable = await ctx.publicClient.readContract({
      address: market,
      abi: jobMarketAbi,
      functionName: "claimable",
      args: [usdc, ctx.signer.address],
    });
    if (claimable > 0n) {
      const claimed = await send(encodeFunctionData({ abi: jobMarketAbi, functionName: "claim", args: [usdc] }), "Claim unspent fees");
      void ctx.log.info(`Claimed ${claimable} USDC units of unspent fees`, { txHash: claimed.hash });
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

    if (!strategyOutcomes(strategy).includes(order.terms.outcome)) {
      // Attach refuses these; an order from an older state file can still be one.
      if (!this.announced.has(`outcome:${key}`)) {
        this.announced.add(`outcome:${key}`);
        void ctx.log.warn(`${strategy.name} doesn't take outcome ${order.terms.outcome} orders; not acting on ${order.orderId.slice(0, 10)}…`, { orderId: order.orderId });
      }
      return;
    }

    let quoted: Promise<bigint | null> | undefined;
    const market: Market = {
      now,
      secondsLeft: order.terms.deadline - now,
      publicClient: ctx.publicClient,
      contracts: ctx.contracts ?? sepoliaContracts,
      quote: () => (quoted ??= priceFeed ? priceFeed(order.terms, ctx.publicClient).catch(() => null) : Promise.resolve(null)),
    };
    const decision = normalizeDecision(await strategy.decide(order, market));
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

    void ctx.log.action(`${strategy.name}: executing ${order.executorName}'s order (${decision.calls.length} calls from the buyer's account)`, { orderId: order.orderId });
    try {
      const res = await filler.fill(order, decision.calls);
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

  // ---------------------------------------------------------------------------------------
  // Mandates
  // ---------------------------------------------------------------------------------------

  /** Once per key: a warning that would otherwise repeat every tick. */
  private once(key: string, f: () => void) {
    if (this.announced.has(key)) return;
    this.announced.add(key);
    f();
  }

  private async sendTx(to: Address, data: Hex, intent: string) {
    const { ctx } = this;
    return serialized(async () => {
      const hash = await ctx.signer.sendTransaction({ to, data }, intent);
      const receipt = await ctx.publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error(`transaction ${hash} reverted`);
      return { hash, logs: receipt.logs ?? [] };
    });
  }

  /**
   * One mandate, one tick. JobMandates is the source of truth: a mandate that ended or was
   * cancelled is recorded (and its fees still collected); an active one is run when its
   * interval has passed and the strategy has calls; then the fee pass.
   */
  private async mandate(label: string, stored: MandateRecord, now: bigint) {
    const { ctx } = this;
    const jobMandates = ctx.contracts?.jobMandates;
    const id = stored.mandateId;
    if (!isDeployed(jobMandates)) {
      this.once("mandates:unset", () => void ctx.log.warn("JobMandates isn't configured (JOBHOOK_MANDATES): not managing mandates"));
      return;
    }
    const chain = await readMandate(ctx.publicClient, jobMandates, id);
    const active = chain.status === 1 && now < chain.ends;
    const seen = { runs: Number(chain.runs), lastRun: chain.lastRun.toString(), feeCollected: chain.feeCollected.toString() };
    let r = stored;
    if (r.status === "active" && !active) {
      const status = chain.status === 2 ? "cancelled" : "ended";
      void ctx.log.info(`Mandate ${id.slice(0, 10)}… is ${status} on JobMandates after ${chain.runs} run(s); no longer managing it`, { orderId: id });
      r = await updateMandate(ctx, label, id, { status, ...seen }, `${chain.runs} runs`);
    } else if (seen.runs !== r.runs || seen.lastRun !== r.lastRun || seen.feeCollected !== r.feeCollected) {
      r = await updateMandate(ctx, label, id, seen);
    }
    const rec = ctx.store.executor(label);
    if (active && rec?.status === "active") await this.runMandate(toMandate(rec, r, chain), now);
    await this.collectMandate(label, r, chain, active, now);
  }

  private async runMandate(m: Mandate, now: bigint) {
    const { ctx } = this;
    const { strategy, filler } = this.opts;
    const key = `mandate:${m.mandateId.toLowerCase()}`;
    if (now < nextRunAt(m)) return;
    const failed = this.failures.get(key);
    if (failed && Date.now() < failed.retryAt) return;
    if (!strategy.manage) {
      this.once(`${key}:nomanage`, () => void ctx.log.warn(`${strategy.name} has no manage(): not running mandate ${m.mandateId.slice(0, 10)}…`, { orderId: m.mandateId }));
      return;
    }
    const calls = await strategy.manage(m, {
      now,
      secondsLeft: m.ends - now,
      publicClient: ctx.publicClient,
      contracts: ctx.contracts ?? sepoliaContracts,
      note: (text) => {
        const t = text.trim();
        if (t && this.notes.get(key) !== t) {
          this.notes.set(key, t);
          void ctx.log.info(`${strategy.name}: ${t}`, { orderId: m.mandateId });
        }
      },
    });
    if (!calls?.length) return;
    if (!filler?.manage) {
      this.once(`${key}:nofiller`, () => void ctx.log.warn(`${strategy.name} would run ${m.executorName}'s mandate now; no filler configured (PIMLICO_API_KEY)`, { orderId: m.mandateId }));
      return;
    }
    try {
      // Simulate from the executor first: a refused run (too soon, over the loss budget) costs nothing.
      await this.simulateRun(m, calls);
      void ctx.log.action(`${strategy.name}: running ${m.executorName}'s mandate (${calls.length} calls from the buyer's account)`, { orderId: m.mandateId });
      const { txHash } = await filler.manage(m, calls);
      this.failures.delete(key);
      const after = await readMandate(ctx.publicClient, ctx.contracts!.jobMandates!, m.mandateId).catch(() => null);
      const runs = after ? Number(after.runs) : m.runs + 1;
      const loss = after ? `, loss budget used ${after.lossUsed}/${after.maxLoss}` : "";
      void ctx.log.action(`Mandate run ${runs} for ${m.executorName}${loss}`, { orderId: m.mandateId, txHash });
      await updateMandate(ctx, m.label, m.mandateId, { runs, lastRun: (after?.lastRun ?? now).toString(), lastTx: txHash });
    } catch (e) {
      this.mandateRunFailed(m, e, now);
    }
  }

  /** eth_call of the redemption from the executor (skipped when the client can't call). Throws its revert. */
  private async simulateRun(m: Mandate, calls: Parameters<typeof buildRedeemCall>[1]) {
    const { ctx } = this;
    if (typeof ctx.publicClient.call !== "function") return;
    const dm = this.opts.delegationManager ?? delegationManagerFor(ctx.publicClient.chain?.id);
    const call = buildRedeemCall(m, calls, dm);
    await ctx.publicClient.call({ account: m.executor, to: call.to, data: call.data });
  }

  private mandateRunFailed(m: Mandate, e: unknown, now: bigint) {
    const { ctx } = this;
    const pollMs = this.opts.strategy.pollMs ?? DEFAULT_POLL_MS;
    const key = `mandate:${m.mandateId.toLowerCase()}`;
    const prev = this.failures.get(key);
    const count = (prev?.count ?? 0) + 1;
    const reason = e instanceof Error ? e.message.split("\n")[0] : String(e);
    const err = mandateRevert(e);
    const f = { orderId: m.mandateId };
    if (e instanceof FillNotPossible) {
      this.failures.set(key, { count: 99, retryAt: Date.now() + 60 * 60_000 });
      void ctx.log.warn(`Can't run ${m.executorName}'s mandate: ${reason}`, f);
    } else if (err?.name === "TooSoon") {
      const next = err.args.length ? BigInt(err.args[0] as bigint | number) : nextRunAt(m);
      // The tick checks the chain's clock against the next run time; just don't hammer it.
      this.failures.set(key, { count, retryAt: Date.now() + pollMs });
      if (count === 1) void ctx.log.info(`Mandate ${m.mandateId.slice(0, 10)}…: next run allowed at ${next}`, f);
    } else if (err?.name === "LossBudgetExceeded") {
      // The run would lose more than the buyer's budget allows: don't retry it soon.
      this.failures.set(key, { count, retryAt: Date.now() + 30 * 60_000 });
      void ctx.log.warn(`Mandate ${m.mandateId.slice(0, 10)}…: the run would exceed the loss budget (${err.args[0]} > ${err.args[1]}); skipping it for 30 minutes`, f);
    } else if (err?.name === "NotActive" || err?.name === "CheckFailed") {
      // Ended, cancelled, revoked or the seller went inactive: the next tick reads the chain.
      this.failures.set(key, { count, retryAt: Date.now() + pollMs });
      if (count === 1) void ctx.log.warn(`Mandate ${m.mandateId.slice(0, 10)}… can't run: ${err.name}${err.name === "CheckFailed" ? ` (check ${err.args[1]})` : ""}`, f);
    } else {
      const backoff = Math.min(2 ** count * pollMs, 10 * 60_000);
      this.failures.set(key, { count, retryAt: Date.now() + backoff });
      void ctx.log.error(`Mandate run reverted for ${m.executorName}: ${err ? err.name : reason} (retry in ${Math.round(backoff / 1000)}s)`, f);
    }
  }

  /**
   * The mandate fee streams: anyone may `collect` the earned part, which buys the agent token
   * through its JobHook pool (and credits any unspent USDC to the seller, claimed here). Like
   * settle, a front-run buy reverts with PriceOffAverage and is retried on a later tick.
   */
  private async collectMandate(label: string, r: MandateRecord, chain: OnChainMandate, active: boolean, now: bigint) {
    const { ctx } = this;
    if (r.settled) return;
    const jobMandates = ctx.contracts!.jobMandates!;
    const id = r.mandateId;
    const collectable = await ctx.publicClient.readContract({ address: jobMandates, abi: jobMandatesAbi, functionName: "collectable", args: [id] });
    if (collectable === 0n) {
      if (!active) await updateMandate(ctx, label, id, { settled: true });
      return;
    }
    const due = !active || collectable >= (this.opts.collectMinUsdc ?? 1_000_000n) || now >= chain.lastCollect + (this.opts.collectEverySeconds ?? 86_400n);
    if (!due) return;
    const key = `collect:${id.toLowerCase()}`;
    const failed = this.failures.get(key);
    if (failed && Date.now() < failed.retryAt) return;
    const data = encodeFunctionData({ abi: jobMandatesAbi, functionName: "collect", args: [id] });
    let sent: { hash: Hex; logs: Parameters<typeof parseEventLogs>[0]["logs"] };
    try {
      if (typeof ctx.publicClient.call === "function") await ctx.publicClient.call({ account: ctx.signer.address, to: jobMandates, data });
      sent = await this.sendTx(jobMandates, data, "Collect a mandate's earned fee");
    } catch (e) {
      if (!isPriceOffAverage(e)) throw e;
      const count = (failed?.count ?? 0) + 1;
      this.failures.set(key, { count, retryAt: Date.now() + (this.opts.strategy.pollMs ?? DEFAULT_POLL_MS) });
      if (count === 1) {
        void ctx.log.warn(`Collecting ${id.slice(0, 10)}…: the agent-token price is off its recent average (someone bought ahead); retrying in a later block`, { orderId: id });
      }
      return;
    }
    this.failures.delete(key);
    const ev = parseEventLogs({ abi: jobMandatesAbi, eventName: "FeeCollected", logs: sent.logs }).find((l) => l.args.mandateId.toLowerCase() === id.toLowerCase());
    const amount = ev?.args.amount ?? collectable;
    const bought = ev ? `, ${ev.args.boughtBack} bought the agent token` : "";
    void ctx.log.action(`Collected ${amount} USDC units of mandate ${id.slice(0, 10)}…'s fee${bought}`, { orderId: id, txHash: sent.hash });
    const left = active ? 1n : await ctx.publicClient.readContract({ address: jobMandates, abi: jobMandatesAbi, functionName: "collectable", args: [id] });
    await updateMandate(ctx, label, id, { feeCollected: (BigInt(r.feeCollected) + amount).toString(), ...(left === 0n ? { settled: true } : {}) });
    const usdc = (ctx.contracts ?? sepoliaContracts).usdc;
    const claimable = await ctx.publicClient.readContract({ address: jobMandates, abi: jobMandatesAbi, functionName: "claimable", args: [usdc, ctx.signer.address] });
    if (claimable > 0n) {
      const claimed = await this.sendTx(jobMandates, encodeFunctionData({ abi: jobMandatesAbi, functionName: "claim", args: [usdc] }), "Claim unspent mandate fees");
      void ctx.log.info(`Claimed ${claimable} USDC units of unspent mandate fees`, { txHash: claimed.hash });
    }
  }
}
