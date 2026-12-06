"use client";

import { usePrivy } from "@privy-io/react-auth";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { encodeFunctionData, isAddressEqual, keccak256, toHex, type Address, type Hex } from "viem";
import { usePublicClient } from "wagmi";
import { chain } from "@/lib/chain";
import { mergeTimeline, readExecutorRecords, readOrderEvents, recordKeys } from "@/lib/jobhook/activity";
import { executorRegistryAbi, jobhookContracts, jobMarketAbi, SEPOLIA } from "@/lib/jobhook/contracts";
import type { OrderView } from "@/lib/jobhook/orders";
import { sendSponsoredCalls, type BuyerSmartAccount } from "@/lib/smart-account";
import { useAgentToken } from "./useAgentToken";
import { buyerOrdersKey, claimableKey, useOrderActivity } from "./useBuyerOrders";

/** JobHook.PriceOffAverage(uint160,uint160): the revenue buy was front-run; settle again in a later block. */
const PRICE_OFF_AVERAGE = "19090119";

/**
 * Plain message for a failed settle (or mandate fee collect): a front-run makes JobHook refuse the
 * fee buy for a block or two.
 */
export function settleError(e: unknown, what = "settling"): Error {
  const parts: string[] = [];
  for (let c: unknown = e; c && parts.length < 8; c = (c as { cause?: unknown }).cause) {
    const err = c as { message?: string; details?: string; data?: unknown };
    parts.push(String(err.message ?? ""), String(err.details ?? ""), typeof err.data === "string" ? err.data : JSON.stringify(err.data ?? ""));
  }
  const text = parts.join(" ").toLowerCase();
  if (text.includes(PRICE_OFF_AVERAGE) || text.includes("priceoffaverage")) {
    return new Error(`The agent token's price moved (someone traded just before the fee buy), so JobHook paused ${what}. Try again in a minute.`);
  }
  return e instanceof Error ? e : new Error(String(e));
}

/**
 * The order's on-chain events, the agent's signed log and its executor's ENS record writes, oldest
 * first (refreshes every 15 s). Record lines need the executor's name (null: none shown).
 */
export function useOrderTimeline(order: OrderView, executorName?: string | null) {
  const publicClient = usePublicClient({ chainId: chain.id });
  const logs = useOrderActivity(order.orderId, order.seller);
  const token = useAgentToken(order.agentId).data;
  const events = useQuery({
    queryKey: ["order-events", order.orderId, token?.symbol],
    enabled: Boolean(publicClient),
    queryFn: () =>
      readOrderEvents(publicClient!, order.orderId, order.blockNumber, {
        tokenIn: order.tokenIn,
        tokenOut: order.tokenOut,
        outcome: order.outcome,
        seller: order.seller,
        tokenSymbol: token?.symbol,
      }),
    refetchInterval: 15_000,
  });
  const records = useQuery({
    queryKey: ["order-records", order.orderId, executorName ?? null],
    enabled: Boolean(publicClient && executorName),
    queryFn: () => readExecutorRecords(publicClient!, executorName!, recordKeys("order", order.orderId), order.blockNumber),
    refetchInterval: 15_000,
  });
  return {
    items: mergeTimeline(events.data ?? [], logs.data ?? [], order.seller, records.data ?? []),
    isPending: events.isPending || logs.isPending,
    isError: events.isError,
  };
}

export type ExecutorState = { registry: Address; name: string | null; live: boolean };

/**
 * The order's executor: its ENS name (`<buyer label>.<seller>` when the token matches) and
 * whether it's still live. Revoked (unregistered) or expired names make every fill revert.
 */
