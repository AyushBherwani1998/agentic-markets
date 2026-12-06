#!/usr/bin/env node
// Seller agent onboarding CLI (design doc section 5.1, "How onboarding is run").
//
//   pnpm seller:onboard --name trader-agent --description "…" --mcp https://…/mcp
//   pnpm seller:onboard --name trader-agent --dry-run --address 0x…   # plan only, no key
//   pnpm seller:onboard --name yield-agent --description "…" --mandate-fee 2.40   # also offer mandates
//   pnpm seller:onboard --name jobhook-trader --description "…" --agent-wallet   # MetaMask Agent Wallet
//
// Env (or packages/seller-sdk/.env): SEPOLIA_RPC_URL, SELLER_PRIVATE_KEY, and the JobHook v2
// contracts until their Sepolia defaults are filled in: JOBHOOK_MARKET, JOBHOOK_AGENT_TOKENS,
// JOBHOOK_MANDATES with --mandate-fee (also JOBHOOK_RECORDS, DISPUTE_MODULE_ADDRESS).

import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  createPublicClient,
  getAddress,
  http,
  isAddress,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { sepolia } from "viem/chains";
import { v2ContractsFromEnv, type SellerContracts } from "./addresses.ts";
import { describeAvatar, randomAvatarSeed, sellerAvatarSvg } from "./avatar.ts";
import { onboardSeller, type OnboardEvent } from "./onboard.ts";
import { parseUsdc, planOnboarding, type OnboardingPlan, type StepStatus } from "./plan.ts";
import { loadState, saveState, signerFromEnv } from "./node.ts";

const USAGE = `Usage: jobhook-seller --name <label> --description <text> [options]

  --name <label>         seller .eth label, e.g. trader-agent (env SELLER_ENS_NAME)
  --description <text>   agent description (ENSIP-26 agent-context)
  --mcp <url>            MCP endpoint (agent-endpoint[mcp])
  --logs <url>           activity-log feed (agent-endpoint[logs])
  --api <url>            the agent's HTTP API (agent-endpoint[api]): how the Bazaar finds and hires it
  --image <url>          image for the ERC-8004 registration file
  --avatar <url>         your own ENS picture (avatar record); default: a random generated robot,
                         previewed in .jobhook/seller-<label>-avatar.svg
  --new-avatar           pick a different random robot (before the main resolver is deployed;
                         the avatar record can't change after that)
  --agent-uri <uri>      use this agentURI instead of the generated data: URI
  --agent-id <id>        reuse an ERC-8004 agentId the seller already owns
  --state <path>         state file (default .jobhook/seller-<label>.json)
  --version <n>          salt version for fresh resolvers/registry (default 0)
  --fee <usdc>           flat fee per job for JobMarket.listService, in USDC (default 0.10)
  --mandate-fee <usdc>   price per day for mandates (position management over time) for
                         JobMandates.listMandates, in USDC; 0 stops offering them
  --token-name <name>    agent token name for AgentTokens.launch (default <label>.eth)
  --token-symbol <sym>   agent token symbol (default: the label, uppercase, at most 8 characters)
  --dev                  without JobHookRecords: give the seller all resolver roles
  --dry-run              print the plan and send nothing
  --address <0x…>        seller address for --dry-run without a key
  --agent-wallet         sign with the MetaMask Agent Wallet (mm CLI) instead of
                         SELLER_PRIVATE_KEY (env SELLER_SIGNER=agent-wallet)
  --rpc <url>            Sepolia RPC (env SEPOLIA_RPC_URL)`;

const ICON: Record<StepStatus, string> = {
  done: "✓",
  ready: "→",
  waiting: "…",
  blocked: "·",
  "needs-input": "?",
};

function printPlan(plan: OnboardingPlan) {
  console.log(`\nSeller ${plan.name} (${plan.seller})${plan.agentId !== undefined ? `, agentId ${plan.agentId}` : ""}`);
  console.log(`  main resolver      ${plan.addresses.mainResolver}`);
  console.log(`  executor resolver  ${plan.addresses.executorResolver}`);
  console.log(`  executor registry  ${plan.addresses.executorRegistry}\n`);
  for (const s of plan.steps) {
    const extra = s.detail ? `  (${s.detail})` : s.calls.length > 1 ? `  (${s.calls.length} txs)` : "";
    console.log(`  ${ICON[s.status]} ${s.status.padEnd(11)} ${s.title}${extra}`);
  }
  for (const w of plan.warnings) console.log(`\n  ! ${w}`);
  console.log();
}

function optionalAddress(name: string): Address | undefined {
  const v = process.env[name];
  if (!v) return undefined;
  if (!isAddress(v)) throw new Error(`${name} is not an address: ${v}`);
  return getAddress(v);
}

