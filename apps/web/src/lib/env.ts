// Public (browser-safe) configuration. NEXT_PUBLIC_* values are inlined at
// build time, so they must be referenced as literal `process.env.X` accesses.

export const publicEnv = {
  privyAppId: process.env.NEXT_PUBLIC_PRIVY_APP_ID?.trim() ?? "",
  privyClientId: process.env.NEXT_PUBLIC_PRIVY_CLIENT_ID?.trim() || undefined,
  sepoliaRpcUrl: process.env.NEXT_PUBLIC_SEPOLIA_RPC_URL?.trim() || undefined,
  buyerParentName:
    process.env.NEXT_PUBLIC_BUYER_PARENT_NAME?.trim() || "jobhook.eth",
} as const;

export const isPrivyConfigured = publicEnv.privyAppId.length > 0;

export type BundlerStatus = {
  bundlerConfigured: boolean;
  authConfigured: boolean;
  sponsorshipPolicyConfigured: boolean;
  /** True when the proxy will accept requests from the current deployment. */
  sponsorshipAvailable: boolean;
  reason?: string;
};
