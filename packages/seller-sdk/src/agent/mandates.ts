import { getSmartAccountsEnvironment } from "@metamask/smart-accounts-kit";
import { encodePacked, isAddressEqual, type Address, type Hex, type PublicClient } from "viem";
import { jobMandatesAbi, MANDATE_CAVEAT_TERMS, MANDATE_STATUS } from "../abis.ts";
import { SEPOLIA_CHAIN_ID } from "../addresses.ts";
import { delegationHash, type StoredDelegation } from "./delegation.ts";
import type { ExecutorRecord, MandateRecord } from "./store.ts";
import type { Mandate } from "./strategy.ts";
import { HttpError } from "./terms.ts";

/** The Delegation Framework's root authority: a delegation signed by the account itself. */
export const ROOT_AUTHORITY: Hex = `0x${"f".repeat(64)}`;

/** JobMandates.getMandate, as viem decodes it. */
export type OnChainMandate = {
  buyer: Address;
  start: bigint;
  ends: bigint;
  executor: Address;
  cancelledAt: bigint;
  asset: Address;
  minInterval: number;
  runs: number;
  status: number;
  cap: bigint;
  maxLoss: bigint;
  lossUsed: bigint;
  fee: bigint;
  feeCollected: bigint;
  lastRun: bigint;
  lastCollect: bigint;
  agentId: bigint;
  executorTokenId: bigint;
  delegationHash: Hex;
};

export const readMandate = (client: PublicClient, jobMandates: Address, mandateId: Hex) =>
  client.readContract({ address: jobMandates, abi: jobMandatesAbi, functionName: "getMandate", args: [mandateId] }) as Promise<OnChainMandate>;

export const mandateStatusName = (m: Pick<OnChainMandate, "status">) => MANDATE_STATUS[m.status] ?? String(m.status);

/**
 * The caveats of a mandate delegation (buyer → executor, root), exactly as JobMandates expects
 * them (see packages/contracts/test/fork/JobFlowFork.t.sol, test_fork_mandateManagesThePositionOverTime):
 *   JobMarketEnforcer           terms 0x01 (mandate)
 *   ERC20BalanceChangeEnforcer  0x01 ‖ asset ‖ buyer ‖ uint256 cap   (a decrease of at most cap per run)
 *   TimestampEnforcer           uint128(0) ‖ uint128(ends)
 *   RedeemerEnforcer            executor
 * No LimitedCalls: the delegation is redeemed many times.
 */
export function mandateCaveats(args: {
  jobMarketEnforcer: Address;
  asset: Address;
  buyer: Address;
  cap: bigint;
  ends: bigint;
  executor: Address;
  chainId?: number;
}): StoredDelegation["caveats"] {
  const env = getSmartAccountsEnvironment(args.chainId ?? SEPOLIA_CHAIN_ID).caveatEnforcers;
  return [
    { enforcer: args.jobMarketEnforcer, terms: MANDATE_CAVEAT_TERMS, args: "0x" },
    {
      enforcer: env.ERC20BalanceChangeEnforcer as Address,
      terms: encodePacked(["bool", "address", "address", "uint256"], [true, args.asset, args.buyer, args.cap]),
      args: "0x",
    },
    { enforcer: env.TimestampEnforcer as Address, terms: encodePacked(["uint128", "uint128"], [0n, args.ends]), args: "0x" },
    { enforcer: env.RedeemerEnforcer as Address, terms: encodePacked(["address"], [args.executor]), args: "0x" },
  ];
}

/**
 * Off-chain checks of a mandate delegation sent to attach: it hashes to `delegationHash`, is a
 * root delegation from the buyer to this executor, and carries the JobMarketEnforcer caveat with
 * the mandate terms `0x01`. Throws a 400 otherwise.
 */
export function checkMandateDelegation(
  d: StoredDelegation,
  want: { delegationHash: Hex; executor: Address; buyer: Address; jobMarketEnforcer: Address },
) {
  if (delegationHash(d).toLowerCase() !== want.delegationHash.toLowerCase()) throw new HttpError(400, "delegation doesn't match delegationHash");
  if (!isAddressEqual(d.delegate, want.executor)) throw new HttpError(400, `delegation.delegate must be the executor ${want.executor}`);
  if (!isAddressEqual(d.delegator, want.buyer)) throw new HttpError(400, `delegation.delegator must be the buyer ${want.buyer}`);
  if (d.authority.toLowerCase() !== ROOT_AUTHORITY) throw new HttpError(400, "delegation must be a root delegation (authority 0xff…ff) signed by the buyer");
  const enforcer = d.caveats.find((c) => isAddressEqual(c.enforcer, want.jobMarketEnforcer));
  if (!enforcer) throw new HttpError(400, `delegation has no JobMarketEnforcer (${want.jobMarketEnforcer}) caveat`);
  if (enforcer.terms.toLowerCase() !== MANDATE_CAVEAT_TERMS) {
    throw new HttpError(400, `the JobMarketEnforcer caveat's terms must be ${MANDATE_CAVEAT_TERMS} for a mandate (empty terms are a one-off order)`);
  }
}

