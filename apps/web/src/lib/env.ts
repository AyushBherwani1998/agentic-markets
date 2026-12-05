import { getAddress, isAddress, type Address } from "viem";

// Public (browser-safe) configuration. NEXT_PUBLIC_* values are inlined at
// build time, so they must be referenced as literal `process.env.X` accesses.

function optionalAddress(value: string | undefined): Address | undefined {
  const v = value?.trim();
  return v && isAddress(v) ? getAddress(v) : undefined;
}

function addressOr(value: string | undefined, fallback: Address): Address {
  return optionalAddress(value) ?? fallback;
}

export const publicEnv = {
  privyAppId: process.env.NEXT_PUBLIC_PRIVY_APP_ID?.trim() ?? "",
  privyClientId: process.env.NEXT_PUBLIC_PRIVY_CLIENT_ID?.trim() || undefined,
  sepoliaRpcUrl: process.env.NEXT_PUBLIC_SEPOLIA_RPC_URL?.trim() || undefined,
} as const;

// ENSv2 on Sepolia. Defaults are the ensdomains/contracts-v2 v1.0.1 deployment;
// the parent name and JobHook registrar come from the deploy scripts
// (packages/contracts/deployments/sepolia/<parent>.json).
export const ensEnv = {
  parentName: (
    process.env.NEXT_PUBLIC_ENS_PARENT_NAME?.trim() ||
    process.env.NEXT_PUBLIC_BUYER_PARENT_NAME?.trim() ||
    "jobhook.eth"
  ).toLowerCase(),
  subnameRegistrar: optionalAddress(
    process.env.NEXT_PUBLIC_ENS_SUBNAME_REGISTRAR,
  ),
  userRegistry: optionalAddress(process.env.NEXT_PUBLIC_ENS_USER_REGISTRY),
  ethRegistry: addressOr(
    process.env.NEXT_PUBLIC_ENS_ETH_REGISTRY,
    "0xD4eBcbBdF463C9c45784603Db0dDD499BC44A8B4",
  ),
  universalResolver: addressOr(
    process.env.NEXT_PUBLIC_ENS_UNIVERSAL_RESOLVER,
    "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe",
  ),
  verifiableFactory: addressOr(
    process.env.NEXT_PUBLIC_ENS_VERIFIABLE_FACTORY,
    "0xDa70306C98E97eCe36F997a21368e53298572991",
  ),
  permissionedResolverImpl: addressOr(
    process.env.NEXT_PUBLIC_ENS_PERMISSIONED_RESOLVER_IMPL,
    "0x115eb53F0c60696633855F90b138178Fb40b2b2C",
  ),
  reverseRegistrar: addressOr(
    process.env.NEXT_PUBLIC_ENS_REVERSE_REGISTRAR,
    "0xA0a1AbcDAe1a2a4A2EF8e9113Ff0e02DD81DC0C6",
  ),
} as const;

export const isPrivyConfigured = publicEnv.privyAppId.length > 0;
export const isEnsConfigured = ensEnv.subnameRegistrar !== undefined;

export type BundlerStatus = {
  bundlerConfigured: boolean;
  authConfigured: boolean;
  sponsorshipPolicyConfigured: boolean;
  /** True when the proxy will accept requests from the current deployment. */
  sponsorshipAvailable: boolean;
  reason?: string;
};
