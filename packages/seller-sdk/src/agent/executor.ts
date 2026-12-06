import { Implementation, toMetaMaskSmartAccount } from "@metamask/smart-accounts-kit";
import { permissionedResolverAbi, registryAbi } from "../abis.ts";
import { COIN_TYPE_ETH, dnsEncode, labelId } from "../ens.ts";
import { readResolverText } from "../records.ts";
import { RegistryRoles } from "../roles.ts";
import type { SellerSigner } from "../signer.ts";
import type { SellerContracts } from "../addresses.ts";
import {
  decodeFunctionResult,
  encodeAbiParameters,
  encodeFunctionData,
  isAddressEqual,
  keccak256,
  namehash,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { formatStatus, JOBHOOK_STATUS_KEY, type ExecutorStatus } from "./log-protocol.ts";
import type { StoredDelegation } from "./delegation.ts";
import type { AgentLogger } from "./logs.ts";
import type { ExecutorRecord, MandateRecord, MandateStatus, OrderRecord, Store } from "./store.ts";
import { termsHash, type OrderTerms } from "./terms.ts";

/**
 * One executor per buyer (per seller): salt = keccak256(abi.encode(buyer)).
 * The same smart account and subname serve every order, so the name carries
 * the buyer's whole history with this seller. A revoke retires that
 * executor; the next spawn moves to generation 1, 2, … with
 * salt = keccak256(abi.encode(buyer, generation)) and a new name.
 */
export const executorSalt = (buyer: Address, generation = 0): Hex =>
  generation === 0
    ? keccak256(encodeAbiParameters([{ type: "address" }], [buyer]))
    : keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [buyer, BigInt(generation)]));

/** Text record key for one order on the executor's subname (same as the web app's orderRecordKey). */
export const orderKey = (orderId: Hex, field: "status" | "permission" | "logHash") =>
  `jobhook.order.${orderId.toLowerCase()}.${field}`;

const MAX_GENERATIONS = 10;
/** JobMandates.MAX_DURATION: the longest mandate. */
export const MAX_MANDATE_SECONDS = 90n * 24n * 60n * 60n;

/** Text record key for one mandate on the executor's subname. */
export const mandateKey = (mandateId: Hex, field: "status" | "permission") =>
  `jobhook.mandate.${mandateId.toLowerCase()}.${field}`;
const buyerRegistrarAbi = parseAbi(["function nameOf(address account) view returns (string)"]);
const addrAbi = parseAbi(["function addr(bytes32 node) view returns (address)"]);

export type ExecutorContext = {
  publicClient: PublicClient;
  /** The seller's wallet: a private key or the MetaMask Agent Wallet. */
  signer: SellerSigner;
  /** Seller name, e.g. "trader-agent.eth". */
  sellerName: string;
  executorRegistry: Address;
  executorResolver: Address;
  /** JobHookSubnameRegistrar, to label executors with the buyer's username. */
  buyerRegistrar?: Address;
  jobMarket?: Address;
  /** The JobHook contracts in use (Sepolia defaults plus env overrides). Default: sepoliaContracts. */
  contracts?: SellerContracts;
  /** Public web app origin, for the `jobhook.log` record. */
  appUrl?: string;
  /**
   * Subname lifetime past an order's deadline. The name must outlive the
   * challenge window so the `settled` status and log hash (written at settle)
   * still resolve; ENSv2 returns no resolver for an expired name.
   */
  expiryGraceSeconds: bigint;
  /**
   * Minimum lifetime of a new executor name (default 365 days). Registries
   * deployed before sellers got ROLE_RENEW can't extend a name, so a new one
   * is registered long enough to cover the buyer's later orders.
   */
  executorTtlSeconds: bigint;
  store: Store;
  log: AgentLogger;
};

/** The executor's Hybrid smart account: the buyer's delegate. Counterfactual until its first redemption deploys it. */
export function executorAccount(ctx: ExecutorContext, salt: Hex) {
  return toMetaMaskSmartAccount({
    client: ctx.publicClient,
    implementation: Implementation.Hybrid,
    deployParams: [ctx.signer.address, [], [], []],
    deploySalt: salt,
    signer: { account: ctx.signer.account },
  });
}

async function buyerUsername(ctx: ExecutorContext, buyer: Address): Promise<string | null> {
  if (!ctx.buyerRegistrar) return null;
  const full = await ctx.publicClient
    .readContract({ address: ctx.buyerRegistrar, abi: buyerRegistrarAbi, functionName: "nameOf", args: [buyer] })
    .catch(() => "");
  return full ? full.split(".")[0] : null;
}

