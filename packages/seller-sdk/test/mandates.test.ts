import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decodeDelegations } from "@metamask/smart-accounts-kit/utils";
import {
  decodeAbiParameters,
  decodeFunctionData,
  encodeErrorResult,
  parseAbi,
  RawContractError,
  size,
  type Address,
  type Hex,
} from "viem";
import { delegationManagerAbi, jobMandatesAbi, permissionedResolverAbi } from "../src/abis.ts";
import { delegationHash, type StoredDelegation } from "../src/agent/delegation.ts";
import type { ExecutorContext } from "../src/agent/executor.ts";
import { buildRedeemCall } from "../src/agent/filler.ts";
import { checkMandateDelegation, mandateCaveats, nextRunAt, ROOT_AUTHORITY, toMandate } from "../src/agent/mandates.ts";
import { createAgentServer } from "../src/agent/server.ts";
import { Store, type ExecutorRecord, type MandateRecord } from "../src/agent/store.ts";
import type { Filler, Mandate, Strategy } from "../src/agent/strategy.ts";
import { mandateRevert, openMandates, Watcher } from "../src/agent/watcher.ts";

const USDC: Address = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const BUYER: Address = "0x00000000000000000000000000000000000000b1";
const EXEC: Address = "0x00000000000000000000000000000000000000e1";
const SELLER: Address = "0x00000000000000000000000000000000000000a1";
const ENFORCER: Address = "0x00000000000000000000000000000000000000f2";
const MANDATES: Address = "0x00000000000000000000000000000000000000f3";
const MARKET: Address = "0x00000000000000000000000000000000000000f4";
const REGISTRY: Address = "0x00000000000000000000000000000000000000f5";
const MANDATE: Hex = `0x${"cc".repeat(32)}`;

const delegation: StoredDelegation = {
  delegate: EXEC,
  delegator: BUYER,
  authority: ROOT_AUTHORITY,
  caveats: mandateCaveats({ jobMarketEnforcer: ENFORCER, asset: USDC, buyer: BUYER, cap: 100_000_000n, ends: 90_000n, executor: EXEC }),
  salt: "0x07",
  signature: `0x${"11".repeat(65)}`,
};
const HASH = delegationHash(delegation);

test("mandateCaveats: exactly the fork test's delegation (enforcer 0x01, 73-byte balance change, timestamp, redeemer), no LimitedCalls", () => {
  const [enf, bal, ts, red] = delegation.caveats;
  assert.equal(delegation.caveats.length, 4);
  assert.deepEqual([enf.enforcer, enf.terms], [ENFORCER, "0x01"]);
  assert.equal(bal.enforcer, "0xcdF6aB796408598Cea671d79506d7D48E97a5437");
  assert.equal(size(bal.terms), 73);
  assert.equal(bal.terms.slice(0, 4), "0x01", "decrease");
  assert.equal(`0x${bal.terms.slice(4, 44)}`.toLowerCase(), USDC.toLowerCase());
  assert.equal(`0x${bal.terms.slice(44, 84)}`.toLowerCase(), BUYER.toLowerCase());
  assert.equal(BigInt(`0x${bal.terms.slice(84)}`), 100_000_000n);
  assert.equal(ts.enforcer, "0x1046bb45C8d673d4ea75321280DB34899413c069");
  assert.equal(size(ts.terms), 32);
  assert.equal(BigInt(`0x${ts.terms.slice(34)}`), 90_000n);
  assert.equal(BigInt(ts.terms.slice(0, 34)), 0n);
  assert.deepEqual([red.enforcer, red.terms.toLowerCase()], ["0xE144b0b2618071B4E56f746313528a669c7E65c5", EXEC.toLowerCase()]);
});

