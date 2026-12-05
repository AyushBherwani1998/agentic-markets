// node --test src/lib/agent-logs/store-postgres.test.mts
// Runs the Postgres store's SQL against PGlite (Postgres compiled to WASM).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { AgentLogEntry } from "./protocol.ts";
import { RATE_LIMIT, RATE_WINDOW_SECONDS } from "./store-core.ts";
import { PostgresStore, type SqlClient } from "./store-postgres.ts";

function pgliteClient(db: PGlite): SqlClient {
  return {
    query: async (text, params) => (await db.query<Record<string, unknown>>(text, params)).rows,
    transaction: (queries) =>
      db.transaction(async (tx) => {
        const out = [];
        for (const q of queries) out.push((await tx.query<Record<string, unknown>>(q.text, q.params)).rows);
        return out;
      }),
  };
}

const newStore = async () => new PostgresStore(pgliteClient(await PGlite.create()));

const orderId = `0x${"CD".repeat(32)}` as const;
let clock = 1_000_000;
function entry(seller: string, seq: number, opts: { order?: boolean; at?: number } = {}): AgentLogEntry {
  return {
    id: `${seller}:${seq}`,
    seller,
    signer: "0x0000000000000000000000000000000000000001",
    orderId: opts.order === false ? null : orderId,
    seq,
    timestamp: 0,
    level: "info",
    message: `entry ${seq}`,
    txHash: null,
    signature: "0x",
    receivedAt: opts.at ?? ++clock,
  };
}

describe("PostgresStore", () => {
  it("stores entries and lists them by seller, order and feed", async () => {
    const store = await newStore();
    const first = entry("a.eth", 1);
    assert.deepEqual(await store.append(first), { ok: true });
    assert.deepEqual(await store.append(entry("a.eth", 2, { order: false })), { ok: true });
    assert.deepEqual(await store.append(entry("b.eth", 1)), { ok: true });

    const bySeller = await store.list({ kind: "seller", seller: "a.eth" }, { limit: 10 });
    assert.deepEqual(bySeller.map((e) => e.seq), [1, 2]);
    assert.deepEqual(bySeller[0], first);
    assert.equal((await store.list({ kind: "feed" }, { limit: 10 })).length, 3);

    const lower = orderId.toLowerCase() as `0x${string}`;
    const byOrder = await store.list({ kind: "order", orderId: lower }, { limit: 10 });
    assert.deepEqual(byOrder.map((e) => e.seller), ["a.eth", "b.eth"]);
    const byOrderAndSeller = await store.list({ kind: "order", orderId, seller: "b.eth" }, { limit: 10 });
    assert.deepEqual(byOrderAndSeller.map((e) => e.seller), ["b.eth"]);
  });

  it("rejects a seq that is not higher than the last one, per seller", async () => {
    const store = await newStore();
    await store.append(entry("a.eth", 5));
    assert.deepEqual(await store.append(entry("a.eth", 5)), { ok: false, reason: "stale-seq", lastSeq: 5 });
    assert.deepEqual(await store.append(entry("a.eth", 4)), { ok: false, reason: "stale-seq", lastSeq: 5 });
    assert.deepEqual(await store.append(entry("b.eth", 1)), { ok: true });
  });

  it("rate-limits per seller within the window, then lets it through again", async () => {
    const store = await newStore();
    const t0 = 50_000_000;
    for (let i = 1; i <= RATE_LIMIT; i++) {
      assert.deepEqual(await store.append(entry("a.eth", i, { at: t0 + i })), { ok: true });
    }
    const over = entry("a.eth", RATE_LIMIT + 1, { at: t0 + RATE_LIMIT + 1 });
    assert.deepEqual(await store.append(over), { ok: false, reason: "rate-limited" });
    assert.deepEqual(await store.append(entry("b.eth", 1, { at: t0 + RATE_LIMIT + 1 })), { ok: true });
    const later = entry("a.eth", RATE_LIMIT + 1, { at: t0 + RATE_WINDOW_SECONDS * 1000 + RATE_LIMIT + 1 });
    assert.deepEqual(await store.append(later), { ok: true });
  });

  it("returns the latest entries oldest first, and pages forward from a cursor", async () => {
    const store = await newStore();
    const added = [];
    for (let i = 1; i <= 5; i++) {
      const e = entry("a.eth", i);
      added.push(e);
      await store.append(e);
    }
    const last3 = await store.list({ kind: "feed" }, { limit: 3 });
    assert.deepEqual(last3.map((e) => e.seq), [3, 4, 5]);
    const next2 = await store.list({ kind: "feed" }, { limit: 2, after: added[0].receivedAt });
    assert.deepEqual(next2.map((e) => e.seq), [2, 3]);
    const sellerAfter = await store.list({ kind: "seller", seller: "a.eth" }, { limit: 10, after: added[3].receivedAt });
    assert.deepEqual(sellerAfter.map((e) => e.seq), [5]);
  });

  it("serializes concurrent appends from one seller", async () => {
    const store = await newStore();
    const results = await Promise.all([1, 2, 3, 3, 2].map((seq) => store.append(entry("a.eth", seq))));
    const accepted = results.filter((r) => r.ok).length;
    const stored = await store.list({ kind: "seller", seller: "a.eth" }, { limit: 10 });
    assert.equal(stored.length, accepted);
    assert.equal(new Set(stored.map((e) => e.seq)).size, stored.length);
  });
});
