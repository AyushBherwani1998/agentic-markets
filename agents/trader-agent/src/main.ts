// JobHook trader agent (FairFill): best-execution swaps with patient-limit timing.
//
//   pnpm agent:trader
//
// All of the protocol (executors, records, the kill switch, signed logs, the
// HTTP API, redeeming the buyer's delegation, and settlement) comes from
// @jobhook/seller-sdk/agent. This agent only brings its strategy. Env: see README.

import { existsSync } from "node:fs";
import { bestRoutePriceFeed, parsePoolList, runSellerAgent } from "@jobhook/seller-sdk/agent";
import { patientLimit } from "./strategy.ts";

if (existsSync(".env")) process.loadEnvFile(".env");
process.env.SELLER_ENS_NAME ||= "trader-agent";

// Extra v4 pools to quote besides the Sepolia defaults: "tokenA:tokenB:fee:tickSpacing[:hooks];…"
const routes = { extraCandidates: parsePoolList(process.env.SWAP_EXTRA_POOLS) };

await runSellerAgent({
  strategy: patientLimit({
    improveBps: BigInt(process.env.IMPROVE_BPS || 30),
    finalSeconds: BigInt(process.env.FINAL_SECONDS || 600),
    routes,
  }),
  // market.quote(): the best venue's output right now (V4Quoter across the candidate pools).
  priceFeed: bestRoutePriceFeed(routes),
});
