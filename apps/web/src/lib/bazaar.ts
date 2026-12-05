// Bazaar search: turns a plain-English request into a JobHook order draft and
// ranks the seller agents that can take it.
//
// A JobHook order is one exact-input swap with a price floor and a deadline
// (docs/seller-protocol.md), so the only service that can be hired today is a
// limit order. Stop-loss, DCA and rebalancing are recognised but marked as not
// possible yet, with the reason.
//
// Pure module: no server or React imports, so it runs under node --test.

import { formatUnits, parseUnits, type Address } from "viem";

export type ServiceType = "limit-order" | "dca" | "stop-loss" | "rebalance";

export const SERVICE_LABEL: Record<ServiceType, string> = {
  "limit-order": "Smart limit order",
  dca: "DCA",
  "stop-loss": "Stop-loss",
  rebalance: "Rebalancer",
};

/** Why a service can't be a JobHook order yet. Limit orders can. */
export const UNSUPPORTED: Partial<Record<ServiceType, string>> = {
  "stop-loss":
    "A stop-loss needs a trigger price. A JobHook order only has a price floor, so an agent could fill it straight away at today's price.",
  dca: "DCA needs several swaps on a schedule. A JobHook order is a single swap, so this needs scheduled orders first.",
  rebalance:
    "Rebalancing needs amounts that depend on your balances. A JobHook order fixes its amount up front.",
};

export const isSupported = (s: ServiceType) => !(s in UNSUPPORTED);

// --- tokens (Sepolia) --------------------------------------------------------

export type Token = { symbol: "WETH" | "USDC"; address: Address; decimals: number };

