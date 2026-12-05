import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { labelId } from "@jobhook/seller-sdk";
import type { Address, Hex } from "viem";
import { chooseLabel, executorSalt, termsHash, type ExecutorContext } from "../src/executor.ts";
import { buildAgentLog, computeLogHash, entryDigest, formatStatus } from "../src/log-protocol.ts";
import { parseTerms } from "../src/server.ts";
import { Store } from "../src/store.ts";

const BUYER: Address = "0x00000000000000000000000000000000000000b1";
const OTHER: Address = "0x00000000000000000000000000000000000000c2";
const terms = {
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

test("salt is per buyer and per order", () => {
  const t = termsHash(terms);
  assert.notEqual(executorSalt(BUYER, t), executorSalt(OTHER, t));
  assert.notEqual(executorSalt(BUYER, t), executorSalt(BUYER, termsHash({ ...terms, amountIn: 6_000_000n })));
  assert.equal(executorSalt(BUYER, t), executorSalt(BUYER, termsHash({ ...terms })));
});

test("parseTerms validates and bounds the deadline", () => {
  const now = 1_799_000_000n;
  const body = { ...terms, amountIn: "5000000", minAmountOut: "1000000000000000000", deadline: "1800000000" };
  assert.deepEqual(parseTerms(body, now), { ...terms, minAmountOut: 1_000_000_000_000_000_000n });
  assert.throws(() => parseTerms({ ...body, deadline: "1" }, now), /past/);
  assert.throws(() => parseTerms({ ...body, deadline: String(now + 31n * 86400n) }, now), /30 days/);
  assert.throws(() => parseTerms({ ...body, tokenIn: "nope" }, now), /tokenIn/);
  assert.throws(() => parseTerms({ ...body, amountIn: "0" }, now), /> 0/);
});

/** Fake client: `taken` maps label -> owner (unexpired); everything else is free. */
function fakeCtx(username: string, taken: Record<string, Address>): ExecutorContext {
  const byId = new Map(Object.entries(taken).map(([l, o]) => [labelId(l), o]));
  const publicClient = {
    readContract: async ({ functionName, args }: { functionName: string; args: [bigint] }) => {
      if (functionName === "nameOf") return username ? `${username}.jobhook.eth` : "";
      if (functionName === "getExpiry") return byId.has(args[0]) ? 10_000n : 0n;
      if (functionName === "getTokenId") return args[0];
      if (functionName === "latestOwnerOf") return byId.get(args[0]);
      throw new Error(functionName);
    },
  };
  return { publicClient, buyerRegistrar: OTHER } as unknown as ExecutorContext;
}

test("executor label: username, then username-hash, else short hash", async () => {
  const salt = executorSalt(BUYER, termsHash(terms));
  const exec: Address = "0x00000000000000000000000000000000000000e1";
  const short = salt.slice(2, 8);
  assert.equal(await chooseLabel(fakeCtx("ayush", {}), BUYER, salt, exec, 1n), "ayush");
  assert.equal(await chooseLabel(fakeCtx("ayush", { ayush: OTHER }), BUYER, salt, exec, 1n), `ayush-${short}`);
  assert.equal(await chooseLabel(fakeCtx("ayush", { ayush: exec }), BUYER, salt, exec, 1n), "ayush"); // re-spawn
  assert.equal(await chooseLabel(fakeCtx("", {}), BUYER, salt, exec, 1n), short);
});

test("store persists seq and executors across restarts", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "agent-")), "state.json");
  const s = await new Store(path).load();
  assert.equal(await s.nextSeq(), 1);
  assert.equal(await s.nextSeq(41), 42); // resync after a 409
  const rec = { label: "ayush", name: "ayush.trader-agent.eth", buyer: BUYER, executor: OTHER, salt: "0x01", termsHash: "0x02", deadline: "1", expiry: "2", tokenId: "3", status: "spawned", createdAt: 0 } as const;
  await s.put(rec);
  const again = await new Store(path).load();
  assert.equal(again.seq, 42);
  assert.deepEqual(again.executor("ayush"), rec);
  assert.deepEqual(again.bySalt("0x01"), rec);
});
