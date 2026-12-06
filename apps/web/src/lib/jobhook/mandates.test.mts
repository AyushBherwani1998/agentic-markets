// node --test src/lib/jobhook/mandates.test.mts
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TOKENS } from "../bazaar.ts";
import { describeMandateEvent } from "./activity.ts";
import { buddyGroup } from "./buddy.ts";
import {
  defaultMaxLoss,
  earnedFee,
  focusMandate,
  MANDATE_START_BUFFER,
  mandateEnds,
  mandatesBySeller,
  mandateStatus,
  nextRunAt,
  parseMandateForm,
  quoteMandateFee,
  type MandateView,
} from "./mandates.ts";
import type { OrderView } from "./orders.ts";

const form = (over: Partial<Parameters<typeof parseMandateForm>[0]> = {}) =>
  parseMandateForm({ amount: "100", maxLoss: "0.5", durationSeconds: 86400, intervalSeconds: 60, ...over });

const m = (over: Partial<MandateView> = {}) =>
  ({ mandateId: "0x01", seller: "yield.eth", status: "Active", fee: 2_400_000n, start: 1_000, ends: 1_000 + 86400, runs: 0, lastRun: 0, minInterval: 60, ...over }) as MandateView;

describe("parseMandateForm", () => {
  it("reads USDC amounts into a draft", () => {
    const { draft } = form({ amount: "1,250.5" });
    assert.deepEqual(draft, { asset: TOKENS.USDC, cap: 1_250_500_000n, maxLoss: 500_000n, durationSeconds: 86400, minInterval: 60 });
  });

  it("allows a zero loss budget", () => {
    assert.equal(form({ maxLoss: "0" }).draft?.maxLoss, 0n);
  });

  it("rejects what JobMandates would reject, in plain words", () => {
    assert.match(form({ amount: "0" }).error!, /above zero/);
    assert.match(form({ amount: "abc" }).error!, /amount to manage/);
    assert.match(form({ amount: "1.1234567" }).error!, /amount to manage/); // more than 6 decimals
    assert.match(form({ maxLoss: "-1" }).error!, /most your position may lose/);
    assert.match(form({ maxLoss: "200" }).error!, /can't be more than the amount/);
    assert.match(form({ durationSeconds: 599 }).error!, /at least 10 minutes/);
    assert.match(form({ durationSeconds: 91 * 86400 }).error!, /at most 90 days/);
    assert.match(form({ durationSeconds: 600, intervalSeconds: 3600 }).error!, /longer than the mandate/);
  });
});

describe("fees and limits", () => {
  it("default loss budget is 0.5% of the amount", () => {
    assert.equal(defaultMaxLoss(100_000_000n), 500_000n);
    assert.equal(defaultMaxLoss(1n), 0n);
  });

  it("quote mirrors JobMandates.quote: feePerDay × duration / 1 day, rounded down", () => {
    assert.equal(quoteMandateFee(2_400_000n, 86400), 2_400_000n);
    assert.equal(quoteMandateFee(2_400_000n, 3600), 100_000n);
    assert.equal(quoteMandateFee(1n, 86399), 0n);
  });

  it("the end is the chain's time plus the duration plus the inclusion buffer", () => {
    assert.equal(mandateEnds({ durationSeconds: 600 }, 1_000n), BigInt(1_000 + 600 + MANDATE_START_BUFFER));
    // Still at least JobMandates.MIN_DURATION after a slow inclusion.
    assert.ok(mandateEnds({ durationSeconds: 600 }, 1_000n) - 1_100n >= 600n);
  });

  it("the fee streams linearly; a cancelled mandate's fee is all earned", () => {
    assert.equal(earnedFee(m(), 1_000), 0n);
    assert.equal(earnedFee(m(), 1_000 + 43200), 1_200_000n);
    assert.equal(earnedFee(m(), 1_000 + 999_999), 2_400_000n);
    assert.equal(earnedFee(m({ status: "Cancelled", fee: 300_000n }), 1_000), 300_000n);
  });

  it("next run: now for the first, then minInterval after the last; none once over", () => {
    assert.equal(nextRunAt(m(), 2_000), 2_000);
    assert.equal(nextRunAt(m({ runs: 1, lastRun: 2_000 }), 2_010), 2_060);
    assert.equal(nextRunAt(m({ runs: 1, lastRun: 2_000 }), 2_100), 2_100);
    assert.equal(nextRunAt(m({ status: "Cancelled" }), 2_000), null);
    assert.equal(nextRunAt(m(), 1_000 + 86400), null);
  });
});

describe("status and grouping", () => {
  it("status: Cancelled wins; Active only before the end", () => {
    assert.equal(mandateStatus({ status: 1, ends: 2_000n }, 1_999), "Active");
    assert.equal(mandateStatus({ status: 1, ends: 2_000n }, 2_000), "Ended");
    assert.equal(mandateStatus({ status: 2, ends: 2_000n }, 1_000), "Cancelled");
  });

  it("focus: the active mandate, else the newest", () => {
    assert.equal(focusMandate([m({ mandateId: "0xa", status: "Ended" }), m({ mandateId: "0xb" })])?.mandateId, "0xb");
    assert.equal(focusMandate([m({ mandateId: "0xa", status: "Ended" }), m({ mandateId: "0xb", status: "Cancelled" })])?.mandateId, "0xa");
    assert.equal(focusMandate([]), undefined);
  });

  it("groups by seller, case-insensitively", () => {
    const g = mandatesBySeller([m({ seller: "Yield.eth" }), m({ seller: "yield.eth" }), m({ seller: "other.eth" })]);
    assert.equal(g.get("yield.eth")?.length, 2);
    assert.equal(g.get("other.eth")?.length, 1);
  });

  it("an active mandate puts the agent in Working for you", () => {
    const settled = [{ status: "Settled" } as OrderView];
    assert.equal(buddyGroup(settled), "done");
    assert.equal(buddyGroup(settled, [m()]), "working");
    assert.equal(buddyGroup([], [m({ status: "Ended" })]), "done");
  });
});

describe("describeMandateEvent", () => {
  const ctx = { asset: TOKENS.USDC, seller: "yield.eth", tokenSymbol: "YLD" };
  const ev = (eventName: string, args: Record<string, unknown>, over = {}) => describeMandateEvent({ eventName, args }, { ...ctx, ...over });

  it("created: the limits and the prepaid fee", () => {
    const e = ev("MandateCreated", { cap: 100_000_000n, maxLoss: 500_000n, ends: 1_800_000_000n, fee: 2_400_000n })!;
    assert.equal(e.kind, "mandate-created");
    assert.match(e.text, /at most 100 USDC per run, a 0.5 USDC loss budget\. The 2.40 USDC fee is prepaid/);
  });

  it("run: the value change and the loss budget used", () => {
    assert.equal(
      ev("MandateRun", { valueBefore: 100_000_000n, valueAfter: 99_999_998n, lossUsed: 2n, runs: 2 })!.text,
      "Run #2, checked by your delegation: your total value went 100 USDC → 99.999998 USDC. Loss budget used: 0.000002 USDC.",
    );
    assert.match(ev("MandateRun", { valueBefore: 5n, valueAfter: 5n, lossUsed: 0n, runs: 1 })!.text, /stayed 0.000005 USDC/);
  });

  it("cancel: the unused fee is credited back", () => {
    const e = ev("MandateCancelled", { refund: 1_200_000n })!;
    assert.equal(e.kind, "mandate-cancelled");
    assert.match(e.text, /1.20 USDC of unused fee was credited back to you \(Claim it\)/);
  });

  it("collect: the earned fee bought the agent token, with the burn from the same tx", () => {
    const E18 = 10n ** 18n;
    assert.equal(
      ev("FeeCollected", { amount: 600_000n, boughtBack: 600_000n }, { revenueSwap: { tokensOut: 1_000n * E18, burned: 300n * E18 } })!.text,
      "Earned fee collected: 0.60 USDC bought 1.0k YLD for yield.eth; 30% burned.",
    );
    assert.match(ev("FeeCollected", { amount: 600_000n, boughtBack: 0n })!.text, /paid to yield.eth in USDC/);
  });

  it("ignores other events", () => {
    assert.equal(ev("Claimed", {}), null);
  });
});
