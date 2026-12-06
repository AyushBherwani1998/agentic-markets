import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { isAddressEqual, isHex, type Address, type Hex } from "viem";
import { jobMarketAbi, ORDER_STATUS } from "../abis.ts";
import { sepoliaContracts } from "../addresses.ts";
import { delegationHash, parseDelegation } from "./delegation.ts";
import { attachOrder, spawnExecutor, type ExecutorContext } from "./executor.ts";
import type { ExecutorRecord } from "./store.ts";
import { OUTCOME_NAMES, strategyOutcomes, strategyServices, type Strategy } from "./strategy.ts";
import { HttpError, parseAddress as address, parseTerms, termsHash } from "./terms.ts";

/** Bumped when the HTTP API or the records it writes change incompatibly. v2: outcomes, delegation to the executor. */
export const SELLER_PROTOCOL_VERSION = "2";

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
 * Orders with an outcome the strategy doesn't take are refused (422) at both.
 *   GET  /executors/:label | /executors  | /health
 * With `apiKey` set, POSTs need `Authorization: Bearer <apiKey>` (the web app's server calls this).
 */
export function createAgentServer(ctx: ExecutorContext, opts: AgentServerOptions) {
  const spawnsPerHour = opts.spawnsPerHour ?? 30;
  const outcomes = strategyOutcomes(opts.strategy);
  const refuseOutcome = (outcome: number) => {
    if (!outcomes.includes(outcome as 0 | 1)) {
      const name = OUTCOME_NAMES[outcome as 0 | 1] ?? String(outcome);
      throw new HttpError(422, `${ctx.sellerName} doesn't take outcome ${outcome} (${name}) orders; it takes ${outcomes.map((o) => `${o} (${OUTCOME_NAMES[o]})`).join(", ")}`);
    }
  };
  const spawns = new Map<Address, number[]>();
  let allSpawns: number[] = [];

  /** With JobMarket configured: the order must be open, for this executor and buyer, recording this delegation. */
  const checkOrderOnChain = async (orderId: Hex, dHash: Hex, executor: Address, buyer: Address) => {
    if (!ctx.jobMarket) return;
    const o = await ctx.publicClient.readContract({ address: ctx.jobMarket, abi: jobMarketAbi, functionName: "getOrder", args: [orderId] });
    if (ORDER_STATUS[o.status] !== "Open") throw new HttpError(409, `order ${orderId} is ${ORDER_STATUS[o.status] ?? o.status} on JobMarket, not Open`);
    if (!isAddressEqual(o.executor, executor)) throw new HttpError(400, `order ${orderId}'s executor is ${o.executor}, not ${executor}`);
    if (!isAddressEqual(o.buyer, buyer)) throw new HttpError(400, `order ${orderId}'s buyer is ${o.buyer}, not ${buyer}`);
    if (o.delegationHash.toLowerCase() !== dHash.toLowerCase()) throw new HttpError(400, "delegationHash isn't the one the order recorded");
  };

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
          services: strategyServices(opts.strategy),
          outcomes: strategyOutcomes(opts.strategy),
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
      refuseOutcome(terms.outcome);
      const recent = (spawns.get(buyer) ?? []).filter((t) => Date.now() - t < SPAWN_WINDOW_MS);
      if (recent.length >= SPAWNS_PER_BUYER) throw new HttpError(429, "Too many spawns for this buyer");
      allSpawns = allSpawns.filter((t) => Date.now() - t < 3_600_000);
      if (allSpawns.length >= spawnsPerHour) throw new HttpError(429, "The agent is busy: try again later");
      if (opts.strategy.accept) {
        const refusal = await opts.strategy.accept({ buyer, terms }, { now, publicClient: ctx.publicClient, sellerName: ctx.sellerName, contracts: ctx.contracts ?? sepoliaContracts });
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
      const executor = ctx.store.executor(label);
      if (!executor) throw new HttpError(404, "Unknown executor");
      const orderId = bytes32(body.orderId, "orderId");
      const tHash = body.termsHash === undefined ? undefined : bytes32(body.termsHash, "termsHash");
      const dHash = bytes32(body.delegationHash, "delegationHash");
      const known = ctx.store.terms(tHash ?? executor.lastTermsHash ?? "0x");
      if (known) refuseOutcome(known.outcome);
      // The signed delegation is what the executor redeems: it must be the buyer's delegation to
      // this executor, and the one the order recorded.
      const delegation = body.delegation === undefined ? undefined : parseDelegation(body.delegation);
      if (delegation) {
        if (delegationHash(delegation).toLowerCase() !== dHash.toLowerCase()) {
          throw new HttpError(400, "delegation doesn't match delegationHash");
        }
        if (!isAddressEqual(delegation.delegate, executor.executor)) {
          throw new HttpError(400, `delegation.delegate must be the order's executor ${executor.executor} (v2 delegates to the executor, not a router)`);
        }
        if (!isAddressEqual(delegation.delegator, executor.buyer)) {
          throw new HttpError(400, `delegation.delegator must be the buyer ${executor.buyer}`);
        }
      }
      await checkOrderOnChain(orderId, dHash, executor.executor, executor.buyer);
      const rec = await attachOrder(ctx, label, orderId, dHash, tHash, delegation);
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
