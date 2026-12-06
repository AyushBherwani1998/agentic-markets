import { connection } from "next/server";
import { parseHealth, type AgentStatus, type BazaarAgent } from "@/lib/bazaar";
import { agentDescription, agentEndpoint, agentKey, serverClient } from "@/lib/jobhook/agent-endpoints";
import { readAgentToken } from "@/lib/jobhook/agent-token";
import { JobHookNotDeployedError } from "@/lib/jobhook/contracts";
import { readMandateOffer } from "@/lib/jobhook/mandates";
import { readSellers } from "@/lib/jobhook/sellers";

// GET /api/bazaar: every seller on JobMarket, read from the chain (SellerRegistered + getSeller),
// with its agent token (pool price, JobHook revenue stats), its ENS description and its agent's
// live /health (which also advertises its services: ["swap"], ["yield"]; missing = ["swap"]), and
// its JobMandates offer (price per day, runs). No hard-coded list: a seller appears
// once it registers. The agent's URL is its ENS agent-endpoint[api] record, or a
// SELLER_AGENT_URLS override. Cached per instance for 30 s.

const CACHE_MS = 30_000;
const HEALTH_TIMEOUT_MS = 4_000;

let cache: { agents: BazaarAgent[]; expires: number } | undefined;

async function health(name: string, url: string | undefined): Promise<Omit<AgentStatus, "description">> {
  if (!url) return { name, online: false, problem: "the seller hasn't published its agent's endpoint (agent-endpoint[api])" };
  try {
    const res = await fetch(new URL("/health", url), { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS), cache: "no-store" });
    return parseHealth(name, res.status, await res.json().catch(() => null));
  } catch (e) {
    return { name, online: false, problem: e instanceof Error && e.name === "TimeoutError" ? "the agent didn't answer" : "the agent is unreachable" };
  }
}

async function load(): Promise<BazaarAgent[]> {
  const sellers = await readSellers(serverClient());
  return Promise.all(
    sellers
      .filter((s) => s.listed && !s.delisted)
      .map(async (s): Promise<BazaarAgent> => {
        const url = await agentEndpoint(s.name);
        const [h, description, tokenRead, offer] = await Promise.all([
          health(s.name, url),
          agentDescription(s.name),
          readAgentToken(serverClient(), s.agentId).then(
            (token) => ({ token, error: undefined }),
            (e: unknown) => {
              const error = e instanceof Error ? (e as Error & { shortMessage?: string }).shortMessage ?? e.message : String(e);
              console.error(`bazaar: couldn't read ${s.name}'s agent token`, e);
              return { token: null, error };
            },
          ),
          readMandateOffer(serverClient(), s.agentId).catch((e: unknown) => {
            console.error(`bazaar: couldn't read ${s.name}'s mandate offer`, e);
            return null;
          }),
        ]);
        const { services, ...status } = h;
        return {
          ...status,
          description,
          agentId: s.agentId.toString(),
          services: services ?? ["swap"],
          fee: s.fee.toString(),
          bond: s.bond.toString(),
          stake: s.stake.toString(),
          token: tokenRead.token,
          tokenError: tokenRead.error,
          settledJobs: s.settledJobs,
          disputesLost: s.disputesLost,
          active: s.active,
          hireable: Boolean(url && agentKey(s.name)),
          mandateFeePerDay: (offer?.feePerDay ?? 0n).toString(),
          mandateRuns: Number(offer?.runs ?? 0n),
        };
      }),
  );
}

export async function GET() {
  await connection();
  if (!cache || cache.expires < Date.now()) {
    try {
      cache = { agents: await load(), expires: Date.now() + CACHE_MS };
    } catch (e) {
      if (e instanceof JobHookNotDeployedError) return Response.json({ error: e.message }, { status: 503 });
      if (!cache) return Response.json({ error: e instanceof Error ? e.message : "Couldn't read JobMarket" }, { status: 502 });
      // Serve the last good list if a refresh fails (RPC hiccup).
    }
  }
  return Response.json({ agents: cache.agents }, { headers: { "cache-control": "public, max-age=15" } });
}
