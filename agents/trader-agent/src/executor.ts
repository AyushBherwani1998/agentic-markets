import { Implementation, toMetaMaskSmartAccount } from "@metamask/smart-accounts-kit";
import {
  COIN_TYPE_ETH,
  dnsEncode,
  labelId,
  permissionedResolverAbi,
  readResolverText,
  RegistryRoles,
  registryAbi,
} from "@jobhook/seller-sdk";
import {
  encodeAbiParameters,
  encodeFunctionData,
  isAddressEqual,
  keccak256,
  parseAbi,
  zeroAddress,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
} from "viem";
import { formatStatus, JOBHOOK_LOG_HASH_KEY, JOBHOOK_STATUS_KEY, type ExecutorStatus } from "./log-protocol.ts";
import type { AgentLogger } from "./logs.ts";
import type { ExecutorRecord, Store } from "./store.ts";

/**
 * Order terms as the buyer's app sends them to /spawn. PROVISIONAL: the terms
 * hash must match what JobMarket.createOrder stores. Align with JobMarket.
 */
export type OrderTerms = {
  tokenIn: Address;
  tokenOut: Address;
  amountIn: bigint;
  minAmountOut: bigint;
  /** Unix seconds; the delegation's Timestamp caveat and the hook enforce it. */
  deadline: bigint;
};

export const termsHash = (t: OrderTerms): Hex =>
  keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint64" }],
      [t.tokenIn, t.tokenOut, t.amountIn, t.minAmountOut, t.deadline],
    ),
  );

/** Design doc §5.6: salt = hash(buyer, order). One executor per buyer and order. */
export const executorSalt = (buyer: Address, terms: Hex): Hex =>
  keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [buyer, terms]));

const buyerRegistrarAbi = parseAbi(["function nameOf(address account) view returns (string)"]);

export type ExecutorContext = {
  publicClient: PublicClient;
  walletClient: WalletClient<Transport, Chain, Account>;
  /** Seller name, e.g. "trader-agent.eth". */
  sellerName: string;
  executorRegistry: Address;
  executorResolver: Address;
  /** JobHookSubnameRegistrar, to label executors with the buyer's username. */
  buyerRegistrar?: Address;
  jobMarket?: Address;
  /** Public web app origin, for the `jobhook.log` record. */
  appUrl?: string;
  /**
   * Subname lifetime past the order deadline. The name must outlive the
   * challenge window so `settled` and `jobhook.logHash` (written at settle)
   * still resolve; ENSv2 returns no resolver for an expired name. The order
   * deadline itself is enforced by the delegation caveat and the hook.
   */
  expiryGraceSeconds: bigint;
  store: Store;
  log: AgentLogger;
};

/** The executor's Hybrid smart account. Counterfactual until its first fill deploys it. */
export function executorAccount(ctx: ExecutorContext, salt: Hex) {
  return toMetaMaskSmartAccount({
    client: ctx.publicClient,
    implementation: Implementation.Hybrid,
    deployParams: [ctx.walletClient.account.address, [], [], []],
    deploySalt: salt,
    signer: { walletClient: ctx.walletClient },
  });
}

async function buyerUsername(ctx: ExecutorContext, buyer: Address): Promise<string | null> {
  if (!ctx.buyerRegistrar) return null;
  const full = await ctx.publicClient
    .readContract({ address: ctx.buyerRegistrar, abi: buyerRegistrarAbi, functionName: "nameOf", args: [buyer] })
    .catch(() => "");
  return full ? full.split(".")[0] : null;
}

type LabelState = { free: true } | { free: false; owner: Address; expiry: bigint };

async function labelState(ctx: ExecutorContext, label: string, now: bigint): Promise<LabelState> {
  const reg = { address: ctx.executorRegistry, abi: registryAbi } as const;
  const id = labelId(label);
  const expiry = await ctx.publicClient.readContract({ ...reg, functionName: "getExpiry", args: [id] });
  if (expiry <= now) return { free: true };
  const tokenId = await ctx.publicClient.readContract({ ...reg, functionName: "getTokenId", args: [id] });
  const owner = await ctx.publicClient.readContract({ ...reg, functionName: "latestOwnerOf", args: [tokenId] });
  return { free: false, owner, expiry };
}

/**
 * Label for the executor subname: the buyer's JobHook username when they have
 * one (`ayush` from ayush.jobhook.eth), else a short hash. Never a real name.
 * Falls back to `<base>-<hash>` when the base label is held by another
 * executor (the same buyer with another live order).
 */
export async function chooseLabel(ctx: ExecutorContext, buyer: Address, salt: Hex, executor: Address, now: bigint) {
  const short = salt.slice(2, 8);
  const username = await buyerUsername(ctx, buyer);
  const candidates = username ? [username, `${username}-${short}`] : [short, `${short}${salt.slice(8, 12)}`];
  for (const label of candidates) {
    const s = await labelState(ctx, label, now);
    if (s.free || isAddressEqual(s.owner, executor)) return label;
  }
  throw new Error(`No free executor label for ${buyer} (tried ${candidates.join(", ")})`);
}

async function send(ctx: ExecutorContext, to: Address, data: Hex) {
  const hash = await ctx.walletClient.sendTransaction({ to, data });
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
  return send(ctx, ctx.executorResolver, encodeFunctionData({ abi: permissionedResolverAbi, functionName: "multicall", args: [calls] }));
}

// Spawns run one at a time: the seller is a single EOA, so this keeps nonces in order.
let lock: Promise<unknown> = Promise.resolve();
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = lock.then(fn, fn);
  lock = run.catch(() => undefined);
  return run;
}

