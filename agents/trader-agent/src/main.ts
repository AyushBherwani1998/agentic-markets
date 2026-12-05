// JobHook trader agent (seller side, design doc sections 5.6 and 5.7).
//
//   pnpm --filter @jobhook/trader-agent start
//
// Env: see .env.example. The seller must be onboarded first (pnpm seller:onboard):
// the executor registry and resolver are derived from the seller key and name.

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { predictSellerContracts } from "@jobhook/seller-sdk";
import { signerFromEnv } from "@jobhook/seller-sdk/node";
import { createPublicClient, getAddress, http, isAddress, type Address } from "viem";
import { sepolia } from "viem/chains";
import type { ExecutorContext } from "./executor.ts";
import { AgentLogger } from "./logs.ts";
import { createAgentServer } from "./server.ts";
import { Store } from "./store.ts";

/** JobHookSubnameRegistrar on Sepolia (packages/contracts/deployments/sepolia/jobhook.eth.json). */
const BUYER_REGISTRAR: Address = "0x9fd40E89f4AA7D3384939355628B543a4f9407f1";

function optionalAddress(name: string): Address | undefined {
  const v = process.env[name];
  if (!v) return undefined;
  if (!isAddress(v)) throw new Error(`${name} is not an address`);
  return getAddress(v);
}

async function main() {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const label = (process.env.SELLER_ENS_NAME || "trader-agent").replace(/\.eth$/, "");
  const sellerName = `${label}.eth`;
  const transport = http(process.env.SEPOLIA_RPC_URL);
  const publicClient = createPublicClient({ chain: sepolia, transport });
  const signer = await signerFromEnv({ chain: sepolia, transport });
  if (!signer) throw new Error("Set TRADER_AGENT_PRIVATE_KEY, or SELLER_SIGNER=agent-wallet for the MetaMask Agent Wallet");

  const { executorRegistry, executorResolver } = await predictSellerContracts(publicClient, {
    seller: signer.address,
    name: sellerName,
    version: BigInt(process.env.SELLER_CONTRACTS_VERSION || 0),
  });
  for (const [what, a] of [["executor registry", executorRegistry], ["executor resolver", executorResolver]] as const) {
    const code = await publicClient.getCode({ address: a });
    if (!code || code === "0x") throw new Error(`${what} ${a} isn't deployed: run pnpm seller:onboard first`);
  }

  const store = await new Store(resolve(process.env.AGENT_STATE_PATH || ".data/trader-agent.json")).load();
  const appUrl = process.env.JOBHOOK_APP_URL || undefined;
  const log = new AgentLogger({
    seller: sellerName,
    signTypedData: signer.signTypedData,
    store,
    apiUrl: process.env.AGENT_LOGS_ENABLED === "false" ? undefined : appUrl,
  });

  const ctx: ExecutorContext = {
    publicClient,
    signer,
    sellerName,
    executorRegistry,
    executorResolver,
    buyerRegistrar: optionalAddress("BUYER_REGISTRAR_ADDRESS") ?? BUYER_REGISTRAR,
    jobMarket: optionalAddress("JOB_MARKET_ADDRESS"),
    appUrl,
    expiryGraceSeconds: BigInt(process.env.EXECUTOR_EXPIRY_GRACE_SECONDS || 2 * 24 * 60 * 60),
    executorTtlSeconds: BigInt(process.env.EXECUTOR_TTL_SECONDS || 365 * 24 * 60 * 60),
    store,
    log,
  };

  const port = Number(process.env.PORT || 8787);
  createAgentServer(ctx, { apiKey: process.env.AGENT_API_KEY || undefined, corsOrigin: process.env.CORS_ORIGIN || undefined }).listen(port, () => {
    void log.info(`${sellerName} trader agent online (${signer.address}, ${signer.kind}), ${store.all().length} executor(s) on file`);
    console.log(`  listening on http://localhost:${port}`);
    console.log(`  executor registry ${executorRegistry}, resolver ${executorResolver}`);
    if (!appUrl) console.log("  JOBHOOK_APP_URL not set: logs stay local, no jobhook.log record");
  });
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
