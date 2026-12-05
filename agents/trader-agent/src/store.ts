import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Address, Hex } from "viem";
import type { ExecutorStatus } from "./log-protocol.ts";

/** One per-buyer executor (design doc §5.6). Bigints are stored as decimal strings. */
export type ExecutorRecord = {
  label: string;
  name: string;
  buyer: Address;
  executor: Address;
  salt: Hex;
  termsHash: Hex;
  deadline: string;
  expiry: string;
  /** Pin this at JobMarket.createOrder: it changes on every role grant and re-registration. */
  tokenId: string;
  status: ExecutorStatus;
  orderId?: Hex;
  delegationHash?: Hex;
  createdAt: number;
};

type Data = { seq: number; executors: Record<string, ExecutorRecord> };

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

  bySalt(salt: Hex): ExecutorRecord | undefined {
    return Object.values(this.data.executors).find((e) => e.salt === salt);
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
