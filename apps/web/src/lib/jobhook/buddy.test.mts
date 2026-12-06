import assert from "node:assert/strict";
import { test } from "node:test";
import { buddyGroup, focusOrder, progressIndex, timeLeft } from "./buddy.ts";
import type { OrderView } from "./orders.ts";

const o = (status: OrderView["status"], orderId: string) => ({ status, orderId }) as unknown as OrderView;

test("buddy group: open beats on hold beats finished", () => {
  assert.equal(buddyGroup([o("Settled", "0x1"), o("Open", "0x2")]), "working");
  assert.equal(buddyGroup([o("Settled", "0x1"), o("Filled", "0x2")]), "hold");
  assert.equal(buddyGroup([o("Disputed", "0x1")]), "hold");
  assert.equal(buddyGroup([o("Cancelled", "0x1"), o("Expired", "0x2")]), "done");
});

test("focus order: the open one, else on hold, else newest", () => {
  assert.equal(focusOrder([o("Settled", "0x1"), o("Open", "0x2")])?.orderId, "0x2");
  assert.equal(focusOrder([o("Settled", "0x1"), o("Filled", "0x2")])?.orderId, "0x2");
  assert.equal(focusOrder([o("Settled", "0x1"), o("Cancelled", "0x2")])?.orderId, "0x1");
  assert.equal(focusOrder([]), undefined);
});

test("time left", () => {
  assert.equal(timeLeft(100, 200), "passed");
  assert.equal(timeLeft(1000 + 299, 1000), "5 min left");
  assert.equal(timeLeft(1000 + 2 * 3600 + 40 * 60, 1000), "2h 40m left");
  assert.equal(timeLeft(1000 + 3 * 3600, 1000), "3h left");
});

test("progress: stopped orders have no current step", () => {
  assert.equal(progressIndex("Open"), 1);
  assert.equal(progressIndex("Filled"), 3);
  assert.equal(progressIndex("Settled"), 5);
  assert.equal(progressIndex("Cancelled"), -1);
});

test("focusOrder: among finished orders, settled beats refunded beats a newer cancelled one", async () => {
  assert.equal(focusOrder([o("Cancelled", "0x9"), o("Refunded", "0x2"), o("Settled", "0x1")])?.orderId, "0x1");
  assert.equal(focusOrder([o("Cancelled", "0x9"), o("Refunded", "0x2")])?.orderId, "0x2");
  assert.equal(focusOrder([o("Cancelled", "0x9"), o("Expired", "0x2")])?.orderId, "0x9");
});

test("buddyRows: an agent shows once per group it has something in", async () => {
  const { buddyRows } = await import("./buddy.ts");
  const ord = (seller: string, status: OrderView["status"], orderId: string) => ({ seller, status, orderId }) as unknown as OrderView;
  const rows = buddyRows(
    [
      ord("fairfill.eth", "Open", "0x1"),
      ord("fairfill.eth", "Settled", "0x2"),
      ord("vaultpilot.eth", "Cancelled", "0x3"),
      ord("vaultpilot.eth", "Cancelled", "0x4"),
      ord("FairFill.eth", "Filled", "0x5"),
    ],
    [{ seller: "vaultpilot.eth", status: "Active", mandateId: "0xm" } as never],
  );
  const view = rows.map((r) => `${r.seller.toLowerCase()} ${r.group} ${r.orders.map((x) => x.orderId).join(",")}${r.mandates.length ? " +mandate" : ""}`).sort();
  assert.deepEqual(view, [
    "fairfill.eth done 0x2",
    "fairfill.eth hold 0x5",
    "fairfill.eth working 0x1",
    "vaultpilot.eth done 0x3,0x4",
    "vaultpilot.eth working  +mandate",
  ]);
});
