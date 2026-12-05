import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { isHex, type Address, type Hex } from "viem";
import { delegationHash, parseDelegation } from "./delegation.ts";
import { attachOrder, spawnExecutor, type ExecutorContext } from "./executor.ts";
import type { ExecutorRecord } from "./store.ts";
import type { Strategy } from "./strategy.ts";
import { HttpError, parseAddress as address, parseTerms, termsHash } from "./terms.ts";

/** Bumped when the HTTP API or the records it writes change incompatibly. */
export const SELLER_PROTOCOL_VERSION = "1";

const MAX_BODY = 16 * 1024;
const SPAWNS_PER_BUYER = 5;
const SPAWN_WINDOW_MS = 10 * 60_000;

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, "Body too large");
    chunks.push(chunk as Buffer);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (typeof v !== "object" || v === null) throw new Error();
    return v;
  } catch {
    throw new HttpError(400, "Body must be a JSON object");
  }
}

const bytes32 = (v: unknown, field: string): Hex => {
  if (typeof v !== "string" || !isHex(v) || v.length !== 66) throw new HttpError(400, `${field} must be 32-byte hex`);
  return v;
};

const view = (r: ExecutorRecord) => ({
  name: r.name,
  label: r.label,
  executor: r.executor,
  buyer: r.buyer,
  generation: r.generation,
  tokenId: r.tokenId,
  expiry: r.expiry,
  status: r.status,
  orders: r.orders,
});

export type AgentServerOptions = {
  strategy: Strategy;
  apiKey?: string;
  corsOrigin?: string;
  /** Across all buyers: each new executor costs the seller gas (default 30). */
  spawnsPerHour?: number;
};

/**
 * The seller agent's HTTP API (design doc section 5.6, docs/seller-protocol.md):
 *   POST /spawn                          {buyer, terms} → the buyer's executor (created or reused) + termsHash
 *   POST /executors/:label/order         {orderId, delegationHash, termsHash?, delegation?} after JobMarket.createOrder
 *   GET  /executors/:label | /executors  | /health
 * With `apiKey` set, POSTs need `Authorization: Bearer <apiKey>` (the web app's server calls this).
 */
export function createAgentServer(ctx: ExecutorContext, opts: AgentServerOptions) {
  const spawnsPerHour = opts.spawnsPerHour ?? 30;
  const spawns = new Map<Address, number[]>();
  let allSpawns: number[] = [];

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://agent");
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (req.method === "GET" && path === "/health") {
      return {
        status: 200,
        body: {
          ok: true,
          protocol: SELLER_PROTOCOL_VERSION,
          seller: ctx.sellerName,
          strategy: opts.strategy.name,
          executors: ctx.store.all().length,
        },
      };
    }
    if (req.method === "GET" && path === "/executors") {
      return { status: 200, body: ctx.store.all().map(view) };
    }
    const one = path.match(/^\/executors\/([^/]+)$/);
    if (req.method === "GET" && one) {
      const rec = ctx.store.executor(decodeURIComponent(one[1]));
      if (!rec) throw new HttpError(404, "Unknown executor");
      return { status: 200, body: view(rec) };
    }

    if (req.method !== "POST") throw new HttpError(404, "Not found");
    if (opts.apiKey && req.headers.authorization !== `Bearer ${opts.apiKey}`) throw new HttpError(401, "Unauthorized");

    if (path === "/spawn") {
      const body = await readJson(req);
      const buyer = address(body.buyer, "buyer");
      const now = (await ctx.publicClient.getBlock()).timestamp;
      const terms = parseTerms(body.terms, now);
      const recent = (spawns.get(buyer) ?? []).filter((t) => Date.now() - t < SPAWN_WINDOW_MS);
      if (recent.length >= SPAWNS_PER_BUYER) throw new HttpError(429, "Too many spawns for this buyer");
      allSpawns = allSpawns.filter((t) => Date.now() - t < 3_600_000);
      if (allSpawns.length >= spawnsPerHour) throw new HttpError(429, "The agent is busy: try again later");
      if (opts.strategy.accept) {
        const refusal = await opts.strategy.accept({ buyer, terms }, { now, publicClient: ctx.publicClient, sellerName: ctx.sellerName });
        if (typeof refusal === "string" && refusal) throw new HttpError(422, `${ctx.sellerName} declined this order: ${refusal}`);
      }
      spawns.set(buyer, [...recent, Date.now()]);
      allSpawns.push(Date.now());
      const rec = await spawnExecutor(ctx, buyer, terms);
      return { status: 201, body: { ...view(rec), termsHash: termsHash(terms) } };
    }
    const order = path.match(/^\/executors\/([^/]+)\/order$/);
    if (order) {
      const body = await readJson(req);
      const label = decodeURIComponent(order[1]);
      if (!ctx.store.executor(label)) throw new HttpError(404, "Unknown executor");
      const tHash = body.termsHash === undefined ? undefined : bytes32(body.termsHash, "termsHash");
      const dHash = bytes32(body.delegationHash, "delegationHash");
      // The signed delegation is what JobRouter.fill redeems; it must be the one the order recorded.
      const delegation = body.delegation === undefined ? undefined : parseDelegation(body.delegation);
      if (delegation && delegationHash(delegation).toLowerCase() !== dHash.toLowerCase()) {
        throw new HttpError(400, "delegation doesn't match delegationHash");
      }
      const rec = await attachOrder(ctx, label, bytes32(body.orderId, "orderId"), dHash, tHash, delegation);
      return { status: 200, body: view(rec) };
    }
    throw new HttpError(404, "Not found");
  };

  return createServer(async (req, res) => {
    if (opts.corsOrigin) {
      res.setHeader("access-control-allow-origin", opts.corsOrigin);
      res.setHeader("access-control-allow-headers", "authorization, content-type");
      res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
    }
    if (req.method === "OPTIONS") return void res.writeHead(204).end();
    let status = 500;
    let body: unknown;
    try {
      ({ status, body } = await handle(req, res));
    } catch (e) {
      status = e instanceof HttpError ? e.status : 500;
      const message = e instanceof Error ? e.message : String(e);
      body = { error: status === 500 ? `Agent error: ${message.split("\n")[0]}` : message };
      if (status === 500) console.error(e);
    }
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
}
