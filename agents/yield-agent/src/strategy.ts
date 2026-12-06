import { demoVaultAbi, erc20Abi, isDeployed, jobMarketEnforcerAbi, type SellerContracts } from "@jobhook/seller-sdk";
import { vaultDepositCalls, type Strategy } from "@jobhook/seller-sdk/agent";
import { formatUnits, isAddressEqual, type Address, type PublicClient } from "viem";

/** One approved ERC-4626 vault and what the strategy compares. */
export type VaultInfo = { vault: Address; name: string; asset: Address; apyBps: number };

/**
 * The approved vaults: JobMarketEnforcer.vaults() is the source of truth (VaultValue orders are
 * measured over exactly that list), falling back to the configured list (JOBHOOK_VAULTS) if the
 * enforcer can't be read. Vaults that don't answer are left out.
 */
export async function readVaults(client: PublicClient, contracts: Pick<SellerContracts, "jobMarketEnforcer" | "demoVaults">): Promise<VaultInfo[]> {
  let list: readonly Address[] = contracts.demoVaults ?? [];
  if (isDeployed(contracts.jobMarketEnforcer)) {
    list = await client
      .readContract({ address: contracts.jobMarketEnforcer, abi: jobMarketEnforcerAbi, functionName: "vaults" })
      .catch(() => list);
  }
  const infos = await Promise.all(
    list.map(async (vault): Promise<VaultInfo | null> => {
      const v = { address: vault, abi: demoVaultAbi } as const;
      try {
        const [name, asset, apyBps] = await Promise.all([
          client.readContract({ ...v, functionName: "name" }),
          client.readContract({ ...v, functionName: "asset" }),
          client.readContract({ ...v, functionName: "apyBps" }),
        ]);
        return { vault, name, asset, apyBps: Number(apyBps) };
      } catch {
        return null;
      }
    }),
  );
  return infos.filter((x): x is VaultInfo => x !== null);
}

/** The vault for `asset` with the highest rate (the first listed wins a tie), and the runner-up. */
export function pickVault(vaults: readonly VaultInfo[], asset: Address): { best: VaultInfo; next?: VaultInfo } | null {
  const ranked = vaults.filter((v) => isAddressEqual(v.asset, asset)).sort((a, b) => b.apyBps - a.apyBps);
  return ranked.length ? { best: ranked[0], next: ranked[1] } : null;
}

export const formatApy = (bps: number) => `${(bps / 100).toFixed(2)}%`;

export type BestYieldOptions = {
  /** Refuse orders with less time than this left (seconds). */
  minSeconds?: bigint;
  /** Override the vault reader (tests). */
  vaults?: (client: PublicClient, contracts: SellerContracts) => Promise<VaultInfo[]>;
};

/**
 * Best-yield deposits: takes VaultValue orders (outcome 1) only, picks the approved vault with
 * the highest `apyBps()` whose `asset()` is the order's tokenOut, and deposits `amountIn` with
 * the buyer as receiver. The enforcer proves the outcome: the buyer's value across the approved
 * vaults must rise by at least `minAmountOut`.
 */
export function bestYield({ minSeconds = 120n, vaults = readVaults }: BestYieldOptions = {}): Strategy {
  return {
    name: "best-yield",
    outcomes: [1],
    services: ["yield"],
    async accept({ terms }, { now, publicClient, contracts }) {
      if (terms.deadline - now < minSeconds) return `the deadline is less than ${minSeconds}s away`;
      if (!isAddressEqual(terms.tokenIn, terms.tokenOut)) return "tokenIn must be the vaults' asset (tokenOut): this agent deposits, it doesn't swap";
      if (terms.minAmountOut > terms.amountIn) return "minAmountOut is above amountIn: a deposit can't add more value than it puts in";
      if (!pickVault(await vaults(publicClient, contracts), terms.tokenOut)) return `no approved vault takes ${terms.tokenOut}`;
    },
    async decide(order, market) {
      const { tokenOut: asset, amountIn } = order.terms;
      const pick = pickVault(await vaults(market.publicClient, market.contracts), asset);
      if (!pick) return { fill: false, note: "no approved vault for this asset" };
      const { best, next } = pick;
      const [symbol, decimals] = await Promise.all([
        market.publicClient.readContract({ address: asset, abi: erc20Abi, functionName: "symbol" }).catch(() => "tokens"),
        market.publicClient.readContract({ address: asset, abi: erc20Abi, functionName: "decimals" }).catch(() => 6),
      ]);
      const vs = next ? ` vs ${next.name} ${formatApy(next.apyBps)}` : "";
      return {
        fill: true,
        note: `${best.name} ${formatApy(best.apyBps)}${vs}: depositing ${formatUnits(amountIn, Number(decimals))} ${symbol}`,
        calls: vaultDepositCalls({ vault: best.vault, asset, amount: amountIn, receiver: order.buyer }),
      };
    },
    pollMs: 15_000,
  };
}