test("checkMandateDelegation: root, buyer → executor, enforcer terms 0x01, matching hash", () => {
  const want = { delegationHash: HASH, executor: EXEC, buyer: BUYER, jobMarketEnforcer: ENFORCER };
  checkMandateDelegation(delegation, want);
  const bad = (d: StoredDelegation, re: RegExp) => assert.throws(() => checkMandateDelegation(d, { ...want, delegationHash: delegationHash(d) }), re);
  assert.throws(() => checkMandateDelegation(delegation, { ...want, delegationHash: `0x${"01".repeat(32)}` }), /doesn't match/);
  bad({ ...delegation, delegate: SELLER }, /delegate must be the executor/);
  bad({ ...delegation, delegator: SELLER }, /delegator must be the buyer/);
  bad({ ...delegation, authority: `0x${"ab".repeat(32)}` }, /root delegation/);
  bad({ ...delegation, caveats: delegation.caveats.slice(1) }, /no JobMarketEnforcer/);
  bad({ ...delegation, caveats: [{ ...delegation.caveats[0], terms: "0x" }, ...delegation.caveats.slice(1)] }, /terms must be 0x01/);
});

test("buildRedeemCall: a mandate run is the same batch redemption of the mandate's delegation", () => {
  const calls = [{ target: USDC, value: 0n, callData: "0x1234" as Hex }];
  const { data } = buildRedeemCall({ buyer: BUYER, executor: EXEC, executorName: "ayush.y.eth", executorSalt: "0x01", delegation, mandateId: MANDATE }, calls);
  const { args } = decodeFunctionData({ abi: delegationManagerAbi, data });
  assert.equal(decodeDelegations(args[0][0])[0].delegator.toLowerCase(), BUYER.toLowerCase());
  assert.equal(args[1][0], "0x0100000000000000000000000000000000000000000000000000000000000000");
  const [execs] = decodeAbiParameters([{ type: "tuple[]", components: [{ type: "address" }, { type: "uint256" }, { type: "bytes" }] }], args[2][0]);
  assert.equal(execs.length, 1);
  assert.throws(() => buildRedeemCall({ buyer: BUYER, executor: EXEC, executorName: "x", executorSalt: "0x01", mandateId: MANDATE }, calls), /no signed delegation for mandate/);
});

test("mandateRevert: TooSoon / LossBudgetExceeded from the run's revert data", () => {
  const errs = parseAbi(["error TooSoon(uint64 nextRun)", "error LossBudgetExceeded(uint256 lossUsed, uint128 maxLoss)"]);
  const soon = mandateRevert(new RawContractError({ data: encodeErrorResult({ abi: errs, errorName: "TooSoon", args: [1234n] }) }));
  assert.deepEqual(soon, { name: "TooSoon", args: [1234n] });
  const loss = mandateRevert(new RawContractError({ data: encodeErrorResult({ abi: errs, errorName: "LossBudgetExceeded", args: [11n, 10n] }) }));
  assert.equal(loss?.name, "LossBudgetExceeded");
  assert.equal(mandateRevert(new Error("nonce too low")), undefined);
});

test("nextRunAt: first run at once, then lastRun + minInterval", () => {
  assert.equal(nextRunAt({ runs: 0, lastRun: 0n, minInterval: 60n }), 0n);
  assert.equal(nextRunAt({ runs: 2, lastRun: 1_000n, minInterval: 60n }), 1_060n);
});

// ---------------------------------------------------------------------------------------
// Fake runtime: JobMandates state the test mutates, resolver writes and seller transactions.
// ---------------------------------------------------------------------------------------

type ChainMandate = {
  status: number;
  ends: bigint;
  runs: number;
  lastRun: bigint;
  minInterval: number;
  lossUsed: bigint;
  feeCollected: bigint;
  lastCollect: bigint;
  collectable: bigint;
  executor: Address;
  buyer: Address;
  agentId: bigint;
  executorTokenId: bigint;
};

async function fakeRuntime(opts: { simulate?: (data: Hex) => Promise<unknown> } = {}) {
  const clock = { now: 1_000n };
  const chain: ChainMandate = {
    status: 1,
    ends: 90_000n,
    runs: 0,
    lastRun: 0n,
    minInterval: 60,
    lossUsed: 0n,
    feeCollected: 0n,
    lastCollect: 1_000n,
    collectable: 0n,
    executor: EXEC,
    buyer: BUYER,
    agentId: 7n,
    executorTokenId: 42n,
  };
  const writes: string[] = [];
  const sent: string[] = [];
  const logs: string[] = [];
  const store = await new Store(join(await mkdtemp(join(tmpdir(), "mandates-")), "s.json")).load();
  const rec: ExecutorRecord = {
    label: "ayush",
    name: "ayush.yield.eth",
    buyer: BUYER,
    executor: EXEC,
    salt: "0x01",
    generation: 0,
    expiry: "999999",
    tokenId: "42",
    status: "active",
    orders: {},
    createdAt: 0,
  };
  await store.put(rec);
  const getMandate = () => ({
    buyer: chain.buyer,
    start: 1_000n,
    ends: chain.ends,
    executor: chain.executor,
    cancelledAt: 0n,
    asset: USDC,
    minInterval: chain.minInterval,
    runs: chain.runs,
    status: chain.status,
    cap: 100_000_000n,
    maxLoss: 10_000n,
    lossUsed: chain.lossUsed,
    fee: 2_400_000n,
    feeCollected: chain.feeCollected,
    lastRun: chain.lastRun,
    lastCollect: chain.lastCollect,
    agentId: chain.agentId,
    executorTokenId: chain.executorTokenId,
    delegationHash: HASH,
  });
  const log = (level: string) => async (m: string) => void logs.push(`${level} ${m}`);
  const ctx = {
    publicClient: {
      getBlock: async () => ({ timestamp: clock.now }),
      waitForTransactionReceipt: async () => ({ status: "success", logs: [] }),
      call: async ({ data }: { data: Hex }) => (opts.simulate ? opts.simulate(data) : { data: "0x" }),
      readContract: async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
        if (functionName === "getMandate") return getMandate();
        if (functionName === "isActive") return chain.status === 1 && clock.now < chain.ends;
        if (functionName === "mandateOf") return args?.[1] === HASH && args?.[0] === BUYER ? MANDATE : `0x${"00".repeat(32)}`;
        if (functionName === "collectable") return chain.collectable;
        if (functionName === "claimable") return 0n;
        if (functionName === "sellerOf") return [true, 7n];
        if (functionName === "ownerOf") return args?.[0] === 42n ? EXEC : "0x0000000000000000000000000000000000000000";
        throw new Error(`unexpected read ${functionName}`);
      },
    },
    signer: {
      address: SELLER,
      sendTransaction: async ({ to, data }: { to: Address; data: Hex }) => {
        if (to === MANDATES) {
          sent.push(decodeFunctionData({ abi: jobMandatesAbi, data }).functionName);
        } else {
          const outer = decodeFunctionData({ abi: permissionedResolverAbi, data });
          for (const call of outer.args[0] as Hex[]) {
            const inner = decodeFunctionData({ abi: permissionedResolverAbi, data: call });
            if (inner.functionName === "setText") writes.push(`${inner.args[1]}=${inner.args[2]}`);
          }
        }
        return `0x${"cd".repeat(32)}`;
      },
    },
    sellerName: "yield.eth",
    executorResolver: "0x00000000000000000000000000000000000000f1",
    executorRegistry: REGISTRY,
    jobMarket: MARKET,
    contracts: { usdc: USDC, jobMandates: MANDATES, jobMarketEnforcer: ENFORCER },
    store,
    log: { info: log("info"), action: log("action"), warn: log("warn"), error: log("error") },
  } as unknown as ExecutorContext;
  return { ctx, clock, chain, writes, sent, logs, store };
}

