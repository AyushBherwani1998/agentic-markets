// Mandates: a seller manages a buyer's position over time (JobMandates). Pure helpers for the
// hire form and the views, plus readers for a buyer's mandates and a seller's offer.
// No React or server-only imports, so it runs under node --test.

import { parseUnits, type Address, type Hex, type PublicClient } from "viem";
import { TOKENS, type Token } from "../bazaar.ts";
import { jobhookContracts, jobMandatesAbi, jobMarketAbi, MANDATE_STATUS, mandatesDeployed, requireDeployed, SEPOLIA } from "./contracts.ts";
import { logWindows } from "./logs.ts";
import { tokenFor } from "./orders.ts";

/** JobMandates.MIN_DURATION / MAX_DURATION. */
export const MIN_MANDATE_SECONDS = 10 * 60;
export const MAX_MANDATE_SECONDS = 90 * 86400;

/**
 * Seconds added to the end when the buyer signs, so the mandate still lasts its full duration
 * once the createMandate transaction is included (and the 10-minute minimum still holds).
 */
export const MANDATE_START_BUFFER = 120;

export const MANDATE_DURATIONS: { label: string; seconds: number }[] = [
  { label: "10 minutes", seconds: 600 },
  { label: "1 hour", seconds: 3600 },
  { label: "1 day", seconds: 86400 },
  { label: "7 days", seconds: 7 * 86400 },
  { label: "30 days", seconds: 30 * 86400 },
];

export const MANDATE_INTERVALS: { label: string; seconds: number }[] = [
  { label: "1 minute", seconds: 60 },
  { label: "5 minutes", seconds: 300 },
  { label: "15 minutes", seconds: 900 },
  { label: "1 hour", seconds: 3600 },
];

export const DEFAULT_MANDATE_DURATION = 86400;
/** One minute between runs, for the hackathon demo. */
export const DEFAULT_MANDATE_INTERVAL = 60;
/** The default loss budget: 0.5% of the amount managed. */
export const DEFAULT_MAX_LOSS_BPS = 50n;

export const defaultMaxLoss = (amount: bigint) => (amount * DEFAULT_MAX_LOSS_BPS) / 10_000n;

/** JobMandates.quote: feePerDay × duration / 1 day, rounded down. */
export const quoteMandateFee = (feePerDay: bigint, durationSeconds: number | bigint) => (feePerDay * BigInt(durationSeconds)) / 86400n;

/** What the buyer chose on the hire form, checked. Amounts in the asset's base units. */
export type MandateDraft = {
  asset: Token;
  /** Amount to manage: the most one run may move out of the buyer's idle balance. */
  cap: bigint;
  /** Total value the runs may lose over the whole mandate. */
  maxLoss: bigint;
  durationSeconds: number;
  minInterval: number;
};

/** Reads the hire form (USDC amounts as typed). Returns the draft or what's wrong with it. */
export function parseMandateForm(form: {
  amount: string;
  maxLoss: string;
  durationSeconds: number;
  intervalSeconds: number;
}): { draft: MandateDraft; error?: undefined } | { draft?: undefined; error: string } {
  const asset = TOKENS.USDC;
  const units = (v: string) => {
    const t = v.trim().replace(/,/g, "");
    if (!/^\d+(\.\d+)?$/.test(t)) return null;
    const [, frac = ""] = t.split(".");
    if (frac.length > asset.decimals) return null;
    return parseUnits(t, asset.decimals);
  };
  const cap = units(form.amount);
  if (cap === null || cap === 0n) return { error: "Enter an amount to manage above zero, like 100." };
  const maxLoss = units(form.maxLoss);
  if (maxLoss === null) return { error: "Enter the most your position may lose, like 0.5 (0 is allowed)." };
  if (maxLoss > cap) return { error: "The loss budget can't be more than the amount managed." };
  if (!Number.isInteger(form.durationSeconds) || form.durationSeconds < MIN_MANDATE_SECONDS) {
    return { error: "A mandate lasts at least 10 minutes." };
  }
  if (form.durationSeconds > MAX_MANDATE_SECONDS) return { error: "A mandate lasts at most 90 days." };
  if (!Number.isInteger(form.intervalSeconds) || form.intervalSeconds < 0) return { error: "Pick how often the agent may act." };
  if (form.intervalSeconds > form.durationSeconds) return { error: "The time between runs can't be longer than the mandate." };
  return { draft: { asset, cap, maxLoss, durationSeconds: form.durationSeconds, minInterval: form.intervalSeconds } };
}

/** The mandate's end for a draft, from the chain's current time (with the inclusion buffer). */
export const mandateEnds = (draft: Pick<MandateDraft, "durationSeconds">, chainNow: bigint) =>
  chainNow + BigInt(draft.durationSeconds + MANDATE_START_BUFFER);

// ---- views --------------------------------------------------------------------------------

export type MandateStatus = "Active" | "Ended" | "Cancelled";

export type MandateView = {
  mandateId: Hex;
  seller: string;
  agentId: bigint;
  /** Active until `ends`; Ended after it; Cancelled once the buyer (or anyone, for a gone seller) cancelled. */
  status: MandateStatus;
  asset: Token;
  cap: bigint;
  maxLoss: bigint;
  lossUsed: bigint;
  /** Prepaid fee; after a cancel only the earned part (the rest was credited back). */
  fee: bigint;
  feeCollected: bigint;
  /** Fee earned so far and not yet collected. */
  collectable: bigint;
  runs: number;
  minInterval: number;
  /** Unix seconds. */
  start: number;
  ends: number;
  cancelledAt: number;
  lastRun: number;
  executor: Address;
  executorTokenId: bigint;
  delegationHash: Hex;
  transactionHash: Hex;
  blockNumber: bigint;
};

