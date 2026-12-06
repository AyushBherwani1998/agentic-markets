import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Address, Hex } from "viem";
import type { StoredDelegation } from "./delegation.ts";
import type { ExecutorStatus } from "./log-protocol.ts";
import { deserializeTerms, serializeTerms, termsHash, type OrderTerms, type SerializedTerms } from "./terms.ts";

/** One order served by an executor. */
export type OrderRecord = {
  status: ExecutorStatus;
  delegationHash?: Hex;
  /** The buyer's signed delegation to the executor, which the executor redeems (sent by the web app at attach). */
  delegation?: StoredDelegation;
  termsHash?: Hex;
  logHash?: Hex;
  attachedAt: number;
};

/**
 * One executor per buyer (design doc section 5.6), reused for every order.
 * A cache: spawn re-derives it from the chain. Bigints are decimal strings.
 */
export type ExecutorRecord = {
  label: string;
  name: string;
  buyer: Address;
  executor: Address;
  salt: Hex;
  /** 0 for the buyer's first executor; +1 after each revoke. */
  generation: number;
  expiry: string;
  /** Pin this at JobMarket.createOrder: it changes on every role grant and re-registration. */
  tokenId: string;
  status: "active" | "revoked";
  /** Keyed by lowercase orderId. */
  orders: Record<string, OrderRecord>;
  /** Terms of the latest /spawn, for an order attached without a termsHash. */
  lastTermsHash?: Hex;
  createdAt: number;
};

/** Records from before executors were per buyer had one order each, inline. */
type LegacyRecord = Partial<ExecutorRecord> & {
  status?: string;
  orderId?: Hex;
  delegationHash?: Hex;
  termsHash?: Hex;
};

function upgrade(rec: ExecutorRecord | LegacyRecord): ExecutorRecord {
  if ("orders" in rec && rec.orders && rec.generation !== undefined) return rec as ExecutorRecord;
  const legacy = rec as LegacyRecord;
  const orders: Record<string, OrderRecord> = {};
  if (legacy.orderId) {
    orders[legacy.orderId.toLowerCase()] = {
      status: (legacy.status as ExecutorStatus) ?? "waiting",
      delegationHash: legacy.delegationHash,
      termsHash: legacy.termsHash,
      attachedAt: legacy.createdAt ?? 0,
    };
  }
  const { orderId: _o, delegationHash: _d, termsHash: _t, deadline: _dl, ...rest } = legacy as LegacyRecord & { deadline?: string };
  return {
    ...(rest as ExecutorRecord),
    generation: legacy.generation ?? 0,
    status: legacy.status === "revoked" ? "revoked" : "active",
    orders,
  };
}

type Data = {
  seq: number;
  executors: Record<string, ExecutorRecord>;
  /** Terms sent to /spawn, by termsHash (lowercase). */
  terms?: Record<string, SerializedTerms>;
};

/** Small JSON file store. Writes are atomic (temp file + rename) and serialized. */
export class Store {
  private data: Data = { seq: 0, executors: {} };
  private writing: Promise<void> = Promise.resolve();
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  async load() {
    try {
      this.data = JSON.parse(await readFile(this.path, "utf8")) as Data;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    for (const [label, rec] of Object.entries(this.data.executors)) this.data.executors[label] = upgrade(rec);
    return this;
  }

  get seq() {
    return this.data.seq;
  }

  /** Next log seq; persisted before it is used so a restart never reuses one. */
  async nextSeq(atLeast = 0) {
    this.data.seq = Math.max(this.data.seq, atLeast) + 1;
    await this.flush();
    return this.data.seq;
  }

  executor(label: string): ExecutorRecord | undefined {
    return this.data.executors[label];
  }

  /** The buyer's active executor, if this agent has one on file. */
  forBuyer(buyer: Address): ExecutorRecord | undefined {
    return Object.values(this.data.executors).find(
      (e) => e.status === "active" && e.buyer.toLowerCase() === buyer.toLowerCase(),
    );
  }

  terms(hash: Hex): OrderTerms | undefined {
    const t = this.data.terms?.[hash.toLowerCase()];
    return t && deserializeTerms(t);
  }

  async putTerms(terms: OrderTerms) {
    this.data.terms = { ...this.data.terms, [termsHash(terms).toLowerCase()]: serializeTerms(terms) };
    await this.flush();
  }

  all() {
    return Object.values(this.data.executors);
  }

  async put(record: ExecutorRecord) {
    this.data.executors[record.label] = record;
    await this.flush();
  }

  private flush() {
    const snapshot = `${JSON.stringify(this.data, null, 2)}\n`;
    this.writing = this.writing.then(async () => {
      await mkdir(dirname(this.path), { recursive: true });
      const tmp = `${this.path}.tmp`;
      await writeFile(tmp, snapshot, { mode: 0o600 });
      await rename(tmp, this.path);
    });
    return this.writing;
  }
}