const CALLS = [{ target: "0x00000000000000000000000000000000000000ad" as Address, value: 0n, callData: "0x1234" as Hex }];

async function attach(ctx: ExecutorContext, strategy: Strategy, body: unknown, apiKey?: string, auth?: string) {
  const server = createAgentServer(ctx, { strategy, apiKey });
  await new Promise<void>((r) => server.listen(0, r));
  const { port } = server.address() as { port: number };
  try {
    const res = await fetch(`http://localhost:${port}/executors/ayush/mandate`, {
      method: "POST",
      headers: auth ? { authorization: auth } : {},
      body: JSON.stringify(body),
    });
    const listed = (await (await fetch(`http://localhost:${port}/executors/ayush`)).json()) as { mandates: unknown[] };
    return { status: res.status, body: (await res.json()) as Record<string, unknown>, listed };
  } finally {
    server.close();
  }
}

const manager = (manage: Strategy["manage"]): Strategy => ({ name: "keeper", outcomes: [1], decide: () => false, manage, pollMs: 0 });

test("server: /spawn without terms is a mandate hire, refused (422) unless the strategy has manage()", async () => {
  const { ctx } = await fakeRuntime();
  const server = createAgentServer(ctx, { strategy: { name: "swapper", decide: () => false } });
  await new Promise<void>((r) => server.listen(0, r));
  const { port } = server.address() as { port: number };
  try {
    const health = (await (await fetch(`http://localhost:${port}/health`)).json()) as { mandates: boolean };
    assert.equal(health.mandates, false);
    const res = await fetch(`http://localhost:${port}/spawn`, { method: "POST", body: JSON.stringify({ buyer: BUYER }) });
    assert.equal(res.status, 422);
    assert.match(((await res.json()) as { error: string }).error, /doesn't take mandates/);
  } finally {
    server.close();
  }
});

test("server: attach verifies the mandate delegation on chain, stores it, and GET lists it", async () => {
  const { ctx, writes, store, chain } = await fakeRuntime();
  const s = manager(() => null);
  const body = { mandateId: MANDATE, delegationHash: HASH, delegation };

  assert.equal((await attach(ctx, s, body, "k")).status, 401, "same auth as the other POSTs");
  assert.equal((await attach(ctx, s, { ...body, mandateId: "0x01" }, "k", "Bearer k")).status, 400, "authorized, then validated");
  assert.equal((await attach(ctx, { ...s, manage: undefined }, body)).status, 422);
  assert.equal((await attach(ctx, s, { ...body, delegation: undefined })).status, 400);
  const other = await attach(ctx, s, { ...body, mandateId: `0x${"dd".repeat(32)}` });
  assert.equal(other.status, 400);
  assert.match(String(other.body.error), /mandateOf/);
  const orderDelegation = { ...delegation, caveats: [{ ...delegation.caveats[0], terms: "0x" as Hex }, ...delegation.caveats.slice(1)] };
  const order = await attach(ctx, s, { ...body, delegationHash: delegationHash(orderDelegation), delegation: orderDelegation });
  assert.equal(order.status, 400);
  assert.match(String(order.body.error), /0x01/);

  chain.agentId = 8n;
  assert.match(String((await attach(ctx, s, body)).body.error), /hires agent 8/);
  chain.agentId = 7n;
  chain.executorTokenId = 41n;
  assert.match(String((await attach(ctx, s, body)).body.error), /pins executor token 41/);
  chain.executorTokenId = 42n;
  chain.status = 2;
  assert.equal((await attach(ctx, s, body)).status, 409, "a cancelled mandate");
  chain.status = 1;
  const refused = await attach(ctx, { ...s, acceptMandate: (m) => (m.cap > 50_000_000n ? "cap too large" : undefined) }, body);
  assert.equal(refused.status, 422);

  const ok = await attach(ctx, s, body);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.ok, true);
  assert.equal(ok.body.mandateId, MANDATE);
  assert.equal((ok.body.mandate as MandateRecord).cap, "100000000");
  assert.equal((ok.body.mandate as Partial<MandateRecord>).delegation, undefined, "the signed delegation isn't echoed");
  assert.equal(ok.listed.mandates.length, 1);
  const stored = store.executor("ayush")!.mandates![MANDATE];
  assert.equal(stored.status, "active");
  assert.equal(stored.delegation.salt, "0x07");
  assert.deepEqual(writes, [`jobhook.mandate.${MANDATE}.permission=${HASH}`, `jobhook.mandate.${MANDATE}.status=active`]);
  // Attaching again is idempotent: no second record write.
  assert.equal((await attach(ctx, s, body)).status, 200);
  assert.equal(writes.length, 2);
});

