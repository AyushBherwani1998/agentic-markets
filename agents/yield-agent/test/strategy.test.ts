import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeDecision, type AcceptContext, type JobCall, type ManageContext, type Mandate, type Market, type Order } from "@jobhook/seller-sdk/agent";
import { decodeFunctionData, getAddress, parseAbi, type Address, type PublicClient } from "viem";
import { bestYield, pickVault, readVaults, type VaultInfo } from "../src/strategy.ts";

const USDC: Address = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const OTHER: Address = "0x00000000000000000000000000000000000000c4";
const A: Address = "0xB4e8e64D6f640BC4EaFd8043b9a1475d36A4f458";
const B: Address = "0xf1722Fa1A2440a079282708e105880C788c15B89";
const C: Address = "0x00000000000000000000000000000000000000c3";
const BUYER: Address = "0x00000000000000000000000000000000000000b1";

const vaultA: VaultInfo = { vault: A, name: "Demo Vault A", asset: USDC, apyBps: 450 };
const vaultB: VaultInfo = { vault: B, name: "Demo Vault B", asset: USDC, apyBps: 610 };
const vaultC: VaultInfo = { vault: C, name: "Other Vault", asset: OTHER, apyBps: 9_000 };

const order = {
  orderId: `0x${"11".repeat(32)}`,
  buyer: BUYER,
  executor: "0x00000000000000000000000000000000000000e1",
  executorName: "ayush.yield-agent.eth",
  label: "ayush",
  executorSalt: "0x01",
  termsHash: `0x${"22".repeat(32)}`,
  attachedAt: 0,
  terms: { outcome: 1, tokenIn: USDC, tokenOut: USDC, amountIn: 100_000_000n, minAmountOut: 99_999_999n, deadline: 10_000n },
} as const satisfies Order;

/** Each vault answering from `infos` (apyBps null: the vault has no apyBps()), and USDC's symbol/decimals. */
function fakeChain(infos: VaultInfo[]) {
  return {
    readContract: async ({ address, functionName }: { address: Address; functionName: string }) => {
      if (functionName === "symbol") return "USDC";
      if (functionName === "decimals") return 6;
      const v = infos.find((x) => x.vault === address);
      if (!v) throw new Error("no contract");
      if (functionName === "name") return v.name;
      if (functionName === "asset") return v.asset;
      if (functionName === "apyBps") {
        if (v.apyBps === null) throw new Error("no apyBps");
        return v.apyBps;
      }
      throw new Error(functionName);
    },
  } as unknown as PublicClient;
}

test("pickVault: the highest rate for the order's asset; other assets don't count", () => {
  assert.deepEqual(pickVault([vaultA, vaultB, vaultC], USDC), { best: vaultB, next: vaultA });
  assert.deepEqual(pickVault([vaultA], USDC), { best: vaultA, next: undefined });
  assert.equal(pickVault([vaultC], USDC), null);
  assert.equal(pickVault([vaultA, { ...vaultB, apyBps: 450 }], USDC)?.best, vaultA, "a tie keeps the first listed");
});

test("readVaults: the configured list (JOBHOOK_VAULTS), any ERC-4626; skips non-vaults, rate unknown without apyBps()", async () => {
  const plain: VaultInfo = { vault: C, name: "Plain 4626", asset: USDC, apyBps: null };
  const client = fakeChain([vaultA, vaultB, plain]);
  assert.deepEqual(await readVaults(client, { demoVaults: [A, B, "0x00000000000000000000000000000000000000dd"] }), [vaultA, vaultB]);
  assert.deepEqual(await readVaults(client, { demoVaults: [C] }), [plain]);
  assert.deepEqual(await readVaults(client, { demoVaults: [C] }, { unknownApyBps: 300 }), [{ ...plain, apyBps: 300 }]);
  assert.deepEqual(await readVaults(client, {}), []);
  // Unknown rates are never picked.
  assert.equal(pickVault([plain], USDC), null);
  assert.equal(pickVault([plain, vaultA], USDC)?.best, vaultA);
});