type MandateStruct = { status: number; ends: bigint };

/** Active on chain and not past its end: the agent may still run it. */
export function mandateStatus(m: MandateStruct, now: number): MandateStatus {
  const s = MANDATE_STATUS[m.status] ?? "None";
  if (s === "Cancelled") return "Cancelled";
  return s === "Active" && now < Number(m.ends) ? "Active" : "Ended";
}

/** JobMandates._earned, for display: the fee streams linearly from start to end (or the cancel). */
export function earnedFee(m: Pick<MandateView, "status" | "fee" | "start" | "ends">, now: number): bigint {
  if (m.status === "Cancelled") return m.fee;
  const t = Math.min(now, m.ends);
  if (m.ends <= m.start || t <= m.start) return 0n;
  return (m.fee * BigInt(t - m.start)) / BigInt(m.ends - m.start);
}

/** When the agent may run next ("now" if it may), or null when the mandate is over. */
export function nextRunAt(m: Pick<MandateView, "status" | "runs" | "lastRun" | "minInterval" | "ends">, now: number): number | null {
  if (m.status !== "Active" || now >= m.ends) return null;
  if (m.runs === 0) return now;
  return Math.max(now, m.lastRun + m.minInterval);
}

/** Every mandate `buyer` created on JobMandates, newest first. Empty if JobMandates isn't configured. */
export async function readBuyerMandates(client: PublicClient, buyer: Address): Promise<MandateView[]> {
  if (!mandatesDeployed()) return [];
  requireDeployed("jobMarket");
  const latest = await client.getBlockNumber();
  const created = (
    await Promise.all(
      logWindows(latest).map((w) =>
        client.getContractEvents({ address: jobhookContracts.jobMandates, abi: jobMandatesAbi, eventName: "MandateCreated", args: { buyer }, ...w }),
      ),
    )
  ).flat();
  if (!created.length) return [];

  const mandates = { address: jobhookContracts.jobMandates, abi: jobMandatesAbi } as const;
  const agentIds = [...new Set(created.map((l) => l.args.agentId!))];
  const [structs, collectable, sellers, block] = await Promise.all([
    Promise.all(created.map((l) => client.readContract({ ...mandates, functionName: "getMandate", args: [l.args.mandateId!] }))),
    Promise.all(created.map((l) => client.readContract({ ...mandates, functionName: "collectable", args: [l.args.mandateId!] }))),
    Promise.all(agentIds.map((id) => client.readContract({ address: jobhookContracts.jobMarket, abi: jobMarketAbi, functionName: "getSeller", args: [id] }))),
    client.getBlock(),
  ]);
  const sellerName = new Map(agentIds.map((id, i) => [id, sellers[i].label ? `${sellers[i].label}.eth` : `agent #${id}`]));
  const now = Number(block.timestamp);

  return created
    .map((log, i): MandateView => {
      const m = structs[i];
      return {
        mandateId: log.args.mandateId!,
        seller: sellerName.get(log.args.agentId!)!,
        agentId: log.args.agentId!,
        status: mandateStatus(m, now),
        asset: tokenFor(m.asset),
        cap: m.cap,
        maxLoss: m.maxLoss,
        lossUsed: m.lossUsed,
        fee: m.fee,
        feeCollected: m.feeCollected,
        collectable: collectable[i],
        runs: m.runs,
        minInterval: m.minInterval,
        start: Number(m.start),
        ends: Number(m.ends),
        cancelledAt: Number(m.cancelledAt),
        lastRun: Number(m.lastRun),
        executor: m.executor,
        executorTokenId: m.executorTokenId,
        delegationHash: m.delegationHash,
        transactionHash: log.transactionHash!,
        blockNumber: log.blockNumber ?? 0n,
      };
    })
    .sort((a, b) => (a.blockNumber < b.blockNumber ? 1 : -1));
}

/** USDC JobMandates credited to `account` (unused fees of cancelled mandates), withdrawn with claim. */
export async function readMandateClaimable(client: PublicClient, account: Address): Promise<bigint> {
  if (!mandatesDeployed()) return 0n;
  return client.readContract({
    address: jobhookContracts.jobMandates,
    abi: jobMandatesAbi,
    functionName: "claimable",
    args: [SEPOLIA.USDC, account],
  });
}

/** A seller's mandate offer: its price per day (0 = not offered) and runs across all its mandates. */
export type MandateOffer = { feePerDay: bigint; runs: bigint };

/** Null when JobMandates isn't configured. */
export async function readMandateOffer(client: PublicClient, agentId: bigint): Promise<MandateOffer | null> {
  if (!mandatesDeployed()) return null;
  const mandates = { address: jobhookContracts.jobMandates, abi: jobMandatesAbi } as const;
  const [feePerDay, runs] = await Promise.all([
    client.readContract({ ...mandates, functionName: "feePerDay", args: [agentId] }),
    client.readContract({ ...mandates, functionName: "agentRuns", args: [agentId] }),
  ]);
  return { feePerDay, runs };
}

/** Mandates grouped by seller name (lowercase keys). */
export function mandatesBySeller(mandates: MandateView[]): Map<string, MandateView[]> {
  const out = new Map<string, MandateView[]>();
  for (const m of mandates) {
    const k = m.seller.toLowerCase();
    out.set(k, [...(out.get(k) ?? []), m]);
  }
  return out;
}

/** The mandate a window shows first: an active one, else the newest. */
export const focusMandate = (mandates: MandateView[]): MandateView | undefined => mandates.find((m) => m.status === "Active") ?? mandates[0];
