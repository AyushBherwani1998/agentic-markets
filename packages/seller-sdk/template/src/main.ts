// __NAME__: a JobHook seller agent.
//
//   pnpm --filter @jobhook/__NAME__ start
//
// The runtime does the protocol: per-buyer executors with ENSv2 subnames, the
// buyer's kill switch, jobhook.* records, signed activity logs, the HTTP API
// and the fill loop. This file only picks the strategy (and, optionally, a
// price feed). Env: see .env.example.

import { runSellerAgent } from "@jobhook/seller-sdk/agent";
import { strategy } from "./strategy.ts";

await runSellerAgent({
  strategy,
  // priceFeed: async (terms, publicClient) => …,  // what market.quote() returns
});
