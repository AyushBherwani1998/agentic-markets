// node --test src/lib/intent-rewrite.test.mts   (Node >= 22.18, type stripping)
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseIntent } from "./bazaar.ts";
import { cleanRewrite, needsRewrite, reasoningEffortFor } from "./intent-rewrite.ts";

describe("reasoningEffortFor", () => {
  it("the lowest effort each model family accepts", () => {
    assert.equal(reasoningEffortFor("openai/gpt-5.4-nano"), "none");
    assert.equal(reasoningEffortFor("gpt-5.6-luna"), "none");
    assert.equal(reasoningEffortFor("gpt-6-luna"), "none");
    assert.equal(reasoningEffortFor("gpt-5-nano"), "minimal");
    assert.equal(reasoningEffortFor("openai/gpt-5"), "minimal");
    assert.equal(reasoningEffortFor("gpt-4.1-mini"), undefined);
    assert.equal(reasoningEffortFor("gpt-4o-mini"), undefined);
  });
});

const USDC = 10n ** 6n;

describe("parser: shorthand numbers aren't misread", () => {
  it("'at 3.2k' is missing a price, not a price of 3.2", () => {
    const i = parseIntent("swap 1 eth to usdc at 3.2k");
    assert.equal(i.draft, undefined);
    assert.ok(needsRewrite(i));
  });
  it("'$1k' is missing an amount, not an amount of 1", () => {
    const i = parseIntent("earn yield on $1k");
    assert.equal(i.draft, undefined);
    assert.ok(needsRewrite(i));
  });
  it("a price ending a sentence or followed by a comma still parses", () => {
    assert.equal(parseIntent("swap 1 eth to usdc at 3,200.").draft?.price, "3200");
    assert.equal(parseIntent("swap 1 eth to usdc at 3,200, within 2 days").draft?.deadlineSeconds, 2 * 86400);
  });
});

describe("needsRewrite", () => {
  it("asks the model for typos and spelled-out numbers", () => {
    assert.ok(needsRewrite(parseIntent("yeild on 100 usdc")));
    assert.ok(needsRewrite(parseIntent("swap one ether to usdc at 3200")));
  });
  it("not when the parser already made an order", () => {
    assert.equal(needsRewrite(parseIntent("Swap 1 ETH to USDC at 3,200 or better within 24 hours")), false);
  });
  it("not for services an order can't express yet", () => {
    assert.equal(needsRewrite(parseIntent("set a stop loss on my eth")), false);
  });
});

describe("cleanRewrite", () => {
  it("keeps the first line, without quotes", () => {
    assert.equal(cleanRewrite('"Earn yield on 100 USDC in the best vault"\nBecause…'), "Earn yield on 100 USDC in the best vault");
  });
  it("NONE, empty or overlong replies are null", () => {
    assert.equal(cleanRewrite("NONE"), null);
    assert.equal(cleanRewrite("none."), null);
    assert.equal(cleanRewrite("  "), null);
    assert.equal(cleanRewrite(undefined), null);
    assert.equal(cleanRewrite("x".repeat(500)), null);
  });
  it("a typical rewrite parses into an order", () => {
    const d = parseIntent(cleanRewrite("Earn yield on 1,000 USDC in the best vault within 1 hour")!).draft;
    assert.equal(d?.amountIn, 1000n * USDC);
    assert.equal(d?.deadlineSeconds, 3600);
  });
});