async function main() {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const { values: a } = parseArgs({
    options: {
      name: { type: "string" },
      description: { type: "string" },
      mcp: { type: "string" },
      api: { type: "string" },
      logs: { type: "string" },
      image: { type: "string" },
      avatar: { type: "string" },
      "new-avatar": { type: "boolean", default: false },
      "agent-uri": { type: "string" },
      "agent-id": { type: "string" },
      state: { type: "string" },
      version: { type: "string" },
      fee: { type: "string" },
      "mandate-fee": { type: "string" },
      "token-name": { type: "string" },
      "token-symbol": { type: "string" },
      dev: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      address: { type: "string" },
      rpc: { type: "string" },
      "agent-wallet": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (a.help) return console.log(USAGE);

  const label = (a.name ?? process.env.SELLER_ENS_NAME ?? "").replace(/\.eth$/, "");
  if (!label) throw new Error(`--name is required\n\n${USAGE}`);
  const description = a.description ?? process.env.SELLER_DESCRIPTION ?? "";
  if (!description) throw new Error(`--description is required\n\n${USAGE}`);

  const rpc = a.rpc ?? process.env.SEPOLIA_RPC_URL;
  if (!rpc) console.warn("SEPOLIA_RPC_URL not set: using viem's public Sepolia RPC (rate limited).");
  const transport = http(rpc);
  const publicClient = createPublicClient({ chain: sepolia, transport });

  const dryRun = a["dry-run"];
  const signer =
    dryRun && a.address ? undefined : await signerFromEnv({ chain: sepolia, transport, agentWallet: a["agent-wallet"] });
  if (!signer && !(dryRun && a.address)) {
    throw new Error("Set SELLER_PRIVATE_KEY, or use --agent-wallet (or --dry-run --address 0x…).");
  }
  const seller = signer?.address ?? getAddress(a.address!);

  const statePath = resolve(a.state ?? `.jobhook/seller-${label}.json`);
  const state = await loadState(statePath);
  if (a["agent-id"]) state.agentId = BigInt(a["agent-id"]);

  const contracts: Partial<SellerContracts> = {
    ...v2ContractsFromEnv(process.env),
    disputeModule: optionalAddress("DISPUTE_MODULE_ADDRESS"),
  };
  const tokenSymbol = a["token-symbol"];
  if (tokenSymbol !== undefined && !/^[A-Za-z0-9]{1,11}$/.test(tokenSymbol)) {
    throw new Error("--token-symbol must be 1 to 11 letters or digits");
  }

  // The picture is written once, with the main resolver: pick a random robot now and keep its
  // seed in the state file so an interrupted run writes the same one.
  if (a["new-avatar"] || !state.avatarSeed) state.avatarSeed = randomAvatarSeed();
  if (!a.avatar) {
    const preview = resolve(dirname(statePath), `seller-${label}-avatar.svg`);
    await mkdir(dirname(preview), { recursive: true });
    await writeFile(preview, sellerAvatarSvg(state.avatarSeed));
    console.log(`Picture: ${describeAvatar(state.avatarSeed)}
  preview ${preview}`);
    if (!dryRun) await saveState(statePath, state);
  }

  const profile = {
    label,
    avatar: a.avatar,
    avatarSeed: state.avatarSeed,
    description,
    mcpEndpoint: a.mcp,
    apiEndpoint: a.api,
    logsEndpoint: a.logs,
    image: a.image,
    agentURI: a["agent-uri"],
  };
  const common = {
    profile,
    contracts,
    version: a.version ? BigInt(a.version) : undefined,
    fee: a.fee ? parseUsdc(a.fee) : undefined,
    mandateFee: a["mandate-fee"] !== undefined ? parseUsdc(a["mandate-fee"]) : undefined,
    tokenName: a["token-name"],
    tokenSymbol,
    devMode: a.dev,
  };

  if (dryRun || !signer) {
    // Throwaway secret so the plan can check the commit; never saved.
    state.secret ??= toHex(crypto.getRandomValues(new Uint8Array(32)));
    printPlan(await planOnboarding({ ...common, client: publicClient, seller, state }));
    return;
  }

  const onEvent = async (e: OnboardEvent) => {
    if (e.type === "state") await saveState(statePath, e.state);
    if (e.type === "step") console.log(`→ ${e.step.title}`);
    if (e.type === "tx") console.log(`  tx https://sepolia.etherscan.io/tx/${e.hash}`);
    if (e.type === "wait") {
      const s = Math.max(0, e.until - Math.floor(Date.now() / 1000));
      console.log(`… waiting ~${s}s for the .eth commitment to mature`);
    }
  };
  console.log(`Onboarding ${label}.eth as ${seller} with ${signer.kind === "agent-wallet" ? "the MetaMask Agent Wallet" : "a private key"} (state: ${statePath})`);
  printPlan(await onboardSeller({ ...common, publicClient, signer, state, onEvent }));
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
