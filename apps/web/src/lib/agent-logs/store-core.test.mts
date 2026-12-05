// node --test src/lib/agent-logs/store-core.test.mts
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AgentLogEntry } from "./protocol.ts";
import { MAX_LIST_LENGTH, MemoryStore, RATE_LIMIT } from "./store-core.ts";

const orderId = `0x${"cd".repeat(32)}` as const;
let clock = 1_000;
function entry(seller: string, seq: number, withOrder = true): AgentLogEntry {
  return {
    id: `${seller}:${seq}`,
    seller,
    signer: "0x0000000000000000000000000000000000000001",
    orderId: withOrder ? orderId : null,
    seq,
    timestamp: 0,
    level: "info",
    message: `entry ${seq}`,
    txHash: null,
    signature: "0x",
    receivedAt: ++clock,
  };
}

describe("MemoryStore", () => {
  it("appends to the seller, feed and order lists", async () => {
    const store = new MemoryStore();
    assert.deepEqual(await store.append(entry("a.eth", 1)), { ok: true });
    assert.deepEqual(await store.append(entry("a.eth", 2, false)), { ok: true });
    assert.equal((await store.list({ kind: "seller", seller: "a.eth" }, { limit: 10 })).length, 2);
    assert.equal((await store.list({ kind: "feed" }, { limit: 10 })).length, 2);
    const byOrder = await store.list({ kind: "order", orderId }, { limit: 10 });
    assert.deepEqual(byOrder.map((e) => e.seq), [1]);
    await store.append(entry("b.eth", 1));
    const byOrderAndSeller = await store.list({ kind: "order", orderId, seller: "b.eth" }, { limit: 10 });
    assert.deepEqual(byOrderAndSeller.map((e) => e.seller), ["b.eth"]);
  });

  it("rejects a seq that is not higher than the last one, per seller", async () => {
    const store = new MemoryStore();
    await store.append(entry("a.eth", 5));
    assert.deepEqual(await store.append(entry("a.eth", 5)), { ok: false, reason: "stale-seq", lastSeq: 5 });
    assert.deepEqual(await store.append(entry("a.eth", 4)), { ok: false, reason: "stale-seq", lastSeq: 5 });
    assert.deepEqual(await store.append(entry("b.eth", 1)), { ok: true });
  });

  it("rate-limits per seller without advancing seq", async () => {
    const store = new MemoryStore();
    for (let i = 1; i <= RATE_LIMIT; i++) {
      assert.deepEqual(await store.append(entry("a.eth", i)), { ok: true });
    }
    assert.deepEqual(await store.append(entry("a.eth", RATE_LIMIT + 1)), { ok: false, reason: "rate-limited" });
    assert.deepEqual(await store.append(entry("b.eth", 1)), { ok: true });
  });

  it("returns the latest entries oldest first, and pages forward from a cursor", async () => {
    const store = new MemoryStore();
    const added = [];
    for (let i = 1; i <= 5; i++) {
      const e = entry("a.eth", i);
      added.push(e);
      await store.append(e);
    }
    const last3 = await store.list({ kind: "feed" }, { limit: 3 });
    assert.deepEqual(last3.map((e) => e.seq), [3, 4, 5]);
    const after = await store.list({ kind: "feed" }, { limit: 10, after: added[3].receivedAt });
    assert.deepEqual(after.map((e) => e.seq), [5]);
    const next2 = await store.list({ kind: "feed" }, { limit: 2, after: added[0].receivedAt });
    assert.deepEqual(next2.map((e) => e.seq), [2, 3]);
  });

  it("caps each list at MAX_LIST_LENGTH", async () => {
    const store = new MemoryStore();
    for (let i = 1; i <= MAX_LIST_LENGTH + 5; i++) {
      await store.append(entry(`s${i}.eth`, 1, false));
    }
    const feed = await store.list({ kind: "feed" }, { limit: MAX_LIST_LENGTH + 10 });
    assert.equal(feed.length, MAX_LIST_LENGTH);
    assert.equal(feed[0].seller, "s6.eth");
  });
});
