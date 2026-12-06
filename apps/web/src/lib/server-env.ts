import "server-only";
import { publicEnv, type BundlerStatus } from "./env";

export function getServerEnv() {
  return {
    privyAppSecret: process.env.PRIVY_APP_SECRET?.trim() || undefined,
    pimlicoApiKey: process.env.PIMLICO_API_KEY?.trim() || undefined,
    pimlicoSponsorshipPolicyId:
      process.env.PIMLICO_SPONSORSHIP_POLICY_ID?.trim() || undefined,
    // Server-side Sepolia RPC (e.g. an unrestricted Alchemy key). Falls back to
    // NEXT_PUBLIC_SEPOLIA_RPC_URL, then viem's public default.
    sepoliaRpcUrl:
      process.env.SEPOLIA_RPC_URL?.trim() || publicEnv.sepoliaRpcUrl,
    // Seller agents the Bazaar checks: "name.eth=https://agent-url,…".
    sellerAgentUrls: process.env.SELLER_AGENT_URLS?.trim() || undefined,
    // API keys for the agents' POST routes: "name.eth=<key>,…" (server only).
    sellerAgentKeys: process.env.SELLER_AGENT_KEYS?.trim() || undefined,
    // Vercel AI Gateway, for the Bazaar search fallback. Optional on Vercel, where
    // the project's OIDC token is used instead (locally: `vercel env pull`).
    aiGatewayApiKey: process.env.AI_GATEWAY_API_KEY?.trim() || undefined,
    // Or an OpenAI key, to call OpenAI directly (e.g. testing locally without Vercel).
    // Used only when AI_GATEWAY_API_KEY is not set.
    openaiApiKey: process.env.OPENAI_API_KEY?.trim() || undefined,
    // Gateway model id (provider/model) for the Bazaar search fallback.
    bazaarIntentModel:
      process.env.BAZAAR_INTENT_MODEL?.trim() || "openai/gpt-5.4-nano",
    // Postgres for agent logs. The Vercel Marketplace Neon integration sets
    // DATABASE_URL (and POSTGRES_URL).
    databaseUrl:
      process.env.DATABASE_URL?.trim() ||
      process.env.POSTGRES_URL?.trim() ||
      undefined,
  };
}

export function getBundlerStatus(): BundlerStatus {
  const env = getServerEnv();
  const bundlerConfigured = Boolean(env.pimlicoApiKey);
  const authConfigured = Boolean(env.privyAppSecret && publicEnv.privyAppId);
  const isProduction = process.env.NODE_ENV === "production";

  let reason: string | undefined;
  if (!bundlerConfigured) {
    reason = "PIMLICO_API_KEY is not set on the server.";
  } else if (!authConfigured && isProduction) {
    reason =
      "PRIVY_APP_SECRET is required in production so only signed-in users can spend gas sponsorship.";
  }

  return {
    bundlerConfigured,
    authConfigured,
    sponsorshipPolicyConfigured: Boolean(env.pimlicoSponsorshipPolicyId),
    sponsorshipAvailable: reason === undefined,
    reason,
  };
}
