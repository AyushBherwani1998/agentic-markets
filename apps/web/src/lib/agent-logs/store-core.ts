// Store contract and the in-memory store. Pure (no server-only, no env) so
// node:test can import it; store.ts adds Postgres (Neon) and env selection.
import type { Hex } from "viem";
import type { AgentLogEntry } from "./protocol";

const PREFIX = "agentlog:v1";
/** Entries the in-memory store keeps per list (per order, per seller, global feed). */
export const MAX_LIST_LENGTH = 1000;
/** Accepted entries per seller per window. */
export const RATE_LIMIT = 60;
export const RATE_WINDOW_SECONDS = 60;

export const keys = {
  order: (orderId: string) => `${PREFIX}:order:${orderId.toLowerCase()}`,
  seller: (seller: string) => `${PREFIX}:seller:${seller}`,
  feed: () => `${PREFIX}:feed`,
};

export type AppendResult =
  | { ok: true }
  | { ok: false; reason: "stale-seq"; lastSeq: number }
  | { ok: false; reason: "rate-limited" };

export type ListQuery =
  | { kind: "order"; orderId: Hex; seller?: string }
  | { kind: "seller"; seller: string }
  | { kind: "feed" };

export interface AgentLogStore {
  readonly kind: "postgres" | "memory";
  append(entry: AgentLogEntry): Promise<AppendResult>;
  /**
   * Oldest first. Without `after`, the latest `limit` entries; with it (a
   * receivedAt cursor in ms), the first `limit` entries after it.
   */
  list(query: ListQuery, opts: { limit: number; after?: number }): Promise<AgentLogEntry[]>;
}

export function listKey(query: ListQuery) {
  if (query.kind === "order") return keys.order(query.orderId);
  if (query.kind === "seller") return keys.seller(query.seller);
  return keys.feed();
}

export function page(entries: AgentLogEntry[], opts: { limit: number; after?: number }) {
  const { limit, after } = opts;
  if (after === undefined) return entries.slice(-limit);
  return entries.filter((e) => e.receivedAt > after).slice(0, limit);
}

export class MemoryStore implements AgentLogStore {
  readonly kind = "memory" as const;
  private lastSeq = new Map<string, number>();
  private rate = new Map<string, { count: number; resetAt: number }>();
  private lists = new Map<string, AgentLogEntry[]>();

  async append(entry: AgentLogEntry): Promise<AppendResult> {
    const last = this.lastSeq.get(entry.seller) ?? -1;
    if (entry.seq <= last) return { ok: false, reason: "stale-seq", lastSeq: last };

    const now = Date.now();
    const window = this.rate.get(entry.seller);
    if (!window || window.resetAt <= now) {
      this.rate.set(entry.seller, { count: 1, resetAt: now + RATE_WINDOW_SECONDS * 1000 });
    } else if (++window.count > RATE_LIMIT) {
      return { ok: false, reason: "rate-limited" };
    }

    this.lastSeq.set(entry.seller, entry.seq);
    const targets = [keys.seller(entry.seller), keys.feed()];
    if (entry.orderId) targets.push(keys.order(entry.orderId));
    for (const key of targets) {
      const list = this.lists.get(key) ?? [];
      list.push(entry);
      if (list.length > MAX_LIST_LENGTH) list.splice(0, list.length - MAX_LIST_LENGTH);
      this.lists.set(key, list);
    }
    return { ok: true };
  }

  async list(query: ListQuery, opts: { limit: number; after?: number }) {
    let list = this.lists.get(listKey(query)) ?? [];
    if (query.kind === "order" && query.seller) {
      list = list.filter((e) => e.seller === query.seller);
    }
    return page(list, opts);
  }
}
