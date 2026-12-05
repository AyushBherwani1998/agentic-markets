import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decodeDelegations } from "@metamask/smart-accounts-kit/utils";
import { decodeFunctionData, type Address, type Hex } from "viem";
import { jobMarketAbi, jobRouterAbi, permissionedResolverAbi } from "../src/abis.ts";
import type { StoredDelegation } from "../src/agent/delegation.ts";
import type { ExecutorContext } from "../src/agent/executor.ts";
import { buildFillCall, FillNotPossible } from "../src/agent/filler.ts";
import { jobPoolKey } from "../src/agent/pricefeed.ts";
import { Store, type ExecutorRecord } from "../src/agent/store.ts";
import type { Filler, Order, Strategy } from "../src/agent/strategy.ts";
import { termsHash, type OrderTerms } from "../src/agent/terms.ts";
import { Watcher } from "../src/agent/watcher.ts";

const USDC: Address = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const WETH: Address = "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14";
const ROUTER: Address = "0xa270abC65439e2fE646f0d7fca2811c716384a48";
const MARKET: Address = "0xCeAc7edA33e14A9843522d375026AF7F3edA26d4";
const ORDER: Hex = `0x${"aa".repeat(32)}`;
const delegation: StoredDelegation = {
  delegate: ROUTER,
  delegator: "0x00000000000000000000000000000000000000b1",
  authority: `0x${"ff".repeat(32)}`,
  caveats: [{ enforcer: "0x04658B29F6b82ed55274221a06Fc97D318E25416", terms: `0x${"00".repeat(31)}01`, args: "0x" }],
  salt: "0x07",
  signature: `0x${"11".repeat(65)}`,
};
const terms: OrderTerms = { tokenIn: USDC, tokenOut: WETH, amountIn: 2_000_000n, minAmountOut: 1_000n, deadline: 10_000n };
const order: Order = {
  orderId: ORDER,
  buyer: delegation.delegator,
  executor: "0x00000000000000000000000000000000000000e1",
  executorName: "ayush.fairfill.eth",
  label: "ayush",
  executorSalt: "0x01",
  delegation,
  terms,
  termsHash: termsHash(terms),
  attachedAt: 0,
};

test("buildFillCall: JobRouter.fill(orderId, the job pool, the buyer's delegation)", () => {
  const call = buildFillCall(order, ROUTER);
  assert.equal(call.to, ROUTER);
  const { functionName, args } = decodeFunctionData({ abi: jobRouterAbi, data: call.data });
  assert.equal(functionName, "fill");
  assert.equal(args[0], ORDER);
  assert.deepEqual(args[1], { ...jobPoolKey(USDC, WETH) });
  const [d] = decodeDelegations(args[2]);
  assert.equal(d.delegate.toLowerCase(), ROUTER.toLowerCase());
  assert.equal(d.signature, delegation.signature);
  assert.throws(() => buildFillCall({ ...order, delegation: undefined }), FillNotPossible);
});

/**
 * A fake chain at `now` with JobMarket's view of the order, recording the seller's transactions
 * (resolver record writes, settle, claim) and log lines.
 */
