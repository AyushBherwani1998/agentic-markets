"use client";

import { hashDelegation } from "@metamask/smart-accounts-kit/utils";
import { usePrivy } from "@privy-io/react-auth";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { encodeFunctionData, isAddressEqual, parseEventLogs, toHex, type Address, type Hex } from "viem";
import { usePublicClient } from "wagmi";
import { TOKENS, type DraftTerms, type Token } from "@/lib/bazaar";
import { chain } from "@/lib/chain";
import {
  erc20Abi,
  hireDelegation,
  jobMarketAbi,
  jobhookContracts,
  readSellerQuote,
  requireDeployed,
  termsHash,
  type OrderTerms,
} from "@/lib/jobhook/contracts";
import { sendSponsoredCalls, type BuyerSmartAccount } from "@/lib/smart-account";
import { buyerOrdersKey } from "./useBuyerOrders";

export type HireStep = "spawn" | "sign" | "order" | "attach";

export const HIRE_STEPS: { id: HireStep; label: (seller: string) => string }[] = [
  { id: "spawn", label: (s) => `${s} sets up your executor (its own ENS name)` },
  { id: "sign", label: () => "You sign the permission for your executor" },
  { id: "order", label: () => "Your account approves the fee and places the order on JobMarket" },
  { id: "attach", label: (s) => `${s} receives the order and gets to work` },
];

export type HireResult = { orderId: Hex; executorName: string; transactionHash: Hex };

export type Shortfall = { token: Token; have: bigint; need: bigint };

/**
 * The seller's flat USDC fee and whether the buyer can pay: `amountIn` of tokenIn stays in the
 * buyer's account until the job runs, and the fee is escrowed in USDC when the order is placed.
 */
export function useHireQuote(seller: string, draft: DraftTerms, buyer: Address | undefined) {
  const publicClient = usePublicClient({ chainId: chain.id });
  return useQuery({
    queryKey: ["hire-quote", seller, draft.tokenIn.address, draft.amountIn.toString(), buyer],
    enabled: Boolean(publicClient && buyer),
    queryFn: async () => {
      const balanceOf = (t: Token) =>
        publicClient!.readContract({ address: t.address, abi: erc20Abi, functionName: "balanceOf", args: [buyer!] });
      const usdc = TOKENS.USDC;
      const sameToken = isAddressEqual(draft.tokenIn.address, usdc.address);
      const [quote, balance, usdcBalance] = await Promise.all([
        readSellerQuote(publicClient!, seller),
        balanceOf(draft.tokenIn),
        sameToken ? Promise.resolve(0n) : balanceOf(usdc),
      ]);
      const shortfalls: Shortfall[] = [];
      if (sameToken) {
        const need = draft.amountIn + quote.fee;
        if (balance < need) shortfalls.push({ token: usdc, have: balance, need });
      } else {
        if (balance < draft.amountIn) shortfalls.push({ token: draft.tokenIn, have: balance, need: draft.amountIn });
        if (usdcBalance < quote.fee) shortfalls.push({ token: usdc, have: usdcBalance, need: quote.fee });
      }
      return { ...quote, balance, usdcBalance, shortfalls };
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

export type SpawnResponse = {
  agentId: string;
  fee: string;
  executor: Address;
  name: string;
  label: string;
  tokenId: string;
  termsHash: Hex;
};

export type Spawned = SpawnResponse & { terms: OrderTerms };

/** The order's terms, with the deadline fixed now (the agent hashes them at spawn). */
export function draftToTerms(draft: DraftTerms, now = Math.floor(Date.now() / 1000)): OrderTerms {
  return {
    outcome: draft.outcome,
    tokenIn: draft.tokenIn.address,
    tokenOut: draft.tokenOut.address,
    amountIn: draft.amountIn,
    minAmountOut: draft.minAmountOut,
    deadline: BigInt(now + draft.deadlineSeconds),
  };
}

/**
 * Step 1 of hiring, run when the buyer leaves the order page: the seller's agent creates (or
 * reuses) the buyer's executor and its ENS subname, so the permission page can name it.
 */
export function useSpawn() {
  const { getAccessToken } = usePrivy();
  return useMutation({
    mutationFn: async ({ seller, buyer, draft }: { seller: string; buyer: Address; draft: DraftTerms }): Promise<Spawned> => {
      requireDeployed("jobMarket", "jobMarketEnforcer");
      const terms = draftToTerms(draft);
      const spawned = await postJson<SpawnResponse>("/api/hire/spawn", { seller, buyer, terms }, await getAccessToken());
      if (spawned.termsHash?.toLowerCase() !== termsHash(terms).toLowerCase()) {
        throw new Error(`${seller}'s agent hashed different terms than your order. Not signing anything.`);
      }
      return { ...spawned, terms };
    },
  });
}

/**
 * Hires `seller` for one order after spawn, in three steps:
 *   2. sign: the buyer's smart account signs a delegation to its executor with the caveats from
 *      docs/design-v2.md (JobMarketEnforcer, at most amountIn of tokenIn out, at least
 *      minAmountOut in for Balance orders, before the deadline, once, redeemed only by the executor);
 *   3. order: one sponsored user operation runs USDC.approve(JobMarket, fee) and
 *      JobMarket.createOrder with the delegation's hash (the fee is escrowed now);
 *   4. attach: the signed delegation goes to the agent (checked on chain by the server).
 */
export function useHire(smartAccount: BuyerSmartAccount | undefined) {
  const { getAccessToken } = usePrivy();
  const publicClient = usePublicClient({ chainId: chain.id });
  const queryClient = useQueryClient();
  const [step, setStep] = useState<HireStep | null>(null);

  const mutation = useMutation({
    mutationFn: async ({ seller, spawned }: { seller: string; spawned: Spawned }): Promise<HireResult> => {
      if (!smartAccount || !publicClient) throw new Error("Your account is still loading. Try again in a moment.");
      requireDeployed("jobMarket", "jobMarketEnforcer");
      const buyer = smartAccount.address;
      const { terms } = spawned;
      const fee = BigInt(spawned.fee);
      if (terms.deadline <= BigInt(Math.floor(Date.now() / 1000) + 60)) {
        throw new Error("This order's deadline has passed. Go back and start again.");
      }

      setStep("sign");
      const unsigned = hireDelegation({
        buyer,
        executor: spawned.executor,
        terms,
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
            to: TOKENS.USDC.address,
            value: 0n,
            data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [jobhookContracts.jobMarket, fee] }),
          },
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
