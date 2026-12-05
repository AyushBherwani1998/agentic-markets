"use client";

import { usePrivy } from "@privy-io/react-auth";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { usePublicClient, useWalletClient } from "wagmi";
import { chain } from "@/lib/chain";
import type { BundlerStatus } from "@/lib/env";
import {
  createBuyerSmartAccount,
  deploySmartAccount,
} from "@/lib/smart-account";

export function useBundlerStatus() {
  return useQuery({
    queryKey: ["bundler-status"],
    queryFn: async (): Promise<BundlerStatus> => {
      const res = await fetch("/api/bundler", { cache: "no-store" });
      if (!res.ok) throw new Error(`Status check failed (${res.status})`);
      return res.json();
    },
    staleTime: 60_000,
  });
}

export function useBuyerSmartAccount() {
  const { getAccessToken } = usePrivy();
  const publicClient = usePublicClient({ chainId: chain.id });
  const { data: walletClient } = useWalletClient({ chainId: chain.id });
  const queryClient = useQueryClient();
  const signer = walletClient?.account.address;

  const account = useQuery({
    queryKey: ["buyer-smart-account", signer],
    enabled: Boolean(publicClient && walletClient),
    structuralSharing: false,
    staleTime: Infinity,
    queryFn: () =>
      createBuyerSmartAccount({
        publicClient: publicClient!,
        walletClient: walletClient!,
      }),
  });

  const smartAccount = account.data;

  const deployed = useQuery({
    queryKey: ["buyer-smart-account-deployed", smartAccount?.address],
    enabled: Boolean(smartAccount),
    queryFn: () => smartAccount!.isDeployed(),
  });

  const deploy = useMutation({
    mutationFn: async () => {
      if (!smartAccount || !publicClient) {
        throw new Error("Smart account is not ready yet");
      }
      return deploySmartAccount({
        smartAccount,
        publicClient,
        accessToken: await getAccessToken(),
      });
    },
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: ["buyer-smart-account-deployed", smartAccount?.address],
      }),
  });

  return { signer, account, smartAccount, deployed, deploy };
}
