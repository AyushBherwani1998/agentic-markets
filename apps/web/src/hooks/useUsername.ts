"use client";

import { usePrivy } from "@privy-io/react-auth";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { Address } from "viem";
import { usePublicClient } from "wagmi";
import { chain } from "@/lib/chain";
import {
  describeClaimError,
  getClaimedName,
  getRegistrarParentName,
  isUsernameAvailable,
  prepareClaimCalls,
  resolveIdentity,
} from "@/lib/ens/client";
import { ensEnv, isEnsConfigured } from "@/lib/env";
import { sendSponsoredCalls, type BuyerSmartAccount } from "@/lib/smart-account";
import { fullName, validateUsername } from "@/lib/username";

export function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

/** Live availability of `label` via registrar.available (debounced). */
export function useUsernameAvailability(label: string) {
  const publicClient = usePublicClient({ chainId: chain.id });
  const debounced = useDebounced(label, 350);
  const valid = validateUsername(debounced).ok;

  const query = useQuery({
    queryKey: ["ens-available", ensEnv.subnameRegistrar, debounced],
    enabled: isEnsConfigured && Boolean(publicClient) && valid,
    queryFn: () => isUsernameAvailable(publicClient!, debounced),
    staleTime: 10_000,
    retry: 1,
  });

  return { ...query, settled: debounced === label, checkedLabel: debounced };
}

/** The registrar's on-chain parent, to catch a mismatched deployment config. */
export function useRegistrarParent() {
  const publicClient = usePublicClient({ chainId: chain.id });
  return useQuery({
    queryKey: ["ens-registrar-parent", ensEnv.subnameRegistrar],
    enabled: isEnsConfigured && Boolean(publicClient),
    queryFn: () => getRegistrarParentName(publicClient!),
    staleTime: Infinity,
  });
}

export function useClaimedName(account: Address | undefined) {
  const publicClient = usePublicClient({ chainId: chain.id });
  return useQuery({
    queryKey: ["ens-claimed-name", ensEnv.subnameRegistrar, account],
    enabled: isEnsConfigured && Boolean(publicClient && account),
    queryFn: () => getClaimedName(publicClient!, account!),
  });
}

/** Forward + reverse resolution through the Universal Resolver. Polls until both agree. */
export function useEnsIdentity(account: Address | undefined, name: string | null) {
  const publicClient = usePublicClient({ chainId: chain.id });
  return useQuery({
    queryKey: ["ens-identity", account, name],
    enabled: Boolean(publicClient && account && name),
    queryFn: () => resolveIdentity(publicClient!, { account: account!, name: name! }),
    refetchInterval: (query) => (query.state.data?.verified ? false : 4_000),
  });
}

export const claimTxKey = (account: Address | undefined) =>
  ["ens-claim-tx", account] as const;

export function useClaimUsername(smartAccount: BuyerSmartAccount | undefined) {
  const { getAccessToken } = usePrivy();
  const publicClient = usePublicClient({ chainId: chain.id });
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (label: string) => {
      if (!smartAccount || !publicClient) {
        throw new Error("Your account is still loading. Try again in a moment.");
      }
      const check = validateUsername(label);
      if (!check.ok) throw new Error(check.reason);

      const account = smartAccount.address;
      const [existing, available] = await Promise.all([
        getClaimedName(publicClient, account),
        isUsernameAvailable(publicClient, label),
      ]);
      if (existing) return { name: existing, transactionHash: undefined };
      if (!available) throw new Error("That username was just taken. Try another one.");

      const { calls } = await prepareClaimCalls(publicClient, { label, account });
      try {
        const result = await sendSponsoredCalls({
          smartAccount,
          publicClient,
          accessToken: await getAccessToken(),
          calls,
        });
        return { name: fullName(label), transactionHash: result.transactionHash };
      } catch (error) {
        throw new Error(describeClaimError(error), { cause: error });
      }
    },
    onSuccess: ({ name, transactionHash }) => {
      const account = smartAccount?.address;
      if (transactionHash) {
        queryClient.setQueryData(claimTxKey(account), transactionHash);
      }
      queryClient.setQueryData(
        ["ens-claimed-name", ensEnv.subnameRegistrar, account],
        name,
      );
      queryClient.invalidateQueries({
        queryKey: ["buyer-smart-account-deployed", account],
      });
    },
  });
}
