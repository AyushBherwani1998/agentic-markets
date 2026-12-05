// @jobhook/seller-sdk/agent: the JobHook seller runtime (Node only).
//
//   import { runSellerAgent } from "@jobhook/seller-sdk/agent";
//   runSellerAgent({ strategy: { name: "asap", shouldFill: () => true } });
//
// A seller writes a Strategy; this provides everything else a JobHook seller
// must do the same way: per-buyer executors with ENSv2 subnames, the buyer's
// kill switch, jobhook.* records, signed activity logs, the HTTP API the web
// app calls, and the fill loop. See docs/seller-protocol.md.

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createPublicClient, getAddress, http, isAddress, type Address, type PublicClient } from "viem";
import { sepolia } from "viem/chains";
import { sepoliaContracts } from "../addresses.ts";
import { predictSellerContracts } from "../plan.ts";
import { signerFromEnv, type SellerSigner } from "../signer.ts";
import type { ExecutorContext } from "./executor.ts";
import { AgentLogger } from "./logs.ts";
import { createAgentServer } from "./server.ts";
import { Store } from "./store.ts";
import type { Filler, PriceFeed, Strategy } from "./strategy.ts";
import { jobRouterFiller } from "./filler.ts";
import { Watcher } from "./watcher.ts";

export * from "./delegation.ts";
export * from "./executor.ts";
export * from "./filler.ts";
export * from "./log-protocol.ts";
export * from "./pricefeed.ts";
export { AgentLogger, type LogFields } from "./logs.ts";
export { createAgentServer, SELLER_PROTOCOL_VERSION, type AgentServerOptions } from "./server.ts";
export { Store, type ExecutorRecord, type OrderRecord } from "./store.ts";
export * from "./strategy.ts";
export * from "./terms.ts";
export { openOrders, Watcher, type WatcherOptions } from "./watcher.ts";

/** JobHookSubnameRegistrar on Sepolia (packages/contracts/deployments/sepolia/jobhook.eth.json). */
export const SEPOLIA_BUYER_REGISTRAR: Address = "0x9fd40E89f4AA7D3384939355628B543a4f9407f1";

export type SellerAgentOptions = {
  strategy: Strategy;
  /** Prices for `market.quote()`. Without one, quote() returns null. */
  priceFeed?: PriceFeed;
  /** Sends fills. Defaults to none until JobRouter is deployed: decisions are logged only. */
  filler?: Filler;
  /** Defaults to process.env (after loading ./.env if present). */
  env?: NodeJS.ProcessEnv;
  /** Override pieces, mainly for tests. */
  publicClient?: PublicClient;
  signer?: SellerSigner;
};

export type SellerAgent = {
  ctx: ExecutorContext;
  strategy: Strategy;
  watcher: Watcher;
  /** Starts the HTTP server and the fill loop. */
  start(): Promise<{ port: number; close(): Promise<void> }>;
};

function envAddress(env: NodeJS.ProcessEnv, name: string): Address | undefined {
  const v = env[name];
  if (!v) return undefined;
  if (!isAddress(v)) throw new Error(`${name} is not an address`);
  return getAddress(v);
}

/**
 * Builds a seller agent from the environment:
 *   SELLER_ENS_NAME            the onboarded seller name (required)
 *   SEPOLIA_RPC_URL            RPC (viem's public one if unset)
 *   SELLER_PRIVATE_KEY         or SELLER_SIGNER=agent-wallet (see signerFromEnv)
 *   JOBHOOK_APP_URL            web app origin: signed logs and the jobhook.log record
 *   AGENT_API_KEY, CORS_ORIGIN, PORT, AGENT_STATE_PATH, SPAWNS_PER_HOUR,
 *   EXECUTOR_TTL_SECONDS, EXECUTOR_EXPIRY_GRACE_SECONDS, SELLER_CONTRACTS_VERSION,
 *   BUYER_REGISTRAR_ADDRESS, JOB_MARKET_ADDRESS, AGENT_LOGS_ENABLED=false
 *   PIMLICO_API_KEY            turns on filling through JobRouter (bundler, and paymaster unless
 *                              FILL_SPONSORED=false); PIMLICO_SPONSORSHIP_POLICY_ID, JOB_ROUTER_ADDRESS
 */
