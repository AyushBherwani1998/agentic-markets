import "server-only";
import { publicEnv, type BundlerStatus } from "./env";

export function getServerEnv() {
  return {
    privyAppSecret: process.env.PRIVY_APP_SECRET?.trim() || undefined,
    pimlicoApiKey: process.env.PIMLICO_API_KEY?.trim() || undefined,
    pimlicoSponsorshipPolicyId:
      process.env.PIMLICO_SPONSORSHIP_POLICY_ID?.trim() || undefined,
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
