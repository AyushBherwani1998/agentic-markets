// JobHook yield agent: deposits into the configured ERC-4626 vault with the best rate, and
// manages mandates (keeps the buyer's position in the best vault over time).
//
//   pnpm --filter @jobhook/yield-agent start
//
// All of the protocol (executors, records, the kill switch, signed logs, the
// HTTP API, redeeming the buyer's delegation, settlement, mandate runs and fee
// collection) comes from @jobhook/seller-sdk/agent. This agent only brings its
// strategy. Env: see README.

import { existsSync } from "node:fs";
import { runSellerAgent } from "@jobhook/seller-sdk/agent";
import { bestYield, readVaults } from "./strategy.ts";

if (existsSync(".env")) process.loadEnvFile(".env");
process.env.SELLER_ENS_NAME ||= "yield-agent";

const num = (name: string) => {
  const v = process.env[name]?.trim();
  if (!v) return undefined;
  if (!/^\d+$/.test(v)) throw new Error(`${name} must be a whole number of basis points`);
  return Number(v);
};
const unknownApyBps = num("YIELD_UNKNOWN_APY_BPS") ?? null;

await runSellerAgent({
  strategy: bestYield({
    rebalanceBps: num("YIELD_REBALANCE_BPS"),
    vaults: (client, contracts) => readVaults(client, contracts, { unknownApyBps }),
  }),
});