async function fakeAgent(chainOrder: { status: number; challengeEnds?: bigint; fee?: bigint }, local: "waiting" | "filled", claimable = 6000n) {
  const store = await new Store(join(await mkdtemp(join(tmpdir(), "fill-")), "s.json")).load();
  await store.putTerms(terms);
  const rec: ExecutorRecord = {
    label: "ayush", name: "ayush.fairfill.eth", buyer: delegation.delegator, executor: order.executor, salt: "0x01",
    generation: 0, expiry: "99999", tokenId: "1", status: "active", lastTermsHash: termsHash(terms), createdAt: 0,
    orders: { [ORDER]: { status: local, termsHash: termsHash(terms), delegation, delegationHash: "0x01", attachedAt: 0 } },
  };
  await store.put(rec);
  const sent: string[] = [];
  const logs: string[] = [];
  const log = (level: string) => async (m: string) => void logs.push(`${level} ${m}`);
  const ctx = {
    publicClient: {
      getBlock: async () => ({ timestamp: 5_000n }),
      waitForTransactionReceipt: async () => ({ status: "success" }),
      readContract: async ({ functionName }: { functionName: string }) =>
        functionName === "getOrder" ? { status: chainOrder.status, challengeEnds: chainOrder.challengeEnds ?? 0n, fee: chainOrder.fee ?? 6000n } : claimable,
    },
    signer: {
      address: "0x00000000000000000000000000000000000000a1",
      sendTransaction: async ({ to, data }: { to: Address; data: Hex }) => {
        if (to === MARKET) sent.push(decodeFunctionData({ abi: jobMarketAbi, data }).functionName);
        else {
          for (const c of decodeFunctionData({ abi: permissionedResolverAbi, data }).args[0] as Hex[]) {
            const inner = decodeFunctionData({ abi: permissionedResolverAbi, data: c });
            if (inner.functionName === "setText") sent.push(`${inner.args[1]}=${inner.args[2]}`);
          }
        }
        return `0x${"cd".repeat(32)}`;
      },
    },
    sellerName: "fairfill.eth",
    executorResolver: "0x00000000000000000000000000000000000000f1",
    jobMarket: MARKET,
    store,
    log: { info: log("info"), action: log("action"), warn: log("warn"), error: log("error") },
  } as unknown as ExecutorContext;
  return { ctx, store, sent, logs };
}

const always: Strategy = { name: "s", shouldFill: () => true };

test("watcher: an order cancelled on JobMarket is dropped without asking the strategy", async () => {
  const { ctx, store, sent, logs } = await fakeAgent({ status: 5 }, "waiting");
  let asked = false;
  await new Watcher(ctx, { strategy: { name: "s", shouldFill: () => ((asked = true), false) } }).tick();
  assert.equal(asked, false);
  assert.equal(store.executor("ayush")!.orders[ORDER].status, "cancelled");
  assert.ok(sent.includes(`jobhook.order.${ORDER}.status=cancelled`));
  assert.ok(logs.some((l) => l.includes("is cancelled on JobMarket")));
});

test("watcher: the filler gets the order with its executor salt and signed delegation", async () => {
  const { ctx, store } = await fakeAgent({ status: 1 }, "waiting");
  let got: Order | undefined;
  const filler: Filler = { fill: async (o) => ((got = o), { txHash: `0x${"ef".repeat(32)}`, amountOut: 1_500n }) };
  await new Watcher(ctx, { strategy: always, filler }).tick();
  assert.equal(got?.executorSalt, "0x01");
  assert.equal(got?.delegation?.signature, delegation.signature);
  assert.equal(store.executor("ayush")!.orders[ORDER].status, "filled");
});

test("watcher: a fill that can't be sent warns once and writes no reverted record", async () => {
  const { ctx, sent, logs } = await fakeAgent({ status: 1 }, "waiting");
  const filler: Filler = { fill: async () => Promise.reject(new FillNotPossible("no signed delegation")) };
  const w = new Watcher(ctx, { strategy: always, filler });
  await w.tick();
  await w.tick();
  assert.equal(logs.filter((l) => l.includes("Can't fill")).length, 1);
  assert.ok(!sent.some((x) => x.includes("reverted")));
});

test("settle pass: waits for the challenge window, then settles and claims the fee", async () => {
  const early = await fakeAgent({ status: 2, challengeEnds: 9_000n }, "filled");
  await new Watcher(early.ctx, { strategy: always }).tick();
  assert.deepEqual(early.sent, []);

  const due = await fakeAgent({ status: 2, challengeEnds: 4_000n, fee: 6000n }, "filled");
  await new Watcher(due.ctx, { strategy: always }).tick();
  assert.deepEqual(
    due.sent.filter((x) => !x.startsWith("jobhook")),
    ["settle", "claim"],
  );
  assert.equal(due.store.executor("ayush")!.orders[ORDER].status, "settled");
  assert.ok(due.sent.includes(`jobhook.order.${ORDER}.status=settled fee 6000`));
});

test("settle pass: an order someone else settled is just recorded", async () => {
  const { ctx, store, sent } = await fakeAgent({ status: 3 }, "filled");
  await new Watcher(ctx, { strategy: always }).tick();
  assert.ok(!sent.includes("settle"));
  assert.equal(store.executor("ayush")!.orders[ORDER].status, "settled");
});
