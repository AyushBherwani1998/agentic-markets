import OpenAI from "openai";
import { cleanRewrite, MAX_REWRITE_INPUT, reasoningEffortFor, REWRITE_INSTRUCTIONS } from "@/lib/intent-rewrite";
import { requirePrivyUser } from "@/lib/privy-server";
import { getServerEnv } from "@/lib/server-env";

// POST /api/bazaar/intent  {query}  →  {rewrite: string | null}
//
// The Bazaar search fallback: when the keyword parser can't make an order of a request,
// a model on Vercel AI Gateway (OpenAI SDK) rewrites it in the parser's canonical form
// ("Swap 1 ETH to USDC at 3,200 or better within 24 hours"). The browser parses the
// rewrite with the same parser, so the model never sets an amount or price by itself.
// Signed-in users only, since every call costs gateway credits.

const GATEWAY_URL = "https://ai-gateway.vercel.sh/v1";
const TIMEOUT_MS = 10_000;

export async function POST(request: Request) {
  const denied = await requirePrivyUser(request);
  if (denied) return denied;

  const env = getServerEnv();
  // Credentials, first found: AI_GATEWAY_API_KEY; OPENAI_API_KEY (calls OpenAI directly, no
  // gateway); the Vercel project's OIDC token, sent with each request on Vercel and in
  // VERCEL_OIDC_TOKEN locally after `vercel env pull` (it expires, so it's read per request).
  const direct = !env.aiGatewayApiKey && env.openaiApiKey;
  const apiKey =
    env.aiGatewayApiKey ??
    env.openaiApiKey ??
    request.headers.get("x-vercel-oidc-token") ??
    process.env.VERCEL_OIDC_TOKEN?.trim();
  if (!apiKey) {
    return Response.json({ error: "Set AI_GATEWAY_API_KEY or OPENAI_API_KEY on the server" }, { status: 503 });
  }

  const body = (await request.json().catch(() => null)) as { query?: unknown } | null;
  const query = typeof body?.query === "string" ? body.query.trim() : "";
  if (!query) return Response.json({ error: "query is required" }, { status: 400 });
  if (query.length > MAX_REWRITE_INPUT) {
    return Response.json({ error: `Keep the request under ${MAX_REWRITE_INPUT} characters` }, { status: 400 });
  }

  // OpenAI itself takes the model id without the gateway's "openai/" prefix.
  const client = new OpenAI({ apiKey, baseURL: direct ? undefined : GATEWAY_URL, timeout: TIMEOUT_MS, maxRetries: 1 });
  try {
    const effort = reasoningEffortFor(env.bazaarIntentModel);
    const response = await client.responses.create({
      model: direct ? env.bazaarIntentModel.replace(/^openai\//, "") : env.bazaarIntentModel,
      instructions: REWRITE_INSTRUCTIONS,
      input: query,
      max_output_tokens: 100,
      ...(effort ? { reasoning: { effort } } : {}),
    });
    return Response.json({ rewrite: cleanRewrite(response.output_text) });
  } catch (e) {
    console.error("bazaar intent rewrite failed", e);
    return Response.json({ error: "The search helper didn't answer" }, { status: 502 });
  }
}
