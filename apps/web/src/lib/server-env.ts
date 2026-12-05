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
    // Upstash Redis for agent logs. The Vercel Marketplace integration sets
    // KV_REST_API_*; a direct Upstash database uses UPSTASH_REDIS_REST_*.
    redisRestUrl:
      process.env.KV_REST_API_URL?.trim() ||
      process.env.UPSTASH_REDIS_REST_URL?.trim() ||
      undefined,
    redisRestToken:
      process.env.KV_REST_API_TOKEN?.trim() ||
      process.env.UPSTASH_REDIS_REST_TOKEN?.trim() ||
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