/** On-chain state of one executor label. */
export type LabelState =
  /** Registered and unexpired. */
  | { kind: "live"; owner: Address; expiry: bigint }
  /** Never registered. */
  | { kind: "free" }
  /** Expired naturally: the token still records its last owner. */
  | { kind: "expired"; owner: Address }
  /** Unregistered (the kill switch): ENSv2 burns the token, so it has no owner. */
  | { kind: "unregistered" };

export async function labelState(ctx: ExecutorContext, label: string, now: bigint): Promise<LabelState> {
  const reg = { address: ctx.executorRegistry, abi: registryAbi } as const;
  const id = labelId(label);
  const [expiry, tokenId] = await Promise.all([
    ctx.publicClient.readContract({ ...reg, functionName: "getExpiry", args: [id] }),
    ctx.publicClient.readContract({ ...reg, functionName: "getTokenId", args: [id] }),
  ]);
  if (expiry === 0n) return { kind: "free" };
  const owner = await ctx.publicClient.readContract({ ...reg, functionName: "latestOwnerOf", args: [tokenId] });
  if (expiry > now) return { kind: "live", owner, expiry };
  return owner === zeroAddress ? { kind: "unregistered" } : { kind: "expired", owner };
}

/** Labels for one generation: `ayush`, then `ayush-2`, `ayush-3`…; each with a hash fallback if taken. */
export function labelCandidates(base: string, generation: number, salt: Hex) {
  const label = generation === 0 ? base : `${base}-${generation + 1}`;
  return [label, `${label}-${salt.slice(2, 8)}`];
}

export type ExecutorSlot = {
  generation: number;
  salt: Hex;
  executor: Address;
  label: string;
  state: LabelState;
  /** Earlier generations the buyer revoked. */
  revoked: { label: string; executor: Address }[];
};

async function readResolverAddr(ctx: ExecutorContext, name: string): Promise<Address | null> {
  try {
    const data = await ctx.publicClient.readContract({
      address: ctx.executorResolver,
      abi: permissionedResolverAbi,
      functionName: "resolve",
      args: [dnsEncode(name), encodeFunctionData({ abi: addrAbi, functionName: "addr", args: [namehash(name)] })],
    });
    const a = decodeFunctionResult({ abi: addrAbi, functionName: "addr", data });
    return a === zeroAddress ? null : a;
  } catch {
    return null;
  }
}

/**
 * Finds the buyer's current executor from the chain alone, so a lost state
 * file doesn't matter:
 *   - a live name owned by this generation's executor is reused;
 *   - a name that expired naturally is registered again (ENSv2 gives it a new
 *     token ID, so old orders' pinned IDs stay dead; their deadlines passed anyway);
 *   - a name the buyer unregistered (the kill switch) retires the generation;
 *   - a label held, or left behind, by anyone else is skipped.
 */
export async function findExecutorSlot(ctx: ExecutorContext, buyer: Address, now: bigint): Promise<ExecutorSlot> {
  const base = (await buyerUsername(ctx, buyer)) ?? executorSalt(buyer).slice(2, 8);
  const revoked: ExecutorSlot["revoked"] = [];
  for (let generation = 0; generation < MAX_GENERATIONS; generation++) {
    const salt = executorSalt(buyer, generation);
    const executor = (await executorAccount(ctx, salt)).address;
    let retired = false;
    for (const label of labelCandidates(base, generation, salt)) {
      const state = await labelState(ctx, label, now);
      if (state.kind === "free") return { generation, salt, executor, label, state, revoked };
      if (state.kind !== "unregistered") {
        if (isAddressEqual(state.owner, executor)) return { generation, salt, executor, label, state, revoked };
        continue;
      }
      // Unregistered: ours if its records name this buyer and executor.
      const name = `${label}.${ctx.sellerName}`;
      const [forBuyer, addr] = await Promise.all([
        readResolverText(ctx.publicClient, ctx.executorResolver, name, "jobhook.buyer").catch(() => ""),
        readResolverAddr(ctx, name),
      ]);
      if (forBuyer.toLowerCase() === buyer.toLowerCase() && addr && isAddressEqual(addr, executor)) {
        revoked.push({ label, executor });
        retired = true;
        break;
      }
    }
    if (!retired) throw new Error(`No free executor label for ${buyer} (generation ${generation})`);
  }
  throw new Error(`${buyer} has revoked ${MAX_GENERATIONS} executors of ${ctx.sellerName}`);
}

