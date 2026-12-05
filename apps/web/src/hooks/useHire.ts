"use client";

import { hashDelegation } from "@metamask/smart-accounts-kit/utils";
import { usePrivy } from "@privy-io/react-auth";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { encodeFunctionData, isAddressEqual, parseEventLogs, toHex, type Address, type Hex } from "viem";
import { usePublicClient } from "wagmi";
import type { DraftTerms } from "@/lib/bazaar";
import { chain } from "@/lib/chain";
import { erc20Abi, jobMarketAbi, jobhookContracts, orderDelegation, readSellerQuote } from "@/lib/jobhook/contracts";
import { sendSponsoredCalls, type BuyerSmartAccount } from "@/lib/smart-account";
import { buyerOrdersKey } from "./useBuyerOrders";

export type HireStep = "spawn" | "sign" | "order" | "attach";

export const HIRE_STEPS: { id: HireStep; label: (seller: string) => string }[] = [
  { id: "spawn", label: (s) => `${s} sets up your executor (its own ENS name)` },
  { id: "sign", label: () => "You sign the spending permission" },
  { id: "order", label: () => "Your account places the order on JobMarket" },
  { id: "attach", label: (s) => `${s} receives the order and starts watching the pool` },
];

export type HireResult = { orderId: Hex; executorName: string; transactionHash: Hex };

/** The seller's fee for this order and the buyer's balance of the input token, read on chain. */
export function useHireQuote(seller: string, draft: DraftTerms, buyer: Address | undefined) {
  const publicClient = usePublicClient({ chainId: chain.id });
  return useQuery({
    queryKey: ["hire-quote", seller, draft.tokenIn.address, draft.amountIn.toString(), buyer],
    enabled: Boolean(publicClient && buyer),
    queryFn: async () => {
      const [quote, balance] = await Promise.all([
        readSellerQuote(publicClient!, seller, draft.amountIn),
        publicClient!.readContract({ address: draft.tokenIn.address, abi: erc20Abi, functionName: "balanceOf", args: [buyer!] }),
      ]);
      return { ...quote, balance, total: draft.amountIn + quote.fee };
    },
  });
}

async function postJson<T>(path: string, body: unknown, accessToken: string | null): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) },
    body: JSON.stringify(body, (_, v) => (typeof v === "bigint" ? v.toString() : v)),
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? `Request failed (${res.status})`);
  return json;
}

type SpawnResponse = {
  agentId: string;
  fee: string;
  executor: Address;
  name: string;
  label: string;
  tokenId: string;
  termsHash: Hex;
};

/**
 * Hires `seller` for one order, in four steps:
 *   1. spawn: the seller's agent creates (or reuses) the buyer's executor and its ENS subname;
 *   2. sign: the buyer's smart account signs a delegation letting only JobRouter pull exactly
 *      amountIn + fee of tokenIn, once, before the deadline;
 *   3. order: a sponsored user operation calls JobMarket.createOrder with the delegation's hash;
 *   4. attach: the signed delegation goes to the agent (checked on chain by the server).
 */
export function useHire(smartAccount: BuyerSmartAccount | undefined) {
  const { getAccessToken } = usePrivy();
  const publicClient = usePublicClient({ chainId: chain.id });
  const queryClient = useQueryClient();
  const [step, setStep] = useState<HireStep | null>(null);

  const mutation = useMutation({
    mutationFn: async ({ seller, draft }: { seller: string; draft: DraftTerms }): Promise<HireResult> => {
      if (!smartAccount || !publicClient) throw new Error("Your account is still loading. Try again in a moment.");
      const buyer = smartAccount.address;
      const deadline = BigInt(Math.floor(Date.now() / 1000) + draft.deadlineSeconds);
      const terms = {
        tokenIn: draft.tokenIn.address,
        tokenOut: draft.tokenOut.address,
        amountIn: draft.amountIn,
        minAmountOut: draft.minAmountOut,
        deadline,
      };

      setStep("spawn");
      const spawned = await postJson<SpawnResponse>("/api/hire/spawn", { seller, buyer, terms }, await getAccessToken());
      const fee = BigInt(spawned.fee);

      setStep("sign");
      const unsigned = orderDelegation({
        buyer,
        token: draft.tokenIn.address,
        amount: draft.amountIn + fee,
        deadline,
        salt: toHex(crypto.getRandomValues(new Uint8Array(32))),
      });
      const { delegate, delegator, authority, caveats, salt } = unsigned;
      const signature = await smartAccount.signDelegation({
        delegation: { delegate, delegator, authority, caveats, salt },
      });
      const delegation = { ...unsigned, signature };
      const delegationHash = hashDelegation(delegation);

      setStep("order");
      const { transactionHash } = await sendSponsoredCalls({
        smartAccount,
        publicClient,
        accessToken: await getAccessToken(),
        calls: [
          {
            to: jobhookContracts.jobMarket,
            value: 0n,
            data: encodeFunctionData({
              abi: jobMarketAbi,
              functionName: "createOrder",
              args: [
                {
                  agentId: BigInt(spawned.agentId),
                  executor: spawned.executor,
                  executorTokenId: BigInt(spawned.tokenId),
                  ...terms,
                  delegationHash,
                  maxFee: fee,
                },
              ],
            }),
          },
        ],
      });
      const receipt = await publicClient.getTransactionReceipt({ hash: transactionHash });
      const created = parseEventLogs({ abi: jobMarketAbi, eventName: "OrderCreated", logs: receipt.logs }).find((l) =>
        isAddressEqual(l.args.buyer, buyer),
      );
      if (!created) throw new Error(`The order transaction ${transactionHash} has no OrderCreated event`);
      const orderId = created.args.orderId;

      setStep("attach");
      await postJson(
        "/api/hire/attach",
        { seller, label: spawned.label, orderId, termsHash: spawned.termsHash, delegation },
        await getAccessToken(),
      );
      return { orderId, executorName: spawned.name, transactionHash };
    },
    // Show the new order in the Agent List right away.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: buyerOrdersKey(smartAccount?.address) }),
  });

  return { ...mutation, step };
}