test("decide: deposits amountIn into the best vault for the buyer, and says why in the log", async () => {
  const market = { publicClient: fakeChain([vaultA, vaultB]), contracts: { demoVaults: [A, B] }, now: 0n, secondsLeft: 1_000n } as unknown as Market;
  const d = normalizeDecision(await bestYield().decide(order, market));
  assert.ok(d.fill);
  assert.equal(d.note, "Demo Vault B 6.10% vs Demo Vault A 4.50%: depositing 100 USDC");
  assert.equal(d.calls.length, 2);
  const erc20 = parseAbi(["function approve(address spender, uint256 amount)"]);
  const vault = parseAbi(["function deposit(uint256 assets, address receiver)"]);
  assert.equal(d.calls[0].target, USDC);
  assert.deepEqual(decodeFunctionData({ abi: erc20, data: d.calls[0].callData }).args, [getAddress(B), 100_000_000n]);
  assert.equal(d.calls[1].target, B);
  assert.deepEqual(decodeFunctionData({ abi: vault, data: d.calls[1].callData }).args, [100_000_000n, getAddress(BUYER)]);
});

test("yield only: takes outcome 1, and refuses orders a deposit can't serve", async () => {
  const s = bestYield({ vaults: async () => [vaultA, vaultB] });
  assert.deepEqual(s.outcomes, [1], "the runtime refuses outcome 0 at spawn and attach");
  assert.deepEqual(s.services, ["yield"]);
  const ctx = { now: 1_000n, publicClient: {}, sellerName: "yield-agent.eth", contracts: {} } as unknown as AcceptContext;
  const accept = (t: Partial<Order["terms"]>) => s.accept!({ buyer: BUYER, terms: { ...order.terms, ...t } }, ctx);
  assert.equal(await accept({}), undefined);
  assert.match(String(await accept({ deadline: 1_060n })), /120s/);
  assert.match(String(await accept({ tokenIn: OTHER })), /doesn't swap/);
  assert.match(String(await accept({ minAmountOut: 100_000_001n })), /above amountIn/);
  assert.match(String(await accept({ tokenIn: OTHER, tokenOut: OTHER })), /no configured vault/);
});

// ---------------------------------------------------------------------------------------
// Mandates
// ---------------------------------------------------------------------------------------

const MANDATE_ID = `0x${"cc".repeat(32)}` as const;
const mandate = (cap: bigint): Mandate => ({
  mandateId: MANDATE_ID,
  agentId: 7n,
  buyer: BUYER,
  executor: order.executor,
  executorName: order.executorName,
  label: "ayush",
  executorSalt: "0x01",
  delegationHash: `0x${"dd".repeat(32)}`,
  asset: USDC,
  cap,
  maxLoss: 10_000n,
  lossUsed: 0n,
  start: 0n,
  ends: 100_000n,
  minInterval: 60n,
  runs: 0,
  lastRun: 0n,
  attachedAt: 0,
});

/** Vaults, the buyer's shares in each (previewRedeem = shares * 2: 1 share = 2 USDC units) and idle USDC. */
function positionChain(infos: VaultInfo[], shares: Record<string, bigint>, idle: bigint) {
  const base = fakeChain(infos) as unknown as { readContract: (r: { address: Address; functionName: string }) => Promise<unknown> };
  return {
    readContract: async (r: { address: Address; functionName: string; args?: readonly unknown[] }) => {
      if (r.functionName === "balanceOf") return r.address === USDC ? idle : (shares[r.address] ?? 0n);
      if (r.functionName === "previewRedeem") return (r.args![0] as bigint) * 2n;
      return base.readContract(r);
    },
  } as unknown as PublicClient;
}

const vaultAbi = parseAbi([
  "function approve(address spender, uint256 amount)",
  "function deposit(uint256 assets, address receiver)",
  "function redeem(uint256 shares, address receiver, address owner)",
]);
const decode = (calls: JobCall[]) => calls.map((c) => ({ target: c.target, ...decodeFunctionData({ abi: vaultAbi, data: c.callData }) }));

async function manage(chain: PublicClient, cap: bigint, opts: Parameters<typeof bestYield>[0] = {}) {
  const notes: string[] = [];
  const ctx = { now: 1_000n, secondsLeft: 99_000n, publicClient: chain, contracts: { demoVaults: [A, B] }, note: (t: string) => notes.push(t) } as unknown as ManageContext;
  const calls = await bestYield(opts).manage!(mandate(cap), ctx);
  return { calls, notes };
}

test("manage, first run: deposits min(idle, cap) into the best vault", async () => {
  const { calls, notes } = await manage(positionChain([vaultA, vaultB], {}, 250_000_000n), 100_000_000n);
  assert.deepEqual(
    decode(calls!).map((c) => [c.target, c.functionName, c.args]),
    [
      [USDC, "approve", [getAddress(B), 100_000_000n]],
      [B, "deposit", [100_000_000n, getAddress(BUYER)]],
    ],
  );
  assert.match(notes[0], /depositing 100 USDC into Demo Vault B 6.10%/);
  // Less idle than the cap: all of it.
  const small = await manage(positionChain([vaultA, vaultB], {}, 40_000_000n), 100_000_000n);
  assert.equal(decode(small.calls!)[1].args[0], 40_000_000n);
});

test("manage: the whole position stays within cap (tops up only the room left), and holds when full", async () => {
  // 30M shares in B = 60M USDC managed; cap 100M: top up 40M.
  const topUp = await manage(positionChain([vaultA, vaultB], { [B]: 30_000_000n }, 500_000_000n), 100_000_000n);
  assert.equal(decode(topUp.calls!)[1].args[0], 40_000_000n);
  // Full: nothing to do.
  const full = await manage(positionChain([vaultA, vaultB], { [B]: 50_000_000n }, 500_000_000n), 100_000_000n);
  assert.equal(full.calls, null);
  assert.match(full.notes[0], /holding in Demo Vault B/);
  // Dust under the floor (0.01 USDC) isn't worth a run.
  const dust = await manage(positionChain([vaultA, vaultB], {}, 9_999n), 100_000_000n);
  assert.equal(dust.calls, null);
});

test("manage: rebalances out of a worse vault (gain >= 50 bps) in one batch: redeem all, deposit previewRedeem into the best", async () => {
  // 50M shares in A (4.50%) = 100M USDC; B pays 6.10% (+160 bps). Cap reached: no top-up.
  const r = await manage(positionChain([vaultA, vaultB], { [A]: 50_000_000n }, 70_000_000n), 100_000_000n);
  assert.deepEqual(
    decode(r.calls!).map((c) => [c.target, c.functionName, c.args]),
    [
      [A, "redeem", [50_000_000n, getAddress(BUYER), getAddress(BUYER)]],
      [USDC, "approve", [getAddress(B), 100_000_000n]],
      [B, "deposit", [100_000_000n, getAddress(BUYER)]],
    ],
  );
  assert.match(r.notes[0], /moving 100 USDC from Demo Vault A 4.50%.* into Demo Vault B 6.10%/);
  // A gain under the threshold: hold.
  const close: VaultInfo = { ...vaultA, apyBps: 580 };
  const hold = await manage(positionChain([close, vaultB], { [A]: 50_000_000n }, 70_000_000n), 100_000_000n);
  assert.equal(hold.calls, null);
  // Configurable threshold.
  const eager = await manage(positionChain([close, vaultB], { [A]: 50_000_000n }, 70_000_000n), 100_000_000n, { rebalanceBps: 25 });
  assert.equal(decode(eager.calls!)[0].functionName, "redeem");
});

test("manage: a vault with an unknown rate is never picked nor emptied; no rated vault means null", async () => {
  const plain: VaultInfo = { vault: A, name: "Plain 4626", asset: USDC, apyBps: null };
  const r = await manage(positionChain([plain, vaultB], { [A]: 10_000_000n }, 0n), 100_000_000n);
  assert.equal(r.calls, null, "the plain vault's position stays; there's nothing idle to top up");
  const none = await manage(positionChain([plain], {}, 100n), 100_000_000n);
  assert.equal(none.calls, null);
  assert.match(none.notes[0], /no configured vault with a known rate/);
});
