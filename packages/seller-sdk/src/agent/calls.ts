import { createExecution, type ExecutionStruct } from "@metamask/smart-accounts-kit";
import { encodeFunctionData, type Address } from "viem";
import { demoVaultAbi, erc20Abi, jobSwapAdapterAbi } from "../abis.ts";
import { isDeployed, sepoliaContracts } from "../addresses.ts";

/**
 * One call the seller runs from the buyer's smart account, through the buyer's delegation
 * (an ERC-7579 execution: the Smart Accounts Kit's ExecutionStruct). JobMarketEnforcer has no
 * venue registry: any contract and calldata may be called, with no ETH. What protects the buyer
 * is the result check (spent at most `amountIn`, outcome up by `minAmountOut`; for a mandate, at
 * most `cap` out of the idle balance per run and losses within the budget). See docs/design-v2.md.
 */
export type JobCall = ExecutionStruct;

/** v4 PoolKey: currencies sorted by address (native ETH, the zero address, sorts first). */
export type PoolKey = { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address };

const need = (a: Address | undefined, what: string, env: string): Address => {
  if (!isDeployed(a)) throw new Error(`${what} address isn't set (env ${env}; set after DeployJobHook v2 broadcasts)`);
  return a;
};

/** `token.approve(spender, amount)` from the buyer's account. */
export const approveCall = (token: Address, spender: Address, amount: bigint): JobCall =>
  createExecution({ target: token, value: 0n, callData: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amount] }) });

/**
 * An exact-input swap of `amountIn` of `tokenIn` on `poolKey` through JobSwapAdapter: approve the
 * adapter, then `swapExactIn`. The adapter pulls from and pays the buyer's account (native ETH out
 * arrives as ETH). `minOut` makes the adapter revert early on a worse price; the enforcer checks
 * the order's minAmountOut either way.
 */
export function swapCalls(args: {
  tokenIn: Address;
  amountIn: bigint;
  poolKey: PoolKey;
  zeroForOne: boolean;
  minOut: bigint;
  /** JobSwapAdapter (default: the configured Sepolia deployment). */
  adapter?: Address;
  hookData?: `0x${string}`;
}): JobCall[] {
  const adapter = need(args.adapter ?? sepoliaContracts.jobSwapAdapter, "JobSwapAdapter", "JOBHOOK_SWAP_ADAPTER");
  const cIn = args.zeroForOne ? args.poolKey.currency0 : args.poolKey.currency1;
  if (cIn.toLowerCase() !== args.tokenIn.toLowerCase()) {
    throw new Error(`swapCalls: ${args.tokenIn} isn't the input side of the pool (zeroForOne ${args.zeroForOne})`);
  }
  return [
    approveCall(args.tokenIn, adapter, args.amountIn),
    createExecution({
      target: adapter,
      value: 0n,
      callData: encodeFunctionData({
        abi: jobSwapAdapterAbi,
        functionName: "swapExactIn",
        args: [args.poolKey, args.zeroForOne, args.amountIn, args.minOut, args.hookData ?? "0x"],
      }),
    }),
  ];
}

/** Deposit `amount` of `asset` into an ERC-4626 `vault` for `receiver` (the buyer): approve, then `deposit`. */
export function vaultDepositCalls(args: { vault: Address; asset: Address; amount: bigint; receiver: Address }): JobCall[] {
  return [
    approveCall(args.asset, args.vault, args.amount),
    createExecution({
      target: args.vault,
      value: 0n,
      callData: encodeFunctionData({ abi: demoVaultAbi, functionName: "deposit", args: [args.amount, args.receiver] }),
    }),
  ];
}

/**
 * Redeem `shares` of an ERC-4626 `vault` held by `owner` (the buyer), paying the assets to the
 * owner: `vault.redeem(shares, owner, owner)`. No approve needed (the owner is the caller).
 */
export const vaultRedeemCall = (args: { vault: Address; shares: bigint; owner: Address }): JobCall =>
  createExecution({
    target: args.vault,
    value: 0n,
    callData: encodeFunctionData({ abi: demoVaultAbi, functionName: "redeem", args: [args.shares, args.owner, args.owner] }),
  });
