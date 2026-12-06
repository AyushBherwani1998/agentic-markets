import { connection, type NextRequest } from "next/server";
import { createPublicClient, getAddress, http, isAddress, type PublicClient } from "viem";
import { sepolia } from "viem/chains";
import { agentEndpoint, agentKey } from "@/lib/jobhook/agent-endpoints";
import { JobHookNotDeployedError, readSellerQuote } from "@/lib/jobhook/contracts";
import { requirePrivyUser } from "@/lib/privy-server";
import { getServerEnv } from "@/lib/server-env";

// POST /api/hire/spawn  {seller, buyer, terms?: {outcome, tokenIn, tokenOut, amountIn, minAmountOut, deadline}}
//
// `terms` is for a one-off order (the agent hashes them and returns termsHash). A mandate hire
// (JobMandates) omits it: the agent only sets up the executor, and the response has no termsHash.
//
// Step 1 of hiring: asks the seller's agent for the buyer's executor (its
// ENSv2 subname, created or reused). The agent's API key stays here. Also
// returns the seller's agentId and flat USDC fee for `createOrder`, read on chain.
// Integers travel as decimal strings; `outcome` is a number (0 Balance, 1 VaultValue).
// tokenOut may be the zero address (native ETH) for Balance orders.

let client: PublicClient | undefined;
const getClient = () =>
  (client ??= createPublicClient({ chain: sepolia, transport: http(getServerEnv().sepoliaRpcUrl) }) as PublicClient);

const bad = (error: string, status = 400) => Response.json({ error }, { status });
const uint = (v: unknown) => (typeof v === "string" && /^\d{1,78}$/.test(v) ? BigInt(v) : null);

export async function POST(request: NextRequest) {
  await connection();
  const denied = await requirePrivyUser(request);
  if (denied) return denied;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return bad("Body must be JSON");
  }
  const seller = typeof body.seller === "string" ? body.seller.toLowerCase() : "";
  // Any seller registered on JobMarket (checked on chain below), named <label>.eth.
  if (!/^[a-z0-9-]{1,63}\.eth$/.test(seller)) return bad("Unknown seller");
  if (typeof body.buyer !== "string" || !isAddress(body.buyer)) return bad("buyer must be an address");
  const withTerms = body.terms !== undefined && body.terms !== null;
  const t = (body.terms ?? {}) as Record<string, unknown>;
  const outcome = t.outcome === undefined ? 0 : t.outcome;
  if (withTerms) {
    if (outcome !== 0 && outcome !== 1) return bad("outcome must be 0 (Balance) or 1 (VaultValue)");
    if (
      typeof t.tokenIn !== "string" || !isAddress(t.tokenIn) || typeof t.tokenOut !== "string" || !isAddress(t.tokenOut)
      || !uint(t.amountIn) || !uint(t.minAmountOut) || !uint(t.deadline)
    ) return bad("terms are incomplete");
  }

  const url = await agentEndpoint(seller);
  const key = agentKey(seller);
  if (!url || !key) return bad(`${seller}'s agent isn't connected for hiring yet (no agent endpoint or API key on this server)`, 503);

  let quote;
  try {
    quote = await readSellerQuote(getClient(), seller);
  } catch (e) {
    if (e instanceof JobHookNotDeployedError) return bad(e.message, 503);
    return bad(e instanceof Error ? e.message : "Couldn't read the seller on chain", 502);
  }
  if (!quote.active) return bad(`${seller} isn't taking orders right now`, 409);

  const res = await fetch(new URL("/spawn", url), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({
      buyer: getAddress(body.buyer),
      ...(withTerms
        ? {
            terms: {
              outcome,
              tokenIn: t.tokenIn,
              tokenOut: t.tokenOut,
              amountIn: t.amountIn,
              minAmountOut: t.minAmountOut,
              deadline: t.deadline,
            },
          }
        : {}),
    }),
    signal: AbortSignal.timeout(120_000), // registering a name can take a few blocks
    cache: "no-store",
  }).catch((e: unknown) => e as Error);
  if (res instanceof Error) return bad(`${seller}'s agent didn't answer: ${res.message}`, 502);
  const agent = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) return bad(String(agent.error ?? `${seller}'s agent answered ${res.status}`), res.status === 429 ? 429 : 502);

  return Response.json({
    seller,
    agentId: quote.agentId.toString(),
    fee: quote.fee.toString(),
    executor: agent.executor,
    name: agent.name,
    label: agent.label,
    tokenId: agent.tokenId,
    ...(withTerms ? { termsHash: agent.termsHash } : {}),
  });
}
