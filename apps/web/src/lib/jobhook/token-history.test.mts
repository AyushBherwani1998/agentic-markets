// node --test src/lib/jobhook/token-history.test.mts   (Node >= 22.18, type stripping)
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { buildPricePoints, blockClock } = await import("./token-history.ts");

const Q96 = 1n << 96n;

describe("token price history", () => {
  it("orders events, converts prices, and tags revenue and penalty swaps by transaction", () => {
    const clock = blockClock({ block: 100n, time: 1_000 }, { block: 200n, time: 2_200 });
    const points = buildPricePoints(
      [
        { block: 150n, logIndex: 3, sqrtPriceX96: Q96, kind: "trade", tx: "0xBBB" },
        { block: 100n, logIndex: 1, sqrtPriceX96: Q96, kind: "launch", tx: "0xaaa" },
        { block: 150n, logIndex: 1, sqrtPriceX96: Q96, kind: "trade", tx: "0xccc" },
        { block: 180n, logIndex: 0, sqrtPriceX96: Q96, kind: "trade", tx: "0xddd" },
      ],
      true,
      { revenue: new Set(["0xbbb"]), penalty: new Set(["0xddd"]) },
      clock,
    );
    assert.deepEqual(points.map((p) => p.kind), ["launch", "trade", "revenue", "penalty"]);
    assert.deepEqual(points.map((p) => p.time), [1_000, 1_600, 1_600, 1_960]);
    // sqrtPrice 1 with the token as currency0: 1 USDC unit per token wei = 1e12 USDC per token.
    assert.equal(points[0].priceUsdc, 1e12);
  });

  it("blockClock assumes 12 s blocks when it has a single anchor", () => {
    const clock = blockClock({ block: 10n, time: 500 }, { block: 10n, time: 500 });
    assert.equal(clock(15n), 560);
  });
});
