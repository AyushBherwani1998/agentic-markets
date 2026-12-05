import type { BlockTag } from "viem";
import { JOB_MARKET_DEPLOY_BLOCK } from "./contracts.ts";

/** Public RPCs cap eth_getLogs ranges; read in windows this size. */
export const LOG_WINDOW = 40_000n;

/**
 * Block ranges from JobMarket's deployment to `latest`, LOG_WINDOW at a time. The last one ends
 * at the "latest" tag: a load-balanced RPC can answer getLogs from a node a block behind the one
 * that reported `latest`, and rejects a range past its head.
 */
export function logWindows(latest: bigint, from = JOB_MARKET_DEPLOY_BLOCK): { fromBlock: bigint; toBlock: bigint | BlockTag }[] {
  const out: { fromBlock: bigint; toBlock: bigint | BlockTag }[] = [];
  for (let f = from; f <= latest; f += LOG_WINDOW) {
    out.push({ fromBlock: f, toBlock: f + LOG_WINDOW - 1n < latest ? f + LOG_WINDOW - 1n : "latest" });
  }
  return out;
}
