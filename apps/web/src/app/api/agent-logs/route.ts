import { connection, type NextRequest } from "next/server";
import {
  createPublicClient,
  http,
  isHex,
  keccak256,
  parseAbi,
  toBytes,
  zeroAddress,
  type Address,
  type PublicClient,
} from "viem";
import { normalize } from "viem/ens";
import { sepolia } from "viem/chains";
import {
  parseSubmission,
  toEntry,
  verifySubmission,
} from "@/lib/agent-logs/protocol";
import { getAgentLogStore, type ListQuery } from "@/lib/agent-logs/store";
import { ensEnv } from "@/lib/env";
import { getServerEnv } from "@/lib/server-env";

// Agent activity logs (docs/design.md, section 5.7).
//
// POST: a seller agent submits an EIP-712 signed entry. It is stored only if
//       the signature verifies for the address the seller's ENS name resolves
//       to (EOA or smart account), or for a `<label>.eth` that resolves to
//       nothing yet, its owner in the ETH registry; the seq is higher than the
//       seller's last one; and the seller is under its rate limit.
// GET:  ?orderId=0x… | ?seller=name.eth | (neither: global feed)
//       ?orderId=0x…&seller=name.eth keeps only that seller's entries for the
//       order (anyone can post under their own name with any orderId).
//       &limit=1..500 (default 100) &after=<receivedAt ms cursor>
//       Returns entries oldest first.

const MAX_BODY_BYTES = 4096;
const ADDRESS_CACHE_MS = 60_000;

let client: PublicClient | undefined;
function getClient(): PublicClient {
  client ??= createPublicClient({
    chain: sepolia,
    transport: http(getServerEnv().sepoliaRpcUrl),
  }) as PublicClient;
  return client;
}

// Per-instance cache of seller name -> addr(60).
const addressCache = new Map<string, { address: Address | null; expires: number }>();

const ownerCache = new Map<string, { address: Address | null; expires: number }>();
const ethRegistryAbi = parseAbi(["function getOwner(uint256 anyId) view returns (address)"]);

/** ETH registry owner of a `<label>.eth` name (sellers' names are second-level). */
async function resolveOwner(name: string): Promise<Address | null> {
  const parts = name.split(".");
  if (parts.length !== 2 || parts[1] !== "eth") return null;
  const hit = ownerCache.get(name);
  if (hit && hit.expires > Date.now()) return hit.address;
  const owner = await getClient().readContract({
    address: ensEnv.ethRegistry,
    abi: ethRegistryAbi,
    functionName: "getOwner",
    args: [BigInt(keccak256(toBytes(parts[0])))],
  });
  const address = owner === zeroAddress ? null : owner;
  ownerCache.set(name, { address, expires: Date.now() + ADDRESS_CACHE_MS });
  return address;
}

async function resolveAddress(name: string): Promise<Address | null> {
  const hit = addressCache.get(name);
  if (hit && hit.expires > Date.now()) return hit.address;
  const address = await getClient().getEnsAddress({
    name,
    universalResolverAddress: ensEnv.universalResolver,
  });
  addressCache.set(name, { address, expires: Date.now() + ADDRESS_CACHE_MS });
  return address;
}

const error = (message: string, status: number, extra?: object) =>
  Response.json({ error: message, ...extra }, { status });

export async function POST(request: NextRequest) {
  const store = getAgentLogStore();
  if (!store) {
    return error("Agent log storage is not configured (DATABASE_URL).", 503);
  }

  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) return error("Body too large", 413);
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return error("Body too large", 413);

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return error("Invalid JSON body", 400);
  }

  const parsed = parseSubmission(body, Math.floor(Date.now() / 1000));
  if (!parsed.ok) return error(parsed.error, 400);

  let verified;
  try {
    verified = await verifySubmission(parsed.message, parsed.signature, {
      resolveAddress,
      resolveOwner,
      verifyTypedData: (args) => getClient().verifyTypedData(args),
    });
  } catch {
    return error("Could not resolve the seller's ENS name. Try again.", 502);
  }
  if (!verified.ok) return error(verified.error, verified.status);

  const entry = toEntry(parsed.message, parsed.signature, verified.signer, Date.now());
  let result;
  try {
    result = await store.append(entry);
  } catch (e) {
    console.error("agent-logs append failed", e);
    return error("Agent log storage is unavailable. Try again.", 503);
  }
  if (!result.ok) {
    return result.reason === "stale-seq"
      ? error("seq must be higher than the last accepted seq", 409, { lastSeq: result.lastSeq })
      : error("Rate limit exceeded", 429);
  }
  return Response.json({ entry }, { status: 201 });
}

export async function GET(request: NextRequest) {
  await connection();
  const store = getAgentLogStore();
  if (!store) {
    return error("Agent log storage is not configured (DATABASE_URL).", 503);
  }

  const params = request.nextUrl.searchParams;
  const orderId = params.get("orderId");
  const seller = params.get("seller");

  let query: ListQuery;
  let sellerName: string | undefined;
  if (seller) {
    try {
      sellerName = normalize(seller);
    } catch {
      return error("seller is not a valid ENS name", 400);
    }
  }
  if (orderId) {
    if (!isHex(orderId, { strict: true }) || orderId.length !== 66) {
      return error("orderId must be a 32-byte hex string", 400);
    }
    query = { kind: "order", orderId, seller: sellerName };
  } else if (sellerName) {
    query = { kind: "seller", seller: sellerName };
  } else {
    query = { kind: "feed" };
  }

  const limit = Math.min(Math.max(Number(params.get("limit") ?? 100) || 100, 1), 500);
  const afterParam = params.get("after");
  const after = afterParam === null ? undefined : Number(afterParam);
  if (after !== undefined && !Number.isFinite(after)) {
    return error("after must be a receivedAt timestamp in ms", 400);
  }

  let entries;
  try {
    entries = await store.list(query, { limit, after });
  } catch (e) {
    console.error("agent-logs list failed", e);
    return error("Agent log storage is unavailable. Try again.", 503);
  }
  return Response.json(
    {
      entries,
      cursor: entries.at(-1)?.receivedAt ?? after ?? null,
      store: store.kind,
    },
    { headers: { "cache-control": "no-store" } },
  );
}
