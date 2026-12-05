// node --test src/lib/jobhook/logs.test.mts
import assert from "node:assert/strict";
import { it } from "node:test";
import { LOG_WINDOW, logWindows } from "./logs.ts";

it("logWindows covers deploy → latest and ends at the 'latest' tag", () => {
  assert.deepEqual(logWindows(110n, 100n), [{ fromBlock: 100n, toBlock: "latest" }]);
  const w = logWindows(100n + LOG_WINDOW + 5n, 100n);
  assert.deepEqual(w, [
    { fromBlock: 100n, toBlock: 100n + LOG_WINDOW - 1n },
    { fromBlock: 100n + LOG_WINDOW, toBlock: "latest" },
  ]);
  assert.deepEqual(logWindows(99n, 100n), []);
});
