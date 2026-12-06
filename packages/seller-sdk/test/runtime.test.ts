import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decodeFunctionData, type Address, type Hex } from "viem";
import { permissionedResolverAbi } from "../src/abis.ts";
import { checkAgent } from "../src/check.ts";
import type { ExecutorContext } from "../src/agent/executor.ts";
import { createAgentServer, SELLER_PROTOCOL_VERSION } from "../src/agent/server.ts";
import { Store, type ExecutorRecord } from "../src/agent/store.ts";
import type { Filler, Strategy } from "../src/agent/strategy.ts";
import { termsHash, type OrderTerms } from "../src/agent/terms.ts";
import { openOrders, Watcher } from "../src/agent/watcher.ts";
import { scaffold } from "../src/new.ts";

const BUYER: Address = "0x00000000000000000000000000000000000000b1";
const EXEC: Address = "0x00000000000000000000000000000000000000e1";
const ORDER: Hex = `0x${"aa".repeat(32)}`;
const terms: OrderTerms = {
  outcome: 0,
  tokenIn: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
  tokenOut: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14",
  amountIn: 5_000_000n,
  minAmountOut: 1_000n,
  deadline: 10_000n,
};

/** A fake chain at `clock.now`; records every resolver text write and log line. */
async function fakeRuntime(opts: { withTerms?: boolean } = {}) {
  const clock = { now: 1_000n };
  const writes: string[] = [];
  const logs: string[] = [];
  const store = await new Store(join(await mkdtemp(join(tmpdir(), "rt-")), "s.json")).load();
  const hash = termsHash(terms);
  if (opts.withTerms !== false) await store.putTerms(terms);
  const rec: ExecutorRecord = {
    label: "ayush",
    name: "ayush.seller.eth",
    buyer: BUYER,
    executor: EXEC,
    salt: "0x01",
    generation: 0,
    expiry: "99999",
    tokenId: "1",
    status: "active",
    orders: { [ORDER]: { status: "waiting", termsHash: hash, attachedAt: 0 } },
    lastTermsHash: hash,
    createdAt: 0,
  };
  await store.put(rec);
  const log = (level: string) => async (m: string) => void logs.push(`${level} ${m}`);
  const ctx = {
    publicClient: {
      getBlock: async () => ({ timestamp: clock.now }),
      waitForTransactionReceipt: async () => ({ status: "success" }),
    },
    signer: {
      address: "0x00000000000000000000000000000000000000a1",
      sendTransaction: async ({ data }: { data: Hex }) => {
        const outer = decodeFunctionData({ abi: permissionedResolverAbi, data });
        for (const call of outer.args[0] as Hex[]) {
          const inner = decodeFunctionData({ abi: permissionedResolverAbi, data: call });
          if (inner.functionName === "setText") writes.push(`${inner.args[1]}=${inner.args[2]}`);
        }
        return `0x${"cd".repeat(32)}`;
      },
    },
    sellerName: "seller.eth",
    executorResolver: "0x00000000000000000000000000000000000000f1",
    store,
    log: { info: log("info"), action: log("action"), warn: log("warn"), error: log("error") },
  } as unknown as ExecutorContext;
  return { ctx, clock, writes, logs, store };
}

const CALLS = [{ target: "0x00000000000000000000000000000000000000ad" as Address, value: 0n, callData: "0x1234" as Hex }];
const always = (note?: string): Strategy => ({ name: "test", decide: () => ({ fill: true, calls: CALLS, note }) });

test("watcher: without a filler it logs the decision once and writes nothing", async () => {
  const { ctx, writes, logs } = await fakeRuntime();
  const w = new Watcher(ctx, { strategy: always() });
  await w.tick();
  await w.tick();
  assert.equal(logs.filter((l) => l.includes("no filler")).length, 1);
  assert.deepEqual(writes, []);
});

test("watcher: a fill decision calls the filler and marks the order filled", async () => {
  const { ctx, writes, store } = await fakeRuntime();
  const fills: Hex[] = [];
  const filler: Filler = { fill: async (o) => (fills.push(o.orderId), { txHash: `0x${"ef".repeat(32)}`, amountOut: 1_234n }) };
  const w = new Watcher(ctx, { strategy: always(), filler });
  await w.tick();
  assert.deepEqual(fills, [ORDER]);
  assert.ok(writes.includes(`jobhook.order.${ORDER}.status=filled 1234 vs limit 1000`));
  assert.equal(store.executor("ayush")!.orders[ORDER].status, "filled");
  await w.tick();
  assert.equal(fills.length, 1, "a filled order isn't watched again");
});

