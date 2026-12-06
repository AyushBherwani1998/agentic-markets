// node --test src/lib/jobhook/setup.test.mts
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatElapsed, SETUP_CAP, setupPercent, setupPhase } from "./setup.ts";

describe("setupPercent", () => {
  it("starts empty and never fills while waiting", () => {
    assert.equal(setupPercent(0), 0);
    assert.equal(setupPercent(-3), 0);
    assert.equal(setupPercent(Number.NaN), 0);
    assert.ok(setupPercent(4) > 0 && setupPercent(4) < 30);
    assert.ok(setupPercent(600) <= SETUP_CAP);
  });
  it("only grows", () => {
    let last = 0;
    for (let s = 0; s <= 120; s += 0.25) {
      const p = setupPercent(s);
      assert.ok(p >= last);
      last = p;
    }
  });
});

describe("setupPhase", () => {
  it("moves through the steps by elapsed time", () => {
    assert.match(setupPhase("fairfill.eth", 1), /^Checking fairfill\.eth/);
    assert.match(setupPhase("fairfill.eth", 10), /registering/);
    assert.match(setupPhase("fairfill.eth", 30), /confirm/);
  });
});

describe("formatElapsed", () => {
  it("shows minutes and seconds", () => {
    assert.equal(formatElapsed(4.7), "0:04");
    assert.equal(formatElapsed(92), "1:32");
    assert.equal(formatElapsed(-1), "0:00");
  });
});
