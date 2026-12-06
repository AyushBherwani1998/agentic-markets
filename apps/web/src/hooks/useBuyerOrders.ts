"use client";

import { useQuery } from "@tanstack/react-query";
import type { Address, Hex } from "viem";
import { usePublicClient } from "wagmi";
import type { AgentLogEntry } from "@/lib/agent-logs/protocol";
import { chain } from "@/lib/chain";
import { readBuyerOrders, readClaimable } from "@/lib/jobhook/orders";

export const buyerOrdersKey = (buyer: Address | undefined) => ["buyer-orders", buyer?.toLowerCase()] as const;

/** Every order the buyer's smart account placed on JobMarket, newest first (refreshes every 30 s). */
export function useBuyerOrders(buyer: Address | undefined) {
  const publicClient = usePublicClient({ chainId: chain.id });
  return useQuery({
    queryKey: buyerOrdersKey(buyer),
    enabled: Boolean(publicClient && buyer),
    queryFn: () => readBuyerOrders(publicClient!, buyer!),
    refetchInterval: 30_000,
  });
}

export const claimableKey = (buyer: Address | undefined) => ["claimable", buyer?.toLowerCase()] as const;

/** USDC JobMarket credited to the buyer (refunds of cancelled or expired orders), withdrawn with claim. */
export function useClaimable(buyer: Address | undefined) {
  const publicClient = usePublicClient({ chainId: chain.id });
  return useQuery({
    queryKey: claimableKey(buyer),
    enabled: Boolean(publicClient && buyer),
    queryFn: () => readClaimable(publicClient!, buyer!),
    refetchInterval: 30_000,
  });
}

/** The seller agent's signed activity log for one order, oldest first (from /api/agent-logs). */
export function useOrderActivity(orderId: Hex, seller: string) {
  return useQuery({
    queryKey: ["order-activity", orderId, seller],
    queryFn: async (): Promise<AgentLogEntry[]> => {
      const res = await fetch(`/api/agent-logs?orderId=${orderId}&seller=${encodeURIComponent(seller)}`);
      if (!res.ok) return [];
      return ((await res.json()) as { entries: AgentLogEntry[] }).entries;
    },
    refetchInterval: 30_000,
  });
}
