// JobHook trader agent: the reference seller (design doc sections 5.6 and 5.7).
//
//   pnpm agent:trader
//
// All of the protocol (executors, records, the kill switch, signed logs, the
// HTTP API and the fill loop) comes from @jobhook/seller-sdk/agent. This
// agent only brings its strategy. Env: see .env.example.

import { existsSync } from "node:fs";
import { jobPoolPriceFeed, runSellerAgent } from "@jobhook/seller-sdk/agent";
import { patientLimit } from "./strategy.ts";

if (existsSync(".env")) process.loadEnvFile(".env");
process.env.SELLER_ENS_NAME ||= "trader-agent";

await runSellerAgent({
  strategy: patientLimit({
    improveBps: BigInt(process.env.IMPROVE_BPS || 30),
    finalSeconds: BigInt(process.env.FINAL_SECONDS || 600),
  }),
  // What the order's amountIn gets from its job pool right now (StateView + v4 swap math).
  priceFeed: jobPoolPriceFeed(),
});
