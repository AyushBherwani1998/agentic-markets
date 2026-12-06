// node --test src/lib/jobhook/wallet.test.mts   (Node >= 22.18, type stripping)
import assert from "node:assert/strict";
import { test } from "node:test";

const { shortVaultName } = await import("./wallet.ts");

test("shortVaultName drops the JobHook prefix and the testnet suffix", () => {
  assert.equal(shortVaultName("JobHook Compound USDC (testnet)"), "Compound USDC");
  assert.equal(shortVaultName("JobHook Demo Vault A (testnet)"), "Demo Vault A");
  assert.equal(shortVaultName("Test USDC vault"), "Test USDC vault");
});
