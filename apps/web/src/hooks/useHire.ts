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
  jobMandatesAbi,
  jobMarketAbi,
  jobhookContracts,
  mandateDelegation,
  mandatesDeployed,
  readSellerQuote,
  requireDeployed,
  termsHash,
  type OrderTerms,
} from "@/lib/jobhook/contracts";
import { mandateEnds, MANDATE_START_BUFFER, type MandateDraft } from "@/lib/jobhook/mandates";
import { buyerMandatesKey } from "./useBuyerMandates";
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

/**
 * The hire's last step: hand the order (or mandate) to the seller's agent. The server checks it on
 * chain first, and its RPC can lag the bundler by a block or two, so retry a few times before
 * telling the buyer what happened: the order exists and escrows the fee, cancelling refunds it.
 */
async function attachWithRetry(attach: () => Promise<unknown>, placed: string, tries = 4): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      await attach();
      return;
    } catch (e) {
      if (i >= tries) {
        throw new Error(`${placed}: ${(e as Error).message}. Cancel it from the agent's Orders to get the fee back, then hire again.`);
      }
      await new Promise((r) => setTimeout(r, 1500 * i));
    }
  }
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
      const { transactionHash, logs } = await sendSponsoredCalls({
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
      const receipt = { logs };
      const created = parseEventLogs({ abi: jobMarketAbi, eventName: "OrderCreated", logs: receipt.logs }).find((l) =>
        isAddressEqual(l.args.buyer, buyer),
      );
      if (!created) throw new Error(`The order transaction ${transactionHash} has no OrderCreated event`);
      const orderId = created.args.orderId;

      setStep("attach");
      await attachWithRetry(
        async () => postJson("/api/hire/attach", { seller, label: spawned.label, orderId, termsHash: spawned.termsHash, delegation }, await getAccessToken()),
        `Your order ${orderId.slice(0, 10)}… is on JobMarket, but ${seller} didn't receive it`,
      );
      return { orderId, executorName: spawned.name, transactionHash };
    },
    // Show the new order in the Agent List right away.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: buyerOrdersKey(smartAccount?.address) }),
  });

  return { ...mutation, step };
}

// ---- mandates: manage the position over time ------------------------------------------------

export type MandateHireStep = "spawn" | "sign" | "mandate" | "attach";

export const MANDATE_HIRE_STEPS: { id: MandateHireStep; label: (seller: string) => string }[] = [
  { id: "spawn", label: (s) => `${s} sets up your executor (its own ENS name)` },
  { id: "sign", label: () => "You sign the permission for your executor" },
  { id: "mandate", label: () => "Your account approves the fee and creates the mandate on JobMandates" },
  { id: "attach", label: (s) => `${s} receives the mandate and starts managing` },
];

/**
 * The seller's mandate offer (JobMandates.feePerDay, 0 = not offered), the prepaid fee for
 * `durationSeconds` (JobMandates.quote, with the inclusion buffer the end gets) and whether the
 * buyer holds the amount to manage plus the fee in USDC.
 */
export function useMandateQuote(seller: string, draft: MandateDraft | undefined, buyer: Address | undefined, enabled = true) {
  const publicClient = usePublicClient({ chainId: chain.id });
  return useQuery({
    queryKey: ["mandate-quote", seller, draft?.cap.toString(), draft?.durationSeconds, buyer],
    enabled: Boolean(enabled && publicClient && buyer && mandatesDeployed()),
    queryFn: async () => {
      const client = publicClient!;
      const seller_ = await readSellerQuote(client, seller);
      const mandates = { address: jobhookContracts.jobMandates, abi: jobMandatesAbi } as const;
      const [feePerDay, balance] = await Promise.all([
        client.readContract({ ...mandates, functionName: "feePerDay", args: [seller_.agentId] }),
        client.readContract({ address: TOKENS.USDC.address, abi: erc20Abi, functionName: "balanceOf", args: [buyer!] }),
      ]);
      const fee =
        draft && feePerDay > 0n
          ? await client.readContract({
              ...mandates,
              functionName: "quote",
              args: [seller_.agentId, BigInt(draft.durationSeconds + MANDATE_START_BUFFER)],
            })
          : 0n;
      const need = (draft?.cap ?? 0n) + fee;
      const shortfalls: Shortfall[] = balance < need ? [{ token: TOKENS.USDC, have: balance, need }] : [];
      return { agentId: seller_.agentId, active: seller_.active, feePerDay, fee, balance, shortfalls };
    },
  });
}

export type MandateSpawned = Omit<SpawnResponse, "termsHash" | "fee">;

