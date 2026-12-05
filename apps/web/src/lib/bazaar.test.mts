// node --test src/lib/bazaar.test.mts   (Node >= 22.18, type stripping)
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_DEADLINE_SECONDS,
  EXAMPLES,
  LISTINGS,
  TOKENS,
  describeDraft,
  isSupported,
  parseAgentUrls,
  parseDeadline,
  parseHealth,
  parseIntent,
  rankAgents,
  type Listing,
} from "./bazaar.ts";

const ETH = 10n ** 18n;
const USDC = 10n ** 6n;

describe("parseIntent: limit orders become draft terms", () => {
  it("sell ETH at a price: exact ETH in, price × amount USDC floor", () => {
    const { service, draft, missing } = parseIntent("Swap 1 ETH to USDC at 3,200 or better within 24 hours");
    assert.equal(service, "limit-order");
    assert.deepEqual(missing, []);
    assert.equal(draft!.tokenIn, TOKENS.WETH);
    assert.equal(draft!.tokenOut, TOKENS.USDC);
    assert.equal(draft!.amountIn, 1n * ETH);
    assert.equal(draft!.minAmountOut, 3_200n * USDC);
    assert.equal(draft!.deadlineSeconds, 86_400);
    assert.equal(draft!.defaultDeadline, false);
  });

  it("'when ETH hits X' is read as the price floor", () => {
    const { draft } = parseIntent("swap 2 eth when eth hits $3,500");
    assert.equal(draft!.minAmountOut, 7_000n * USDC);
  });

  it("buy N ETH: pay N × price USDC, get at least N ETH (orders are exact-input)", () => {
    const { draft } = parseIntent("Buy 0.5 ETH with USDC at 2,900 or better within 3 days");
    assert.equal(draft!.tokenIn, TOKENS.USDC);
    assert.equal(draft!.amountIn, 1_450n * USDC);
    assert.equal(draft!.minAmountOut, ETH / 2n);
    assert.equal(draft!.deadlineSeconds, 3 * 86_400);
  });

  it("buy ETH with N USDC: N USDC in, N / price ETH floor", () => {
    const { draft } = parseIntent("buy ETH with 1,000 USDC at 2,500");
    assert.equal(draft!.tokenIn, TOKENS.USDC);
    assert.equal(draft!.amountIn, 1_000n * USDC);
    assert.equal(draft!.minAmountOut, (2n * ETH) / 5n);
  });

  it("a $ price isn't mistaken for the amount", () => {
    const { draft } = parseIntent("at $3,000 sell 1 eth");
    assert.equal(draft!.amountIn, ETH);
    assert.equal(draft!.minAmountOut, 3_000n * USDC);
  });

  it("no deadline: the default applies and is flagged", () => {
    const { draft } = parseIntent("sell 1 eth at 3000");
    assert.equal(draft!.deadlineSeconds, DEFAULT_DEADLINE_SECONDS);
    assert.equal(draft!.defaultDeadline, true);
    assert.match(describeDraft(draft!), /within 1 day \(default\)/);
  });

  it("says what's missing instead of guessing", () => {
    assert.deepEqual(parseIntent("swap my eth").missing, ["an amount, like 1 ETH", "a price, like at 3,200"]);
    assert.deepEqual(parseIntent("swap 1 eth").missing, ["a price, like at 3,200"]);
    assert.equal(parseIntent("swap 1 eth").draft, undefined);
  });

  it("the summary states pay, floor and deadline", () => {
    assert.equal(
      parseIntent(EXAMPLES[0]).summary,
      "Swap 1 WETH for at least 3,200 USDC (3,200 USDC per ETH or better) within 1 day",
    );
  });

  it("every example parses into a complete order", () => {
    for (const ex of EXAMPLES) {
      const i = parseIntent(ex);
      assert.equal(i.service, "limit-order", ex);
      assert.ok(i.draft, ex);
      assert.equal(i.draft!.defaultDeadline, false, ex);
    }
  });
});

