// node --test src/lib/jobhook/contracts.test.mts   (Node >= 22.18, type stripping)
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hashDelegation } from "@metamask/smart-accounts-kit/utils";
import { jobhookContracts, orderDelegation, type OrderDelegation } from "./contracts.ts";

const BUYER = "0x00000000000000000000000000000000000000B1";
const USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const pad = (hex: string) => hex.toLowerCase().replace(/^0x/, "").padStart(64, "0");

describe("orderDelegation", () => {
  const d = orderDelegation({ buyer: BUYER, token: USDC, amount: 100_300_000n, deadline: 1_800_000_000n, salt: "0x07" });

  it("delegates from the buyer to JobRouter at the root", () => {
    assert.equal(d.delegate, jobhookContracts.jobRouter);
    assert.equal(d.delegator, BUYER);
    assert.equal(d.authority, `0x${"f".repeat(64)}`);
    assert.equal(d.signature, "0x");
  });

  it("uses the enforcers and terms the Sepolia fork test proved (JobFlowFork.t.sol _caveats)", () => {
    const router = jobhookContracts.jobRouter.toLowerCase().slice(2);
    assert.deepEqual(
      d.caveats.map((c) => [c.enforcer, c.terms, c.args]),
      [
        ["0x7F20f61b1f09b08D970938F6fa563634d65c4EeB", USDC.toLowerCase(), "0x"],
        ["0x2c21fD0Cb9DC8445CB3fb0DC5E7Bb0Aca01842B5", "0xa9059cbb", "0x"],
        ["0xc2b0d624c1c4319760C96503BA27C347F3260f55", `0x${pad("4")}${pad(router)}`, "0x"],
        ["0xf100b0819427117EcF76Ed94B358B1A5b5C6D2Fc", `${USDC.toLowerCase()}${pad((100_300_000).toString(16))}`, "0x"],
        ["0x1046bb45C8d673d4ea75321280DB34899413c069", `0x${"0".repeat(32)}${(1_800_000_000).toString(16).padStart(32, "0")}`, "0x"],
        ["0x04658B29F6b82ed55274221a06Fc97D318E25416", `0x${pad("1")}`, "0x"],
        ["0xE144b0b2618071B4E56f746313528a669c7E65c5", `0x${router}`, "0x"],
      ],
    );
  });

  it("hashes the same after a JSON round trip (what the agent stores)", () => {
    const signed = { ...d, signature: `0x${"11".repeat(65)}` as const };
    assert.equal(hashDelegation(JSON.parse(JSON.stringify(signed))), hashDelegation(signed));
  });
});

describe("hashDelegation", () => {
  it("matches DelegationManager.getDelegationHash on Sepolia (vector read from the live contract)", () => {
    const d: OrderDelegation = {
      delegate: "0xa270abC65439e2fE646f0d7fca2811c716384a48",
      delegator: "0x00000000000000000000000000000000000000b1",
      authority: `0x${"f".repeat(64)}`,
      caveats: [{ enforcer: "0x04658B29F6b82ed55274221a06Fc97D318E25416", terms: `0x${pad("1")}`, args: "0x" }],
      salt: "0x07",
      signature: "0x",
    };
    assert.equal(hashDelegation(d), "0x39a8afcf6c7ec57f64e798ef455d880f052979eacced4d1151022fc5cb2c6c6c");
  });
});
