// Bazaar search: turns a plain-English request into a JobHook order draft and
// ranks the seller agents that can take it.
//
// A JobHook v2 order (docs/design-v2.md) spends at most `amountIn` of one token and must
// deliver an outcome: at least `minAmountOut` of a token (Balance: a swap on any venue) or of
// vault value (VaultValue: a deposit into the best vault, any ERC-4626 vault of the asset), before
// a deadline. So two services can be hired today: limit-order swaps and yield. A yield agent that
// lists a price per day can also be hired to manage the position over time (a JobMandates mandate). Stop-loss, DCA and rebalancing are
// recognised but marked as not possible yet, with the reason.
//
// Pure module: no server or React imports, so it runs under node --test.

import { formatUnits, parseUnits, zeroAddress, type Address } from "viem";
import type { AgentTokenView } from "./jobhook/agent-token.ts";

export type ServiceType = "limit-order" | "yield" | "dca" | "stop-loss" | "rebalance";

export const SERVICE_LABEL: Record<ServiceType, string> = {
  "limit-order": "Smart limit order",
  yield: "Yield",
  dca: "DCA",
  "stop-loss": "Stop-loss",
  rebalance: "Rebalancer",
};

/** What sellers advertise in their /health `services`. */
export type AgentService = "swap" | "yield";
export const AGENT_SERVICES: readonly AgentService[] = ["swap", "yield"];

/** The seller service each intent needs. */
export const SERVICE_NEEDS: Record<ServiceType, AgentService> = {
  "limit-order": "swap",
  yield: "yield",
  dca: "swap",
  "stop-loss": "swap",
  rebalance: "swap",
};

/** IJobMarket.Outcome: 0 Balance (a token arrives), 1 VaultValue (vault shares worth at least the floor). */
export type OrderOutcome = 0 | 1;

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

export type Token = { symbol: string; address: Address; decimals: number };

