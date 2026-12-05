import "server-only";
import { getServerEnv } from "../server-env";
import type { AgentLogEntry } from "./protocol";
import {
  MAX_LIST_LENGTH,
  MemoryStore,
  RATE_LIMIT,
  RATE_WINDOW_SECONDS,
  applyCursor,
  keys,
  listKey,
  type AgentLogStore,
  type AppendResult,
  type ListQuery,
} from "./store-core";

export type { AgentLogStore, ListQuery } from "./store-core";

// Agent log storage: Upstash Redis over its REST API when configured,
// otherwise the in-memory store from store-core for local development (per
// server instance, lost on restart). Production without Redis is refused by
// the route.

// Atomic: seq must increase per seller, then the rate limit, then append to
// every list and trim. Returns {status, lastSeq}: 1 ok, 0 stale seq, -1 rate limited.
const APPEND_SCRIPT = `
local last = tonumber(redis.call('GET', KEYS[1]) or '-1')
local seq = tonumber(ARGV[1])
if seq <= last then return {0, last} end
local n = redis.call('INCR', KEYS[2])
if n == 1 then redis.call('EXPIRE', KEYS[2], tonumber(ARGV[5])) end
if n > tonumber(ARGV[4]) then return {-1, last} end
redis.call('SET', KEYS[1], ARGV[1])
local max = tonumber(ARGV[3])
for i = 3, #KEYS do
  redis.call('RPUSH', KEYS[i], ARGV[2])
  redis.call('LTRIM', KEYS[i], -max, -1)
end
return {1, seq}
`;

class RedisStore implements AgentLogStore {
  readonly kind = "redis" as const;
  constructor(
    private readonly url: string,
    private readonly token: string,
  ) {}

  private async command<T>(args: (string | number)[]): Promise<T> {
    const res = await fetch(this.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(args),
      cache: "no-store",
    });
    const json = (await res.json().catch(() => ({}))) as {
      result?: T;
      error?: string;
    };
    if (!res.ok || json.error) {
      throw new Error(`Redis error: ${json.error ?? res.status}`);
    }
    return json.result as T;
  }

  async append(entry: AgentLogEntry): Promise<AppendResult> {
    const listKeys = [keys.seller(entry.seller), keys.feed()];
    if (entry.orderId) listKeys.push(keys.order(entry.orderId));
    const scriptKeys = [keys.seq(entry.seller), keys.rate(entry.seller), ...listKeys];
    const [status, lastSeq] = await this.command<[number, number]>([
      "EVAL",
      APPEND_SCRIPT,
      scriptKeys.length,
      ...scriptKeys,
      entry.seq,
      JSON.stringify(entry),
      MAX_LIST_LENGTH,
      RATE_LIMIT,
      RATE_WINDOW_SECONDS,
    ]);
    if (status === 1) return { ok: true };
    if (status === 0) return { ok: false, reason: "stale-seq", lastSeq };
    return { ok: false, reason: "rate-limited" };
  }

  async list(query: ListQuery, opts: { limit: number; after?: number }) {
    const raw = await this.command<string[]>(["LRANGE", listKey(query), -opts.limit, -1]);
    const entries = raw.flatMap((s) => {
      try {
        return [JSON.parse(s) as AgentLogEntry];
      } catch {
        return [];
      }
    });
    return applyCursor(entries, opts.after);
  }
}

let memoryStore: MemoryStore | undefined;

/** The configured store, or null when production has no Redis configured. */
export function getAgentLogStore(): AgentLogStore | null {
  const { redisRestUrl, redisRestToken } = getServerEnv();
  if (redisRestUrl && redisRestToken) return new RedisStore(redisRestUrl, redisRestToken);
  if (process.env.NODE_ENV === "production") return null;
  memoryStore ??= new MemoryStore();
  return memoryStore;
}
