// node --test src/lib/jobhook/contracts.test.mts   (Node >= 22.18, type stripping)
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hashDelegation } from "@metamask/smart-accounts-kit/utils";
import type { OrderDelegation, OrderTerms } from "./contracts.ts";

// Addresses come from NEXT_PUBLIC_* overrides (else the Sepolia deployment), so set them before the
// module loads: a known enforcer, and JobMarket at the zero address to exercise requireDeployed.
// node --test runs each file in its own process.
const ENFORCER = "0x93FeD7e641e27C7B62ceef89cEee42ccf3be893f";
process.env.NEXT_PUBLIC_JOB_MARKET_ENFORCER = ENFORCER;
process.env.NEXT_PUBLIC_JOB_MARKET = "0x0000000000000000000000000000000000000000";
const { hireDelegation, hasMarketCaveat, hasMandateCaveat, mandateDelegation, termsHash, requireDeployed, JobHookNotDeployedError, OUTCOME } =
  await import("./contracts.ts");

const BUYER = "0x00000000000000000000000000000000000000b1";
const EXECUTOR = "0x00000000000000000000000000000000000000e1";
const USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const WETH = "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14";
const ETH = "0x0000000000000000000000000000000000000000";
const hex = (a: string) => a.toLowerCase().replace(/^0x/, "");
const pad = (v: bigint | string) => (typeof v === "bigint" ? v.toString(16) : hex(v)).padStart(64, "0");

// Sepolia, Delegation Framework v1.3 (packages/contracts/script/base/JobHookSepolia.sol)
const ERC20_BALANCE_CHANGE = "0xcdF6aB796408598Cea671d79506d7D48E97a5437";
const NATIVE_BALANCE_CHANGE = "0xbD7B277507723490Cd50b12EaaFe87C616be6880";
const TIMESTAMP = "0x1046bb45C8d673d4ea75321280DB34899413c069";
const LIMITED_CALLS = "0x04658B29F6b82ed55274221a06Fc97D318E25416";
const REDEEMER = "0xE144b0b2618071B4E56f746313528a669c7E65c5";

const terms = (over: Partial<OrderTerms> = {}): OrderTerms => ({
  outcome: OUTCOME.Balance,
  tokenIn: USDC,
  tokenOut: WETH,
  amountIn: 100_000_000n,
  minAmountOut: 30_000_000_000_000_000n,
  deadline: 1_800_000_000n,
  ...over,
});
const deadlineTerms = `0x${"0".repeat(32)}${(1_800_000_000).toString(16).padStart(32, "0")}`;

describe("hireDelegation (docs/design-v2.md section 3)", () => {
  it("delegates from the buyer to its executor at the root", () => {
    const d = hireDelegation({ buyer: BUYER, executor: EXECUTOR, terms: terms(), salt: "0x07" });
    assert.equal(d.delegate.toLowerCase(), EXECUTOR);
    assert.equal(d.delegator.toLowerCase(), BUYER);
    assert.equal(d.authority, `0x${"f".repeat(64)}`);
    assert.equal(d.signature, "0x");
    assert.equal(hasMarketCaveat(d), true);
  });

  it("Balance, ERC-20 out: market, spend cap, receive floor, deadline, once, executor only", () => {
    const d = hireDelegation({ buyer: BUYER, executor: EXECUTOR, terms: terms(), salt: "0x07" });
    assert.deepEqual(
      d.caveats.map((c) => [c.enforcer, c.terms, c.args]),
      [
        [ENFORCER, "0x", "0x"],
        [ERC20_BALANCE_CHANGE, `0x01${hex(USDC)}${hex(BUYER)}${pad(100_000_000n)}`, "0x"],
        [ERC20_BALANCE_CHANGE, `0x00${hex(WETH)}${hex(BUYER)}${pad(30_000_000_000_000_000n)}`, "0x"],
        [TIMESTAMP, deadlineTerms, "0x"],
        [LIMITED_CALLS, `0x${pad(1n)}`, "0x"],
        [REDEEMER, `0x${hex(EXECUTOR)}`, "0x"],
      ],
    );
    // The spend cap is the design doc's 73 bytes: 1 + 20 + 20 + 32.
    assert.equal((d.caveats[1].terms.length - 2) / 2, 73);
  });

  it("Balance, native ETH out: NativeBalanceChange 0x00 ‖ buyer ‖ min (53 bytes)", () => {
    const d = hireDelegation({ buyer: BUYER, executor: EXECUTOR, terms: terms({ tokenOut: ETH }), salt: "0x07" });
    const c = d.caveats[2];
    assert.equal(c.enforcer, NATIVE_BALANCE_CHANGE);
    assert.equal(c.terms, `0x00${hex(BUYER)}${pad(30_000_000_000_000_000n)}`);
    assert.equal((c.terms.length - 2) / 2, 53);
  });

  it("VaultValue: no increase caveat (the vault value is measured by JobMarketEnforcer)", () => {
    const d = hireDelegation({
      buyer: BUYER,
      executor: EXECUTOR,
      terms: terms({ outcome: OUTCOME.VaultValue, tokenOut: USDC, minAmountOut: 99_900_000n }),
      salt: "0x07",
    });
    assert.deepEqual(
      d.caveats.map((c) => c.enforcer),
      [ENFORCER, ERC20_BALANCE_CHANGE, TIMESTAMP, LIMITED_CALLS, REDEEMER],
    );
  });

  it("hashes the same after a JSON round trip (what the agent stores)", () => {
    const d = hireDelegation({ buyer: BUYER, executor: EXECUTOR, terms: terms(), salt: "0x07" });
    const signed = { ...d, signature: `0x${"11".repeat(65)}` as const };
    assert.equal(hashDelegation(JSON.parse(JSON.stringify(signed))), hashDelegation(signed));
  });
});