describe("parseIntent: services a JobHook order can't express yet", () => {
  it("stop-loss, DCA and rebalance are recognised and not supported", () => {
    for (const [q, service] of [
      ["Sell my ETH if it drops below 2,500", "stop-loss"],
      ["Buy $50 of ETH every day for 10 days", "dca"],
      ["Keep my wallet 50/50 ETH and USDC", "rebalance"],
    ] as const) {
      const i = parseIntent(q);
      assert.equal(i.service, service, q);
      assert.equal(isSupported(i.service), false, q);
      assert.equal(i.draft, undefined, q);
    }
    assert.equal(isSupported("limit-order"), true);
  });
});

describe("parseDeadline", () => {
  it("reads common phrasings and caps at 30 days", () => {
    assert.equal(parseDeadline("within 12 hours"), 12 * 3600);
    assert.equal(parseDeadline("in 3 days"), 3 * 86_400);
    assert.equal(parseDeadline("for 90 minutes"), 90 * 60);
    assert.equal(parseDeadline("within a week"), 7 * 86_400);
    assert.equal(parseDeadline("by tomorrow"), 86_400);
    assert.equal(parseDeadline("within 400 days"), 30 * 86_400);
    assert.equal(parseDeadline("whenever"), undefined);
  });
});

describe("agents", () => {
  it("lists only real sellers that take limit orders", () => {
    assert.deepEqual(LISTINGS.map((l) => l.name), ["trader-agent.eth"]);
    assert.ok(LISTINGS.every((l) => l.services.every(isSupported)));
  });

  it("parseHealth: online only for protocol v1 and this seller", () => {
    const ok = { ok: true, protocol: "1", seller: "trader-agent.eth", strategy: "patient-limit", executors: 2 };
    assert.deepEqual(parseHealth("trader-agent.eth", 200, ok), {
      name: "trader-agent.eth",
      online: true,
      strategy: "patient-limit",
      buyers: 2,
    });
    assert.equal(parseHealth("trader-agent.eth", 503, ok).online, false);
    assert.equal(parseHealth("trader-agent.eth", 200, { ...ok, seller: "mallory.eth" }).online, false);
    assert.equal(parseHealth("trader-agent.eth", 200, { ...ok, protocol: undefined }).online, false);
    assert.equal(parseHealth("trader-agent.eth", 200, null).online, false);
  });

  it("parseAgentUrls keeps well-formed http(s) entries", () => {
    assert.deepEqual(parseAgentUrls("Trader-Agent.eth=https://t.example, x.eth=ftp://nope, bad, y.eth=https://y.example/"), {
      "trader-agent.eth": "https://t.example/",
      "y.eth": "https://y.example/",
    });
    assert.deepEqual(parseAgentUrls(undefined), {});
  });

  const listings: Listing[] = [
    { name: "a.eth", services: ["limit-order"], description: "A" },
    { name: "b.eth", services: ["limit-order"], description: "B" },
    { name: "c.eth", services: ["limit-order"], description: "C" },
  ];

  it("rankAgents: online first by buyers served; offline can't be best", () => {
    const ranked = rankAgents(
      "limit-order",
      [
        { name: "a.eth", online: false, problem: "down" },
        { name: "b.eth", online: true, buyers: 1 },
        { name: "c.eth", online: true, buyers: 5, description: "From ENS" },
      ],
      listings,
    );
    assert.deepEqual(ranked.map((r) => [r.name, r.best]), [["c.eth", true], ["b.eth", false], ["a.eth", false]]);
    assert.equal(ranked[0].description, "From ENS");
    assert.equal(ranked[1].description, "B", "falls back to the listing's text");
  });

  it("rankAgents: nobody is best when every agent is offline; unsupported services return none", () => {
    const ranked = rankAgents("limit-order", [], listings);
    assert.ok(ranked.every((r) => !r.online && !r.best));
    assert.deepEqual(rankAgents("dca", [], listings), []);
  });
});