export const TOKENS = {
  WETH: { symbol: "WETH", address: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14", decimals: 18 },
  USDC: { symbol: "USDC", address: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", decimals: 6 },
} as const satisfies Record<string, Token>;

const tokenFor = (word: string): Token | undefined => {
  const w = word.toLowerCase();
  if (w === "eth" || w === "weth") return TOKENS.WETH;
  if (w === "usdc" || w === "usd" || w === "$") return TOKENS.USDC;
  return undefined;
};
const other = (t: Token): Token => (t.symbol === "WETH" ? TOKENS.USDC : TOKENS.WETH);

// --- intent ------------------------------------------------------------------

/**
 * Order terms read from the request, before the buyer confirms them. The
 * deadline is relative: it becomes a timestamp when the order is placed.
 */
export type DraftTerms = {
  tokenIn: Token;
  tokenOut: Token;
  amountIn: bigint;
  minAmountOut: bigint;
  /** USDC per ETH, as typed. */
  price: string;
  deadlineSeconds: number;
  /** True when the request gave no deadline and the default applies. */
  defaultDeadline: boolean;
};

export type Intent = {
  service: ServiceType;
  summary: string;
  /** Set for a limit order with an amount, a token and a price. */
  draft?: DraftTerms;
  /** What the request still needs before it can be an order. */
  missing: string[];
};

export const DEFAULT_DEADLINE_SECONDS = 24 * 60 * 60;
const MAX_DEADLINE_SECONDS = 30 * 24 * 60 * 60; // the seller protocol's limit

export const EXAMPLES = [
  "Swap 1 ETH to USDC at 3,200 or better within 24 hours",
  "Buy 0.5 ETH with USDC at 2,900 or better within 3 days",
  "Sell 2 ETH for USDC at 3,500 within 12 hours",
];

const UNIT_SECONDS: Record<string, number> = { m: 60, h: 3600, d: 86400, w: 604800 };

/** "within 24 hours", "in 3 days", "for 2h", "by tomorrow" → seconds. */
export function parseDeadline(q: string): number | undefined {
  if (/\b(by|before) tomorrow\b/.test(q)) return 86400;
  const one = q.match(/\b(?:within|in|for|over|by next)\s+(?:a|an|one|the next)\s+(hour|day|week)\b/);
  if (one) return { hour: 3600, day: 86400, week: 604800 }[one[1] as "hour" | "day" | "week"];
  const m = q.match(/\b(?:within|in|for|over|next)\s+(\d+(?:\.\d+)?)\s*(m|mins?|minutes?|h|hrs?|hours?|d|days?|w|weeks?)\b/);
  if (!m) return undefined;
  const seconds = Math.round(Number(m[1]) * UNIT_SECONDS[m[2][0]]);
  return seconds > 0 ? Math.min(seconds, MAX_DEADLINE_SECONDS) : undefined;
}

const NUM = String.raw`(\d[\d,]*(?:\.\d+)?)`;
const clean = (n: string) => n.replace(/,/g, "");

/** A plain limit order: "swap|sell|buy <amount> <token> … at <price>". */
function parseLimitOrder(q: string): { draft?: DraftTerms; missing: string[] } {
  const missing: string[] = [];
  const price = q.match(new RegExp(String.raw`(?:\bat|\bhits?|\breaches?|\bprice(?: of)?|@)\s*\$?\s*${NUM}`));
  // Look for the amount outside the price, so "at $3,200" isn't read as one.
  const rest = price ? q.slice(0, price.index) + " ".repeat(price[0].length) + q.slice(price.index! + price[0].length) : q;
  const amount = rest.match(new RegExp(String.raw`(?:\$\s*${NUM})|(?:${NUM}\s*(eth|weth|usdc|usd)\b)`));
  if (!amount) missing.push("an amount, like 1 ETH");
  if (!price) missing.push("a price, like at 3,200");
  if (!amount || !price) return { missing };

  const [qty, unit] = amount[1] !== undefined ? [amount[1], "$"] : [amount[2], amount[3]];
  const token = tokenFor(unit)!;
  const p = clean(price[1]);
  const priceUnits = parseUnits(p, TOKENS.USDC.decimals); // USDC per ETH
  if (priceUnits === 0n) return { missing: ["a price above zero"] };
  const value = parseUnits(clean(qty), token.decimals);
  if (value === 0n) return { missing: ["an amount above zero"] };

  // "buy 0.5 ETH": exact input is the other token. JobHook orders are exact-input,
  // so a buy becomes "pay amount × price, receive at least amount".
  // "buy ETH with 500 USDC" names what's paid, so it's a plain exact-input swap.
  const paying = /\b(?:with|using|for)\s*$/.test(rest.slice(0, amount.index));
  const isBuy = /\bbuy\b/.test(q) && !paying;
  let tokenIn: Token;
  let amountIn: bigint;
  let minAmountOut: bigint;
  if (isBuy) {
    tokenIn = other(token);
    if (token.symbol === "WETH") {
      amountIn = (value * priceUnits) / 10n ** 18n;
      minAmountOut = value;
    } else {
      amountIn = (value * 10n ** 18n) / priceUnits;
      minAmountOut = value;
    }
  } else {
    tokenIn = token;
    amountIn = value;
    minAmountOut = token.symbol === "WETH" ? (value * priceUnits) / 10n ** 18n : (value * 10n ** 18n) / priceUnits;
  }
  const deadline = parseDeadline(q);
  return {
    missing,
    draft: {
      tokenIn,
      tokenOut: other(tokenIn),
      amountIn,
      minAmountOut,
      price: p,
      deadlineSeconds: deadline ?? DEFAULT_DEADLINE_SECONDS,
      defaultDeadline: deadline === undefined,
    },
  };
}

export const formatAmount = (value: bigint, t: Token) => {
  const [whole, frac = ""] = formatUnits(value, t.decimals).split(".");
  // Up to 6 decimals, trailing zeros dropped: 2 USDC, 0.006 USDC, 0.001522 WETH.
  const shown = frac.slice(0, 6).replace(/0+$/, "");
  return `${Number(whole).toLocaleString("en-US")}${shown ? `.${shown}` : ""} ${t.symbol}`;
};

export function formatDuration(seconds: number) {
  if (seconds % 86400 === 0) return `${seconds / 86400} day${seconds === 86400 ? "" : "s"}`;
  if (seconds % 3600 === 0) return `${seconds / 3600} hour${seconds === 3600 ? "" : "s"}`;
  return `${Math.round(seconds / 60)} minutes`;
}

/** One line a buyer can check: what they pay, the floor they get, and by when. */
export function describeDraft(d: DraftTerms) {
  const price = `${Number(d.price).toLocaleString("en-US")} USDC per ETH or better`;
  return `Swap ${formatAmount(d.amountIn, d.tokenIn)} for at least ${formatAmount(d.minAmountOut, d.tokenOut)} (${price}) within ${formatDuration(d.deadlineSeconds)}${d.defaultDeadline ? " (default)" : ""}`;
}

/** Keyword matcher, good enough until a real intent parser exists. */
export function parseIntent(query: string): Intent {
  const q = query.toLowerCase();
  if (/\b(every|daily|weekly|dca|each day|per day)\b/.test(q))
    return { service: "dca", summary: "Buy on a schedule, spread over time", missing: [] };
  if (/\b(below|drops?|falls?|stop)\b/.test(q))
    return { service: "stop-loss", summary: "Sell if the price falls to your level", missing: [] };
  if (/(rebalanc|50\/50|\bkeep\b.*\b(mix|split|wallet)\b)/.test(q))
    return { service: "rebalance", summary: "Keep your wallet at a target mix", missing: [] };
  const { draft, missing } = parseLimitOrder(q);
  return {
    service: "limit-order",
    summary: draft ? describeDraft(draft) : "Swap only at your price or better, before a deadline",
    draft,
    missing,
  };
}

// --- agents ------------------------------------------------------------------

/** A seller the Bazaar knows about. Only real, onboarded sellers belong here. */
export type Listing = {
  name: string;
  services: ServiceType[];
  /** Shown until the seller's ENS agent-context record exists. */
  description: string;
};

/**
 * Static until JobMarket listings and the indexer exist. Add a seller here
 * once it is onboarded (pnpm seller:onboard) and its agent is deployed; set
 * its URL in SELLER_AGENT_URLS.
 */
export const LISTINGS: Listing[] = [
  {
    // agents/trader-agent on Railway (https://fairfill.up.railway.app), agentId 11844.
    name: "fairfill.eth",
    services: ["limit-order"],
    description:
      "Smart limit orders on Uniswap v4: fills only at your price or better, holds out for an improvement, and fills at your limit near the deadline.",
  },
];

/** What /api/bazaar reports for one seller, from its agent and its ENS records. */
export type AgentStatus = {
  name: string;
  /** The agent's /health answered ok with seller protocol v1 for this name. */
  online: boolean;
  strategy?: string;
  /** Executors on file: one per buyer the seller has served. */
  buyers?: number;
  /** ENSIP-26 agent-context, when the seller's resolver has it. */
  description?: string;
  /** Why it isn't online, for the card's tooltip. */
  problem?: string;
};

export const SELLER_PROTOCOL_VERSION = "1";

/** Reads an agent's GET /health body. Online only for protocol v1 and this seller. */
export function parseHealth(name: string, status: number, body: unknown): Omit<AgentStatus, "description"> {
  const h = (typeof body === "object" && body ? body : {}) as Record<string, unknown>;
  if (status !== 200 || h.ok !== true) return { name, online: false, problem: `/health answered ${status}` };
  if (h.seller !== name) return { name, online: false, problem: `the agent serves ${String(h.seller)}` };
  if (h.protocol !== SELLER_PROTOCOL_VERSION) return { name, online: false, problem: "the agent doesn't report seller protocol v1" };
  return {
    name,
    online: true,
    strategy: typeof h.strategy === "string" ? h.strategy : undefined,
    buyers: typeof h.executors === "number" ? h.executors : undefined,
  };
}

/** SELLER_AGENT_URLS="trader-agent.eth=https://…,other.eth=https://…" */
export function parseAgentUrls(value: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of (value ?? "").split(",")) {
    const i = pair.indexOf("=");
    if (i < 1) continue;
    const name = pair.slice(0, i).trim().toLowerCase();
    const url = pair.slice(i + 1).trim();
    try {
      const u = new URL(url);
      if (u.protocol === "https:" || u.protocol === "http:") out[name] = u.toString();
    } catch {
      // skip malformed entries
    }
  }
  return out;
}

/** SELLER_AGENT_KEYS="fairfill.eth=<key>,…": the API key each agent's POST routes expect. */
export function parseAgentKeys(value: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of (value ?? "").split(",")) {
    const i = pair.indexOf("=");
    if (i < 1) continue;
    const key = pair.slice(i + 1).trim();
    if (key) out[pair.slice(0, i).trim().toLowerCase()] = key;
  }
  return out;
}

export type Ranked = Listing & AgentStatus & { best: boolean };

/**
 * Sellers that offer the service. Online agents come first, ranked by buyers
 * served; offline ones follow and can't be best. Fees, bonds, settled jobs and
 * disputes join the ranking once JobMarket and the indexer report them.
 */
export function rankAgents(service: ServiceType, statuses: AgentStatus[], listings = LISTINGS): Ranked[] {
  if (!isSupported(service)) return [];
  const byName = new Map(statuses.map((s) => [s.name, s]));
  return listings
    .filter((l) => l.services.includes(service))
    .map((l) => ({ ...l, ...(byName.get(l.name) ?? { name: l.name, online: false, problem: "status unknown" }) }))
    .sort((a, b) => Number(b.online) - Number(a.online) || (b.buyers ?? 0) - (a.buyers ?? 0) || a.name.localeCompare(b.name))
    .map((a, i) => ({ ...a, description: a.description ?? listings.find((l) => l.name === a.name)!.description, best: i === 0 && a.online }));
}