async function attached(opts?: Parameters<typeof fakeRuntime>[0]) {
  const rt = await fakeRuntime(opts);
  const res = await attach(rt.ctx, manager(() => null), { mandateId: MANDATE, delegationHash: HASH, delegation });
  assert.equal(res.status, 200);
  rt.writes.length = 0;
  return rt;
}

test("watcher: runs a mandate when manage() returns calls, then waits minInterval; null means nothing to do", async () => {
  const rt = await attached();
  const seen: Mandate[] = [];
  const runs: Hex[] = [];
  let calls: typeof CALLS | null = CALLS;
  const filler: Filler = {
    fill: async () => Promise.reject(new Error("no orders here")),
    manage: async (m) => {
      runs.push(m.mandateId);
      rt.chain.runs += 1;
      rt.chain.lastRun = rt.clock.now;
      return { txHash: `0x${"ef".repeat(32)}` };
    },
  };
  const w = new Watcher(rt.ctx, { strategy: manager(async (m) => (seen.push(m), calls)), filler });
  await w.tick();
  assert.deepEqual(runs, [MANDATE]);
  assert.equal(seen[0].cap, 100_000_000n);
  assert.equal(seen[0].delegation?.salt, "0x07");
  assert.equal(rt.store.executor("ayush")!.mandates![MANDATE].runs, 1);
  rt.clock.now += 30n;
  await w.tick();
  assert.equal(seen.length, 1, "inside minInterval: manage isn't even asked");
  rt.clock.now += 30n;
  calls = null;
  await w.tick();
  assert.equal(seen.length, 2);
  assert.equal(runs.length, 1, "null: nothing to do");
  calls = CALLS;
  await w.tick();
  assert.equal(runs.length, 2);
  assert.ok(rt.logs.some((l) => l.includes("Mandate run 2")));
});

