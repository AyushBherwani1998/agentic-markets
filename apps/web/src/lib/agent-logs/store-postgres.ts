// Postgres store for agent logs. Pure (no server-only, no env, no driver
// import) so node:test can run it against any Postgres; store.ts wires it to
// Neon's HTTP driver.
import type { AgentLogEntry } from "./protocol";
import {
  RATE_LIMIT,
  RATE_WINDOW_SECONDS,
  type AgentLogStore,
  type AppendResult,
  type ListQuery,
} from "./store-core.ts";

type Row = Record<string, unknown>;
export type SqlQuery = { text: string; params?: unknown[] };

/** The two calls the store needs from a Postgres driver. */
export interface SqlClient {
  query(text: string, params?: unknown[]): Promise<Row[]>;
  /** Runs the queries in one transaction and returns each one's rows. */
  transaction(queries: SqlQuery[]): Promise<Row[][]>;
}

// Any constant works: it only serializes concurrent schema setup.
const SCHEMA_LOCK = 5_822_415;

export const SCHEMA: SqlQuery[] = [
  { text: "SELECT pg_advisory_xact_lock($1)", params: [SCHEMA_LOCK] },
  {
    text: `CREATE TABLE IF NOT EXISTS agent_logs (
      id          bigserial PRIMARY KEY,
      seller      text   NOT NULL,
      order_id    text,
      seq         bigint NOT NULL,
      received_at bigint NOT NULL,
      entry       jsonb  NOT NULL,
      UNIQUE (seller, seq)
    )`,
  },
  {
    text: "CREATE INDEX IF NOT EXISTS agent_logs_feed_idx ON agent_logs (received_at, id)",
  },
  {
    text: "CREATE INDEX IF NOT EXISTS agent_logs_seller_idx ON agent_logs (seller, received_at, id)",
  },
  {
    text: "CREATE INDEX IF NOT EXISTS agent_logs_order_idx ON agent_logs (order_id, received_at, id) WHERE order_id IS NOT NULL",
  },
];

// One statement after the per-seller lock: read the seller's last seq and
// recent count, insert only if seq is higher and the seller is under the rate
// limit, and report which check failed. The lock makes concurrent posts from
// one seller run one after another, so the checks can't race.
const APPEND = `
WITH s AS (
  SELECT coalesce(max(seq), -1) AS last_seq,
         count(*) FILTER (WHERE received_at > $4::bigint - $7::bigint) AS recent
  FROM agent_logs WHERE seller = $1::text
), ins AS (
  INSERT INTO agent_logs (seller, order_id, seq, received_at, entry)
  SELECT $1::text, $2::text, $3::bigint, $4::bigint, $5::jsonb FROM s
  WHERE $3::bigint > s.last_seq AND s.recent < $6::bigint
  RETURNING id
)
SELECT s.last_seq, s.recent, (SELECT count(*) FROM ins) AS inserted FROM s`;

export class PostgresStore implements AgentLogStore {
  readonly kind = "postgres" as const;
  private readonly sql: SqlClient;
  private ready: Promise<void> | undefined;

  constructor(sql: SqlClient) {
    this.sql = sql;
  }

  /** Creates the table and indexes once per instance. */
  private ensureSchema() {
    this.ready ??= this.sql.transaction(SCHEMA).then(
      () => undefined,
      (e: unknown) => {
        this.ready = undefined;
        throw e;
      },
    );
    return this.ready;
  }

  async append(entry: AgentLogEntry): Promise<AppendResult> {
    await this.ensureSchema();
    const [, rows] = await this.sql.transaction([
      { text: "SELECT pg_advisory_xact_lock(hashtext($1))", params: [entry.seller] },
      {
        text: APPEND,
        params: [
          entry.seller,
          entry.orderId?.toLowerCase() ?? null,
          entry.seq,
          entry.receivedAt,
          JSON.stringify(entry),
          RATE_LIMIT,
          RATE_WINDOW_SECONDS * 1000,
        ],
      },
    ]);
    const row = rows[0];
    if (Number(row.inserted) === 1) return { ok: true };
    const lastSeq = Number(row.last_seq);
    if (entry.seq <= lastSeq) return { ok: false, reason: "stale-seq", lastSeq };
    return { ok: false, reason: "rate-limited" };
  }

  async list(query: ListQuery, opts: { limit: number; after?: number }) {
    await this.ensureSchema();
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (clause: string, value: unknown) => {
      params.push(value);
      where.push(clause.replace("?", `$${params.length}`));
    };
    if (query.kind === "order") {
      add("order_id = ?", query.orderId.toLowerCase());
      if (query.seller) add("seller = ?", query.seller);
    } else if (query.kind === "seller") {
      add("seller = ?", query.seller);
    }

    let text: string;
    if (opts.after === undefined) {
      // Latest `limit` entries, returned oldest first.
      params.push(opts.limit);
      const filter = where.length ? `WHERE ${where.join(" AND ")}` : "";
      text = `SELECT entry FROM (
        SELECT entry, received_at, id FROM agent_logs ${filter}
        ORDER BY received_at DESC, id DESC LIMIT $${params.length}
      ) t ORDER BY received_at, id`;
    } else {
      // Polling: the next `limit` entries after the cursor, so none are skipped.
      add("received_at > ?", opts.after);
      params.push(opts.limit);
      text = `SELECT entry FROM agent_logs WHERE ${where.join(" AND ")}
        ORDER BY received_at, id LIMIT $${params.length}`;
    }

    const rows = await this.sql.query(text, params);
    return rows.map((r) =>
      typeof r.entry === "string" ? (JSON.parse(r.entry) as AgentLogEntry) : (r.entry as AgentLogEntry),
    );
  }
}
