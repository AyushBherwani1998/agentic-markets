import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decodeDelegations } from "@metamask/smart-accounts-kit/utils";
import {
  decodeAbiParameters,
  decodeFunctionData,
  encodeAbiParameters,
  encodeErrorResult,
  encodeFunctionData,
  getAddress,
  parseAbi,
  RawContractError,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { delegationManagerAbi, demoVaultAbi, erc20Abi, jobMarketAbi, jobSwapAdapterAbi, permissionedResolverAbi } from "../src/abis.ts";
import { swapCalls, vaultDepositCalls, type PoolKey } from "../src/agent/calls.ts";
import type { StoredDelegation } from "../src/agent/delegation.ts";
import type { ExecutorContext } from "../src/agent/executor.ts";
import { BATCH_MODE, buildRedeemCall, delegationManagerFor, FillNotPossible } from "../src/agent/filler.ts";
import { Store, type ExecutorRecord } from "../src/agent/store.ts";
import type { Filler, Order, Strategy } from "../src/agent/strategy.ts";
import { termsHash, type OrderTerms } from "../src/agent/terms.ts";
import { isPriceOffAverage, PRICE_OFF_AVERAGE_SELECTOR, Watcher } from "../src/agent/watcher.ts";

const USDC: Address = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const MARKET: Address = "0xF16F21b9F34665Dc6f91f3cd312421881ba87DdC";
const ADAPTER: Address = "0x2939a3a240eC10eB5aBd8cf5d8EbaEF3A6EBDD62";
const VAULT: Address = "0xB4e8e64D6f640BC4EaFd8043b9a1475d36A4f458";
const BUYER: Address = "0x00000000000000000000000000000000000000b1";
const EXECUTOR: Address = "0x00000000000000000000000000000000000000e1";
const DM: Address = "0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3";
const ORDER: Hex = `0x${"aa".repeat(32)}`;
const delegation: StoredDelegation = {
  delegate: EXECUTOR,
  delegator: BUYER,
  authority: `0x${"ff".repeat(32)}`,
  caveats: [{ enforcer: "0x04658B29F6b82ed55274221a06Fc97D318E25416", terms: `0x${"00".repeat(31)}01`, args: "0x" }],
  salt: "0x07",
  signature: `0x${"11".repeat(65)}`,
};
const terms: OrderTerms = { outcome: 0, tokenIn: USDC, tokenOut: zeroAddress, amountIn: 2_000_000n, minAmountOut: 1_000n, deadline: 10_000n };
const order: Order = {
  orderId: ORDER,
  buyer: BUYER,
  executor: EXECUTOR,
  executorName: "ayush.fairfill.eth",
  label: "ayush",
  executorSalt: "0x01",
  delegation,
  terms,
  termsHash: termsHash(terms),
  attachedAt: 0,
};
const venue: PoolKey = { currency0: zeroAddress, currency1: USDC, fee: 1500, tickSpacing: 30, hooks: zeroAddress };
const swap = swapCalls({ tokenIn: USDC, amountIn: 2_000_000n, poolKey: venue, zeroForOne: false, minOut: 1_000n, adapter: ADAPTER });

test("swapCalls: approve the adapter for amountIn, then swapExactIn on the chosen pool", () => {
  assert.equal(swap.length, 2);
  assert.equal(swap[0].target, USDC);
  assert.equal(swap[0].value, 0n);
  assert.deepEqual(decodeFunctionData({ abi: erc20Abi, data: swap[0].callData }).args, [ADAPTER, 2_000_000n]);
  assert.equal(swap[1].target, ADAPTER);
  const s = decodeFunctionData({ abi: jobSwapAdapterAbi, data: swap[1].callData });
  assert.equal(s.functionName, "swapExactIn");
  assert.deepEqual(s.args, [venue, false, 2_000_000n, 1_000n, "0x"]);
  // tokenIn must be the pool's input side.
  assert.throws(() => swapCalls({ tokenIn: USDC, amountIn: 1n, poolKey: venue, zeroForOne: true, minOut: 0n, adapter: ADAPTER }), /input side/);
  // Without an adapter argument, the deployed Sepolia JobSwapAdapter; never address(0).
  const dflt = swapCalls({ tokenIn: USDC, amountIn: 1n, poolKey: venue, zeroForOne: false, minOut: 0n });
  assert.equal(dflt[1].target, "0x4F8089468AAb6545C4E6D3a572b1D4C3fA4e5441");
  assert.throws(() => swapCalls({ tokenIn: USDC, amountIn: 1n, poolKey: venue, zeroForOne: false, minOut: 0n, adapter: "0x0000000000000000000000000000000000000000" }), /JOBHOOK_SWAP_ADAPTER/);
});

test("vaultDepositCalls: approve the vault, then deposit(amount, receiver = the buyer)", () => {
  const calls = vaultDepositCalls({ vault: VAULT, asset: USDC, amount: 100_000_000n, receiver: BUYER });
  assert.deepEqual(decodeFunctionData({ abi: erc20Abi, data: calls[0].callData }).args, [VAULT, 100_000_000n]);
  assert.equal(calls[1].target, VAULT);
  assert.deepEqual(decodeFunctionData({ abi: demoVaultAbi, data: calls[1].callData }).args, [100_000_000n, getAddress(BUYER)]);
});

test("buildRedeemCall: redeemDelegations([[buyer delegation]], [BATCH], [abi.encode(Execution[])]) as in JobFlowFork.t.sol", () => {
  assert.equal(delegationManagerFor(11155111), DM);
  assert.equal(BATCH_MODE, `0x01${"00".repeat(31)}`, "bytes32(uint256(1) << 248)");
  const call = buildRedeemCall(order, swap);
  assert.equal(call.to, DM);
  const { functionName, args } = decodeFunctionData({ abi: delegationManagerAbi, data: call.data });
  assert.equal(functionName, "redeemDelegations");
  const [contexts, modes, executions] = args;
  assert.equal(contexts.length, 1);
  const [d] = decodeDelegations(contexts[0]);
  assert.equal(d.delegate.toLowerCase(), EXECUTOR.toLowerCase());
  assert.equal(d.delegator.toLowerCase(), BUYER.toLowerCase());
  assert.equal(d.signature, delegation.signature);
  assert.deepEqual(modes, [BATCH_MODE]);
  // Independent encoding of Solidity's abi.encode(Execution[]) (struct Execution {address target; uint256 value; bytes callData;}).
  const executionType = [{ type: "tuple[]", components: [{ type: "address", name: "target" }, { type: "uint256", name: "value" }, { type: "bytes", name: "callData" }] }] as const;
  const expected = encodeAbiParameters(executionType, [
    [
      { target: USDC, value: 0n, callData: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [ADAPTER, 2_000_000n] }) },
      { target: ADAPTER, value: 0n, callData: encodeFunctionData({ abi: jobSwapAdapterAbi, functionName: "swapExactIn", args: [venue, false, 2_000_000n, 1_000n, "0x"] }) },
    ],
  ]);
  assert.equal(executions[0], expected);
  // A single call is still batch-encoded (the mode says batch).
  const one = decodeFunctionData({ abi: delegationManagerAbi, data: buildRedeemCall(order, [swap[1]]).data }).args[2][0];
  assert.equal(decodeAbiParameters(executionType, one)[0].length, 1);
});