test("watcher: a run the simulation refuses (TooSoon, LossBudgetExceeded) sends nothing and backs off", async () => {
  const errs = parseAbi(["error TooSoon(uint64 nextRun)", "error LossBudgetExceeded(uint256 lossUsed, uint128 maxLoss)"]);
  let revert: Hex = encodeErrorResult({ abi: errs, errorName: "LossBudgetExceeded", args: [20_000n, 10_000n] });
  let sims = 0;
  const rt = await attached({ simulate: async () => (sims++, Promise.reject(new RawContractError({ data: revert }))) });
  let runs = 0;
  const filler: Filler = { fill: async () => ({ txHash: "0x" }), manage: async () => (runs++, { txHash: `0x${"ef".repeat(32)}` }) };
  const w = new Watcher(rt.ctx, { strategy: manager(() => CALLS), filler });
  await w.tick();
  await w.tick();
  assert.equal(runs, 0);
  assert.equal(sims, 1, "30-minute backoff after a loss-budget refusal");
  assert.ok(rt.logs.some((l) => l.includes("exceed the loss budget")));

  revert = encodeErrorResult({ abi: errs, errorName: "TooSoon", args: [2_000n] });
  const rt2 = await attached({ simulate: async () => Promise.reject(new RawContractError({ data: revert })) });
  await new Watcher(rt2.ctx, { strategy: manager(() => CALLS), filler }).tick();
  assert.ok(rt2.logs.some((l) => l.includes("next run allowed at 2000")));
});

test("watcher: an ended or cancelled mandate stops running, is recorded once, and its fee is collected", async () => {
  const rt = await attached();
  let asked = 0;
  const filler: Filler = { fill: async () => ({ txHash: "0x" }), manage: async () => ({ txHash: `0x${"ef".repeat(32)}` }) };
  const w = new Watcher(rt.ctx, { strategy: manager(() => (asked++, null)), filler });
  // While active: collect only past the threshold (default 1 USDC).
  rt.chain.collectable = 500_000n;
  await w.tick();
  assert.deepEqual(rt.sent, []);
  rt.chain.collectable = 1_000_000n;
  await w.tick();
  assert.deepEqual(rt.sent, ["collect"]);
  assert.equal(asked, 2);

  rt.chain.status = 2; // cancelled by the buyer
  rt.chain.collectable = 300_000n;
  await w.tick();
  assert.equal(asked, 2, "not managed once over");
  assert.deepEqual(rt.sent, ["collect", "collect"], "the rest is collected at once when over");
  assert.ok(rt.writes.includes(`jobhook.mandate.${MANDATE}.status=cancelled 0 runs`));
  assert.equal(rt.store.executor("ayush")!.mandates![MANDATE].status, "cancelled");
  rt.chain.collectable = 0n;
  await w.tick();
  assert.equal(rt.store.executor("ayush")!.mandates![MANDATE].settled, true);
  assert.deepEqual(openMandates(rt.ctx), []);
  await w.tick();
  assert.equal(rt.writes.filter((x) => x.includes(".status=")).length, 1);
});

test("watcher: collect retries on PriceOffAverage without sending", async () => {
  const errs = parseAbi(["error PriceOffAverage(uint160 price, uint160 average)"]);
  const priceOff = encodeErrorResult({ abi: errs, errorName: "PriceOffAverage", args: [1n, 2n] });
  const rt = await attached({ simulate: async () => Promise.reject(new RawContractError({ data: priceOff })) });
  rt.chain.status = 2;
  rt.chain.collectable = 300_000n;
  const w = new Watcher(rt.ctx, { strategy: manager(() => null) });
  await w.tick();
  await w.tick();
  assert.deepEqual(rt.sent, []);
  assert.equal(rt.logs.filter((l) => l.includes("off its recent average")).length, 1);
});

test("toMandate: the chain's state wins over the cached record", async () => {
  const rt = await attached();
  const rec = rt.store.executor("ayush")!;
  const m = toMandate(rec, rec.mandates![MANDATE], undefined);
  assert.equal(m.runs, 0);
  assert.equal(m.minInterval, 60n);
  assert.equal(m.executorName, "ayush.yield.eth");
});


test("addresses: JOBHOOK_MANDATES overrides the deployed default; vaults come from JOBHOOK_VAULTS", async () => {
  const { contractsFromEnv, sepoliaContracts, isDeployed } = await import("../src/addresses.ts");
  assert.equal(isDeployed(sepoliaContracts.jobMandates), true);
  assert.equal(sepoliaContracts.demoVaults?.length, 2);
  const c = contractsFromEnv({ JOBHOOK_MANDATES: MANDATES.toLowerCase(), JOBHOOK_VAULTS: `${USDC}, ${EXEC}` });
  assert.equal(c.jobMandates, MANDATES);
  assert.deepEqual(c.demoVaults, [USDC, EXEC]);
  assert.throws(() => contractsFromEnv({ JOBHOOK_MANDATES: "nope" }), /JOBHOOK_MANDATES/);
});
