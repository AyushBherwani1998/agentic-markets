import "server-only";
import { neon } from "@neondatabase/serverless";
import { getServerEnv } from "../server-env";
import { MemoryStore, type AgentLogStore } from "./store-core";
import { PostgresStore, type SqlClient } from "./store-postgres";

export type { AgentLogStore, ListQuery } from "./store-core";

// Agent log storage: Postgres (Neon over HTTP) when DATABASE_URL is set,
// otherwise the in-memory store from store-core for local development (per
// server instance, lost on restart). Production without a database is refused
// by the route.

function neonClient(url: string): SqlClient {
  const sql = neon(url);
  return {
    query: (text, params) => sql.query(text, params),
    transaction: (queries) =>
      sql.transaction((txn) => queries.map((q) => txn.query(q.text, q.params))),
  };
}

let postgresStore: PostgresStore | undefined;
let memoryStore: MemoryStore | undefined;

/** The configured store, or null when production has no database configured. */
export function getAgentLogStore(): AgentLogStore | null {
  const { databaseUrl } = getServerEnv();
  if (databaseUrl) {
    postgresStore ??= new PostgresStore(neonClient(databaseUrl));
    return postgresStore;
  }
  if (process.env.NODE_ENV === "production") return null;
  memoryStore ??= new MemoryStore();
  return memoryStore;
}