test("buildRedeemCall refuses what can't work: no delegation, wrong delegate or delegator, ETH value, no calls", () => {
  assert.throws(() => buildRedeemCall({ ...order, delegation: undefined }, swap), FillNotPossible);
  assert.throws(() => buildRedeemCall({ ...order, delegation: { ...delegation, delegate: MARKET } }, swap), /not the order's executor/);
  assert.throws(() => buildRedeemCall({ ...order, delegation: { ...delegation, delegator: EXECUTOR } }, swap), /not the buyer/);
  assert.throws(() => buildRedeemCall(order, [{ ...swap[1], value: 1n }]), /ETH/);
  assert.throws(() => buildRedeemCall(order, []), /no calls/);
});

const wrappedErrors = parseAbi([
  "error PriceOffAverage(uint160 price, uint160 average)",
  "error WrappedError(address target, bytes4 selector, bytes reason, bytes details)",
]);
const priceOff = encodeErrorResult({ abi: wrappedErrors, errorName: "PriceOffAverage", args: [5n, 7n] });
const wrapped = encodeErrorResult({ abi: wrappedErrors, errorName: "WrappedError", args: [ADAPTER, "0x575e24b4", priceOff, "0x"] });

test("isPriceOffAverage: JobHook's front-run guard, bare or wrapped by the PoolManager", () => {
  assert.equal(priceOff.slice(0, 10), PRICE_OFF_AVERAGE_SELECTOR);
  assert.ok(isPriceOffAverage(new RawContractError({ data: priceOff })));
  assert.ok(isPriceOffAverage(new RawContractError({ data: wrapped })));
  assert.ok(!isPriceOffAverage(new RawContractError({ data: "0x12345678" })));
  assert.ok(!isPriceOffAverage(new Error("nonce too low")));
});

/**
 * A fake chain at `now` with JobMarket's view of the order, recording the seller's transactions
 * (resolver record writes, settle, claim) and log lines.
 */
async function fakeAgent(
  chainOrder: { status: number; challengeEnds?: bigint; fee?: bigint },
  local: "waiting" | "filled",
  opts: { claimable?: bigint; settleCall?: () => Promise<unknown>; terms?: OrderTerms } = {},
) {
  const t = opts.terms ?? terms;
  const store = await new Store(join(await mkdtemp(join(tmpdir(), "fill-")), "s.json")).load();
  await store.putTerms(t);
  const rec: ExecutorRecord = {
    label: "ayush", name: "ayush.fairfill.eth", buyer: BUYER, executor: EXECUTOR, salt: "0x01",
    generation: 0, expiry: "99999", tokenId: "1", status: "active", lastTermsHash: termsHash(t), createdAt: 0,
    orders: { [ORDER]: { status: local, termsHash: termsHash(t), delegation, delegationHash: "0x01", attachedAt: 0 } },
  };
  await store.put(rec);
  const sent: string[] = [];
  const logs: string[] = [];
  const reads: { functionName: string; args?: readonly unknown[] }[] = [];
  const log = (level: string) => async (m: string) => void logs.push(`${level} ${m}`);
  const ctx = {
    publicClient: {
      getBlock: async () => ({ timestamp: 5_000n }),
      waitForTransactionReceipt: async () => ({ status: "success" }),
      call: opts.settleCall ?? (async () => ({ data: "0x" })),
      readContract: async (r: { functionName: string; args?: readonly unknown[] }) => {
        reads.push(r);
        return r.functionName === "getOrder"
          ? { status: chainOrder.status, challengeEnds: chainOrder.challengeEnds ?? 0n, fee: chainOrder.fee ?? 100_000n }
          : (opts.claimable ?? 0n);
      },
    },
    signer: {
      address: "0x00000000000000000000000000000000000000a1",
      sendTransaction: async ({ to, data }: { to: Address; data: Hex }) => {
        if (to === MARKET) {
          const d = decodeFunctionData({ abi: jobMarketAbi, data });
          sent.push(d.functionName === "claim" ? `claim ${d.args[0]}` : d.functionName);
        } else {
          for (const c of decodeFunctionData({ abi: permissionedResolverAbi, data }).args[0] as Hex[]) {
            const inner = decodeFunctionData({ abi: permissionedResolverAbi, data: c });
            if (inner.functionName === "setText") sent.push(`${inner.args[1]}=${inner.args[2]}`);
          }
        }
        return `0x${"cd".repeat(32)}`;
      },
    },
    sellerName: "fairfill.eth",
    executorResolver: "0x00000000000000000000000000000000000000f1",
    jobMarket: MARKET,
    store,
    log: { info: log("info"), action: log("action"), warn: log("warn"), error: log("error") },
  } as unknown as ExecutorContext;
  return { ctx, store, sent, logs, reads };
}

const always: Strategy = { name: "s", decide: () => ({ fill: true, calls: swap }) };

test("watcher: an order cancelled on JobMarket is dropped without asking the strategy", async () => {
  const { ctx, store, sent, logs } = await fakeAgent({ status: 5 }, "waiting");
  let asked = false;
  await new Watcher(ctx, { strategy: { name: "s", decide: () => ((asked = true), false) } }).tick();
  assert.equal(asked, false);
  assert.equal(store.executor("ayush")!.orders[ORDER].status, "cancelled");
  assert.ok(sent.includes(`jobhook.order.${ORDER}.status=cancelled`));
  assert.ok(logs.some((l) => l.includes("is cancelled on JobMarket")));
});

test("watcher: the filler gets the order (executor salt, signed delegation) and the strategy's calls", async () => {
  const { ctx, store } = await fakeAgent({ status: 1 }, "waiting");
  let got: { o: Order; calls: unknown[] } | undefined;
  const filler: Filler = { fill: async (o, calls) => ((got = { o, calls }), { txHash: `0x${"ef".repeat(32)}`, amountOut: 1_500n }) };
  await new Watcher(ctx, { strategy: always, filler }).tick();
  assert.equal(got?.o.executorSalt, "0x01");
  assert.equal(got?.o.delegation?.signature, delegation.signature);
  assert.deepEqual(got?.calls, swap);
  assert.equal(store.executor("ayush")!.orders[ORDER].status, "filled");
});

test("watcher: a fill that can't be sent warns once and writes no reverted record", async () => {
  const { ctx, sent, logs } = await fakeAgent({ status: 1 }, "waiting");
  const filler: Filler = { fill: async () => Promise.reject(new FillNotPossible("no signed delegation")) };
  const w = new Watcher(ctx, { strategy: always, filler });
  await w.tick();
  await w.tick();
  assert.equal(logs.filter((l) => l.includes("Can't fill")).length, 1);
  assert.ok(!sent.some((x) => x.includes("reverted")));
});

test("watcher: an order with an outcome the strategy doesn't take is never executed", async () => {
  const vaultTerms: OrderTerms = { ...terms, outcome: 1, tokenOut: USDC };
  const { ctx, logs } = await fakeAgent({ status: 1 }, "waiting", { terms: vaultTerms });
  let fills = 0;
  const filler: Filler = { fill: async () => (fills++, { txHash: `0x${"ef".repeat(32)}` }) };
  const w = new Watcher(ctx, { strategy: always, filler });
  await w.tick();
  await w.tick();
  assert.equal(fills, 0);
  assert.equal(logs.filter((l) => l.includes("doesn't take outcome 1")).length, 1);
});

test("settle pass: waits for the challenge window, then settles; claims USDC only when some is claimable", async () => {
  const early = await fakeAgent({ status: 2, challengeEnds: 9_000n }, "filled");
  await new Watcher(early.ctx, { strategy: always }).tick();
  assert.deepEqual(early.sent, []);

  const due = await fakeAgent({ status: 2, challengeEnds: 4_000n, fee: 100_000n }, "filled");
  await new Watcher(due.ctx, { strategy: always }).tick();
  assert.deepEqual(due.sent.filter((x) => !x.startsWith("jobhook")), ["settle"], "nothing claimable: no claim");
  assert.equal(due.store.executor("ayush")!.orders[ORDER].status, "settled");
  assert.ok(due.sent.includes(`jobhook.order.${ORDER}.status=settled fee 100000`));
  const claimRead = due.reads.find((r) => r.functionName === "claimable");
  assert.deepEqual(claimRead?.args, [USDC, "0x00000000000000000000000000000000000000a1"], "claimable(USDC, seller)");

  const leftover = await fakeAgent({ status: 2, challengeEnds: 4_000n }, "filled", { claimable: 1_234n });
  await new Watcher(leftover.ctx, { strategy: always }).tick();
  assert.deepEqual(leftover.sent.filter((x) => !x.startsWith("jobhook")), ["settle", `claim ${USDC}`]);
});

test("settle pass: a front-run revenue buy (PriceOffAverage) sends nothing, warns once, and retries later", async () => {
  let attempts = 0;
  const { ctx, sent, logs, store } = await fakeAgent({ status: 2, challengeEnds: 4_000n }, "filled", {
    settleCall: async () => {
      attempts++;
      throw new RawContractError({ data: wrapped });
    },
  });
  const w = new Watcher(ctx, { strategy: { ...always, pollMs: 0 } });
  await w.tick();
  await w.tick();
  assert.equal(attempts, 2, "retried on the next tick");
  assert.deepEqual(sent, [], "no transaction while the guard refuses");
  assert.equal(logs.filter((l) => l.includes("off its recent average")).length, 1);
  assert.equal(store.executor("ayush")!.orders[ORDER].status, "filled");
});

test("settle pass: an order someone else settled is just recorded", async () => {
  const { ctx, store, sent } = await fakeAgent({ status: 3 }, "filled");
  await new Watcher(ctx, { strategy: always }).tick();
  assert.ok(!sent.includes("settle"));
  assert.equal(store.executor("ayush")!.orders[ORDER].status, "settled");
});
