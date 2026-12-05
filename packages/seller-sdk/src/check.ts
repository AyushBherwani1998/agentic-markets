#!/usr/bin/env node
// Checks that a seller is set up the way JobHook expects (docs/seller-protocol.md):
// on chain from its name alone, and, with --agent-url, its running agent's API.
//
//   pnpm seller:check --name trader-agent --agent-url https://trader.example
//
// Read-only: it sends no transactions and spawns nothing.

import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { createPublicClient, http, isAddressEqual, zeroAddress, type Address, type PublicClient } from "viem";
import { sepolia } from "viem/chains";
import { permissionedResolverAbi, registryAbi } from "./abis.ts";
import { sepoliaContracts } from "./addresses.ts";
import { labelId } from "./ens.ts";
import { predictSellerContracts } from "./plan.ts";
import { ResolverRoles, RegistryRoles } from "./roles.ts";
import { SELLER_PROTOCOL_VERSION } from "./agent/server.ts";

export type CheckResult = { ok: boolean | "warn"; title: string; detail?: string };

export async function checkChain(client: PublicClient, label: string, version = 0n): Promise<{ results: CheckResult[]; seller?: Address }> {
  const results: CheckResult[] = [];
  const name = `${label}.eth`;
  const eth = { address: sepoliaContracts.ethRegistry, abi: registryAbi } as const;
  const id = labelId(label);
  const [owner, expiry] = await Promise.all([
    client.readContract({ ...eth, functionName: "getOwner", args: [id] }),
    client.readContract({ ...eth, functionName: "getExpiry", args: [id] }),
  ]);
  const now = BigInt(Math.floor(Date.now() / 1000));
  if (owner === zeroAddress || expiry <= now) {
    results.push({ ok: false, title: `${name} is registered`, detail: "no owner: run pnpm seller:onboard" });
    return { results };
  }
  results.push({ ok: true, title: `${name} is registered`, detail: `owner ${owner}` });

  const predicted = await predictSellerContracts(client, { seller: owner, name, version });
  const [resolver, subregistry] = await Promise.all([
    client.readContract({ ...eth, functionName: "getResolver", args: [label] }),
    client.readContract({ ...eth, functionName: "getSubregistry", args: [label] }),
  ]);
  const code = async (a: Address) => {
    const c = await client.getCode({ address: a });
    return !!c && c !== "0x";
  };
  const [registryDeployed, executorResolverDeployed, mainResolverDeployed] = await Promise.all([
    code(predicted.executorRegistry),
    code(predicted.executorResolver),
    code(predicted.mainResolver),
  ]);

  results.push({
    ok: isAddressEqual(subregistry, predicted.executorRegistry) && registryDeployed,
    title: "Executor registry is the name's subregistry",
    detail: `${subregistry}${registryDeployed ? "" : " (not deployed)"}`,
  });
  results.push({
    ok: executorResolverDeployed,
    title: "Executor resolver is deployed",
    detail: predicted.executorResolver,
  });
  results.push({
    ok: isAddressEqual(resolver, predicted.mainResolver) ? (mainResolverDeployed ? true : "warn") : false,
    title: "Main resolver is set",
    detail: mainResolverDeployed ? resolver : `${predicted.mainResolver} isn't deployed yet (it waits on JobHookRecords)`,
  });

  if (registryDeployed) {
    const reg = { address: predicted.executorRegistry, abi: registryAbi } as const;
    const [canRegister, canRenew] = await Promise.all([
      client.readContract({ ...reg, functionName: "hasRootRoles", args: [RegistryRoles.ROLE_REGISTRAR, owner] }),
      client.readContract({ ...reg, functionName: "hasRootRoles", args: [RegistryRoles.ROLE_RENEW, owner] }),
    ]);
    results.push({ ok: canRegister, title: "Seller can register executor names (ROLE_REGISTRAR)" });
    results.push({
      ok: canRenew ? true : "warn",
      title: "Seller can renew executor names (ROLE_RENEW)",
      detail: canRenew ? undefined : "older registry: names are registered for a year and can't be extended",
    });
  }
  if (executorResolverDeployed) {
    const canWrite = await client.readContract({
      address: predicted.executorResolver,
      abi: permissionedResolverAbi,
      functionName: "hasRootRoles",
      args: [ResolverRoles.ROLE_SET_TEXT | ResolverRoles.ROLE_SET_ADDRESS, owner],
    });
    results.push({ ok: canWrite, title: "Seller can write executor records" });
  }
  return { results, seller: owner };
}

export async function checkAgent(url: string, label: string, fetchImpl: typeof fetch = fetch): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const get = async (path: string, init?: RequestInit) => {
    const res = await fetchImpl(new URL(path, url), { ...init, signal: AbortSignal.timeout(10_000) });
    return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, unknown> | null };
  };
  let health;
  try {
    health = await get("/health");
  } catch (e) {
    return [{ ok: false, title: "Agent answers /health", detail: e instanceof Error ? e.message : String(e) }];
  }
  results.push({ ok: health.status === 200 && health.body?.ok === true, title: "Agent answers /health", detail: `HTTP ${health.status}` });
  results.push({
    ok: health.body?.seller === `${label}.eth`,
    title: "Agent serves this seller",
    detail: String(health.body?.seller ?? "no seller in /health"),
  });
  results.push({
    ok: health.body?.protocol === SELLER_PROTOCOL_VERSION ? true : "warn",
    title: `Agent speaks seller protocol v${SELLER_PROTOCOL_VERSION}`,
    detail: health.body?.protocol ? `v${health.body.protocol}` : "no protocol in /health (an older agent?)",
  });
  if (health.body?.strategy) results.push({ ok: true, title: "Strategy", detail: String(health.body.strategy) });

  const executors = await get("/executors");
  results.push({ ok: executors.status === 200 && Array.isArray(executors.body), title: "Agent lists executors", detail: `HTTP ${executors.status}` });

  // An empty spawn must be refused, not run: 401 (API key set) or 400 (bad body).
  const spawn = await get("/spawn", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  results.push({
    ok: spawn.status === 401 ? true : spawn.status === 400 ? "warn" : false,
    title: "POST /spawn needs the API key",
    detail: spawn.status === 400 ? "open to anyone: set AGENT_API_KEY in production" : `HTTP ${spawn.status}`,
  });
  return results;
}

const ICON = { true: "✓", false: "✗", warn: "!" } as const;

async function main() {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const { values: a } = parseArgs({
    options: {
      name: { type: "string" },
      "agent-url": { type: "string" },
      version: { type: "string" },
      rpc: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const label = (a.name ?? process.env.SELLER_ENS_NAME ?? "").replace(/\.eth$/, "");
  if (a.help || !label) {
    console.log("Usage: pnpm seller:check --name <label> [--agent-url <url>] [--version <n>] [--rpc <url>]");
    return;
  }
  const client = createPublicClient({ chain: sepolia, transport: http(a.rpc ?? process.env.SEPOLIA_RPC_URL) }) as PublicClient;
  const { results } = await checkChain(client, label, a.version ? BigInt(a.version) : 0n);
  if (a["agent-url"]) results.push(...(await checkAgent(a["agent-url"], label)));
  console.log(`\n${label}.eth\n`);
  for (const r of results) console.log(`  ${ICON[String(r.ok) as keyof typeof ICON]} ${r.title}${r.detail ? `  (${r.detail})` : ""}`);
  const failed = results.filter((r) => r.ok === false).length;
  console.log(failed ? `\n${failed} check(s) failed.\n` : "\nCompatible with JobHook.\n");
  if (failed) process.exit(1);
}

if (process.argv[1]?.endsWith("check.ts")) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
