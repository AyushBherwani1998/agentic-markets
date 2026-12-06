import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { labelId } from "../src/ens.ts";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  keccak256,
  namehash,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { toAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import {
  executorAccount,
  executorSalt,
  findExecutorSlot,
  labelCandidates,
  orderKey,
  type ExecutorContext,
} from "../src/agent/executor.ts";
import { buildAgentLog, computeLogHash, entryDigest, formatStatus } from "../src/agent/log-protocol.ts";
import { parseTerms } from "../src/agent/terms.ts";
import { Store, type ExecutorRecord } from "../src/agent/store.ts";

const BUYER: Address = "0x00000000000000000000000000000000000000b1";
const OTHER: Address = "0x00000000000000000000000000000000000000c2";
const terms = {
  outcome: 0,
  tokenIn: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
  tokenOut: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14",
  amountIn: 5_000_000n,
  minAmountOut: 1_000_000_000_000_000n,
  deadline: 1_800_000_000n,
} as const;

test("log digest is pinned to PR #3's protocol (mirror must not drift)", () => {
  const { message } = buildAgentLog({
    seller: "trader-agent.eth",
    seq: 7,
    level: "action",
    message: "price hit, submitting fill",
    orderId: `0x${"AB".repeat(32)}`,
    txHash: `0x${"cd".repeat(32)}`,
    timestamp: 1796500000,
  });
  // Same value apps/web/src/lib/agent-logs/protocol.ts (PR #3) produces for this input.
  assert.equal(entryDigest(message), "0x8e68f964dcbf6837c55c3b6dd6555be3dbebacd80a210369a2ccbe487f73ae2c");
});

test("log hash only counts the order's own seller, in seq order", () => {
  const orderId: Hex = `0x${"11".repeat(32)}`;
  const m = (seq: number, seller = "trader-agent.eth") =>
    buildAgentLog({ seller, seq, level: "info", message: `m${seq}`, orderId, timestamp: 1 }).message;
  const a = computeLogHash([m(2), m(1), m(3, "mallory.eth")], { seller: "trader-agent.eth", orderId });
  const b = computeLogHash([m(1), m(2)], { seller: "trader-agent.eth", orderId });
  assert.equal(a.hash, b.hash);
  assert.equal(a.count, 2);
});

test("status format", () => {
  assert.equal(formatStatus("waiting"), "waiting");
  assert.equal(formatStatus("filled", "  3,412  vs limit 3,400 "), "filled 3,412 vs limit 3,400");
});

test("salt is per buyer, the same for every order, and new per generation", () => {
  assert.equal(executorSalt(BUYER), keccak256(encodeAbiParameters([{ type: "address" }], [BUYER])));
  assert.notEqual(executorSalt(BUYER), executorSalt(OTHER));
  assert.notEqual(executorSalt(BUYER, 0), executorSalt(BUYER, 1));
  assert.notEqual(executorSalt(BUYER, 1), executorSalt(BUYER, 2));
  assert.equal(orderKey(`0x${"AB".repeat(32)}`, "status"), `jobhook.order.0x${"ab".repeat(32)}.status`);
});

test("parseTerms validates and bounds the deadline", () => {
  const now = 1_799_000_000n;
  const body = { ...terms, amountIn: "5000000", minAmountOut: "1000000000000000000", deadline: "1800000000" };
  assert.deepEqual(parseTerms(body, now), { ...terms, minAmountOut: 1_000_000_000_000_000_000n });
  assert.throws(() => parseTerms({ ...body, deadline: "1" }, now), /past/);
  assert.throws(() => parseTerms({ ...body, deadline: String(now + 31n * 86400n) }, now), /30 days/);
  assert.throws(() => parseTerms({ ...body, tokenIn: "nope" }, now), /tokenIn/);
  assert.throws(() => parseTerms({ ...body, amountIn: "0" }, now), /> 0/);
  // v2: outcome 0 or 1 (number or string), uint128 amounts, ERC-20 in, native ETH out allowed for swaps.
  assert.throws(() => parseTerms({ ...body, outcome: undefined }, now), /outcome/);
  assert.throws(() => parseTerms({ ...body, outcome: 2 }, now), /outcome/);
  assert.equal(parseTerms({ ...body, outcome: "1", tokenOut: terms.tokenIn }, now).outcome, 1);
  assert.throws(() => parseTerms({ ...body, amountIn: String(1n << 128n) }, now), /uint128/);
  assert.throws(() => parseTerms({ ...body, tokenIn: zeroAddress }, now), /ERC-20/);
  assert.equal(parseTerms({ ...body, tokenOut: zeroAddress }, now).tokenOut, zeroAddress);
  assert.throws(() => parseTerms({ ...body, outcome: 1, tokenOut: zeroAddress }, now), /vaults' asset/);
});

type FakeName = { expiry: bigint; owner: Address; buyer?: Address; addr?: Address };
const SELLER: Address = "0x00000000000000000000000000000000000000a1";
const NOW = 5_000n;

/** Fake chain: `names` maps label -> registry entry and resolver records. */
function fakeCtx(username: string, names: Record<string, FakeName>): ExecutorContext {
  const byId = new Map(Object.entries(names).map(([l, n]) => [labelId(l), n]));
  const byNode = new Map(Object.entries(names).map(([l, n]) => [namehash(`${l}.trader-agent.eth`), n]));
  const publicClient = {
    chain: sepolia,
    request: async () => {
      throw new Error("no rpc in tests");
    },
    readContract: async ({ functionName, args }: { functionName: string; args: [bigint, Hex] }) => {
      if (functionName === "nameOf") return username ? `${username}.jobhook.eth` : "";
      if (functionName === "getExpiry") return byId.get(args[0])?.expiry ?? 0n;
      if (functionName === "getTokenId") return args[0];
      if (functionName === "latestOwnerOf") return byId.get(args[0])?.owner ?? zeroAddress;
      if (functionName === "resolve") {
        const call = decodeFunctionData({ abi: resolverReads, data: args[1] });
        const n = byNode.get(call.args[0] as Hex);
        if (call.functionName === "addr") return encodeFunctionResult({ abi: resolverReads, functionName: "addr", result: n?.addr ?? zeroAddress });
        return encodeFunctionResult({ abi: resolverReads, functionName: "text", result: call.args[1] === "jobhook.buyer" ? (n?.buyer ?? "") : "" });
      }
      throw new Error(functionName);
    },
  };
  const account = toAccount({ address: SELLER, signMessage: async () => "0x", signTypedData: async () => "0x", signTransaction: async () => "0x" });
  return {
    publicClient,
    buyerRegistrar: OTHER,
    sellerName: "trader-agent.eth",
    executorResolver: OTHER,
    executorRegistry: OTHER,
    signer: { address: SELLER, account },
  } as unknown as ExecutorContext;
}

const resolverReads = parseAbi([
  "function addr(bytes32 node) view returns (address)",
  "function text(bytes32 node, string key) view returns (string)",
]);

async function executorFor(buyer: Address, generation: number) {
  return (await executorAccount(fakeCtx("", {}), executorSalt(buyer, generation))).address;
}

test("executor slot: a new buyer gets their username", async () => {
  const slot = await findExecutorSlot(fakeCtx("ayush", {}), BUYER, NOW);
  assert.equal(slot.label, "ayush");
  assert.equal(slot.generation, 0);
  assert.equal(slot.state.kind, "free");
  assert.equal(slot.executor, await executorFor(BUYER, 0));
});

test("executor slot: a live executor is reused for the next order", async () => {
  const exec = await executorFor(BUYER, 0);
  const slot = await findExecutorSlot(fakeCtx("ayush", { ayush: { expiry: 9_000n, owner: exec } }), BUYER, NOW);
  assert.deepEqual([slot.label, slot.generation, slot.state.kind], ["ayush", 0, "live"]);
});

test("executor slot: a naturally expired executor is registered again under the same name", async () => {
  const exec = await executorFor(BUYER, 0);
  const slot = await findExecutorSlot(fakeCtx("ayush", { ayush: { expiry: 1_000n, owner: exec } }), BUYER, NOW);
  assert.deepEqual([slot.label, slot.generation, slot.state.kind], ["ayush", 0, "expired"]);
});

test("executor slot: after the buyer revokes, the next spawn is ayush-2 with a new account", async () => {
  const exec0 = await executorFor(BUYER, 0);
  const ctx = fakeCtx("ayush", { ayush: { expiry: 1_000n, owner: zeroAddress, buyer: BUYER, addr: exec0 } });
  const slot = await findExecutorSlot(ctx, BUYER, NOW);
  assert.deepEqual([slot.label, slot.generation], ["ayush-2", 1]);
  assert.equal(slot.executor, await executorFor(BUYER, 1));
  assert.notEqual(slot.executor, exec0);
  assert.deepEqual(slot.revoked, [{ label: "ayush", executor: exec0 }]);
});

test("executor slot: a label held or left by someone else falls back to a hashed label", async () => {
  const salt = executorSalt(BUYER);
  const held = await findExecutorSlot(fakeCtx("ayush", { ayush: { expiry: 9_000n, owner: OTHER } }), BUYER, NOW);
  assert.equal(held.label, `ayush-${salt.slice(2, 8)}`);
  const leftover = { ayush: { expiry: 1_000n, owner: zeroAddress, buyer: OTHER, addr: OTHER } };
  const left = await findExecutorSlot(fakeCtx("ayush", leftover), BUYER, NOW);
  assert.equal(left.label, `ayush-${salt.slice(2, 8)}`);
  assert.deepEqual(left.revoked, []);
});

test("executor slot: no username means a short hash of the buyer", async () => {
  const slot = await findExecutorSlot(fakeCtx("", {}), BUYER, NOW);
  assert.equal(slot.label, executorSalt(BUYER).slice(2, 8));
  assert.deepEqual(labelCandidates("ayush", 2, executorSalt(BUYER, 2)), ["ayush-3", `ayush-3-${executorSalt(BUYER, 2).slice(2, 8)}`]);
});

test("store persists seq and executors across restarts", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "agent-")), "state.json");
  const s = await new Store(path).load();
  assert.equal(await s.nextSeq(), 1);
  assert.equal(await s.nextSeq(41), 42); // resync after a 409
  const rec: ExecutorRecord = {
    label: "ayush",
    name: "ayush.trader-agent.eth",
    buyer: BUYER,
    executor: OTHER,
    salt: "0x01",
    generation: 0,
    expiry: "2",
    tokenId: "3",
    status: "active",
    orders: { "0xaa": { status: "waiting", delegationHash: "0x04", attachedAt: 1 } },
    createdAt: 0,
  };
  await s.put(rec);
  const again = await new Store(path).load();
  assert.equal(again.seq, 42);
  assert.deepEqual(again.executor("ayush"), rec);
  assert.deepEqual(again.forBuyer(BUYER), rec);
  await again.put({ ...rec, status: "revoked" });
  assert.equal(again.forBuyer(BUYER), undefined);
});

test("store upgrades records written before executors were per buyer", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "agent-")), "state.json");
  const { writeFile } = await import("node:fs/promises");
  const legacy = { label: "316af6", name: "316af6.trader-agent.eth", buyer: BUYER, executor: OTHER, salt: "0x01", termsHash: "0x02", deadline: "1", expiry: "2", tokenId: "3", status: "waiting", orderId: "0xAA", delegationHash: "0x04", createdAt: 5 };
  await writeFile(path, JSON.stringify({ seq: 3, executors: { "316af6": legacy } }));
  const rec = (await new Store(path).load()).executor("316af6")!;
  assert.equal(rec.generation, 0);
  assert.equal(rec.status, "active");
  assert.deepEqual(rec.orders, { "0xaa": { status: "waiting", delegationHash: "0x04", termsHash: "0x02", attachedAt: 5 } });
  assert.equal("orderId" in rec, false);
});