export const TOKENS = {
  /** Native ETH: tokenOut address(0). The venue pools are native ETH/USDC. */
  ETH: { symbol: "ETH", address: zeroAddress, decimals: 18 },
  WETH: { symbol: "WETH", address: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14", decimals: 18 },
  USDC: { symbol: "USDC", address: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", decimals: 6 },
} as const satisfies Record<string, Token>;

const isUsdc = (t: Token) => t.symbol === "USDC";

/**
 * The token a word names when it's paid: ETH is paid as WETH (an order spends an ERC-20 the
 * buyer's balance caveat can cap), and received as native ETH (what the venue pools pay out).
 */
const tokenFor = (word: string): Token | undefined => {
  const w = word.toLowerCase();
  if (w === "eth" || w === "weth") return TOKENS.WETH;
  if (w === "usdc" || w === "usd" || w === "$") return TOKENS.USDC;
  return undefined;
};
/** What a swap paying `t` receives: USDC for ETH, native ETH for USDC. */
const outFor = (t: Token): Token => (isUsdc(t) ? TOKENS.ETH : TOKENS.USDC);

// --- intent ------------------------------------------------------------------

/**
 * Order terms read from the request, before the buyer confirms them. The
 * deadline is relative: it becomes a timestamp when the order is placed.
 */
export type DraftTerms = {
  outcome: OrderOutcome;
  tokenIn: Token;
  tokenOut: Token;
  amountIn: bigint;
  minAmountOut: bigint;
  /** USDC per ETH, as typed (swaps only). */
  price?: string;
  deadlineSeconds: number;
  /** True when the request gave no deadline and the default applies. */
  defaultDeadline: boolean;
};

export type Intent = {
  service: ServiceType;
  summary: string;
  /** Set for a limit order with an amount, a token and a price, or a yield job with an amount. */
  draft?: DraftTerms;
  /** What the request still needs before it can be an order. */
  missing: string[];
};

export const DEFAULT_DEADLINE_SECONDS = 24 * 60 * 60;
const MAX_DEADLINE_SECONDS = 30 * 24 * 60 * 60; // the seller protocol's limit

export const EXAMPLES = [
  "Swap 1 ETH to USDC at 3,200 or better within 24 hours",
  "Buy 0.5 ETH with USDC at 2,900 or better within 3 days",
  "Earn yield on 100 USDC in the best vault within 1 hour",
];

/** A yield job's floor: the vault value must be at least the deposit minus 0.1% (rounding, entry costs). */
export const YIELD_SLIPPAGE_BPS = 10n;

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
/** Ends a whole number: "3.2k" and "$1m" aren't read as 3.2 and 1 (the search fallback reads those). */
const END = String.raw`(?!\w|[.,]\d)`;

/** A plain limit order: "swap|sell|buy <amount> <token> … at <price>". */
function parseLimitOrder(q: string): { draft?: DraftTerms; missing: string[] } {
  const missing: string[] = [];
  const price = q.match(new RegExp(String.raw`(?:\bat|\bhits?|\breaches?|\bprice(?: of)?|@)\s*\$?\s*${NUM}${END}`));
  // Look for the amount outside the price, so "at $3,200" isn't read as one.
  const rest = price ? q.slice(0, price.index) + " ".repeat(price[0].length) + q.slice(price.index! + price[0].length) : q;
  const amount = rest.match(new RegExp(String.raw`(?:\$\s*${NUM}${END})|(?:${NUM}\s*(eth|weth|usdc|usd)\b)`));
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
    tokenIn = token.decimals === 18 ? TOKENS.USDC : TOKENS.WETH;
    if (token.decimals === 18) {
      amountIn = (value * priceUnits) / 10n ** 18n;
      minAmountOut = value;
    } else {
      amountIn = (value * 10n ** 18n) / priceUnits;
      minAmountOut = value;
    }
  } else {
    tokenIn = token;
    amountIn = value;
    minAmountOut = token.decimals === 18 ? (value * priceUnits) / 10n ** 18n : (value * 10n ** 18n) / priceUnits;
  }
  const deadline = parseDeadline(q);
  return {
    missing,
    draft: {
      outcome: 0,
      tokenIn,
      tokenOut: outFor(tokenIn),
      amountIn,
      minAmountOut,
      price: p,
      deadlineSeconds: deadline ?? DEFAULT_DEADLINE_SECONDS,
      defaultDeadline: deadline === undefined,
    },
  };
}

/** "Earn yield on 100 USDC", "deposit $250 in the best vault": a VaultValue order in USDC. */
function parseYield(q: string): { draft?: DraftTerms; missing: string[] } {
  const amount = q.match(new RegExp(String.raw`(?:\$\s*${NUM}${END})|(?:${NUM}\s*(eth|weth|usdc|usd)\b)`));
  if (!amount) return { missing: ["an amount in USDC, like 100 USDC"] };
  const [qty, unit] = amount[1] !== undefined ? [amount[1], "$"] : [amount[2], amount[3]];
  if (!isUsdc(tokenFor(unit)!)) return { missing: ["an amount in USDC (the vaults hold USDC), like 100 USDC"] };
  const amountIn = parseUnits(clean(qty), TOKENS.USDC.decimals);
  if (amountIn === 0n) return { missing: ["an amount above zero"] };
  const deadline = parseDeadline(q);
  return {
    missing: [],
    draft: {
      outcome: 1,
      tokenIn: TOKENS.USDC,
      tokenOut: TOKENS.USDC,
      amountIn,
      minAmountOut: amountIn - (amountIn * YIELD_SLIPPAGE_BPS) / 10_000n,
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

/** USDC base units with at least two decimals: "0.10 USDC", "1.25 USDC", "0.005 USDC". */
export function formatUsdc(units: bigint | string): string {
  const v = formatUnits(BigInt(units), 6);
  const [whole, frac = ""] = v.split(".");
  const shown = frac.replace(/0+$/, "").padEnd(2, "0");
  return `${Number(whole).toLocaleString("en-US")}.${shown} USDC`;
}

/** One line a buyer can check: what they pay, the floor they get, and by when. */
export function describeDraft(d: DraftTerms) {
  const by = `within ${formatDuration(d.deadlineSeconds)}${d.defaultDeadline ? " (default)" : ""}`;
  if (d.outcome === 1) {
    return `Deposit ${formatAmount(d.amountIn, d.tokenIn)} in the best vault, worth at least ${formatAmount(d.minAmountOut, d.tokenOut)} ${by}`;
  }
  const price = `${Number(d.price).toLocaleString("en-US")} USDC per ETH or better`;
  return `Swap ${formatAmount(d.amountIn, d.tokenIn)} for at least ${formatAmount(d.minAmountOut, d.tokenOut)} (${price}) ${by}`;
}

/** Keyword matcher, good enough until a real intent parser exists. */
export function parseIntent(query: string): Intent {
  const q = query.toLowerCase();
  if (/\b(yield|vaults?|apy|apr|interest|earn|lend|savings?|deposit)\b/.test(q)) {
    const { draft, missing } = parseYield(q);
    return { service: "yield", summary: draft ? describeDraft(draft) : "Deposit USDC in the best-paying vault", draft, missing };
  }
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

/**
 * A seller as the Bazaar shows it: read from JobMarket (registration and live state), its ENS
 * records (description, agent endpoint) and its agent's /health. JSON-safe (no bigints).
 */
export type BazaarAgent = AgentStatus & {
  agentId: string;
  /** What the agent's /health advertises; ["swap"] when it doesn't say. */
  services: AgentService[];
  /** Flat fee per job, USDC base units, as a decimal string. */
  fee: string;
  /** Bond in USDC base units, as a decimal string. */
  bond: string;
  /** The seller's staked agent tokens (18 decimals), as a decimal string. */
  stake: string;
  /** The agent token, its pool price and its verified revenue; null before launch (or if unreadable). */
  token: AgentTokenView | null;
  /** Why the token couldn't be read, when the read failed (as opposed to "not launched"). */
  tokenError?: string;
  settledJobs: number;
  disputesLost: number;
  /** Listed and in good standing on JobMarket: takes new orders. */
  active: boolean;
  /** JobMandates price for managing a position over time, USDC base units per day ("0": not offered). */
  mandateFeePerDay: string;
  /** Mandate runs across all the agent's mandates. */
  mandateRuns: number;
  /** The web app can call this agent's write routes (an API key is configured), so Hire works. */
  hireable: boolean;
};

/** What /api/bazaar reports for one seller, from its agent and its ENS records. */
export type AgentStatus = {
  name: string;
  /** The agent's /health answered ok with the current seller protocol for this name. */
  online: boolean;
  strategy?: string;
  /** Executors on file: one per buyer the seller has served. */
  buyers?: number;
  /** ENSIP-26 agent-context, when the seller's resolver has it. */
  description?: string;
  /** Why it isn't online, for the card's tooltip. */
  problem?: string;
  /** Services the agent's /health advertises (missing = ["swap"]). */
  services?: AgentService[];
};

/** A /health `services` field: known names only; a missing field means ["swap"] (v1 agents). */
export function parseServices(v: unknown): AgentService[] {
  if (!Array.isArray(v)) return ["swap"];
  return v.filter((s): s is AgentService => typeof s === "string" && (AGENT_SERVICES as readonly string[]).includes(s));
}

/**
 * The seller protocol the web app speaks: v2 (JobMarket v2 orders, mandates). Must equal the seller
 * SDK's `SELLER_PROTOCOL_VERSION` (packages/seller-sdk/src/agent/server.ts); a test checks it.
 */
export const SELLER_PROTOCOL_VERSION = "2";

/** Reads an agent's GET /health body. Online only for the current protocol and this seller. */
export function parseHealth(name: string, status: number, body: unknown): Omit<AgentStatus, "description"> {
  const h = (typeof body === "object" && body ? body : {}) as Record<string, unknown>;
  if (status !== 200 || h.ok !== true) return { name, online: false, problem: `/health answered ${status}` };
  if (h.seller !== name) return { name, online: false, problem: `the agent serves ${String(h.seller)}` };
  if (h.protocol !== SELLER_PROTOCOL_VERSION) {
    return {
      name,
      online: false,
      problem: `the agent speaks seller protocol ${h.protocol === undefined ? "v1" : `v${String(h.protocol)}`}, not v${SELLER_PROTOCOL_VERSION}: it needs the current seller SDK`,
    };
  }
  return {
    name,
    online: true,
    strategy: typeof h.strategy === "string" ? h.strategy : undefined,
    buyers: typeof h.executors === "number" ? h.executors : undefined,
    services: parseServices(h.services),
  };
}

/** SELLER_AGENT_URLS="fairfill.eth=https://…,other.eth=https://…": overrides the ENS agent-endpoint[api] record. */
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

export type Ranked = BazaarAgent & { best: boolean };

const cmpBig = (a: string, b: string) => {
  const x = BigInt(a);
  const y = BigInt(b);
  return x < y ? -1 : x > y ? 1 : 0;
};

/**
 * Active sellers that offer the service the intent needs (`null`: any), best first: online
 * agents, then by settled jobs, verified revenue, buyers served, fewer disputes lost, lower fee.
 * An offline agent can't be best, and browsing (`null`) has no best match: there's no request to match.
 */
export function rankAgents(service: ServiceType | null, agents: BazaarAgent[]): Ranked[] {
  if (service && !isSupported(service)) return [];
  return agents
    .filter((a) => a.active && (!service || a.services.includes(SERVICE_NEEDS[service])))
    .sort(
      (a, b) =>
        Number(b.online) - Number(a.online) ||
        b.settledJobs - a.settledJobs ||
        cmpBig(b.token?.revenueUsdc ?? "0", a.token?.revenueUsdc ?? "0") ||
        (b.buyers ?? 0) - (a.buyers ?? 0) ||
        a.disputesLost - b.disputesLost ||
        cmpBig(a.fee, b.fee) ||
        a.name.localeCompare(b.name),
    )
    .map((a, i) => ({ ...a, best: service !== null && i === 0 && a.online }));
}

/**
 * A seller's ENS description for a tile: without a leading "Name:" that repeats the agent's own
 * name ("FairFill: smart limit orders…" on fairfill.eth reads "Smart limit orders…").
 */
export function displayDescription(name: string, description: string | undefined): string | undefined {
  if (!description) return description;
  const m = /^\s*([^:\n]{1,40}):\s*(\S[\s\S]*)$/.exec(description);
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!m || norm(m[1]) !== norm(name.split(".")[0])) return description;
  return m[2].charAt(0).toUpperCase() + m[2].slice(1);
}