/**
 * Design doc §5.6 "MVP: spawning an executor". Idempotent per (buyer, terms):
 * each on-chain step is checked first, so a retry after a crash resumes.
 *   1. counterfactual Hybrid smart account (salt = hash(buyer, terms))
 *   2. register <label>.<seller> → executor, resolver = executor resolver
 *   3. grant ROLE_UNREGISTER on the token to the buyer (and JobMarket): the kill switch
 *   4. records: addr, jobhook.parent, jobhook.buyer, jobhook.log, jobhook.status = spawned
 *   5. read the final tokenId (each role grant regenerates it)
 */
export function spawnExecutor(ctx: ExecutorContext, buyer: Address, terms: OrderTerms): Promise<ExecutorRecord> {
  return serialized(async () => {
    const tHash = termsHash(terms);
    const salt = executorSalt(buyer, tHash);
    const now = (await ctx.publicClient.getBlock()).timestamp;
    if (terms.deadline <= now) throw new Error("Order deadline is in the past");

    const account = await executorAccount(ctx, salt);
    const executor = account.address;
    const known = ctx.store.bySalt(salt);
    const label = known?.label ?? (await chooseLabel(ctx, buyer, salt, executor, now));
    const name = `${label}.${ctx.sellerName}`;
    const id = labelId(label);
    const expiry = terms.deadline + ctx.expiryGraceSeconds;
    const reg = { address: ctx.executorRegistry, abi: registryAbi } as const;

    const state = await labelState(ctx, label, now);
    if (state.free) {
      const hash = await send(
        ctx,
        ctx.executorRegistry,
        encodeFunctionData({ abi: registryAbi, functionName: "register", args: [label, executor, zeroAddress, ctx.executorResolver, 0n, expiry] }),
      );
      void ctx.log.action(`Spawned executor ${name} for ${buyer}`, { txHash: hash });
    } else if (!isAddressEqual(state.owner, executor)) {
      throw new Error(`${name} is held by ${state.owner}`);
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
      );
      void ctx.log.info(`Gave the ${who} the right to revoke ${name}`, { txHash: hash });
    }

    const records: [string, string][] = [
      ["jobhook.parent", ctx.sellerName],
      ["jobhook.buyer", buyer],
    ];
    if (ctx.appUrl) records.push(["jobhook.log", new URL(`/executors/${name}`, ctx.appUrl).toString()]);
    const [haveParent, haveStatus] = await Promise.all(
      ["jobhook.parent", JOBHOOK_STATUS_KEY].map((key) => readResolverText(ctx.publicClient, ctx.executorResolver, name, key)),
    );
    if (haveParent !== ctx.sellerName || !haveStatus) {
      const hash = await resolverWrite(ctx, name, [...records, [JOBHOOK_STATUS_KEY, formatStatus("spawned")]], executor);
      void ctx.log.info(`Wrote ${name} records (status: spawned)`, { txHash: hash });
    }

    const tokenId = await ctx.publicClient.readContract({ ...reg, functionName: "getTokenId", args: [id] });
    const record: ExecutorRecord = {
      ...known,
      label,
      name,
      buyer,
      executor,
      salt,
      termsHash: tHash,
      deadline: terms.deadline.toString(),
      expiry: expiry.toString(),
      tokenId: tokenId.toString(),
      status: known?.status ?? "spawned",
      createdAt: known?.createdAt ?? Date.now(),
    };
    await ctx.store.put(record);
    return record;
  });
}

/** After createOrder: record the delegation and move the executor to `waiting`. */
export function attachOrder(ctx: ExecutorContext, label: string, orderId: Hex, delegationHash: Hex) {
  return serialized(async () => {
    const rec = ctx.store.executor(label);
    if (!rec) throw new Error(`Unknown executor ${label}`);
    const hash = await resolverWrite(ctx, rec.name, [
      ["jobhook.permission", delegationHash],
      [JOBHOOK_STATUS_KEY, formatStatus("waiting")],
    ]);
    void ctx.log.action(`Order attached to ${rec.name}; watching the pool`, { orderId, txHash: hash });
    const next = { ...rec, orderId, delegationHash, status: "waiting" as const };
    await ctx.store.put(next);
    return next;
  });
}

/** Milestone on the executor subname (`jobhook.status`); history is in TextUpdated events. */
export function setStatus(ctx: ExecutorContext, label: string, status: ExecutorStatus, detail?: string) {
  return serialized(async () => {
    const rec = ctx.store.executor(label);
    if (!rec) throw new Error(`Unknown executor ${label}`);
    const hash = await resolverWrite(ctx, rec.name, [[JOBHOOK_STATUS_KEY, formatStatus(status, detail)]]);
    void ctx.log.info(`${rec.name} status: ${formatStatus(status, detail)}`, { orderId: rec.orderId, txHash: hash });
    await ctx.store.put({ ...rec, status });
  });
}

/** At settle: anchor the order's signed log (`jobhook.logHash`). */
export function anchorLogHash(ctx: ExecutorContext, label: string, logHash: Hex) {
  return serialized(async () => {
    const rec = ctx.store.executor(label);
    if (!rec) throw new Error(`Unknown executor ${label}`);
    await resolverWrite(ctx, rec.name, [
      [JOBHOOK_LOG_HASH_KEY, logHash],
      [JOBHOOK_STATUS_KEY, formatStatus("settled")],
    ]);
    await ctx.store.put({ ...rec, status: "settled" });
  });
}
