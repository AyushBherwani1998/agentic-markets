// @jobhook/seller-sdk/agent: the JobHook seller runtime (Node only).
//
//   import { runSellerAgent, swapCalls } from "@jobhook/seller-sdk/agent";
//   runSellerAgent({ strategy: { name: "asap", decide: (order, market) => ({ fill: true, calls: [...] }) } });
//
// A seller writes a Strategy; this provides everything else a JobHook seller
// must do the same way: per-buyer executors with ENSv2 subnames, the buyer's
// kill switch, jobhook.* records, signed activity logs, the HTTP API the web
// app calls, redeeming the buyer's delegation, and settlement. See docs/seller-protocol.md.

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createPublicClient, getAddress, http, isAddress, type Address, type PublicClient } from "viem";
import { sepolia } from "viem/chains";
import { assertV2Deployed, contractsFromEnv, isDeployed, type SellerContracts } from "../addresses.ts";
import { parseUsdc, predictSellerContracts } from "../plan.ts";
import { signerFromEnv, type SellerSigner } from "../signer.ts";
import type { ExecutorContext } from "./executor.ts";
import { AgentLogger } from "./logs.ts";
import { createAgentServer } from "./server.ts";
import { Store } from "./store.ts";
import { strategyOutcomes, strategyServices, type Filler, type PriceFeed, type Strategy } from "./strategy.ts";
import { delegationFiller } from "./filler.ts";
import { Watcher } from "./watcher.ts";

export * from "./calls.ts";
export * from "./delegation.ts";
export * from "./executor.ts";
export * from "./filler.ts";
export * from "./log-protocol.ts";
export * from "./mandates.ts";
export * from "./venues.ts";
export { AgentLogger, type LogFields } from "./logs.ts";
export { createAgentServer, mandateView, SELLER_PROTOCOL_VERSION, type AgentServerOptions } from "./server.ts";
export { Store, type ExecutorRecord, type MandateRecord, type MandateStatus, type OrderRecord } from "./store.ts";
export * from "./strategy.ts";
export * from "./terms.ts";
export { mandateRevert, openMandates, openOrders, Watcher, type WatcherOptions } from "./watcher.ts";

/** JobHookSubnameRegistrar on Sepolia (packages/contracts/deployments/sepolia/jobhook.eth.json). */
export const SEPOLIA_BUYER_REGISTRAR: Address = "0x9fd40E89f4AA7D3384939355628B543a4f9407f1";

export type SellerAgentOptions = {
  strategy: Strategy;
  /** Prices for `market.quote()`. Without one, quote() returns null. */
  priceFeed?: PriceFeed;
  /** Redeems the buyer's delegation. Default: delegationFiller with PIMLICO_API_KEY; without one, decisions are only logged. */
  filler?: Filler;
  /** JobHook contracts. Default: Sepolia, with JOBHOOK_* env overrides (addresses.ts v2ContractsFromEnv). */
  contracts?: SellerContracts;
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
 *   BUYER_REGISTRAR_ADDRESS, AGENT_LOGS_ENABLED=false
 *   JOBHOOK_MARKET, JOBHOOK_ENFORCER, JOBHOOK_MANDATES, JOBHOOK_SWAP_ADAPTER, JOBHOOK_AGENT_TOKENS,
 *   JOBHOOK_VAULTS             v2 contract overrides; required while the Sepolia defaults are unset
 *                              (JOBHOOK_MANDATES only for a strategy with manage())
 *   MANDATE_COLLECT_MIN_USDC   collect a mandate's streamed fee once this much is earned (default 1)
 *   PIMLICO_API_KEY            turns on execution: the executor redeems the buyer's delegation in a
 *                              user operation (bundler, and paymaster unless FILL_SPONSORED=false);
 *                              PIMLICO_SPONSORSHIP_POLICY_ID
 */
export async function createSellerAgent(opts: SellerAgentOptions): Promise<SellerAgent> {
  if (!opts.env && existsSync(".env")) process.loadEnvFile(".env");
  const env = opts.env ?? process.env;
  const label = (env.SELLER_ENS_NAME || "").replace(/\.eth$/, "");
  if (!label) throw new Error("Set SELLER_ENS_NAME to the seller's onboarded name (pnpm seller:onboard)");
  const sellerName = `${label}.eth`;

  // v2 contracts: fail fast while a needed address is still the zero placeholder.
  const contracts = opts.contracts ?? contractsFromEnv(env);
  const outcomes = strategyOutcomes(opts.strategy);
  assertV2Deployed(contracts, ["jobMarket", "jobMarketEnforcer", ...(outcomes.includes(0) ? (["jobSwapAdapter"] as const) : [])]);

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
    jobMarket: contracts.jobMarket,
    contracts,
    appUrl,
    expiryGraceSeconds: BigInt(env.EXECUTOR_EXPIRY_GRACE_SECONDS || 2 * 24 * 60 * 60),
    executorTtlSeconds: BigInt(env.EXECUTOR_TTL_SECONDS || 365 * 24 * 60 * 60),
    store,
    log,
  };
  // With a Pimlico key each executor redeems its buyer's delegation itself (user operations).
  const filler =
    opts.filler ??
    (env.PIMLICO_API_KEY
      ? delegationFiller(ctx, {
          pimlicoApiKey: env.PIMLICO_API_KEY,
          sponsorshipPolicyId: env.PIMLICO_SPONSORSHIP_POLICY_ID || undefined,
          sponsored: env.FILL_SPONSORED !== "false",
          delegationManager: envAddress(env, "DELEGATION_MANAGER_ADDRESS"),
        })
      : undefined);
  const watcher = new Watcher(ctx, {
    strategy: opts.strategy,
    priceFeed: opts.priceFeed,
    filler,
    collectMinUsdc: env.MANDATE_COLLECT_MIN_USDC ? parseUsdc(env.MANDATE_COLLECT_MIN_USDC) : undefined,
    delegationManager: envAddress(env, "DELEGATION_MANAGER_ADDRESS"),
  });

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
          void log.info(`${sellerName} online (${signer.address}, ${signer.kind}), strategy ${opts.strategy.name} (${strategyServices(opts.strategy).join(", ")}), ${store.all().length} executor(s) on file`);
          console.log(`  listening on http://localhost:${port}`);
          console.log(`  JobMarket ${contracts.jobMarket}, enforcer ${contracts.jobMarketEnforcer}${isDeployed(contracts.jobSwapAdapter) ? `, swap adapter ${contracts.jobSwapAdapter}` : ""}`);
          console.log(`  executor registry ${executorRegistry}, resolver ${executorResolver}`);
          if (opts.strategy.manage) {
            console.log(isDeployed(contracts.jobMandates) ? `  managing mandates through JobMandates ${contracts.jobMandates}` : "  manage() is set but JOBHOOK_MANDATES isn't: mandates can't be attached");
          }
          if (!appUrl) console.log("  JOBHOOK_APP_URL not set: logs stay local, no jobhook.log record");
          console.log(
            filler
              ? `  executing through the buyers' delegations (${env.FILL_SPONSORED === "false" ? "executors pay gas" : "gas sponsored by Pimlico"})`
              : "  no filler: set PIMLICO_API_KEY to execute orders; until then decisions are only logged",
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
