// node --test src/lib/bazaar.test.mts   (Node >= 22.18, type stripping)
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_DEADLINE_SECONDS,
  EXAMPLES,
  TOKENS,
  describeDraft,
  isSupported,
  parseAgentUrls,
  parseDeadline,
  parseHealth,
  parseIntent,
  displayDescription,
  rankAgents,
  SELLER_PROTOCOL_VERSION,
  type BazaarAgent,
} from "./bazaar.ts";

const ETH = 10n ** 18n;
const USDC = 10n ** 6n;

describe("parseIntent: limit orders become draft terms", () => {
  it("sell ETH at a price: exact ETH in, price × amount USDC floor", () => {
    const { service, draft, missing } = parseIntent("Swap 1 ETH to USDC at 3,200 or better within 24 hours");
    assert.equal(service, "limit-order");
    assert.deepEqual(missing, []);
    assert.equal(draft!.outcome, 0);
    assert.equal(draft!.tokenIn, TOKENS.WETH); // paid as WETH: the spend caveat caps an ERC-20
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

  it("buy N ETH: pay N × price USDC, get at least N native ETH (orders are exact-input)", () => {
    const { draft } = parseIntent("Buy 0.5 ETH with USDC at 2,900 or better within 3 days");
    assert.equal(draft!.outcome, 0);
    assert.equal(draft!.tokenIn, TOKENS.USDC);
    assert.equal(draft!.tokenOut, TOKENS.ETH);
    assert.equal(draft!.tokenOut.address, "0x0000000000000000000000000000000000000000");
    assert.equal(draft!.amountIn, 1_450n * USDC);
    assert.equal(draft!.minAmountOut, ETH / 2n);
    assert.equal(draft!.deadlineSeconds, 3 * 86_400);
  });

  it("buy ETH with N USDC: N USDC in, N / price ETH floor", () => {
    const { draft } = parseIntent("buy ETH with 1,000 USDC at 2,500");
    assert.equal(draft!.tokenIn, TOKENS.USDC);
    assert.equal(draft!.tokenOut, TOKENS.ETH);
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
      assert.ok(i.service === "limit-order" || i.service === "yield", ex);
      assert.ok(i.draft, ex);
      assert.equal(i.draft!.defaultDeadline, false, ex);
    }
  });
});

describe("parseIntent: yield", () => {
  it("earn yield on 100 USDC: outcome 1, USDC in and out, floor = amount minus 0.1%", () => {
    const { service, draft, missing } = parseIntent("earn yield on 100 USDC");
    assert.equal(service, "yield");
    assert.deepEqual(missing, []);
    assert.equal(draft!.outcome, 1);
    assert.equal(draft!.tokenIn, TOKENS.USDC);
    assert.equal(draft!.tokenOut, TOKENS.USDC);
    assert.equal(draft!.amountIn, 100n * USDC);
    assert.equal(draft!.minAmountOut, 99_900_000n);
    assert.equal(draft!.price, undefined);
    assert.equal(draft!.defaultDeadline, true);
  });

  it("deposit $250 in the best vault within 2 hours", () => {
    const { service, draft } = parseIntent("Deposit $250 in the best vault within 2 hours");
    assert.equal(service, "yield");
    assert.equal(draft!.amountIn, 250n * USDC);
    assert.equal(draft!.minAmountOut, 249_750_000n);
    assert.equal(draft!.deadlineSeconds, 7200);
    assert.match(describeDraft(draft!), /^Deposit 250 USDC in the best vault, worth at least 249.75 USDC within 2 hours$/);
  });

  it("asks for a USDC amount", () => {
    assert.deepEqual(parseIntent("earn yield").missing, ["an amount in USDC, like 100 USDC"]);
    assert.match(parseIntent("earn yield on 1 eth").missing[0], /USDC/);
    assert.equal(isSupported("yield"), true);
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
  it("parseHealth: online only for the current protocol and this seller", () => {
    const ok = { ok: true, protocol: "2", seller: "trader-agent.eth", strategy: "patient-limit", executors: 2 };
    assert.deepEqual(parseHealth("trader-agent.eth", 200, ok), {
      name: "trader-agent.eth",
      online: true,
      strategy: "patient-limit",
      buyers: 2,
      services: ["swap"], // missing services = ["swap"]
    });
    assert.deepEqual(parseHealth("trader-agent.eth", 200, { ...ok, services: ["yield", "teleport"] }).services, ["yield"]);
    assert.equal(parseHealth("trader-agent.eth", 503, ok).online, false);
    assert.equal(parseHealth("trader-agent.eth", 200, { ...ok, seller: "mallory.eth" }).online, false);
    assert.equal(parseHealth("trader-agent.eth", 200, { ...ok, protocol: undefined }).online, false);
    const v1 = parseHealth("trader-agent.eth", 200, { ...ok, protocol: "1" });
    assert.equal(v1.online, false);
    assert.match(v1.problem!, /protocol v1, not v2/);
    assert.equal(parseHealth("trader-agent.eth", 200, null).online, false);
  });

  it("parseAgentUrls keeps well-formed http(s) entries", () => {
    assert.deepEqual(parseAgentUrls("Trader-Agent.eth=https://t.example, x.eth=ftp://nope, bad, y.eth=https://y.example/"), {
      "trader-agent.eth": "https://t.example/",
      "y.eth": "https://y.example/",
    });
    assert.deepEqual(parseAgentUrls(undefined), {});
  });

  const agent = (name: string, over: Partial<BazaarAgent> = {}): BazaarAgent => ({
    name,
    online: true,
    agentId: "1",
    services: ["swap"],
    fee: "300000",
    bond: "10000000",
    stake: "0",
    token: null,
    settledJobs: 0,
    disputesLost: 0,
    active: true,
    hireable: true,
    mandateFeePerDay: "0",
    mandateRuns: 0,
    ...over,
  });

  it("rankAgents: online first, then settled jobs, buyers, disputes and fee; offline can't be best", () => {
    const ranked = rankAgents("limit-order", [
      agent("offline.eth", { online: false, settledJobs: 99 }),
      agent("cheap.eth", { fee: "100000" }),
      agent("busy.eth", { buyers: 5 }),
      agent("proven.eth", { settledJobs: 3, buyers: 1 }),
      agent("pricey.eth", { fee: "500000" }),
    ]);
    assert.deepEqual(ranked.map((r) => r.name), ["proven.eth", "busy.eth", "cheap.eth", "pricey.eth", "offline.eth"]);
    assert.deepEqual(ranked.map((r) => r.best), [true, false, false, false, false]);
  });

  it("rankAgents: fewer lost disputes rank higher at an equal record", () => {
    const ranked = rankAgents("limit-order", [agent("loser.eth", { settledJobs: 2, disputesLost: 1 }), agent("clean.eth", { settledJobs: 2 })]);
    assert.equal(ranked[0].name, "clean.eth");
  });

  it("rankAgents: hides inactive sellers; nobody is best when all are offline; unsupported services return none", () => {
    assert.deepEqual(rankAgents("limit-order", [agent("gone.eth", { active: false })]), []);
    const offline = rankAgents("limit-order", [agent("a.eth", { online: false })]);
    assert.ok(offline.every((r) => !r.best));
    assert.deepEqual(rankAgents("dca", [agent("a.eth")]), []);
  });

  it("rankAgents: browsing (null) has no best match", () => {
    assert.ok(rankAgents(null, [agent("a.eth"), agent("b.eth")]).every((r) => !r.best));
  });

  it("rankAgents: filters by the intent's service; null lists every active agent", () => {
    const agents = [agent("swapper.eth"), agent("yielder.eth", { services: ["yield"] }), agent("both.eth", { services: ["swap", "yield"] })];
    assert.deepEqual(rankAgents("yield", agents).map((r) => r.name), ["both.eth", "yielder.eth"]);
    assert.deepEqual(rankAgents("limit-order", agents).map((r) => r.name), ["both.eth", "swapper.eth"]);
    assert.equal(rankAgents(null, agents).length, 3);
  });

  it("rankAgents: verified revenue breaks a tie in settled jobs", () => {
    const token = (revenueUsdc: string) => ({ revenueUsdc }) as BazaarAgent["token"];
    const ranked = rankAgents("limit-order", [agent("poor.eth", { token: token("0") }), agent("earner.eth", { token: token("500000") })]);
    assert.equal(ranked[0].name, "earner.eth");
  });
});

describe("seller protocol", () => {
  it("matches the seller SDK's version, so agents aren't shown offline after an SDK bump", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../../../../packages/seller-sdk/src/agent/server.ts", import.meta.url), "utf8");
    const sdk = /export const SELLER_PROTOCOL_VERSION = "([^"]+)"/.exec(src)?.[1];
    assert.equal(sdk, SELLER_PROTOCOL_VERSION);
  });
});

describe("tiles", () => {
  it("displayDescription drops a leading 'Name:' that repeats the agent's name", () => {
    assert.equal(displayDescription("fairfill.eth", "FairFill: smart limit orders on Uniswap v4."), "Smart limit orders on Uniswap v4.");
    assert.equal(displayDescription("trader-agent.eth", "Trader Agent: best execution"), "Best execution");
    assert.equal(displayDescription("fairfill.eth", "Note: something else"), "Note: something else");
    assert.equal(displayDescription("fairfill.eth", "Fills at 10:30 daily"), "Fills at 10:30 daily");
    assert.equal(displayDescription("fairfill.eth", undefined), undefined);
  });
});
