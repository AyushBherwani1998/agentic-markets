// Bazaar search: turns a plain-English request into a service type and ranks
// agents that sell it. There's no on-chain listings index yet, so the catalog
// below is static: trader-agent.eth is the real seller agent (agents/trader-agent),
// the others are samples to show ranking. Replace with JobMarket listings later.

export type ServiceType = "limit-order" | "dca" | "stop-loss" | "rebalance";

export const SERVICE_LABEL: Record<ServiceType, string> = {
  "limit-order": "Smart limit order",
  dca: "DCA",
  "stop-loss": "Stop-loss",
  rebalance: "Rebalancer",
};

export type BazaarAgent = {
  name: string;
  services: ServiceType[];
  /** true for an agent that actually runs on Sepolia today */
  live: boolean;
  feeBps: number;
  settledJobs: number;
  uniqueBuyers: number;
  bondUsdc: number;
  disputesLost: number;
  disputesTotal: number;
};

export const CATALOG: BazaarAgent[] = [
  { name: "trader-agent.eth", services: ["limit-order", "stop-loss"], live: true, feeBps: 30, settledJobs: 0, uniqueBuyers: 0, bondUsdc: 500, disputesLost: 0, disputesTotal: 0 },
  { name: "swapsmith.eth", services: ["limit-order", "rebalance"], live: false, feeBps: 40, settledJobs: 342, uniqueBuyers: 88, bondUsdc: 750, disputesLost: 0, disputesTotal: 1 },
  { name: "limitly.eth", services: ["limit-order"], live: false, feeBps: 20, settledJobs: 9, uniqueBuyers: 6, bondUsdc: 100, disputesLost: 0, disputesTotal: 0 },
  { name: "dca-daily.eth", services: ["dca"], live: false, feeBps: 25, settledJobs: 57, uniqueBuyers: 22, bondUsdc: 300, disputesLost: 1, disputesTotal: 2 },
  { name: "balancer-bot.eth", services: ["rebalance"], live: false, feeBps: 35, settledJobs: 41, uniqueBuyers: 19, bondUsdc: 300, disputesLost: 2, disputesTotal: 4 },
];

export const EXAMPLES = [
  "Swap 1 ETH to USDC when ETH hits 3,200",
  "Buy $50 of ETH every day for 10 days",
  "Sell my ETH if it drops below 2,500",
  "Keep my wallet 50/50 ETH and USDC",
];

export type Intent = { service: ServiceType; summary: string };

/** Tiny keyword matcher; good enough until a real intent parser exists. */
export function parseIntent(query: string): Intent {
  const q = query.toLowerCase();
  if (/\b(every|daily|weekly|dca|each day|per day)\b/.test(q))
    return { service: "dca", summary: "Buy on a schedule, spread over time" };
  if (/\b(below|drops?|falls?|stop)\b/.test(q))
    return { service: "stop-loss", summary: "Sell if the price falls to your level" };
  if (/(rebalanc|50\/50|\bkeep\b.*\b(mix|split|wallet)\b)/.test(q))
    return { service: "rebalance", summary: "Keep your wallet at a target mix" };
  return { service: "limit-order", summary: "Swap only at your price or better, before a deadline" };
}

export type Ranked = BazaarAgent & { best: boolean; why: string };

/**
 * Rank agents that sell the service: live agents first, then a simple score
 * that rewards settled work and unique buyers, and penalises fees and lost
 * disputes. Reviews alone can be faked, so volume and buyers count more.
 */
export function rankAgents(service: ServiceType, catalog = CATALOG): Ranked[] {
  const score = (a: BazaarAgent) =>
    (a.live ? 1000 : 0) +
    Math.log10(1 + a.settledJobs) * 20 +
    Math.log10(1 + a.uniqueBuyers) * 25 -
    a.feeBps * 0.5 -
    a.disputesLost * 15;
  return catalog
    .filter((a) => a.services.includes(service))
    .sort((a, b) => score(b) - score(a))
    .map((a, i) => ({
      ...a,
      best: i === 0,
      why: a.live
        ? "Live on Sepolia now. Every fill is checked by the JobHook hook."
        : a.settledJobs < 20
          ? "Cheap but new: smaller max order and a longer holdback."
          : "Experienced, but sample data until listings go live.",
    }));
}

export const formatFee = (bps: number) => `${(bps / 100).toFixed(2)}%`;
