import { connection } from "next/server";
import { createPublicClient, http, type PublicClient } from "viem";
import { sepolia } from "viem/chains";
import {
  LISTINGS,
  parseAgentUrls,
  parseHealth,
  type AgentStatus,
} from "@/lib/bazaar";
import { ensEnv } from "@/lib/env";
import { getServerEnv } from "@/lib/server-env";

// GET /api/bazaar: the live status of every listed seller.
//   - online, strategy and buyers served come from the agent's GET /health
//     (URL from SELLER_AGENT_URLS);
//   - the description comes from the seller's ENS agent-context record, when
//     its resolver has one.
// Cached per instance for 30 s, so the Bazaar doesn't hammer the agents.

const CACHE_MS = 30_000;
const HEALTH_TIMEOUT_MS = 4_000;

let client: PublicClient | undefined;
function getClient(): PublicClient {
  client ??= createPublicClient({
    chain: sepolia,
    transport: http(getServerEnv().sepoliaRpcUrl),
  }) as PublicClient;
  return client;
}

let cache: { statuses: AgentStatus[]; expires: number } | undefined;

async function health(name: string, url: string | undefined): Promise<Omit<AgentStatus, "description">> {
  if (!url) return { name, online: false, problem: "no agent URL configured (SELLER_AGENT_URLS)" };
  try {
    const res = await fetch(new URL("/health", url), {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
      cache: "no-store",
    });
    return parseHealth(name, res.status, await res.json().catch(() => null));
  } catch (e) {
    return { name, online: false, problem: e instanceof Error && e.name === "TimeoutError" ? "the agent didn't answer" : "the agent is unreachable" };
  }
}

async function description(name: string): Promise<string | undefined> {
  const text = await getClient()
    .getEnsText({ name, key: "agent-context", universalResolverAddress: ensEnv.universalResolver })
    .catch(() => null);
  return text?.trim() || undefined;
}

export async function GET() {
  await connection();
  if (!cache || cache.expires < Date.now()) {
    const urls = parseAgentUrls(getServerEnv().sellerAgentUrls);
    const statuses = await Promise.all(
      LISTINGS.map(async (l): Promise<AgentStatus> => {
        const [h, d] = await Promise.all([health(l.name, urls[l.name]), description(l.name)]);
        return { ...h, description: d };
      }),
    );
    cache = { statuses, expires: Date.now() + CACHE_MS };
  }
  return Response.json(
    { agents: cache.statuses },
    { headers: { "cache-control": "public, max-age=15" } },
  );
}
