"use client";

import { useQuery } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import { chain } from "@/lib/chain";
import type { AgentTokenView } from "@/lib/jobhook/agent-token";
import { JOB_MARKET_DEPLOY_BLOCK } from "@/lib/jobhook/contracts";
import { readTokenHistory } from "@/lib/jobhook/token-history";

/** The agent token's price history from its pool (launch, trades, revenue buys, penalty sales). */
export function useTokenHistory(token: AgentTokenView | null | undefined) {
  const publicClient = usePublicClient({ chainId: chain.id });
  return useQuery({
    queryKey: ["token-history", token?.poolId ?? null],
    enabled: Boolean(publicClient && token),
    queryFn: () => readTokenHistory(publicClient!, token!, { fromBlock: JOB_MARKET_DEPLOY_BLOCK }),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
}
