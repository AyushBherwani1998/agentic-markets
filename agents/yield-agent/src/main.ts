// JobHook yield agent: deposits into the approved vault with the best rate.
//
//   pnpm --filter @jobhook/yield-agent start
//
// All of the protocol (executors, records, the kill switch, signed logs, the
// HTTP API, redeeming the buyer's delegation, and settlement) comes from
// @jobhook/seller-sdk/agent. This agent only brings its strategy. Env: see README.

import { existsSync } from "node:fs";
import { runSellerAgent } from "@jobhook/seller-sdk/agent";
import { bestYield } from "./strategy.ts";

if (existsSync(".env")) process.loadEnvFile(".env");
process.env.SELLER_ENS_NAME ||= "yield-agent";

await runSellerAgent({ strategy: bestYield() });