/**
 * On-chain checks: the buyer recorded this delegation for `mandateId` (`mandateOf`), the mandate
 * is active, and it is for this executor, buyer, agent and delegation. Returns the mandate.
 */
export async function checkMandateOnChain(
  client: PublicClient,
  jobMandates: Address,
  want: { mandateId: Hex; delegationHash: Hex; executor: Address; buyer: Address; agentId?: bigint },
): Promise<OnChainMandate> {
  const [recorded, active, m] = await Promise.all([
    client.readContract({ address: jobMandates, abi: jobMandatesAbi, functionName: "mandateOf", args: [want.buyer, want.delegationHash] }),
    client.readContract({ address: jobMandates, abi: jobMandatesAbi, functionName: "isActive", args: [want.mandateId] }),
    readMandate(client, jobMandates, want.mandateId),
  ]);
  if (recorded.toLowerCase() !== want.mandateId.toLowerCase()) {
    throw new HttpError(400, `JobMandates.mandateOf(buyer, delegationHash) is ${recorded}, not ${want.mandateId}`);
  }
  if (!active) throw new HttpError(409, `mandate ${want.mandateId} isn't active on JobMandates (${mandateStatusName(m)}, ends ${m.ends})`);
  if (!isAddressEqual(m.executor, want.executor)) throw new HttpError(400, `mandate ${want.mandateId}'s executor is ${m.executor}, not ${want.executor}`);
  if (!isAddressEqual(m.buyer, want.buyer)) throw new HttpError(400, `mandate ${want.mandateId}'s buyer is ${m.buyer}, not ${want.buyer}`);
  if (want.agentId !== undefined && m.agentId !== want.agentId) {
    throw new HttpError(400, `mandate ${want.mandateId} hires agent ${m.agentId}, not this seller (${want.agentId})`);
  }
  return m;
}

/** What the store keeps for an attached mandate. */
export const mandateRecordFrom = (m: OnChainMandate, mandateId: Hex, delegation: StoredDelegation): Omit<MandateRecord, "status" | "attachedAt"> => ({
  mandateId,
  delegationHash: m.delegationHash,
  delegation,
  agentId: m.agentId.toString(),
  asset: m.asset,
  cap: m.cap.toString(),
  maxLoss: m.maxLoss.toString(),
  start: m.start.toString(),
  ends: m.ends.toString(),
  minInterval: Number(m.minInterval),
  runs: Number(m.runs),
  lastRun: m.lastRun.toString(),
  feeCollected: m.feeCollected.toString(),
});

/** The strategy's view of a mandate: the stored record, refreshed with the chain's state when given. */
export function toMandate(rec: ExecutorRecord, r: MandateRecord, chain?: OnChainMandate): Mandate {
  return {
    mandateId: r.mandateId,
    agentId: chain?.agentId ?? BigInt(r.agentId),
    buyer: rec.buyer,
    executor: rec.executor,
    executorName: rec.name,
    label: rec.label,
    executorSalt: rec.salt,
    delegation: r.delegation,
    delegationHash: r.delegationHash,
    asset: r.asset,
    cap: chain?.cap ?? BigInt(r.cap),
    maxLoss: chain?.maxLoss ?? BigInt(r.maxLoss),
    lossUsed: chain?.lossUsed ?? 0n,
    start: chain?.start ?? BigInt(r.start),
    ends: chain?.ends ?? BigInt(r.ends),
    minInterval: BigInt(chain?.minInterval ?? r.minInterval),
    runs: chain ? Number(chain.runs) : r.runs,
    lastRun: chain?.lastRun ?? BigInt(r.lastRun),
    attachedAt: r.attachedAt,
  };
}

/** Unix seconds from which the next run is allowed (the first run: at once). */
export const nextRunAt = (m: Pick<Mandate, "runs" | "lastRun" | "minInterval">): bigint => (m.runs === 0 ? 0n : m.lastRun + m.minInterval);