export function useExecutorState(
  maybeOrder: (Pick<OrderView, "orderId" | "agentId" | "executor" | "executorTokenId" | "seller">) | undefined,
  buyerLabel: string | undefined,
) {
  const publicClient = usePublicClient({ chainId: chain.id });
  return useQuery({
    queryKey: ["executor-state", maybeOrder?.orderId, buyerLabel],
    enabled: Boolean(publicClient && maybeOrder),
    refetchInterval: 15_000,
    queryFn: async (): Promise<ExecutorState> => {
      const order = maybeOrder!;
      const seller = await publicClient!.readContract({
        address: jobhookContracts.jobMarket,
        abi: jobMarketAbi,
        functionName: "getSeller",
        args: [order.agentId],
      });
      const reg = { address: seller.executorRegistry, abi: executorRegistryAbi } as const;
      const owner = await publicClient!
        .readContract({ ...reg, functionName: "ownerOf", args: [order.executorTokenId] })
        .catch(() => null);
      let name: string | null = null;
      if (buyerLabel) {
        // The agent labels executors with the buyer's username; confirm the token is that name's.
        const tokenId = await publicClient!
          .readContract({ ...reg, functionName: "getTokenId", args: [BigInt(keccak256(toHex(buyerLabel)))] })
          .catch(() => null);
        if (tokenId === order.executorTokenId) name = `${buyerLabel}.${order.seller}`;
      }
      return { registry: seller.executorRegistry, name, live: Boolean(owner && isAddressEqual(owner, order.executor)) };
    },
  });
}

/** Buyer actions on one order, each a sponsored user operation from the buyer's smart account. */
export function useOrderActions(smartAccount: BuyerSmartAccount | undefined, order: OrderView) {
  const { getAccessToken } = usePrivy();
  const publicClient = usePublicClient({ chainId: chain.id });
  const queryClient = useQueryClient();

  const sendAll = async (calls: { to: Address; data: Hex }[]) => {
    if (!smartAccount || !publicClient) throw new Error("Your account is still loading. Try again in a moment.");
    return sendSponsoredCalls({
      smartAccount,
      publicClient,
      accessToken: await getAccessToken(),
      calls: calls.map((c) => ({ ...c, value: 0n })),
    });
  };
  const send = (to: Address, data: Hex) => sendAll([{ to, data }]);
  const cancelCall = (orderId: Hex) => ({
    to: jobhookContracts.jobMarket,
    data: encodeFunctionData({ abi: jobMarketAbi, functionName: "cancelOrder", args: [orderId] }),
  });
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: buyerOrdersKey(smartAccount?.address) }),
      queryClient.invalidateQueries({ queryKey: ["order-events"] }),
      queryClient.invalidateQueries({ queryKey: ["executor-state"] }),
      queryClient.invalidateQueries({ queryKey: claimableKey(smartAccount?.address) }),
      queryClient.invalidateQueries({ queryKey: ["agent-token"] }),
    ]);
  const market = (functionName: "cancelOrder" | "settle" | "expireOrder") =>
    send(jobhookContracts.jobMarket, encodeFunctionData({ abi: jobMarketAbi, functionName, args: [order.orderId] }));

  return useMutation({
    mutationFn: async (
      action:
        | { kind: "cancel" }
        /** Close an order past its deadline (anyone may): the fee is credited back. */
        | { kind: "expire" }
        /** Anyone may settle once the challenge window ends; the fee buys the agent token. */
        | { kind: "settle" }
        /** Withdraw USDC JobMarket credited to the buyer (refunds). */
        | { kind: "claim" }
        | { kind: "revoke"; registry: Address }
        /** Kill switch: revoke the executor and, in the same user operation, cancel these open orders. */
        | { kind: "stop"; registry: Address; cancel: Hex[] },
    ) => {
      if (action.kind === "stop") {
        return sendAll([
          {
            to: action.registry,
            data: encodeFunctionData({ abi: executorRegistryAbi, functionName: "unregister", args: [order.executorTokenId] }),
          },
          ...action.cancel.map(cancelCall),
        ]);
      }
      if (action.kind === "revoke") {
        // The kill switch: unregister the executor's name. Stops every order with this seller.
        return send(action.registry, encodeFunctionData({ abi: executorRegistryAbi, functionName: "unregister", args: [order.executorTokenId] }));
      }
      if (action.kind === "claim") {
        return send(jobhookContracts.jobMarket, encodeFunctionData({ abi: jobMarketAbi, functionName: "claim", args: [SEPOLIA.USDC] }));
      }
      if (action.kind === "settle") return market("settle").catch((e: unknown) => Promise.reject(settleError(e)));
      return market(action.kind === "cancel" ? "cancelOrder" : "expireOrder");
    },
    onSuccess: refresh,
  });
}