async function send(ctx: ExecutorContext, to: Address, data: Hex, intent: string) {
  const hash = await ctx.signer.sendTransaction({ to, data }, intent);
  const receipt = await ctx.publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`transaction ${hash} reverted`);
  return hash;
}

function resolverWrite(ctx: ExecutorContext, name: string, records: [string, string][], addr?: Address) {
  const dns = dnsEncode(name);
  const calls: Hex[] = [];
  if (addr) {
    calls.push(encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setAddress", args: [dns, COIN_TYPE_ETH, addr] }));
  }
  for (const [key, value] of records) {
    calls.push(encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setText", args: [dns, key, value] }));
  }
  return send(
    ctx,
    ctx.executorResolver,
    encodeFunctionData({ abi: permissionedResolverAbi, functionName: "multicall", args: [calls] }),
    `Update ${name} records`,
  );
}

// Writes run one at a time: the seller is a single wallet, so this keeps nonces in order.
let lock: Promise<unknown> = Promise.resolve();
export function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = lock.then(fn, fn);
  lock = run.catch(() => undefined);
  return run;
}

const max = (a: bigint, b: bigint) => (a > b ? a : b);

/**
 * Design doc section 5.6, one executor per buyer. Idempotent: each step reads
 * the chain first, so a retry resumes.
 *   1. find the buyer's executor (findExecutorSlot) and mark revoked ones
 *   2. register <label>.<seller> → executor if it isn't live, or renew it so
 *      it outlives this order's deadline plus the grace period
 *   3. grant ROLE_UNREGISTER on the token to the buyer (and JobMarket): the kill switch
 *   4. first time only: addr, jobhook.parent, jobhook.buyer, jobhook.log, jobhook.status
 *   5. read the token ID (role grants and re-registration change it)
 * Without `terms` (a mandate hire) the name should outlive the longest mandate (90 days) plus the
 * grace period; a live name that can't be renewed is kept, and attach checks the mandate's end.
 */
export function spawnExecutor(ctx: ExecutorContext, buyer: Address, terms?: OrderTerms): Promise<ExecutorRecord> {
  return serialized(async () => {
    const now = (await ctx.publicClient.getBlock()).timestamp;
    if (terms && terms.deadline <= now) throw new Error("Order deadline is in the past");
    const slot = await findExecutorSlot(ctx, buyer, now);
    const { label, executor } = slot;
    const name = `${label}.${ctx.sellerName}`;
    const id = labelId(label);
    const reg = { address: ctx.executorRegistry, abi: registryAbi } as const;
    const needed = (terms ? terms.deadline : now + MAX_MANDATE_SECONDS) + ctx.expiryGraceSeconds;

    for (const old of slot.revoked) {
      const rec = ctx.store.executor(old.label);
      if (rec?.status !== "revoked") {
        if (rec) await ctx.store.put({ ...rec, status: "revoked" });
        void ctx.log.warn(`${old.label}.${ctx.sellerName} was revoked by its buyer; starting a new executor`);
      }
    }

    let expiry: bigint;
    if (slot.state.kind === "live") {
      expiry = slot.state.expiry;
      if (expiry < needed) {
        const canRenew = await ctx.publicClient.readContract({
          ...reg,
          functionName: "hasRootRoles",
          args: [RegistryRoles.ROLE_RENEW, ctx.signer.address],
        });
        if (canRenew) {
          const hash = await send(ctx, ctx.executorRegistry, encodeFunctionData({ abi: registryAbi, functionName: "renew", args: [id, needed] }), `Extend ${name}`);
          expiry = needed;
          void ctx.log.info(`Extended ${name} to cover the new ${terms ? "order" : "mandate"}`, { txHash: hash });
        } else if (terms) {
          throw new Error(`${name} expires before this order's deadline and this registry can't renew it`);
        } else {
          void ctx.log.warn(`${name} expires at ${expiry} and this registry can't renew it: a mandate must end before then`);
        }
      }
    } else {
      expiry = max(needed, now + ctx.executorTtlSeconds);
      const hash = await send(
        ctx,
        ctx.executorRegistry,
        encodeFunctionData({ abi: registryAbi, functionName: "register", args: [label, executor, zeroAddress, ctx.executorResolver, 0n, expiry] }),
        `Register executor ${name}`,
      );
      void ctx.log.action(`${slot.state.kind === "expired" ? "Re-registered" : "Spawned"} executor ${name} for ${buyer}`, { txHash: hash });
    }

    const revokers: [string, Address][] = [["buyer", buyer]];
    if (ctx.jobMarket) revokers.push(["JobMarket", ctx.jobMarket]);
    for (const [who, account] of revokers) {
      const has = await ctx.publicClient.readContract({ ...reg, functionName: "hasRoles", args: [id, RegistryRoles.ROLE_UNREGISTER, account] });
      if (has) continue;
      const hash = await send(
        ctx,
        ctx.executorRegistry,
        encodeFunctionData({ abi: registryAbi, functionName: "grantRoles", args: [id, RegistryRoles.ROLE_UNREGISTER, account] }),
        `Give the ${who} the right to revoke ${name}`,
      );
      void ctx.log.info(`Gave the ${who} the right to revoke ${name}`, { txHash: hash });
    }

    // Resolver records are stored by name and survive re-registration: write them once.
    const haveBuyer = await readResolverText(ctx.publicClient, ctx.executorResolver, name, "jobhook.buyer").catch(() => "");
    if (haveBuyer.toLowerCase() !== buyer.toLowerCase()) {
      const records: [string, string][] = [
        ["jobhook.parent", ctx.sellerName],
        ["jobhook.buyer", buyer],
        [JOBHOOK_STATUS_KEY, formatStatus("spawned")],
      ];
      if (ctx.appUrl) records.push(["jobhook.log", new URL(`/executors/${name}`, ctx.appUrl).toString()]);
      const hash = await resolverWrite(ctx, name, records, executor);
      void ctx.log.info(`Wrote ${name} records (status: spawned)`, { txHash: hash });
    }

    const tokenId = await ctx.publicClient.readContract({ ...reg, functionName: "getTokenId", args: [id] });
    const known = ctx.store.executor(label);
    const record: ExecutorRecord = {
      label,
      name,
      buyer,
      executor,
      salt: slot.salt,
      generation: slot.generation,
      expiry: expiry.toString(),
      tokenId: tokenId.toString(),
      status: "active",
      orders: known?.orders ?? {},
      mandates: known?.mandates,
      lastTermsHash: terms ? termsHash(terms) : known?.lastTermsHash,
      createdAt: known?.createdAt ?? Date.now(),
    };
    if (terms) await ctx.store.putTerms(terms);
    await ctx.store.put(record);
    return record;
  });
}

/**
 * After createOrder: record the order's delegation and move it to `waiting`.
 * The order's terms are the ones sent to /spawn with `tHash` (default: the
 * executor's latest spawn); the watcher only fills orders whose terms it knows.
 */
export function attachOrder(
  ctx: ExecutorContext,
  label: string,
  orderId: Hex,
  delegationHash: Hex,
  termsHashIn?: Hex,
  delegation?: StoredDelegation,
) {
  return serialized(async () => {
    const rec = ctx.store.executor(label);
    if (!rec) throw new Error(`Unknown executor ${label}`);
    const tHash = termsHashIn ?? rec.lastTermsHash;
    if (!tHash || !ctx.store.terms(tHash)) {
      void ctx.log.warn(`Order ${orderId.slice(0, 10)}… on ${rec.name} has terms this agent never saw at /spawn; it won't be filled`, { orderId });
    }
    const hash = await resolverWrite(ctx, rec.name, [
      [orderKey(orderId, "permission"), delegationHash],
      [orderKey(orderId, "status"), formatStatus("waiting")],
      [JOBHOOK_STATUS_KEY, formatStatus("waiting")],
    ]);
    void ctx.log.action(`Order attached to ${rec.name}; watching it`, { orderId, txHash: hash });
    const order: OrderRecord = { delegationHash, delegation, termsHash: tHash, status: "waiting", attachedAt: Date.now() };
    const next: ExecutorRecord = { ...rec, orders: { ...rec.orders, [orderId.toLowerCase()]: order } };
    await ctx.store.put(next);
    return next;
  });
}

function orderOf(rec: ExecutorRecord, orderId: Hex): OrderRecord {
  return rec.orders[orderId.toLowerCase()] ?? { status: "waiting", attachedAt: Date.now() };
}

/** Milestone for one order (`jobhook.order.<id>.status`) and the executor's latest (`jobhook.status`). */
export function setStatus(ctx: ExecutorContext, label: string, orderId: Hex, status: ExecutorStatus, detail?: string) {
  return serialized(async () => {
    const rec = ctx.store.executor(label);
    if (!rec) throw new Error(`Unknown executor ${label}`);
    const value = formatStatus(status, detail);
    const hash = await resolverWrite(ctx, rec.name, [
      [orderKey(orderId, "status"), value],
      [JOBHOOK_STATUS_KEY, value],
    ]);
    void ctx.log.info(`${rec.name} order ${orderId.slice(0, 10)}… status: ${value}`, { orderId, txHash: hash });
    await ctx.store.put({ ...rec, orders: { ...rec.orders, [orderId.toLowerCase()]: { ...orderOf(rec, orderId), status } } });
  });
}

/** At settle: anchor the order's signed log (`jobhook.order.<id>.logHash`). */
export function anchorLogHash(ctx: ExecutorContext, label: string, orderId: Hex, logHash: Hex) {
  return serialized(async () => {
    const rec = ctx.store.executor(label);
    if (!rec) throw new Error(`Unknown executor ${label}`);
    await resolverWrite(ctx, rec.name, [
      [orderKey(orderId, "logHash"), logHash],
      [orderKey(orderId, "status"), formatStatus("settled")],
      [JOBHOOK_STATUS_KEY, formatStatus("settled")],
    ]);
    const order = { ...orderOf(rec, orderId), status: "settled" as const, logHash };
    await ctx.store.put({ ...rec, orders: { ...rec.orders, [orderId.toLowerCase()]: order } });
  });
}

/**
 * After JobMandates.createMandate (verified by the caller): record the mandate's delegation on the
 * executor and publish it (`jobhook.mandate.<id>.permission` and `.status` = active).
 */
export function attachMandate(ctx: ExecutorContext, label: string, mandate: Omit<MandateRecord, "status" | "attachedAt" | "runs" | "lastRun" | "feeCollected"> & Partial<MandateRecord>) {
  return serialized(async () => {
    const rec = ctx.store.executor(label);
    if (!rec) throw new Error(`Unknown executor ${label}`);
    const id = mandate.mandateId.toLowerCase();
    const known = rec.mandates?.[id];
    if (!known) {
      const hash = await resolverWrite(ctx, rec.name, [
        [mandateKey(mandate.mandateId, "permission"), mandate.delegationHash],
        [mandateKey(mandate.mandateId, "status"), "active"],
      ]);
      void ctx.log.action(`Mandate attached to ${rec.name}; managing it until ${new Date(Number(mandate.ends) * 1000).toISOString()}`, { orderId: mandate.mandateId, txHash: hash });
    }
    const record: MandateRecord = {
      status: "active",
      runs: 0,
      lastRun: "0",
      feeCollected: "0",
      attachedAt: Date.now(),
      ...known,
      ...mandate,
    };
    const next: ExecutorRecord = { ...rec, mandates: { ...rec.mandates, [id]: record } };
    await ctx.store.put(next);
    return { executor: next, mandate: record };
  });
}

/** Updates the stored mandate (runs, fees, status). A status change is also written to `jobhook.mandate.<id>.status`. */
export function updateMandate(ctx: ExecutorContext, label: string, mandateId: Hex, patch: Partial<MandateRecord>, detail?: string) {
  return serialized(async () => {
    const rec = ctx.store.executor(label);
    const cur = rec?.mandates?.[mandateId.toLowerCase()];
    if (!rec || !cur) throw new Error(`Unknown mandate ${mandateId} on ${label}`);
    if (patch.status && patch.status !== cur.status) {
      const value = formatMandateStatus(patch.status, detail);
      const hash = await resolverWrite(ctx, rec.name, [[mandateKey(mandateId, "status"), value]]);
      void ctx.log.info(`${rec.name} mandate ${mandateId.slice(0, 10)}… status: ${value}`, { orderId: mandateId, txHash: hash });
    }
    const next = { ...cur, ...patch };
    await ctx.store.put({ ...rec, mandates: { ...rec.mandates, [mandateId.toLowerCase()]: next } });
    return next;
  });
}

const formatMandateStatus = (status: MandateStatus, detail?: string) =>
  detail ? `${status} ${detail.replace(/\s+/g, " ").trim().slice(0, 200)}` : status;