/** Step 1 of a mandate hire: the agent sets up (or reuses) the buyer's executor; no order terms. */
export function useMandateSpawn() {
  const { getAccessToken } = usePrivy();
  return useMutation({
    mutationFn: async ({ seller, buyer }: { seller: string; buyer: Address }): Promise<MandateSpawned> => {
      requireDeployed("jobMarket", "jobMarketEnforcer", "jobMandates");
      return postJson<MandateSpawned>("/api/hire/spawn", { seller, buyer }, await getAccessToken());
    },
  });
}

export type MandateHireResult = { mandateId: Hex; executorName: string; transactionHash: Hex; ends: bigint; fee: bigint };

/**
 * Hires `seller` to manage the position over time, after spawn:
 *   2. sign: the buyer's smart account signs mandateDelegation (JobMarketEnforcer with terms 0x01,
 *      at most `cap` of the asset out per run, until the end, redeemed only by the executor);
 *   3. mandate: one sponsored user operation runs USDC.approve(JobMandates, fee) and
 *      JobMandates.createMandate with the delegation's hash (the whole fee is prepaid);
 *   4. attach: the signed delegation goes to the agent (checked on chain by the server).
 */
export function useHireMandate(smartAccount: BuyerSmartAccount | undefined) {
  const { getAccessToken } = usePrivy();
  const publicClient = usePublicClient({ chainId: chain.id });
  const queryClient = useQueryClient();
  const [step, setStep] = useState<MandateHireStep | null>(null);

  const mutation = useMutation({
    mutationFn: async ({
      seller,
      spawned,
      draft,
    }: {
      seller: string;
      spawned: MandateSpawned;
      draft: MandateDraft;
    }): Promise<MandateHireResult> => {
      if (!smartAccount || !publicClient) throw new Error("Your account is still loading. Try again in a moment.");
      requireDeployed("jobMarket", "jobMarketEnforcer", "jobMandates");
      const buyer = smartAccount.address;
      const agentId = BigInt(spawned.agentId);
      // The chain's clock, not the browser's: createMandate checks the end against the block time.
      const ends = mandateEnds(draft, (await publicClient.getBlock()).timestamp);
      const mandates = { address: jobhookContracts.jobMandates, abi: jobMandatesAbi } as const;
      // The fee for the whole span from now: what createMandate charges is at most this.
      const maxFee = await publicClient.readContract({
        ...mandates,
        functionName: "quote",
        args: [agentId, BigInt(draft.durationSeconds + MANDATE_START_BUFFER)],
      });

      setStep("sign");
      const unsigned = mandateDelegation({
        buyer,
        executor: spawned.executor,
        terms: { asset: draft.asset.address, cap: draft.cap, ends },
        salt: toHex(crypto.getRandomValues(new Uint8Array(32))),
      });
      const { delegate, delegator, authority, caveats, salt } = unsigned;
      const signature = await smartAccount.signDelegation({
        delegation: { delegate, delegator, authority, caveats, salt },
      });
      const delegation = { ...unsigned, signature };
      const delegationHash = hashDelegation(delegation);

      setStep("mandate");
      const { transactionHash, logs } = await sendSponsoredCalls({
        smartAccount,
        publicClient,
        accessToken: await getAccessToken(),
        calls: [
          {
            to: TOKENS.USDC.address,
            value: 0n,
            data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [jobhookContracts.jobMandates, maxFee] }),
          },
          {
            to: jobhookContracts.jobMandates,
            value: 0n,
            data: encodeFunctionData({
              abi: jobMandatesAbi,
              functionName: "createMandate",
              args: [
                {
                  agentId,
                  executor: spawned.executor,
                  executorTokenId: BigInt(spawned.tokenId),
                  asset: draft.asset.address,
                  cap: draft.cap,
                  maxLoss: draft.maxLoss,
                  ends,
                  minInterval: draft.minInterval,
                  delegationHash,
                  maxFee,
                },
              ],
            }),
          },
        ],
      });
      const receipt = { logs };
      const created = parseEventLogs({ abi: jobMandatesAbi, eventName: "MandateCreated", logs: receipt.logs }).find((l) =>
        isAddressEqual(l.args.buyer, buyer),
      );
      if (!created) throw new Error(`The mandate transaction ${transactionHash} has no MandateCreated event`);
      const mandateId = created.args.mandateId;

      setStep("attach");
      await attachWithRetry(
        async () => postJson("/api/hire/attach", { kind: "mandate", seller, label: spawned.label, mandateId, delegation }, await getAccessToken()),
        `Your mandate ${mandateId.slice(0, 10)}… is on JobMandates, but ${seller} didn't receive it`,
      );
      return { mandateId, executorName: spawned.name, transactionHash, ends, fee: created.args.fee };
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: buyerMandatesKey(smartAccount?.address) }),
  });

  return { ...mutation, step };
}
