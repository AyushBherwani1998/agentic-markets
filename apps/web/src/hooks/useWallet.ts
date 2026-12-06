"use client";

import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { usePublicClient } from "wagmi";
import { chain } from "@/lib/chain";
import { readWallet } from "@/lib/jobhook/wallet";

export const walletKey = (account: Address | undefined) => ["wallet", account?.toLowerCase()] as const;

/** The buyer's balances and vault positions on Sepolia (refreshes every 15 s). */
export function useWallet(account: Address | undefined) {
  const publicClient = usePublicClient({ chainId: chain.id });
  return useQuery({
    queryKey: walletKey(account),
    enabled: Boolean(publicClient && account),
    queryFn: () => readWallet(publicClient!, account!),
    refetchInterval: 15_000,
  });
}
