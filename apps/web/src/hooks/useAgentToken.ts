"use client";

import { useQuery } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import { chain } from "@/lib/chain";
import { readAgentToken } from "@/lib/jobhook/agent-token";
import { isDeployed, JOB_MARKET_DEPLOY_BLOCK } from "@/lib/jobhook/contracts";

/** The seller's agent token: price, verified revenue, burns and penalties (null before launch). */
export function useAgentToken(agentId: bigint, opts: { withLaunchBlock?: boolean } = {}) {
  const publicClient = usePublicClient({ chainId: chain.id });
  return useQuery({
    queryKey: ["agent-token", agentId.toString(), Boolean(opts.withLaunchBlock)],
    enabled: Boolean(publicClient) && isDeployed(),
    queryFn: () => readAgentToken(publicClient!, agentId, { withLaunchBlock: opts.withLaunchBlock, fromBlock: JOB_MARKET_DEPLOY_BLOCK }),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
}
