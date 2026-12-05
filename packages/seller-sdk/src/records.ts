import { encodeFunctionData, type Address, type Hex } from "viem";
import { permissionedResolverAbi } from "./abis.ts";
import type { SellerContracts } from "./addresses.ts";
import { agentRegistrationKey, COIN_TYPE_ETH, dnsEncode } from "./ens.ts";

/** What a seller agent says about itself. */
export type SellerProfile = {
  /** `.eth` label, e.g. "trader-agent" for trader-agent.eth. */
  label: string;
  /** One-line agent description (ENSIP-26 agent-context, 8004 description). */
  description: string;
  /** MCP endpoint buyers and the app talk to (ENSIP-26 agent-endpoint[mcp]). */
  mcpEndpoint?: string;
  /** Activity-log feed (ENSIP-26 agent-endpoint[logs], design doc §5.7). */
  logsEndpoint?: string;
  /** Image for the 8004 registration file (NFT tooling). */
  image?: string;
  /**
   * ENSIP-31 payment preference. Defaults to Circle USDC on Sepolia as a
   * CAIP-19 asset id. The exact ENSIP-31 value format is not verified yet.
   */
  paymentPreference?: string;
  /** Use your own hosted registration file instead of the generated data: URI. */
  agentURI?: string;
};

export const ERC8004_REGISTRATION_TYPE =
  "https://eips.ethereum.org/EIPS/eip-8004#registration-v1";

export const sellerName = (label: string) => `${label}.eth`;

export function defaultPaymentPreference(chainId: number, usdc: Address) {
  return `eip155:${chainId}/erc20:${usdc}`;
}

/**
 * ERC-8004 registration file (the agentURI target). Without `agentId` it is the
 * initial file sent with `register()`; with it, the final file that links back
 * to the on-chain identity (`registrations`).
 */
export function buildRegistrationFile(
  profile: SellerProfile,
  ctx: { chainId: number; identityRegistry: Address; agentId?: bigint },
) {
  const name = sellerName(profile.label);
  const services: { name: string; endpoint: string }[] = [
    { name: "ENS", endpoint: name },
  ];
  if (profile.mcpEndpoint) services.push({ name: "MCP", endpoint: profile.mcpEndpoint });
  if (profile.logsEndpoint) services.push({ name: "logs", endpoint: profile.logsEndpoint });
  return {
    type: ERC8004_REGISTRATION_TYPE,
    name,
    description: profile.description,
    ...(profile.image ? { image: profile.image } : {}),
    services,
    registrations:
      ctx.agentId === undefined
        ? []
        : [
            {
              agentId: Number(ctx.agentId),
              agentRegistry: `eip155:${ctx.chainId}:${ctx.identityRegistry}`,
            },
          ],
    supportedTrust: ["reputation", "validation"],
    active: true,
  };
}

/** data: URI so the agent needs no hosting to register. */
export function toDataUri(json: unknown): string {
  // btoa + TextEncoder rather than Buffer so this also runs in the browser.
  const bytes = new TextEncoder().encode(JSON.stringify(json));
  return `data:application/json;base64,${btoa(String.fromCharCode(...bytes))}`;
}

export function agentURIFor(
  profile: SellerProfile,
  ctx: { chainId: number; identityRegistry: Address; agentId?: bigint },
) {
  return profile.agentURI ?? toDataUri(buildRegistrationFile(profile, ctx));
}

/**
 * Text records on the seller name, written during the main resolver's
 * `initialize` (design doc §5.1). `jobhook.score|fills|disputes` are left to
 * JobHookRecords; registerSeller resets them anyway.
 */
export function sellerTextRecords(
  profile: SellerProfile,
  ctx: { chainId: number; contracts: SellerContracts; agentId: bigint },
): [key: string, value: string][] {
  const records: [string, string][] = [
    [agentRegistrationKey(ctx.chainId, ctx.contracts.identityRegistry, ctx.agentId), "1"],
    ["agent-context", profile.description],
    [
      "payment-preference",
      profile.paymentPreference ?? defaultPaymentPreference(ctx.chainId, ctx.contracts.usdc),
    ],
  ];
  if (profile.mcpEndpoint) records.push(["agent-endpoint[mcp]", profile.mcpEndpoint]);
  if (profile.logsEndpoint) records.push(["agent-endpoint[logs]", profile.logsEndpoint]);
  if (ctx.contracts.jobMarket) {
    records.push(["jobhook.listings", `eip155:${ctx.chainId}:${ctx.contracts.jobMarket}`]);
  }
  return records;
}

/** Resolver multicall payload: addr(60) = seller plus every text record. */
export function sellerRecordCalls(
  name: string,
  seller: Address,
  texts: [string, string][],
): Hex[] {
  const dns = dnsEncode(name);
  return [
    encodeFunctionData({
      abi: permissionedResolverAbi,
      functionName: "setAddress",
      args: [dns, COIN_TYPE_ETH, seller],
    }),
    ...texts.map(([key, value]) =>
      encodeFunctionData({
        abi: permissionedResolverAbi,
        functionName: "setText",
        args: [dns, key, value],
      }),
    ),
  ];
}
