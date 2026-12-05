"use client";

import { useQuery } from "@tanstack/react-query";
import type { AgentLogEntry } from "@/lib/agent-logs/protocol";

const PAGE = 500;
const MAX_PAGES = 4;

/**
 * Every signed log entry a seller agent posted (/api/agent-logs?seller=), newest first:
 * order activity and the entries no order owns (online, executors spawned, warnings).
 * The API pages oldest first by `after`; this reads up to 2,000 entries.
 */
export function useSellerActivity(seller: string | null) {
  return useQuery({
    queryKey: ["seller-activity", seller],
    enabled: Boolean(seller),
    refetchInterval: 20_000,
    queryFn: async (): Promise<AgentLogEntry[]> => {
      const all: AgentLogEntry[] = [];
      let after: number | null = null;
      for (let page = 0; page < MAX_PAGES; page++) {
        const q = new URLSearchParams({ seller: seller!, limit: String(PAGE) });
        if (after !== null) q.set("after", String(after));
        const res = await fetch(`/api/agent-logs?${q}`);
        if (!res.ok) throw new Error(`The log service answered ${res.status}`);
        const { entries, cursor } = (await res.json()) as { entries: AgentLogEntry[]; cursor: number | null };
        all.push(...entries);
        if (entries.length < PAGE || cursor === null) break;
        after = cursor;
      }
      return all.reverse();
    },
  });
}
