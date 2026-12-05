import type { Hex, TypedDataDefinition } from "viem";
import { buildAgentLog, type AgentLogLevel } from "./log-protocol.ts";
import type { Store } from "./store.ts";

export type LogFields = { orderId?: Hex; txHash?: Hex };

type LoggerOptions = {
  seller: string;
  /** The seller's wallet signs each entry (private key or Agent Wallet). */
  signTypedData: (typedData: TypedDataDefinition) => Promise<Hex>;
  store: Store;
  apiUrl?: string;
};

/**
 * Signed activity log (design doc section 5.7). Every entry goes to the console;
 * with `apiUrl` set it is also EIP-712 signed by the seller's wallet and POSTed
 * to /api/agent-logs. Posting is best effort and sequential, so seq order
 * holds. It never throws into the agent's main work.
 */
export class AgentLogger {
  private queue: Promise<void> = Promise.resolve();
  private readonly opts: LoggerOptions;

  constructor(opts: LoggerOptions) {
    this.opts = opts;
  }

  info = (message: string, f?: LogFields) => this.log("info", message, f);
  action = (message: string, f?: LogFields) => this.log("action", message, f);
  warn = (message: string, f?: LogFields) => this.log("warn", message, f);
  error = (message: string, f?: LogFields) => this.log("error", message, f);

  log(level: AgentLogLevel, message: string, fields: LogFields = {}) {
    const tx = fields.txHash ? ` (tx ${fields.txHash})` : "";
    console.log(`[${new Date().toISOString()}] ${level.padEnd(6)} ${message}${tx}`);
    if (!this.opts.apiUrl) return this.queue;
    this.queue = this.queue
      .then(() => this.post(level, message, fields))
      .catch((e: unknown) => console.warn(`  agent-logs: ${e instanceof Error ? e.message : e}`));
    return this.queue;
  }

  /** Resolves once everything queued so far has been posted (or failed). */
  flush() {
    return this.queue;
  }

  private async post(level: AgentLogLevel, message: string, fields: LogFields, attempt = 0, minSeq = 0): Promise<void> {
    const { seller, signTypedData, store, apiUrl } = this.opts;
    const seq = await store.nextSeq(minSeq);
    const { typedData, toBody } = buildAgentLog({ seller, seq, level, message, ...fields });
    const signature = await signTypedData(typedData as TypedDataDefinition);
    const res = await fetch(new URL("/api/agent-logs", apiUrl), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(toBody(signature)),
    });
    if (res.ok) return;
    const body = (await res.json().catch(() => ({}))) as { error?: string; lastSeq?: number };
    if (res.status === 409 && typeof body.lastSeq === "number" && attempt < 2) {
      // The server is ahead (lost or older state file): continue after its lastSeq.
      return this.post(level, message, fields, attempt + 1, body.lastSeq);
    }
    if (res.status === 429 && attempt < 2) {
      await new Promise((r) => setTimeout(r, 2_000 * (attempt + 1)));
      return this.post(level, message, fields, attempt + 1);
    }
    throw new Error(`${res.status} ${body.error ?? res.statusText}`);
  }
}