test("watcher: past the deadline the order is marked expired, once", async () => {
  const { ctx, clock, writes } = await fakeRuntime();
  clock.now = 10_001n;
  const w = new Watcher(ctx, { strategy: always() });
  await w.tick();
  await w.tick();
  assert.deepEqual(writes.filter((x) => x.startsWith("jobhook.order")), [`jobhook.order.${ORDER}.status=expired`]);
});

test("watcher: notes go to the log only when they change", async () => {
  const { ctx, logs } = await fakeRuntime();
  let note = "price is below the limit";
  const w = new Watcher(ctx, { strategy: { name: "test", decide: () => ({ fill: false, note }) } });
  await w.tick();
  await w.tick();
  note = "holding out";
  await w.tick();
  assert.deepEqual(logs, ["info test: price is below the limit", "info test: holding out"]);
});

test("watcher: a reverted fill is written once, then retried after a backoff", async () => {
  const { ctx, writes } = await fakeRuntime();
  let calls = 0;
  const filler: Filler = { fill: async () => (calls++, Promise.reject(new Error("JobHook: price below limit"))) };
  const w = new Watcher(ctx, { strategy: always(), filler });
  await w.tick();
  await w.tick();
  assert.equal(calls, 1, "the second tick is inside the backoff");
  assert.deepEqual(writes.filter((x) => x.startsWith("jobhook.order")), [`jobhook.order.${ORDER}.status=reverted JobHook: price below limit`]);
});

test("watcher: market.quote() uses the price feed, once per decision", async () => {
  const { ctx } = await fakeRuntime();
  let feedCalls = 0;
  const seen: (bigint | null)[] = [];
  const strategy: Strategy = {
    name: "test",
    async decide(_o, m) {
      seen.push(await m.quote(), await m.quote(), m.secondsLeft);
      return false as const;
    },
  };
  await new Watcher(ctx, { strategy, priceFeed: async () => (feedCalls++, 777n) }).tick();
  assert.deepEqual(seen, [777n, 777n, 9_000n]);
  assert.equal(feedCalls, 1);
});

test("watcher: orders whose terms the agent never saw are skipped", async () => {
  const { ctx } = await fakeRuntime({ withTerms: false });
  assert.deepEqual(openOrders(ctx), []);
});

