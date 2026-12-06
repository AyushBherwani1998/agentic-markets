"use client";

import { usePrivy } from "@privy-io/react-auth";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { encodeFunctionData, type Address } from "viem";
import { usePublicClient } from "wagmi";
import { chain } from "@/lib/chain";
import { mergeTimeline, readExecutorRecords, readMandateEvents, recordKeys } from "@/lib/jobhook/activity";
import { jobhookContracts, jobMandatesAbi, mandatesDeployed, SEPOLIA } from "@/lib/jobhook/contracts";
import { readBuyerMandates, readMandateClaimable, type MandateView } from "@/lib/jobhook/mandates";
import { sendSponsoredCalls, type BuyerSmartAccount } from "@/lib/smart-account";
import { useAgentToken } from "./useAgentToken";
import { useOrderActivity } from "./useBuyerOrders";
import { settleError } from "./useOrderActivity";

export const buyerMandatesKey = (buyer: Address | undefined) => ["buyer-mandates", buyer?.toLowerCase()] as const;
export const mandateClaimableKey = (buyer: Address | undefined) => ["mandate-claimable", buyer?.toLowerCase()] as const;

/** Every mandate the buyer's smart account created on JobMandates, newest first (refreshes every 30 s). */
export function useBuyerMandates(buyer: Address | undefined) {
  const publicClient = usePublicClient({ chainId: chain.id });
  return useQuery({
    queryKey: buyerMandatesKey(buyer),
    enabled: Boolean(publicClient && buyer && mandatesDeployed()),
    queryFn: () => readBuyerMandates(publicClient!, buyer!),
    refetchInterval: 30_000,
  });
}

/** USDC JobMandates credited to the buyer (unused fees of cancelled mandates), withdrawn with claim. */
export function useMandateClaimable(buyer: Address | undefined) {
  const publicClient = usePublicClient({ chainId: chain.id });
  return useQuery({
    queryKey: mandateClaimableKey(buyer),
    enabled: Boolean(publicClient && buyer && mandatesDeployed()),
    queryFn: () => readMandateClaimable(publicClient!, buyer!),
    refetchInterval: 30_000,
  });
}

/** The mandate's on-chain events merged with the agent's signed log (keyed by the mandate id), oldest first. */
export function useMandateTimeline(mandate: MandateView, executorName?: string | null) {
  const publicClient = usePublicClient({ chainId: chain.id });
  const logs = useOrderActivity(mandate.mandateId, mandate.seller);
  const token = useAgentToken(mandate.agentId).data;
  const events = useQuery({
    queryKey: ["mandate-events", mandate.mandateId, token?.symbol],
    enabled: Boolean(publicClient),
    queryFn: () =>
      readMandateEvents(publicClient!, mandate.mandateId, mandate.blockNumber, {
        asset: mandate.asset,
        seller: mandate.seller,
        tokenSymbol: token?.symbol,
      }),
    refetchInterval: 15_000,
  });
  const records = useQuery({
    queryKey: ["mandate-records", mandate.mandateId, executorName ?? null],
    enabled: Boolean(publicClient && executorName),
    queryFn: () => readExecutorRecords(publicClient!, executorName!, recordKeys("mandate", mandate.mandateId), mandate.blockNumber),
    refetchInterval: 15_000,
  });
  return {
    items: mergeTimeline(events.data ?? [], logs.data ?? [], mandate.seller, records.data ?? []),
    isPending: events.isPending || logs.isPending,
    isError: events.isError,
  };
}

/** Actions on one mandate, each a sponsored user operation from the buyer's smart account. */
export function useMandateActions(smartAccount: BuyerSmartAccount | undefined, mandate: MandateView | undefined) {
  const { getAccessToken } = usePrivy();
  const publicClient = usePublicClient({ chainId: chain.id });
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (
      action:
        /** The buyer ends the mandate now; the unearned fee is credited back. */
        | { kind: "cancel" }
        /** Anyone may release the fee earned so far: it buys the agent token. */
        | { kind: "collect" }
        /** Withdraw USDC JobMandates credited to the buyer (unused fees). */
        | { kind: "claim" },
    ) => {
      if (!smartAccount || !publicClient) throw new Error("Your account is still loading. Try again in a moment.");
      const data =
        action.kind === "claim"
          ? encodeFunctionData({ abi: jobMandatesAbi, functionName: "claim", args: [SEPOLIA.USDC] })
          : encodeFunctionData({
              abi: jobMandatesAbi,
              functionName: action.kind === "cancel" ? "cancelMandate" : "collect",
              args: [mandate!.mandateId],
            });
      const send = sendSponsoredCalls({
        smartAccount,
        publicClient,
        accessToken: await getAccessToken(),
        calls: [{ to: jobhookContracts.jobMandates, data, value: 0n }],
      });
      return action.kind === "collect" ? send.catch((e: unknown) => Promise.reject(settleError(e, "collecting"))) : send;
    },
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: buyerMandatesKey(smartAccount?.address) }),
        queryClient.invalidateQueries({ queryKey: mandateClaimableKey(smartAccount?.address) }),
        queryClient.invalidateQueries({ queryKey: ["mandate-events"] }),
        queryClient.invalidateQueries({ queryKey: ["agent-token"] }),
      ]),
  });
}
