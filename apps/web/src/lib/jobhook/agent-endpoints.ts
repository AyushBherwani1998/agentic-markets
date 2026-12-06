import "server-only";
import { createPublicClient, http, type PublicClient } from "viem";
import { sepolia } from "viem/chains";
import { parseAgentKeys, parseAgentUrls } from "../bazaar";
import { ensEnv } from "../env";
import { getServerEnv } from "../server-env";

/** ENSIP-26 record a seller's agent publishes its HTTP API under (pnpm seller:onboard --api). */
export const AGENT_API_RECORD = "agent-endpoint[api]";

let client: PublicClient | undefined;
/**
 * The server's Sepolia client. Reads made together are batched into Multicall3 calls (and JSON-RPC
 * batches), so one Bazaar request costs a few RPC calls instead of dozens: rate-limited RPCs were
 * dropping some of them, and the agent-token read (the most calls) came back empty.
 */
export const serverClient = () =>
  (client ??= createPublicClient({
    chain: sepolia,
    batch: { multicall: { wait: 16 } },
    transport: http(getServerEnv().sepoliaRpcUrl, { batch: { wait: 16 }, retryCount: 4 }),
  }) as PublicClient);

const ensText = (name: string, key: string) =>
  serverClient()
    .getEnsText({ name, key, universalResolverAddress: ensEnv.universalResolver })
    .then((v) => v?.trim() || undefined)
    .catch(() => undefined);

/** The seller agent's HTTP API: SELLER_AGENT_URLS override, else its ENS agent-endpoint[api] record. */
export async function agentEndpoint(name: string): Promise<string | undefined> {
  const override = parseAgentUrls(getServerEnv().sellerAgentUrls)[name.toLowerCase()];
  if (override) return override;
  const fromEns = await ensText(name, AGENT_API_RECORD);
  if (!fromEns) return undefined;
  try {
    const u = new URL(fromEns);
    return u.protocol === "https:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** The API key for the agent's write routes (SELLER_AGENT_KEYS), if this server has one. */
export const agentKey = (name: string): string | undefined =>
  parseAgentKeys(getServerEnv().sellerAgentKeys)[name.toLowerCase()];

/** ENSIP-26 agent-context: the seller's own description. */
export const agentDescription = (name: string) => ensText(name, "agent-context");
