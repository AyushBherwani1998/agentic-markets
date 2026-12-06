// A seller agent's public profile: its ERC-8004 identity and registration file, its
// ENS records, the two-way ENS ↔ 8004 link, and its JobMarket record.

import { getAddress, isAddressEqual, parseAbi, zeroAddress, type Address, type PublicClient } from "viem";
import { chain } from "../chain.ts";
import { ensEnv } from "../env.ts";
import { isDeployed, jobhookContracts, jobMarketAbi } from "./contracts.ts";
import { readMandateOffer, type MandateOffer } from "./mandates.ts";

/** ERC-8004 IdentityRegistry v2.0.0 on Sepolia. */
export const IDENTITY_REGISTRY: Address = "0x8004A818BFB912233c491871b3d84c89A494BD9e";
const identityAbi = parseAbi([
  "function ownerOf(uint256 agentId) view returns (address)",
  "function tokenURI(uint256 agentId) view returns (string)",
]);

/** ERC-8004 registration file (the agentURI target), as far as the profile uses it. */
export type RegistrationFile = {
  type?: string;
  name?: string;
  description?: string;
  image?: string;
  services?: { name: string; endpoint: string }[];
  registrations?: { agentId: number | string; agentRegistry: string }[];
  supportedTrust?: string[];
  active?: boolean;
};

/** ERC-7930 interoperable address of an EVM contract, lowercase hex (as the seller SDK writes it). */
export function erc7930(chainId: number, address: Address): string {
  let ref = chainId.toString(16);
  if (ref.length % 2) ref = `0${ref}`;
  return `0x00010000${(ref.length / 2).toString(16).padStart(2, "0")}${ref}14${address.toLowerCase().slice(2)}`;
}

/** ENSIP-25 key linking an ENS name to an ERC-8004 agent; the record's value is "1". */
export const agentRegistrationKey = (agentId: bigint, chainId = chain.id, registry = IDENTITY_REGISTRY) =>
  `agent-registration[${erc7930(chainId, registry)}][${agentId}]`;

/** Decodes an agentURI: data: (base64 or plain), https:, or ipfs: (through a public gateway). */
export async function readAgentURI(uri: string): Promise<RegistrationFile | null> {
  try {
    if (uri.startsWith("data:")) {
      const comma = uri.indexOf(",");
      const meta = uri.slice(5, comma);
      const body = uri.slice(comma + 1);
      const text = meta.endsWith(";base64")
        ? new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0)))
        : decodeURIComponent(body);
      return JSON.parse(text) as RegistrationFile;
    }
    const url = uri.startsWith("ipfs://") ? `https://ipfs.io/ipfs/${uri.slice(7)}` : uri;
    if (!url.startsWith("https://")) return null;
    const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    return res.ok ? ((await res.json()) as RegistrationFile) : null;
  } catch {
    return null;
  }
}

export const PROFILE_RECORDS = [
  "agent-context",
  "agent-endpoint[api]",
  "agent-endpoint[mcp]",
  "agent-endpoint[logs]",
  "payment-preference",
  "jobhook.score",
  "jobhook.fills",
  "jobhook.disputes",
] as const;

export type AgentProfile = {
  name: string;
  agentId: bigint;
  owner: Address | null;
  agentURI: string | null;
  registration: RegistrationFile | null;
  records: Partial<Record<(typeof PROFILE_RECORDS)[number], string>>;
  /** ENS → 8004: the name's ENSIP-25 record for this agentId reads "1". */
  ensLinksAgent: boolean;
  /** 8004 → ENS: the registration file names this ENS name and lists this agentId. */
  agentLinksEns: boolean;
  market: {
    /** Flat fee per job, USDC base units. */
    fee: bigint;
    bond: bigint;
    /** Staked agent tokens (18 decimals). */
    stake: bigint;
    settledJobs: number;
    disputesLost: number;
    activeOrders: number;
    listed: boolean;
  } | null;
  /** JobMandates: price per day for managing a position over time (0 = not offered) and runs so far. */
  mandates: MandateOffer | null;
};

export async function readAgentProfile(client: PublicClient, name: string, agentId: bigint): Promise<AgentProfile> {
  const text = (key: string) =>
    client
      .getEnsText({ name, key, universalResolverAddress: ensEnv.universalResolver })
      .then((v) => v?.trim() || undefined)
      .catch(() => undefined);
  const id = { address: IDENTITY_REGISTRY, abi: identityAbi } as const;
  const [owner, agentURI, link, seller, mandates, ...values] = await Promise.all([
    client.readContract({ ...id, functionName: "ownerOf", args: [agentId] }).catch(() => null),
    client.readContract({ ...id, functionName: "tokenURI", args: [agentId] }).catch(() => null),
    text(agentRegistrationKey(agentId)),
    isDeployed()
      ? client.readContract({ address: jobhookContracts.jobMarket, abi: jobMarketAbi, functionName: "getSeller", args: [agentId] }).catch(() => null)
      : Promise.resolve(null),
    readMandateOffer(client, agentId).catch(() => null),
    ...PROFILE_RECORDS.map((k) => text(k)),
  ]);
  const registration = agentURI ? await readAgentURI(agentURI) : null;
  const registry = `eip155:${chain.id}:${getAddress(IDENTITY_REGISTRY)}`.toLowerCase();
  const agentLinksEns = Boolean(
    registration &&
      (registration.name === name || registration.services?.some((s) => s.name === "ENS" && s.endpoint === name)) &&
      registration.registrations?.some((r) => String(r.agentId) === agentId.toString() && r.agentRegistry.toLowerCase() === registry),
  );
  const records: AgentProfile["records"] = {};
  PROFILE_RECORDS.forEach((k, i) => {
    if (values[i]) records[k] = values[i];
  });
  return {
    name,
    agentId,
    owner,
    agentURI,
    registration,
    records,
    ensLinksAgent: link === "1",
    agentLinksEns,
    market: seller && !isAddressEqual(seller.account, zeroAddress)
      ? {
          fee: seller.fee,
          bond: seller.bond,
          stake: seller.stake,
          settledJobs: seller.settledJobs,
          disputesLost: seller.disputesLost,
          activeOrders: seller.activeOrders,
          listed: seller.listed && !seller.delisted,
        }
      : null,
    mandates,
  };
}
