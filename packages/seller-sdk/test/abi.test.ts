import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { toFunctionSelector, type Abi, type AbiFunction } from "viem";
import { agentTokensAbi, demoVaultAbi, jobMandatesAbi, jobMarketAbi, jobMarketEnforcerAbi, jobSwapAdapterAbi } from "../src/abis.ts";

// The SDK's ABIs must match the compiled contracts (run `forge build` in packages/contracts
// first; skipped when an artifact isn't there).
const cases: [string, Abi][] = [
  ["JobMarket", jobMarketAbi],
  ["AgentTokens", agentTokensAbi],
  ["JobMarketEnforcer", jobMarketEnforcerAbi],
  ["JobSwapAdapter", jobSwapAdapterAbi],
  ["DemoVault", demoVaultAbi],
  ["JobMandates", jobMandatesAbi],
];

for (const [name, abi] of cases) {
  const artifact = new URL(`../../contracts/out/${name}.sol/${name}.json`, import.meta.url);
  test(`${name} ABI matches the compiled contract`, { skip: !existsSync(artifact) && "no forge artifact" }, () => {
    const { methodIdentifiers } = JSON.parse(readFileSync(artifact, "utf8")) as { methodIdentifiers: Record<string, string> };
    const selectors = new Set(Object.values(methodIdentifiers).map((s) => `0x${s}`));
    for (const fn of abi.filter((x): x is AbiFunction => x.type === "function")) {
      assert.ok(selectors.has(toFunctionSelector(fn)), `${name} has no ${fn.name} with this signature`);
    }
  });
}

test("termsHash matches JobMarket.termsHash (docs/design-v2.md test vector)", async () => {
  const { termsHash } = await import("../src/agent/terms.ts");
  assert.equal(
    termsHash({
      outcome: 0,
      tokenIn: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
      tokenOut: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14",
      amountIn: 100_000_000n,
      minAmountOut: 30_000_000_000_000_000n,
      deadline: 1_800_000_000n,
    }),
    "0x0f9a0984c12a945d8770dde28f3fd04739012de4bbe88a54d63059b7a4e342b2",
  );
});
