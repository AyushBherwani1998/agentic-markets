import { PrivyClient } from "@privy-io/node";
import { connection, type NextRequest } from "next/server";
import { sepolia } from "viem/chains";
import { publicEnv } from "@/lib/env";
import { getBundlerStatus, getServerEnv } from "@/lib/server-env";

// Server-side proxy for the Pimlico ERC-4337 bundler and ERC-7677 paymaster.
// Keeps PIMLICO_API_KEY (and the sponsorship policy) out of the browser and
// only forwards the JSON-RPC methods the app needs.

const PIMLICO_URL = `https://api.pimlico.io/v2/${sepolia.id}/rpc`;

const ALLOWED_METHODS = new Set([
  "eth_chainId",
  "eth_supportedEntryPoints",
  "eth_estimateUserOperationGas",
  "eth_sendUserOperation",
  "eth_getUserOperationByHash",
  "eth_getUserOperationReceipt",
  "pimlico_getUserOperationGasPrice",
  "pimlico_getUserOperationStatus",
  "pm_getPaymasterStubData",
  "pm_getPaymasterData",
]);

// ERC-7677: params are [userOperation, entryPoint, chainId, context].
const PAYMASTER_METHODS = new Set([
  "pm_getPaymasterStubData",
  "pm_getPaymasterData",
]);

type JsonRpcRequest = {
  jsonrpc: "2.0";
  id: number | string | null;
  method: string;
  params?: unknown[];
};

let privyClient: PrivyClient | undefined;

function getPrivyClient(appSecret: string) {
  privyClient ??= new PrivyClient({ appId: publicEnv.privyAppId, appSecret });
  return privyClient;
}

function rpcError(
  id: JsonRpcRequest["id"],
  message: string,
  status: number,
  code = -32000,
) {
  return Response.json(
    { jsonrpc: "2.0", id, error: { code, message } },
    { status },
  );
}

function isJsonRpcRequest(value: unknown): value is JsonRpcRequest {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as JsonRpcRequest).method === "string"
  );
}

function withSponsorshipPolicy(
  request: JsonRpcRequest,
  policyId: string | undefined,
): JsonRpcRequest {
  if (!policyId || !PAYMASTER_METHODS.has(request.method)) return request;
  const params = [...(request.params ?? [])];
  const context =
    typeof params[3] === "object" && params[3] !== null ? params[3] : {};
  params[3] = { ...context, sponsorshipPolicyId: policyId };
  return { ...request, params };
}

export async function GET() {
  await connection();
  return Response.json(getBundlerStatus());
}

export async function POST(request: NextRequest) {
  const status = getBundlerStatus();
  const env = getServerEnv();

  if (!status.sponsorshipAvailable || !env.pimlicoApiKey) {
    return rpcError(null, status.reason ?? "Bundler unavailable", 503);
  }

  if (env.privyAppSecret) {
    const token = request.headers
      .get("authorization")
      ?.replace(/^Bearer\s+/i, "");
    if (!token) return rpcError(null, "Missing Privy access token", 401);
    try {
      await getPrivyClient(env.privyAppSecret)
        .utils()
        .auth()
        .verifyAccessToken(token);
    } catch {
      return rpcError(null, "Invalid Privy access token", 401);
    }
  }
  // TODO: tie each sponsored user operation to the caller's smart account
  // (sender == counterfactual address of the user's embedded wallet) and add
  // per-user rate limits. Until then, cap spend with a Pimlico sponsorship policy.

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return rpcError(null, "Invalid JSON body", 400, -32700);
  }

  const batch = Array.isArray(body) ? body : [body];
  if (batch.length === 0 || batch.length > 10) {
    return rpcError(null, "Invalid batch size", 400, -32600);
  }
  for (const item of batch) {
    if (!isJsonRpcRequest(item)) {
      return rpcError(null, "Invalid JSON-RPC request", 400, -32600);
    }
    if (!ALLOWED_METHODS.has(item.method)) {
      return rpcError(
        item.id,
        `Method ${item.method} is not allowed`,
        403,
        -32601,
      );
    }
  }

  const forwarded = (batch as JsonRpcRequest[]).map((item) =>
    withSponsorshipPolicy(item, env.pimlicoSponsorshipPolicyId),
  );

  const upstream = await fetch(
    `${PIMLICO_URL}?apikey=${encodeURIComponent(env.pimlicoApiKey)}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(Array.isArray(body) ? forwarded : forwarded[0]),
      cache: "no-store",
    },
  );

  return new Response(upstream.body, {
    status: upstream.status,
    headers: { "content-type": "application/json" },
  });
}
