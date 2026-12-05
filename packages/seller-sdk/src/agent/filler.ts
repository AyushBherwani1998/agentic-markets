import { encodeDelegations } from "@metamask/smart-accounts-kit/utils";
import {
  createClient,
  encodeFunctionData,
  http,
  isAddressEqual,
  parseEventLogs,
  type Address,
  type Hex,
} from "viem";
import { createBundlerClient, createPaymasterClient } from "viem/account-abstraction";
import { jobRouterAbi } from "../abis.ts";
import { sepoliaContracts } from "../addresses.ts";
import { executorAccount, type ExecutorContext } from "./executor.ts";
import { jobPoolKey } from "./pricefeed.ts";
import type { Filler, Order } from "./strategy.ts";

export type JobRouterFillerOptions = {
  /** Pimlico API key: bundler for the executor's user operation, and paymaster when sponsored. */
  pimlicoApiKey: string;
  /** Pay gas through Pimlico's paymaster (default true). False: the executor pays with its own ETH. */
  sponsored?: boolean;
  /** Pimlico sponsorship policy to use with the paymaster. */
  sponsorshipPolicyId?: string;
  /** JobRouter address (default: the Sepolia deployment). */
  router?: Address;
  /** Seconds to wait for the user operation (default 120). */
  timeoutSeconds?: number;
};

/** A fill that can't be sent at all (no delegation, wrong executor): not worth retrying. */
export class FillNotPossible extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FillNotPossible";
  }
}

/**
 * The JobRouter.fill call for one order: the job pool for its pair, and the buyer's signed
 * delegation as the permission context (leaf first: here the buyer's root delegation to JobRouter).
 */
export function buildFillCall(order: Order, router: Address = sepoliaContracts.jobRouter!): { to: Address; data: Hex } {
  if (!order.delegation) throw new FillNotPossible(`${order.executorName} has no signed delegation for order ${order.orderId}`);
  return {
    to: router,
    data: encodeFunctionData({
      abi: jobRouterAbi,
      functionName: "fill",
      args: [order.orderId, jobPoolKey(order.terms.tokenIn, order.terms.tokenOut), encodeDelegations([order.delegation])],
    }),
  };
}

type PimlicoGasPrice = { fast: { maxFeePerGas: Hex; maxPriorityFeePerGas: Hex } };

/**
 * Sends each fill as a user operation from the order's executor smart account (a MetaMask Hybrid
 * account owned by the seller key, at the CREATE2 salt the agent spawned it with). The first fill
 * also deploys the account. JobHook checks the swap; the output goes straight to the buyer.
 */
export function jobRouterFiller(ctx: ExecutorContext, opts: JobRouterFillerOptions): Filler {
  const url = `https://api.pimlico.io/v2/${ctx.publicClient.chain?.id ?? 11155111}/rpc?apikey=${encodeURIComponent(opts.pimlicoApiKey)}`;
  const transport = http(url);
  const rpc = createClient({ transport });
  const sponsored = opts.sponsored ?? true;
  const bundler = createBundlerClient({
    client: ctx.publicClient,
    transport,
    ...(sponsored
      ? {
          paymaster: createPaymasterClient({ transport }),
          paymasterContext: opts.sponsorshipPolicyId ? { sponsorshipPolicyId: opts.sponsorshipPolicyId } : undefined,
        }
      : {}),
    userOperation: {
      estimateFeesPerGas: async () => {
        const price = await rpc.request<{ Method: "pimlico_getUserOperationGasPrice"; Parameters: []; ReturnType: PimlicoGasPrice }>({
          method: "pimlico_getUserOperationGasPrice",
          params: [],
        });
        return { maxFeePerGas: BigInt(price.fast.maxFeePerGas), maxPriorityFeePerGas: BigInt(price.fast.maxPriorityFeePerGas) };
      },
    },
  });

  return {
    async fill(order) {
      const call = buildFillCall(order, opts.router);
      const account = await executorAccount(ctx, order.executorSalt);
      if (!isAddressEqual(account.address, order.executor)) {
        throw new FillNotPossible(`executor ${order.executor} isn't the account at salt ${order.executorSalt} (${account.address})`);
      }
      const hash = await bundler.sendUserOperation({ account, calls: [{ ...call, value: 0n }] });
      const receipt = await bundler.waitForUserOperationReceipt({ hash, timeout: (opts.timeoutSeconds ?? 120) * 1000 });
      const txHash = receipt.receipt.transactionHash;
      if (!receipt.success) throw new Error(`the fill reverted (tx ${txHash}${receipt.reason ? `: ${receipt.reason}` : ""})`);
      const filled = parseEventLogs({ abi: jobRouterAbi, eventName: "JobFilled", logs: receipt.logs }).find(
        (l) => l.args.orderId.toLowerCase() === order.orderId.toLowerCase(),
      );
      return { txHash, amountOut: filled?.args.amountOut };
    },
  };
}
