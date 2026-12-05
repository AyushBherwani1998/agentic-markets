import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { toFunctionSelector } from "viem";
import { jobMarketAbi } from "../src/abis.ts";

// The SDK's JobMarket ABI must match the compiled contract (run `forge build` in
// packages/contracts first; skipped when the artifact isn't there).
const artifact = new URL("../../contracts/out/JobMarket.sol/JobMarket.json", import.meta.url);

test("jobMarketAbi matches the compiled JobMarket", { skip: !existsSync(artifact) && "no forge artifact" }, () => {
  const { methodIdentifiers } = JSON.parse(readFileSync(artifact, "utf8")) as { methodIdentifiers: Record<string, string> };
  const selectors = new Set(Object.values(methodIdentifiers).map((s) => `0x${s}`));
  for (const fn of jobMarketAbi) {
    assert.ok(selectors.has(toFunctionSelector(fn)), `JobMarket has no ${fn.name} with this signature`);
  }
});

test("termsHash matches JobMarket.termsHash (abi.encode, cast-computed vector)", async () => {
  const { termsHash } = await import("../src/agent/terms.ts");
  assert.equal(
    termsHash({
      tokenIn: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
      tokenOut: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14",
      amountIn: 100_000_000n,
      minAmountOut: 30_000_000_000_000_000n,
      deadline: 1_800_000_000n,
    }),
    "0xcd1cda5d6c6d4bd4b895044202305593f8e4f0d3c0a0c1da0b30d05f937b3539",
  );
});
