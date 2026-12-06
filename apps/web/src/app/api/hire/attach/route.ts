import { hashDelegation } from "@metamask/smart-accounts-kit/utils";
import { connection, type NextRequest } from "next/server";
import { createPublicClient, http, isAddressEqual, isHex, type Hex, type PublicClient } from "viem";
import { sepolia } from "viem/chains";
import { agentEndpoint, agentKey } from "@/lib/jobhook/agent-endpoints";
import {
  hasMarketCaveat,
  isDeployed,
  jobhookContracts,
  jobMarketAbi,
  ORDER_STATUS,
  type OrderDelegation,
} from "@/lib/jobhook/contracts";
import { requirePrivyUser } from "@/lib/privy-server";
import { getServerEnv } from "@/lib/server-env";

// POST /api/hire/attach  {seller, label, orderId, termsHash, delegation}
//
// Last step of hiring, after JobMarket.createOrder: hands the buyer's signed
// delegation to the seller's agent, whose executor redeems it. Checked on chain
// first: the order is open, the delegation is the one the order recorded (same
// EIP-712 hash, from the order's buyer, to the order's executor, carrying the
// JobMarketEnforcer caveat), and the order's terms hash (which includes the
// outcome) is the one the agent computed at spawn.

let client: PublicClient | undefined;
const getClient = () =>
  (client ??= createPublicClient({ chain: sepolia, transport: http(getServerEnv().sepoliaRpcUrl) }) as PublicClient);

const bad = (error: string, status = 400) => Response.json({ error }, { status });
const isBytes32 = (v: unknown): v is Hex => typeof v === "string" && isHex(v) && v.length === 66;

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
  const label = typeof body.label === "string" ? body.label : "";
  if (!/^[a-z0-9-]{1,63}\.eth$/.test(seller) || !/^[a-z0-9-]{1,63}$/.test(label)) return bad("Unknown seller or executor");
  if (!isBytes32(body.orderId) || !isBytes32(body.termsHash)) return bad("orderId and termsHash must be 32-byte hex");
  const delegation = body.delegation as OrderDelegation | undefined;
  if (!delegation || typeof delegation !== "object" || !Array.isArray(delegation.caveats)) return bad("delegation is missing");

  if (!isDeployed()) return bad("JobHook v2 isn't deployed yet", 503);
  let delegationHash: Hex;
  try {
    delegationHash = hashDelegation(delegation);
  } catch {
    return bad("delegation is malformed");
  }

  const order = await getClient()
    .readContract({ address: jobhookContracts.jobMarket, abi: jobMarketAbi, functionName: "getOrder", args: [body.orderId] })
    .catch(() => null);
  if (!order || order.status === 0) return bad("No such order on JobMarket", 404);
  if (ORDER_STATUS[order.status] !== "Open") return bad(`The order is ${ORDER_STATUS[order.status]}`, 409);
  if (order.delegationHash.toLowerCase() !== delegationHash.toLowerCase()) return bad("delegation isn't the one the order recorded");
  if (!isAddressEqual(delegation.delegator, order.buyer)) return bad("delegation isn't from the order's buyer");
  if (!isAddressEqual(delegation.delegate, order.executor)) return bad("delegation isn't to the order's executor");
  if (!hasMarketCaveat(delegation)) return bad("delegation has no JobMarketEnforcer caveat, so a fill can't reach the market");
  if (order.termsHash.toLowerCase() !== body.termsHash.toLowerCase()) return bad("termsHash doesn't match the order");

  const url = await agentEndpoint(seller);
  const key = agentKey(seller);
  if (!url || !key) return bad(`${seller}'s agent isn't connected for hiring yet`, 503);

  const res = await fetch(new URL(`/executors/${encodeURIComponent(label)}/order`, url), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({ orderId: body.orderId, delegationHash, termsHash: body.termsHash, delegation }),
    signal: AbortSignal.timeout(120_000),
    cache: "no-store",
  }).catch((e: unknown) => e as Error);
  if (res instanceof Error) return bad(`${seller}'s agent didn't answer: ${res.message}`, 502);
  const agent = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) return bad(String(agent.error ?? `${seller}'s agent answered ${res.status}`), 502);
  return Response.json({ ok: true, executor: agent.name ?? `${label}.${seller}` });
}
