import { buyerAvatarUri } from "@/lib/avatar";
import {
  BaseError,
  decodeErrorResult,
  isHex,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { ensEnv } from "../env";
import {
  buildClaimCalls,
  ownedResolverSalt,
  subnameRegistrarAbi,
  verifiableFactoryAbi,
  type ClaimCall,
} from "./claim-calls";

function registrar(): Address {
  if (!ensEnv.subnameRegistrar) {
    throw new Error(
      "Usernames are not live yet: NEXT_PUBLIC_ENS_SUBNAME_REGISTRAR is not set.",
    );
  }
  return ensEnv.subnameRegistrar;
}

/** registrar.available(label): well formed, not reserved, not registered. */
export function isUsernameAvailable(client: PublicClient, label: string) {
  return client.readContract({
    address: registrar(),
    abi: subnameRegistrarAbi,
    functionName: "available",
    args: [label],
  });
}

/** The name this account already claimed through the registrar, if any. */
export async function getClaimedName(
  client: PublicClient,
  account: Address,
): Promise<string | null> {
  const name = await client.readContract({
    address: registrar(),
    abi: subnameRegistrarAbi,
    functionName: "nameOf",
    args: [account],
  });
  return name || null;
}

export async function getRegistrarParentName(client: PublicClient) {
  return client.readContract({
    address: registrar(),
    abi: subnameRegistrarAbi,
    functionName: "parentName",
  });
}

/** Builds the claim batch, reading the account's predicted resolver from chain. */
export async function prepareClaimCalls(
  client: PublicClient,
  { label, account }: { label: string; account: Address },
): Promise<{ calls: ClaimCall[]; resolver: Address }> {
  const resolver = await client.readContract({
    address: ensEnv.verifiableFactory,
    abi: verifiableFactoryAbi,
    functionName: "predictProxyAddress",
    args: [account, ownedResolverSalt(account)],
  });
  const code = await client.getCode({ address: resolver });
  const calls = buildClaimCalls({
    label,
    parentName: ensEnv.parentName,
    account,
    resolver,
    resolverDeployed: Boolean(code && code !== "0x"),
    avatar: buyerAvatarUri(label),
    addresses: {
      subnameRegistrar: registrar(),
      verifiableFactory: ensEnv.verifiableFactory,
      permissionedResolverImpl: ensEnv.permissionedResolverImpl,
      reverseRegistrar: ensEnv.reverseRegistrar,
    },
  });
  return { calls, resolver };
}

export type EnsIdentity = {
  /** Primary name of the account via the Universal Resolver (reverse). */
  primaryName: string | null;
  /** addr(60) of the expected name via the Universal Resolver (forward). */
  forwardAddress: Address | null;
  verified: boolean;
};

export async function resolveIdentity(
  client: PublicClient,
  { account, name }: { account: Address; name: string },
): Promise<EnsIdentity> {
  const universalResolverAddress = ensEnv.universalResolver;
  const [primaryName, forwardAddress] = await Promise.all([
    client
      .getEnsName({ address: account, universalResolverAddress })
      .catch(() => null),
    client
      .getEnsAddress({ name, universalResolverAddress })
      .catch(() => null),
  ]);
  return {
    primaryName,
    forwardAddress,
    verified:
      primaryName === name &&
      forwardAddress?.toLowerCase() === account.toLowerCase(),
  };
}

const registrarErrors: Record<string, string> = {
  LabelUnavailable: "That username was just taken. Try another one.",
  AlreadyClaimed: "This account already has a username.",
  InvalidLabel: "That username isn't allowed.",
};

/** Turns bundler / revert errors into something a user can act on. */
export function describeClaimError(error: unknown): string {
  if (error instanceof BaseError) {
    let friendly: string | undefined;
    error.walk((e) => {
      const data = (e as { data?: unknown }).data;
      const candidates = [
        typeof data === "string" ? data : undefined,
        ...((e as Error).message.match(/0x[0-9a-fA-F]{8,}/g) ?? []),
      ];
      for (const hex of candidates) {
        if (!hex || !isHex(hex)) continue;
        try {
          const decoded = decodeErrorResult({
            abi: subnameRegistrarAbi,
            data: findSelector(hex as Hex),
          });
          friendly = registrarErrors[decoded.errorName];
          if (friendly) return true;
        } catch {
          // not a registrar error
        }
      }
      return false;
    });
    if (friendly) return friendly;
    if (/user rejected|denied/i.test(error.message))
      return "The request was cancelled.";
    return error.shortMessage;
  }
  return error instanceof Error ? error.message : String(error);
}

// Revert data from an inner call can be embedded in a wrapper error; find a
// registrar error selector anywhere in the blob and decode from there.
function findSelector(hex: Hex): Hex {
  const body = hex.slice(2).toLowerCase();
  for (const sel of REGISTRAR_ERROR_SELECTORS) {
    const at = body.indexOf(sel);
    if (at >= 0 && at % 2 === 0) return `0x${body.slice(at)}`;
  }
  return hex;
}

// LabelUnavailable(string), AlreadyClaimed(address,string), InvalidLabel(string)
const REGISTRAR_ERROR_SELECTORS = ["2f880e63", "e02c0452", "0a9644cf"];
