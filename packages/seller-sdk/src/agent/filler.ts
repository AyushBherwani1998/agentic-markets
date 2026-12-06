import { ExecutionMode, getSmartAccountsEnvironment } from "@metamask/smart-accounts-kit";
import { encodeBatchExecution, encodeDelegations } from "@metamask/smart-accounts-kit/utils";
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
import { delegationManagerAbi, jobMarketAbi } from "../abis.ts";
import { SEPOLIA_CHAIN_ID } from "../addresses.ts";
import type { JobCall } from "./calls.ts";
import { executorAccount, type ExecutorContext } from "./executor.ts";
import type { Filler, Order } from "./strategy.ts";

export type DelegationFillerOptions = {
  /** Pimlico API key: bundler for the executor's user operation, and paymaster when sponsored. */
  pimlicoApiKey: string;
  /** Pay gas through Pimlico's paymaster (default true). False: the executor pays with its own ETH. */
  sponsored?: boolean;
  /** Pimlico sponsorship policy to use with the paymaster. */
  sponsorshipPolicyId?: string;
  /** DelegationManager (default: the Smart Accounts Kit's for the chain). */
  delegationManager?: Address;
  /** Seconds to wait for the user operation (default 120). */
  timeoutSeconds?: number;
};

/** A fill that can't be sent at all (no delegation, wrong executor or delegate): not worth retrying. */
export class FillNotPossible extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FillNotPossible";
  }
}

/** ERC-7579 batch mode, `0x01 00…`: what JobMarketEnforcer and a real approve-then-act job need. */
export const BATCH_MODE: Hex = ExecutionMode.BatchDefault;

/** The DelegationManager the kit knows for `chainId` (Delegation Framework v1.3 on Sepolia). */
export const delegationManagerFor = (chainId: number = SEPOLIA_CHAIN_ID): Address =>
  getSmartAccountsEnvironment(chainId).DelegationManager;

/**
 * The executor's redemption (docs/design-v2.md section 4):
 *   DelegationManager.redeemDelegations([abi.encode([buyerDelegation])], [BATCH], [abi.encode(Execution[])])
 * sent by the order's executor. The calls then run from the buyer's account, checked and
 * measured by JobMarketEnforcer. Always batch-encoded (the kit's encodeExecutionCalldata would
 * single-encode a one-call list, which a batch mode can't decode).
 */
export function buildRedeemCall(order: Order, calls: JobCall[], delegationManager: Address = delegationManagerFor()): { to: Address; data: Hex } {
  const d = order.delegation;
  if (!d) throw new FillNotPossible(`${order.executorName} has no signed delegation for order ${order.orderId}`);
  if (!isAddressEqual(d.delegate, order.executor)) {
    throw new FillNotPossible(`the delegation is to ${d.delegate}, not the order's executor ${order.executor}`);
  }
  if (!isAddressEqual(d.delegator, order.buyer)) {
    throw new FillNotPossible(`the delegation is from ${d.delegator}, not the buyer ${order.buyer}`);
  }
  if (!calls.length) throw new FillNotPossible("the strategy returned no calls");
  if (calls.some((c) => c.value !== 0n)) throw new FillNotPossible("a call sends ETH: JobMarketEnforcer rejects any value");
  return {
    to: delegationManager,
    data: encodeFunctionData({
      abi: delegationManagerAbi,
      functionName: "redeemDelegations",
      args: [[encodeDelegations([d])], [BATCH_MODE], [encodeBatchExecution(calls)]],
    }),
  };
}

type PimlicoGasPrice = { fast: { maxFeePerGas: Hex; maxPriorityFeePerGas: Hex } };

/**
 * Sends each redemption as a user operation from the order's executor smart account (a MetaMask
 * Hybrid account owned by the seller key, at the CREATE2 salt the agent spawned it with). The
 * first one also deploys the account. The amount delivered comes from JobMarket's OrderFilled.
 */
export function delegationFiller(ctx: ExecutorContext, opts: DelegationFillerOptions): Filler {
  const chainId = ctx.publicClient.chain?.id ?? SEPOLIA_CHAIN_ID;
  const url = `https://api.pimlico.io/v2/${chainId}/rpc?apikey=${encodeURIComponent(opts.pimlicoApiKey)}`;
  const transport = http(url);
  const rpc = createClient({ transport });
  const sponsored = opts.sponsored ?? true;
  const delegationManager = opts.delegationManager ?? delegationManagerFor(chainId);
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
    async fill(order, calls) {
      const call = buildRedeemCall(order, calls, delegationManager);
      const account = await executorAccount(ctx, order.executorSalt);
      if (!isAddressEqual(account.address, order.executor)) {
        throw new FillNotPossible(`executor ${order.executor} isn't the account at salt ${order.executorSalt} (${account.address})`);
      }
      const hash = await bundler.sendUserOperation({ account, calls: [{ ...call, value: 0n }] });
      const receipt = await bundler.waitForUserOperationReceipt({ hash, timeout: (opts.timeoutSeconds ?? 120) * 1000 });
      const txHash = receipt.receipt.transactionHash;
      if (!receipt.success) throw new Error(`the execution reverted (tx ${txHash}${receipt.reason ? `: ${receipt.reason}` : ""})`);
      const filled = parseEventLogs({ abi: jobMarketAbi, eventName: "OrderFilled", logs: receipt.logs }).find(
        (l) => l.args.orderId.toLowerCase() === order.orderId.toLowerCase(),
      );
      return { txHash, amountOut: filled?.args.amountOut };
    },
  };
}
