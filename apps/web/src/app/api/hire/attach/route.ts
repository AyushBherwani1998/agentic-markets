import { hashDelegation } from "@metamask/smart-accounts-kit/utils";
import { connection, type NextRequest } from "next/server";
import { createPublicClient, http, isAddressEqual, isHex, type Hex, type PublicClient } from "viem";
import { sepolia } from "viem/chains";
import { agentEndpoint, agentKey } from "@/lib/jobhook/agent-endpoints";
import {
  hasMandateCaveat,
  hasMarketCaveat,
  isDeployed,
  jobhookContracts,
  jobMandatesAbi,
  jobMarketAbi,
  MANDATE_STATUS,
  mandatesDeployed,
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
//
// POST /api/hire/attach  {kind: "mandate", seller, label, mandateId, delegation}
//
// Last step of a mandate hire, after JobMandates.createMandate: checked on chain
// first (JobMandates.mandateOf(delegator, hash) is this mandateId, the mandate is
// active and is this seller's, the delegation is to its executor and carries the
// JobMarketEnforcer caveat with the mandate terms 0x01), then forwarded to the
// agent's POST /executors/:label/mandate {mandateId, delegationHash, delegation}.

let client: PublicClient | undefined;
const getClient = () =>
  (client ??= createPublicClient({ chain: sepolia, transport: http(getServerEnv().sepoliaRpcUrl) }) as PublicClient);

const bad = (error: string, status = 400) => Response.json({ error }, { status });

/** Reads until `found` (up to ~6 s): the order may be a block ahead of this server's RPC. */
async function untilFound<T>(read: () => Promise<T>, found: (v: T) => boolean, tries = 5): Promise<T> {
  let v = await read();
  for (let i = 1; i < tries && !found(v); i++) {
    await new Promise((r) => setTimeout(r, 1200));
    v = await read();
  }
  return v;
}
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
  if (body.kind === "mandate") return attachMandate(seller, label, body);
  if (body.kind !== undefined && body.kind !== "order") return bad("kind must be \"order\" or \"mandate\"");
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

  // Right after the hire's user operation, this RPC may not have the block yet: retry briefly.
  const orderId = body.orderId as Hex;
  const order = await untilFound(
    () =>
      getClient()
        .readContract({ address: jobhookContracts.jobMarket, abi: jobMarketAbi, functionName: "getOrder", args: [orderId] })
        .catch(() => null),
    (o) => Boolean(o && o.status !== 0),
  );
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

async function attachMandate(seller: string, label: string, body: Record<string, unknown>): Promise<Response> {
  const mandateId = body.mandateId;
  if (!isBytes32(mandateId)) return bad("mandateId must be 32-byte hex");
  const delegation = body.delegation as OrderDelegation | undefined;
  if (!delegation || typeof delegation !== "object" || !Array.isArray(delegation.caveats)) return bad("delegation is missing");
  if (!isDeployed() || !mandatesDeployed()) return bad("JobMandates isn't deployed yet", 503);
  let delegationHash: Hex;
  try {
    delegationHash = hashDelegation(delegation);
  } catch {
    return bad("delegation is malformed");
  }

  const client = getClient();
  const mandates = { address: jobhookContracts.jobMandates, abi: jobMandatesAbi } as const;
  const [recorded, m, active] = await untilFound(
    () =>
      Promise.all([
        client.readContract({ ...mandates, functionName: "mandateOf", args: [delegation.delegator, delegationHash] }).catch(() => null),
        client.readContract({ ...mandates, functionName: "getMandate", args: [mandateId] }).catch(() => null),
        client.readContract({ ...mandates, functionName: "isActive", args: [mandateId] }).catch(() => null),
      ]),
    ([, mm]) => Boolean(mm && mm.status !== 0),
  );
  if (!m || m.status === 0) return bad("No such mandate on JobMandates", 404);
  if (!recorded || recorded.toLowerCase() !== mandateId.toLowerCase()) return bad("delegation isn't the one the mandate recorded");
  if (!active) return bad(`The mandate is ${MANDATE_STATUS[m.status] === "Cancelled" ? "cancelled" : "over"}`, 409);
  if (!isAddressEqual(delegation.delegator, m.buyer)) return bad("delegation isn't from the mandate's buyer");
  if (!isAddressEqual(delegation.delegate, m.executor)) return bad("delegation isn't to the mandate's executor");
  if (!hasMandateCaveat(delegation)) return bad("delegation has no JobMarketEnforcer caveat with the mandate terms 0x01");
  const s = await client
    .readContract({ address: jobhookContracts.jobMarket, abi: jobMarketAbi, functionName: "getSeller", args: [m.agentId] })
    .catch(() => null);
  if (!s || `${s.label}.eth` !== seller) return bad(`The mandate isn't with ${seller}`);

  const url = await agentEndpoint(seller);
  const key = agentKey(seller);
  if (!url || !key) return bad(`${seller}'s agent isn't connected for hiring yet`, 503);

  const res = await fetch(new URL(`/executors/${encodeURIComponent(label)}/mandate`, url), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({ mandateId, delegationHash, delegation }),
    signal: AbortSignal.timeout(120_000),
    cache: "no-store",
  }).catch((e: unknown) => e as Error);
  if (res instanceof Error) return bad(`${seller}'s agent didn't answer: ${res.message}`, 502);
  const agent = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) return bad(String(agent.error ?? `${seller}'s agent answered ${res.status}`), 502);
  return Response.json({ ok: true, mandateId, executor: agent.name ?? `${label}.${seller}` });
}