describe("mandateDelegation (JobFlowFork.t.sol test_fork_mandateManagesThePositionOverTime)", () => {
  const ENDS = 1_800_086_400n;
  const mandate = () =>
    mandateDelegation({ buyer: BUYER, executor: EXECUTOR, terms: { asset: USDC, cap: 100_000_000n, ends: ENDS }, salt: "0x07" });

  it("delegates from the buyer to its executor at the root", () => {
    const d = mandate();
    assert.equal(d.delegate.toLowerCase(), EXECUTOR);
    assert.equal(d.delegator.toLowerCase(), BUYER);
    assert.equal(d.authority, `0x${"f".repeat(64)}`);
    assert.equal(d.signature, "0x");
  });

  it("enforcer 0x01, per-run cap 0x01 ‖ asset ‖ buyer ‖ cap (73 bytes), Timestamp(0, ends), Redeemer; no LimitedCalls", () => {
    const d = mandate();
    assert.deepEqual(
      d.caveats.map((c) => [c.enforcer, c.terms, c.args]),
      [
        [ENFORCER, "0x01", "0x"],
        [ERC20_BALANCE_CHANGE, `0x01${hex(USDC)}${hex(BUYER)}${pad(100_000_000n)}`, "0x"],
        [TIMESTAMP, `0x${"0".repeat(32)}${ENDS.toString(16).padStart(32, "0")}`, "0x"],
        [REDEEMER, `0x${hex(EXECUTOR)}`, "0x"],
      ],
    );
    assert.equal((d.caveats[1].terms.length - 2) / 2, 73);
    assert.ok(!d.caveats.some((c) => c.enforcer === LIMITED_CALLS));
  });

  it("is told apart from an order delegation by the enforcer terms", () => {
    const order = hireDelegation({ buyer: BUYER, executor: EXECUTOR, terms: terms(), salt: "0x07" });
    assert.equal(hasMandateCaveat(mandate()), true);
    assert.equal(hasMarketCaveat(mandate()), true);
    assert.equal(hasMandateCaveat(order), false);
    assert.equal(hasMandateCaveat({ caveats: [{ enforcer: ENFORCER, terms: "0x02", args: "0x" }] }), false);
    assert.equal(hasMandateCaveat({ caveats: [{ enforcer: ERC20_BALANCE_CHANGE, terms: "0x01", args: "0x" }] }), false);
  });

  it("hashes the same after a JSON round trip, and differently from the order delegation", () => {
    const signed = { ...mandate(), signature: `0x${"11".repeat(65)}` as const };
    assert.equal(hashDelegation(JSON.parse(JSON.stringify(signed))), hashDelegation(signed));
    const order = hireDelegation({ buyer: BUYER, executor: EXECUTOR, terms: terms(), salt: "0x07" });
    assert.notEqual(hashDelegation(signed), hashDelegation(order));
  });
});

describe("termsHash", () => {
  it("matches the design doc's vector (outcome 0, USDC → WETH, 100 USDC, 0.03 WETH, deadline 1.8e9)", () => {
    assert.equal(termsHash(terms()), "0x0f9a0984c12a945d8770dde28f3fd04739012de4bbe88a54d63059b7a4e342b2");
  });

  it("includes the outcome", () => {
    assert.notEqual(termsHash(terms({ outcome: OUTCOME.VaultValue })), termsHash(terms()));
  });
});

describe("requireDeployed", () => {
  it("names the missing addresses instead of calling the zero address", () => {
    requireDeployed("jobMarketEnforcer");
    assert.throws(() => requireDeployed("jobMarket", "jobMarketEnforcer"), (e: unknown) => {
      assert.ok(e instanceof JobHookNotDeployedError);
      assert.match((e as Error).message, /JobHook v2 isn't deployed yet \(no address for NEXT_PUBLIC_JOB_MARKET\)/);
      return true;
    });
  });
});

describe("hashDelegation", () => {
  it("matches DelegationManager.getDelegationHash on Sepolia (vector read from the live contract)", () => {
    const d: OrderDelegation = {
      delegate: "0xa270abC65439e2fE646f0d7fca2811c716384a48",
      delegator: "0x00000000000000000000000000000000000000b1",
      authority: `0x${"f".repeat(64)}`,
      caveats: [{ enforcer: "0x04658B29F6b82ed55274221a06Fc97D318E25416", terms: `0x${pad(1n)}`, args: "0x" }],
      salt: "0x07",
      signature: "0x",
    };
    assert.equal(hashDelegation(d), "0x39a8afcf6c7ec57f64e798ef455d880f052979eacced4d1151022fc5cb2c6c6c");
  });
});
