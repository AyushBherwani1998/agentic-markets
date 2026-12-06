// node --test src/lib/jobhook/agent-token.test.mts
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatTokens, formatUsd, priceToRevenue, tokenPriceE18, tokenPriceUsdc } from "./agent-token.ts";

const Q96 = 1n << 96n;
const isqrt = (n: bigint) => {
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
};
/** sqrtPriceX96 for a raw price num/den (currency1 base units per currency0 base unit). */
const sqrtX96 = (num: bigint, den: bigint) => isqrt((num * Q96 * Q96) / den);

describe("agent token price (token 18 decimals, USDC 6)", () => {
  it("token is currency0: raw price is USDC units per token wei", () => {
    // 1e-5 USDC per token (the launch price) = 10 USDC units per 1e18 wei = raw 1e-17.
    const p = tokenPriceUsdc(sqrtX96(1n, 10n ** 17n), true);
    assert.ok(Math.abs(p - 1e-5) / 1e-5 < 1e-6, String(p));
  });

  it("token is currency1: raw price is token wei per USDC unit, inverted", () => {
    // 1e-5 USDC per token → 1e5 tokens per USDC = 1e23 wei per 1e6 units = raw 1e17.
    const p = tokenPriceUsdc(sqrtX96(10n ** 17n, 1n), false);
    assert.ok(Math.abs(p - 1e-5) / 1e-5 < 1e-6, String(p));
  });

  it("both orderings agree at $2 per token", () => {
    // $2 = 2e6 units per 1e18 wei: raw 2e-12 (token0) or 5e11 (token1).
    const a = Number(tokenPriceE18(sqrtX96(2n, 10n ** 12n), true)) / 1e18;
    const b = Number(tokenPriceE18(sqrtX96(5n * 10n ** 11n, 1n), false)) / 1e18;
    assert.ok(Math.abs(a - 2) < 1e-9, String(a));
    assert.ok(Math.abs(b - 2) < 1e-9, String(b));
  });

  it("an uninitialized pool is priced at zero", () => {
    assert.equal(tokenPriceE18(0n, true), 0n);
    assert.equal(tokenPriceE18(0n, false), 0n);
  });

  it("price-to-revenue: market cap over revenue, none without revenue", () => {
    assert.equal(priceToRevenue(10_000, 0n), null);
    assert.equal(priceToRevenue(10_000, 500_000n), 20_000); // $10k cap / $0.50 revenue
  });

  it("formats", () => {
    assert.equal(formatUsd(10_000), "$10.0k");
    assert.equal(formatUsd(0.00001), "$0.0000100");
    assert.equal(formatTokens(300_000_000n * 10n ** 18n), "300.0M");
    assert.equal(formatTokens("0"), "0");
  });
});