export async function createSellerAgent(opts: SellerAgentOptions): Promise<SellerAgent> {
  if (!opts.env && existsSync(".env")) process.loadEnvFile(".env");
  const env = opts.env ?? process.env;
  const label = (env.SELLER_ENS_NAME || "").replace(/\.eth$/, "");
  if (!label) throw new Error("Set SELLER_ENS_NAME to the seller's onboarded name (pnpm seller:onboard)");
  const sellerName = `${label}.eth`;

  const transport = http(env.SEPOLIA_RPC_URL || undefined);
  const publicClient = opts.publicClient ?? (createPublicClient({ chain: sepolia, transport }) as PublicClient);
  const signer = opts.signer ?? (await signerFromEnv({ chain: sepolia, transport, env }));
  if (!signer) throw new Error("Set SELLER_PRIVATE_KEY, or SELLER_SIGNER=agent-wallet for the MetaMask Agent Wallet");

  const { executorRegistry, executorResolver } = await predictSellerContracts(publicClient, {
    seller: signer.address,
    name: sellerName,
    version: BigInt(env.SELLER_CONTRACTS_VERSION || 0),
  });
  for (const [what, a] of [["executor registry", executorRegistry], ["executor resolver", executorResolver]] as const) {
    const code = await publicClient.getCode({ address: a });
    if (!code || code === "0x") {
      throw new Error(`${sellerName}'s ${what} ${a} isn't deployed for ${signer.address}: run pnpm seller:onboard first`);
    }
  }

  const store = await new Store(resolve(env.AGENT_STATE_PATH || `.data/${label}.json`)).load();
  const appUrl = env.JOBHOOK_APP_URL || undefined;
  const log = new AgentLogger({
    seller: sellerName,
    signTypedData: signer.signTypedData,
    store,
    apiUrl: env.AGENT_LOGS_ENABLED === "false" ? undefined : appUrl,
  });

  const ctx: ExecutorContext = {
    publicClient,
    signer,
    sellerName,
    executorRegistry,
    executorResolver,
    buyerRegistrar: envAddress(env, "BUYER_REGISTRAR_ADDRESS") ?? SEPOLIA_BUYER_REGISTRAR,
    jobMarket: envAddress(env, "JOB_MARKET_ADDRESS") ?? sepoliaContracts.jobMarket,
    appUrl,
    expiryGraceSeconds: BigInt(env.EXECUTOR_EXPIRY_GRACE_SECONDS || 2 * 24 * 60 * 60),
    executorTtlSeconds: BigInt(env.EXECUTOR_TTL_SECONDS || 365 * 24 * 60 * 60),
    store,
    log,
  };
  // With a Pimlico key the agent fills through JobRouter itself (user operations from each executor).
  const filler =
    opts.filler ??
    (env.PIMLICO_API_KEY
      ? jobRouterFiller(ctx, {
          pimlicoApiKey: env.PIMLICO_API_KEY,
          sponsorshipPolicyId: env.PIMLICO_SPONSORSHIP_POLICY_ID || undefined,
          sponsored: env.FILL_SPONSORED !== "false",
          router: envAddress(env, "JOB_ROUTER_ADDRESS") ?? sepoliaContracts.jobRouter,
        })
      : undefined);
  const watcher = new Watcher(ctx, { strategy: opts.strategy, priceFeed: opts.priceFeed, filler });

  return {
    ctx,
    strategy: opts.strategy,
    watcher,
    start: () =>
      new Promise((done) => {
        const server = createAgentServer(ctx, {
          strategy: opts.strategy,
          apiKey: env.AGENT_API_KEY || undefined,
          corsOrigin: env.CORS_ORIGIN || undefined,
          spawnsPerHour: env.SPAWNS_PER_HOUR ? Number(env.SPAWNS_PER_HOUR) : undefined,
        });
        server.listen(Number(env.PORT ?? 8787), () => {
          const address = server.address();
          const port = typeof address === "object" && address ? address.port : Number(env.PORT ?? 8787);
          watcher.start();
          void log.info(`${sellerName} online (${signer.address}, ${signer.kind}), strategy ${opts.strategy.name}, ${store.all().length} executor(s) on file`);
          console.log(`  listening on http://localhost:${port}`);
          console.log(`  executor registry ${executorRegistry}, resolver ${executorResolver}`);
          if (!appUrl) console.log("  JOBHOOK_APP_URL not set: logs stay local, no jobhook.log record");
          console.log(
            filler
              ? `  filling through JobRouter (${env.FILL_SPONSORED === "false" ? "executors pay gas" : "gas sponsored by Pimlico"})`
              : "  no filler: set PIMLICO_API_KEY to fill through JobRouter; until then fill decisions are only logged",
          );
          done({
            port,
            close: async () => {
              await watcher.stop();
              await new Promise<void>((r) => server.close(() => r()));
              await log.flush();
            },
          });
        });
      }),
  };
}

/** createSellerAgent + start, exiting with a readable error. For a seller's main.ts. */
export async function runSellerAgent(opts: SellerAgentOptions) {
  try {
    const agent = await createSellerAgent(opts);
    const running = await agent.start();
    const shutdown = () => void running.close().finally(() => process.exit(0));
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
    return agent;
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