test("server: /health reports the protocol and strategy; accept() refuses before any gas", async () => {
  const { ctx } = await fakeRuntime();
  const strategy: Strategy = { name: "picky", accept: () => "only WETH orders", decide: () => false };
  const server = createAgentServer(ctx, { strategy });
  await new Promise<void>((r) => server.listen(0, r));
  const { port } = server.address() as { port: number };
  try {
    const health = (await (await fetch(`http://localhost:${port}/health`)).json()) as Record<string, unknown>;
    assert.equal(health.protocol, SELLER_PROTOCOL_VERSION);
    assert.equal(health.strategy, "picky");
    assert.deepEqual(health.services, ["swap"]);
    assert.deepEqual(health.outcomes, [0]);
    const body = { buyer: BUYER, terms: { ...terms, amountIn: "5000000", minAmountOut: "1000", deadline: "10000" } };
    const res = await fetch(`http://localhost:${port}/spawn`, { method: "POST", body: JSON.stringify(body) });
    assert.equal(res.status, 422);
    assert.match(((await res.json()) as { error: string }).error, /only WETH orders/);
    // A vault order: refused for its outcome before accept() or any gas.
    const vault = await fetch(`http://localhost:${port}/spawn`, { method: "POST", body: JSON.stringify({ buyer: BUYER, terms: { ...body.terms, outcome: 1, tokenOut: terms.tokenIn } }) });
    assert.equal(vault.status, 422);
    assert.match(((await vault.json()) as { error: string }).error, /doesn't take outcome 1/);
    // outcome is required.
    const { outcome: _o, ...noOutcome } = body.terms;
    const missing = await fetch(`http://localhost:${port}/spawn`, { method: "POST", body: JSON.stringify({ buyer: BUYER, terms: noOutcome }) });
    assert.equal(missing.status, 400);
  } finally {
    server.close();
  }
});

test("check: a compatible agent passes; an open /spawn is a warning", async () => {
  const fake = (spawnStatus: number) =>
    (async (url: URL) => {
      const path = new URL(url).pathname;
      const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
      if (path === "/health") return json(200, { ok: true, protocol: SELLER_PROTOCOL_VERSION, seller: "x.eth", strategy: "s", services: ["swap"] });
      if (path === "/executors") return json(200, []);
      return json(spawnStatus, { error: "nope" });
    }) as unknown as typeof fetch;
  const ok = await checkAgent("http://agent", "x", fake(401));
  assert.ok(ok.every((r) => r.ok === true), JSON.stringify(ok));
  const open = await checkAgent("http://agent", "x", fake(400));
  assert.equal(open.find((r) => r.title.includes("/spawn"))?.ok, "warn");
  const wrong = await checkAgent("http://agent", "y", fake(401));
  assert.equal(wrong.find((r) => r.title === "Agent serves this seller")?.ok, false);
});

test("seller:new scaffolds an agent with its name and folder filled in", async () => {
  const root = await mkdtemp(join(tmpdir(), "repo-"));
  const files = await scaffold("my-agent", join(root, "agents", "my-agent"), root);
  assert.ok(files.includes("agents/my-agent/.env.example"));
  assert.ok(files.includes("agents/my-agent/src/strategy.ts"));
  for (const f of files) {
    const text = await readFile(join(root, f), "utf8");
    assert.doesNotMatch(text, /__NAME__|__DIR__/, f);
  }
  const docker = await readFile(join(root, "agents/my-agent/Dockerfile"), "utf8");
  assert.match(docker, /COPY agents\/my-agent agents\/my-agent/);
  assert.match(docker, /--filter @jobhook\/my-agent\.\.\./);
  await assert.rejects(scaffold("my-agent", join(root, "agents", "my-agent"), root), /already exists/);
  await assert.rejects(scaffold("Bad_Name", join(root, "agents", "x"), root), /valid name/);
  assert.equal((await readdir(join(root, "agents"))).length, 1);
});

test("server: attach stores the signed delegation only if it is the buyer's, to the executor, and matches delegationHash", async () => {
  const { ctx, store } = await fakeRuntime();
  const { delegationHash } = await import("../src/agent/delegation.ts");
  type StoredDelegation = import("../src/agent/delegation.ts").StoredDelegation;
  const server = createAgentServer(ctx, { strategy: { name: "s", decide: () => false } });
  await new Promise<void>((r) => server.listen(0, r));
  const { port } = server.address() as { port: number };
  const delegation = {
    delegate: EXEC,
    delegator: BUYER,
    authority: `0x${"ff".repeat(32)}` as Hex,
    caveats: [{ enforcer: "0x04658B29F6b82ed55274221a06Fc97D318E25416" as Address, terms: `0x${"00".repeat(31)}01` as Hex, args: "0x" as Hex }],
    salt: "0x07" as Hex,
    signature: `0x${"11".repeat(65)}`,
  } satisfies StoredDelegation;
  const hash = delegationHash(delegation);
  const post = (body: unknown) =>
    fetch(`http://localhost:${port}/executors/ayush/order`, { method: "POST", body: JSON.stringify(body) });
  try {
    const bad = await post({ orderId: `0x${"bb".repeat(32)}`, delegationHash: `0x${"01".repeat(32)}`, delegation });
    assert.equal(bad.status, 400);
    assert.match(((await bad.json()) as { error: string }).error, /doesn't match/);

    const unsigned = await post({ orderId: `0x${"bb".repeat(32)}`, delegationHash: hash, delegation: { ...delegation, signature: "0x" } });
    assert.equal(unsigned.status, 400);

    // v1 delegated to JobRouter: a delegation to anyone but the order's executor is refused.
    const toRouter = { ...delegation, delegate: "0xa270abC65439e2fE646f0d7fca2811c716384a48" as Address };
    const router = await post({ orderId: `0x${"bb".repeat(32)}`, delegationHash: delegationHash(toRouter), delegation: toRouter });
    assert.equal(router.status, 400);
    assert.match(((await router.json()) as { error: string }).error, /delegate must be the order's executor/);

    const fromOther = { ...delegation, delegator: EXEC };
    const other = await post({ orderId: `0x${"bb".repeat(32)}`, delegationHash: delegationHash(fromOther), delegation: fromOther });
    assert.equal(other.status, 400);
    assert.match(((await other.json()) as { error: string }).error, /delegator must be the buyer/);

    const ok = await post({ orderId: `0x${"bb".repeat(32)}`, delegationHash: hash, delegation });
    assert.equal(ok.status, 200);
    const stored = store.executor("ayush")!.orders[`0x${"bb".repeat(32)}`];
    assert.equal(stored.delegationHash, hash);
    assert.equal(stored.delegation?.salt, "0x07");
    assert.equal(stored.delegation?.delegator.toLowerCase(), BUYER.toLowerCase());
  } finally {
    server.close();
  }
});
