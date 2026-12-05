"use client";

import { useQuery } from "@tanstack/react-query";
import { usePublicClient, useWalletClient } from "wagmi";
import { chain } from "@/lib/chain";
import type { BundlerStatus } from "@/lib/env";
import { createBuyerSmartAccount } from "@/lib/smart-account";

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
  const publicClient = usePublicClient({ chainId: chain.id });
  const { data: walletClient } = useWalletClient({ chainId: chain.id });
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

  return { signer, account, smartAccount, deployed };
}

export type BuyerAccount = ReturnType<typeof useBuyerSmartAccount>;
