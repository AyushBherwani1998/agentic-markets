import { parseEventLogs, toHex, type Hex, type PublicClient } from "viem";
import { identityRegistryAbi } from "./abis.ts";
import type { SellerSigner } from "./signer.ts";
import {
  planOnboarding,
  type OnboardingPlan,
  type OnboardingState,
  type PlanOptions,
  type Step,
  type StepId,
} from "./plan.ts";

export type OnboardEvent =
  | { type: "plan"; plan: OnboardingPlan }
  | { type: "step"; step: Step }
  | { type: "tx"; step: StepId; hash: Hex }
  | { type: "wait"; step: StepId; until: number }
  | { type: "state"; state: OnboardingState };

export type OnboardOptions = Omit<PlanOptions, "client" | "seller" | "state"> & {
  publicClient: PublicClient;
  /** The seller's wallet: a private key or the MetaMask Agent Wallet (signer.ts). */
  signer: SellerSigner;
  state?: OnboardingState;
  /** Called on every plan, step, transaction and state change (persist `state` here). */
  onEvent?: (e: OnboardEvent) => void | Promise<void>;
  /** Send nothing: return the first plan. */
  dryRun?: boolean;
};

/**
 * Runs seller onboarding (design doc section 5.1) with the seller agent's own wallet.
 * Idempotent: it reads chain state, skips what is done, sends what is ready,
 * waits out the 60 s `.eth` commitment, and re-plans after every step. Safe to
 * re-run after a crash or once JobHook's contracts are deployed.
 */
export async function onboardSeller(opts: OnboardOptions): Promise<OnboardingPlan> {
  const { publicClient, signer, onEvent, dryRun } = opts;
  const seller = signer.address;
  let state: OnboardingState = { ...opts.state };
  const emit = async (e: OnboardEvent) => onEvent?.(e);

  if (!state.secret) {
    state.secret = toHex(crypto.getRandomValues(new Uint8Array(32)));
    await emit({ type: "state", state });
  }

  const sent = new Set<StepId>();
  for (;;) {
    const plan = await planWithRetry(() =>
      planOnboarding({ ...opts, client: publicClient, seller, state }),
      sent.size > 0,
    );
    await emit({ type: "plan", plan });
    if (dryRun) return plan;

    // Don't resend a step this run: if it's still "ready" after its
    // transactions landed, something else is wrong and re-sending won't fix it.
    const next = plan.steps.find((s) => s.status === "ready" && !sent.has(s.id));
    if (next) {
      await emit({ type: "step", step: next });
      for (const c of next.calls) {
        const hash = await signer.sendTransaction({ to: c.to, data: c.data, value: c.value }, next.title);
        await emit({ type: "tx", step: next.id, hash });
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        if (receipt.status !== "success") {
          throw new Error(`${next.id}: transaction ${hash} reverted`);
        }
        if (next.id === "identity.register") {
          const [log] = parseEventLogs({ abi: identityRegistryAbi, eventName: "Registered", logs: receipt.logs });
          if (!log) throw new Error(`identity.register: no Registered event in ${hash}`);
          state = { ...state, agentId: log.args.agentId };
          await emit({ type: "state", state });
        }
        if (next.id === "market.registerSeller") {
          state = { ...state, registerSellerTx: hash };
          await emit({ type: "state", state });
        }
      }
      sent.add(next.id);
      continue;
    }

    const waiting = plan.steps.filter((s) => s.status === "waiting" && s.readyAt);
    if (waiting.length) {
      const until = Math.min(...waiting.map((s) => s.readyAt!));
      await emit({ type: "wait", step: waiting[0].id, until });
      await waitForChainTime(publicClient, until);
      continue;
    }
    return plan;
  }
}

/**
 * Load-balanced RPCs can answer from a node that hasn't seen the transaction
 * we just confirmed (a new agentId reads as missing, a just-registered name as
 * unavailable, or the node errors on the new block). Once this run has sent a
 * transaction, give the node a few seconds to catch up before failing.
 */
async function planWithRetry(plan: () => Promise<OnboardingPlan>, afterOwnTx: boolean) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await plan();
    } catch (e) {
      if (!afterOwnTx || attempt >= 5) throw e;
      await new Promise((r) => setTimeout(r, 3_000 * (attempt + 1)));
    }
  }
}

/** Sleep until the latest block's timestamp reaches `until` (plus one block). */
async function waitForChainTime(client: PublicClient, until: number) {
  for (;;) {
    const { timestamp } = await client.getBlock();
    if (Number(timestamp) > until) return;
    const ms = Math.max(2_000, (until - Number(timestamp) + 2) * 1000);
    await new Promise((r) => setTimeout(r, ms));
  }
}
