import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { getAddress, isAddress, isHex, type Address, type Hex } from "viem";
import { attachOrder, spawnExecutor, termsHash, type ExecutorContext, type OrderTerms } from "./executor.ts";
import type { ExecutorRecord } from "./store.ts";

const MAX_BODY = 8 * 1024;
const MAX_ORDER_SECONDS = 30n * 24n * 60n * 60n;
const SPAWNS_PER_BUYER = 5;
const SPAWN_WINDOW_MS = 10 * 60_000;
/** Across all buyers: each new executor costs the seller gas. */
const SPAWNS_PER_HOUR = Number(process.env.SPAWNS_PER_HOUR || 30);

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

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

const address = (v: unknown, field: string): Address => {
  if (typeof v !== "string" || !isAddress(v)) throw new HttpError(400, `${field} must be an address`);
  return getAddress(v);
};
const uint = (v: unknown, field: string): bigint => {
  if ((typeof v !== "string" && typeof v !== "number") || !/^\d{1,78}$/.test(String(v))) {
    throw new HttpError(400, `${field} must be a non-negative integer (decimal string)`);
  }
  return BigInt(v);
};
const bytes32 = (v: unknown, field: string): Hex => {
  if (typeof v !== "string" || !isHex(v) || v.length !== 66) throw new HttpError(400, `${field} must be 32-byte hex`);
  return v;
};

export function parseTerms(v: unknown, nowSeconds: bigint): OrderTerms {
  if (typeof v !== "object" || v === null) throw new HttpError(400, "terms must be an object");
  const t = v as Record<string, unknown>;
  const terms: OrderTerms = {
    tokenIn: address(t.tokenIn, "terms.tokenIn"),
    tokenOut: address(t.tokenOut, "terms.tokenOut"),
    amountIn: uint(t.amountIn, "terms.amountIn"),
    minAmountOut: uint(t.minAmountOut, "terms.minAmountOut"),
    deadline: uint(t.deadline, "terms.deadline"),
  };
  if (terms.amountIn === 0n) throw new HttpError(400, "terms.amountIn must be > 0");
  if (terms.deadline <= nowSeconds) throw new HttpError(400, "terms.deadline is in the past");
  if (terms.deadline > nowSeconds + MAX_ORDER_SECONDS) throw new HttpError(400, "terms.deadline is more than 30 days out");
  return terms;
}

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

/**
 * The trader agent's HTTP API (design doc section 5.6):
 *   POST /spawn                          {buyer, terms} → the buyer's executor (created or reused) + termsHash
 *   POST /executors/:label/order         {orderId, delegationHash, termsHash?} after JobMarket.createOrder
 *   GET  /executors/:label | /executors  | /health
 * With `apiKey` set, POSTs need `Authorization: Bearer <apiKey>` (the web app's server calls this).
 */
export function createAgentServer(ctx: ExecutorContext, opts: { apiKey?: string; corsOrigin?: string }) {
  const spawns = new Map<Address, number[]>();
  let allSpawns: number[] = [];

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://agent");
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (req.method === "GET" && path === "/health") {
      return { status: 200, body: { ok: true, seller: ctx.sellerName, executors: ctx.store.all().length } };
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
      if (allSpawns.length >= SPAWNS_PER_HOUR) throw new HttpError(429, "The agent is busy: try again later");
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
      const rec = await attachOrder(ctx, label, bytes32(body.orderId, "orderId"), bytes32(body.delegationHash, "delegationHash"), tHash);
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
