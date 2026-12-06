import { demoVaultAbi, erc20Abi, type SellerContracts } from "@jobhook/seller-sdk";
import { vaultDepositCalls, vaultRedeemCall, type JobCall, type Strategy } from "@jobhook/seller-sdk/agent";
import { formatUnits, isAddressEqual, type Address, type PublicClient } from "viem";

/**
 * One ERC-4626 vault and what the strategy compares. `apyBps` is DemoVault's advertised rate;
 * null for a vault that doesn't answer `apyBps()` (unknown: never picked, never moved out of).
 */
export type VaultInfo = { vault: Address; name: string; asset: Address; apyBps: number | null };

/**
 * The vaults to consider: the configured list (JOBHOOK_VAULTS, DemoVaultA/B from the deployment).
 * There is no on-chain registry: any ERC-4626 vault may be used, and JobMarketEnforcer values the
 * buyer's shares in every call target whose `asset()` is the order's asset. Vaults that don't
 * answer `asset()` are left out; a vault without `apyBps()` gets `unknownApyBps` (default null).
 */
export async function readVaults(
  client: PublicClient,
  contracts: Pick<SellerContracts, "demoVaults">,
  { unknownApyBps = null }: { unknownApyBps?: number | null } = {},
): Promise<VaultInfo[]> {
  const infos = await Promise.all(
    (contracts.demoVaults ?? []).map(async (vault): Promise<VaultInfo | null> => {
      const v = { address: vault, abi: demoVaultAbi } as const;
      try {
        const [asset, name, apyBps] = await Promise.all([
          client.readContract({ ...v, functionName: "asset" }),
          client.readContract({ ...v, functionName: "name" }).catch(() => vault),
          client.readContract({ ...v, functionName: "apyBps" }).then(Number, () => unknownApyBps),
        ]);
        return { vault, name, asset, apyBps };
      } catch {
        return null;
      }
    }),
  );
  return infos.filter((x): x is VaultInfo => x !== null);
}

type Rated = VaultInfo & { apyBps: number };

/** The vault for `asset` with the highest known rate (the first listed wins a tie), and the runner-up. */
export function pickVault(vaults: readonly VaultInfo[], asset: Address): { best: Rated; next?: Rated } | null {
  const ranked = vaults
    .filter((v): v is Rated => v.apyBps !== null && isAddressEqual(v.asset, asset))
    .sort((a, b) => b.apyBps - a.apyBps);
  return ranked.length ? { best: ranked[0], next: ranked[1] } : null;
}

export const formatApy = (bps: number | null) => (bps === null ? "rate unknown" : `${(bps / 100).toFixed(2)}%`);

export type BestYieldOptions = {
  /** Refuse orders with less time than this left (seconds). */
  minSeconds?: bigint;
  /** Override the vault reader (tests). */
  vaults?: (client: PublicClient, contracts: SellerContracts) => Promise<VaultInfo[]>;
  /** Mandates: move the position when the best vault pays at least this much more (default 50 bps). */
  rebalanceBps?: number;
  /** Mandates: don't top up with less than this (asset units; default 0.01 of the asset). */
  minDeposit?: bigint;
};

/** A vault position of the buyer: shares and what redeeming them all pays now. */
type Position = VaultInfo & { shares: bigint; assets: bigint };

async function assetMeta(client: PublicClient, asset: Address) {
  const [symbol, decimals] = await Promise.all([
    client.readContract({ address: asset, abi: erc20Abi, functionName: "symbol" }).catch(() => "tokens"),
    client.readContract({ address: asset, abi: erc20Abi, functionName: "decimals" }).catch(() => 6),
  ]);
  return { symbol, decimals: Number(decimals) };
}

/**
 * Best yield.
 *
 * One-off orders (outcome 1, VaultValue): picks the vault with the highest `apyBps()` whose
 * `asset()` is the order's tokenOut, and deposits `amountIn` with the buyer as receiver. The
 * enforcer proves the outcome: the buyer's value in the vaults the execution calls must rise by
 * at least `minAmountOut`.
 *
 * Mandates (`manage`): keeps the buyer's position, up to the mandate's `cap`, in the best vault.
 *   - Rebalance: a vault other than the best that holds shares, paying at least `rebalanceBps`
 *     less, is emptied (`redeem(shares, buyer, buyer)`) and what it pays is deposited in the best.
 *   - Top up: idle asset is deposited in the best vault until the managed position (every
 *     configured vault, valued at `previewRedeem`) reaches `cap`. The contract caps each run's
 *     outflow at `cap`; this keeps the whole position at most `cap`.
 *   Both go in one batch (one run); with nothing to do it returns null.
 */
export function bestYield({ minSeconds = 120n, vaults = readVaults, rebalanceBps = 50, minDeposit }: BestYieldOptions = {}): Strategy {
  return {
    name: "best-yield",
    outcomes: [1],
    services: ["yield"],
    async accept({ terms }, { now, publicClient, contracts }) {
      if (terms.deadline - now < minSeconds) return `the deadline is less than ${minSeconds}s away`;
      if (!isAddressEqual(terms.tokenIn, terms.tokenOut)) return "tokenIn must be the vaults' asset (tokenOut): this agent deposits, it doesn't swap";
      if (terms.minAmountOut > terms.amountIn) return "minAmountOut is above amountIn: a deposit can't add more value than it puts in";
      if (!pickVault(await vaults(publicClient, contracts), terms.tokenOut)) return `no configured vault with a known rate takes ${terms.tokenOut}`;
    },
    async decide(order, market) {
      const { tokenOut: asset, amountIn } = order.terms;
      const pick = pickVault(await vaults(market.publicClient, market.contracts), asset);
      if (!pick) return { fill: false, note: "no configured vault for this asset" };
      const { best, next } = pick;
      const { symbol, decimals } = await assetMeta(market.publicClient, asset);
      const vs = next ? ` vs ${next.name} ${formatApy(next.apyBps)}` : "";
      return {
        fill: true,
        note: `${best.name} ${formatApy(best.apyBps)}${vs}: depositing ${formatUnits(amountIn, decimals)} ${symbol}`,
        calls: vaultDepositCalls({ vault: best.vault, asset, amount: amountIn, receiver: order.buyer }),
      };
    },

    async acceptMandate(m, { publicClient, contracts }) {
      if (!pickVault(await vaults(publicClient, contracts), m.asset)) return `no configured vault with a known rate takes ${m.asset}`;
    },
    async manage(m, ctx) {
      const client = ctx.publicClient;
      const list = (await vaults(client, ctx.contracts)).filter((v) => isAddressEqual(v.asset, m.asset));
      const pick = pickVault(list, m.asset);
      if (!pick) {
        ctx.note("no configured vault with a known rate for this asset");
        return null;
      }
      const { best } = pick;
      const { symbol, decimals } = await assetMeta(client, m.asset);
      const fmt = (x: bigint) => `${formatUnits(x, decimals)} ${symbol}`;
      const positions: Position[] = await Promise.all(
        list.map(async (v) => {
          const shares = await client.readContract({ address: v.vault, abi: demoVaultAbi, functionName: "balanceOf", args: [m.buyer] });
          const assets = shares === 0n ? 0n : await client.readContract({ address: v.vault, abi: demoVaultAbi, functionName: "previewRedeem", args: [shares] });
          return { ...v, shares, assets };
        }),
      );
      const idle = await client.readContract({ address: m.asset, abi: erc20Abi, functionName: "balanceOf", args: [m.buyer] });

      const movers = positions.filter(
        (p) => !isAddressEqual(p.vault, best.vault) && p.shares > 0n && p.apyBps !== null && best.apyBps - p.apyBps >= rebalanceBps,
      );
      const moved = movers.reduce((s, p) => s + p.assets, 0n);
      const managed = positions.reduce((s, p) => s + p.assets, 0n);
      const room = m.cap > managed ? m.cap - managed : 0n;
      const floor = minDeposit ?? 10n ** BigInt(Math.max(decimals - 2, 0));
      let topUp = idle < room ? idle : room;
      if (topUp < floor) topUp = 0n;

      if (!movers.length && topUp === 0n) {
        const holding = positions.filter((p) => p.shares > 0n).map((p) => `${p.name} ${formatApy(p.apyBps)}`).join(", ");
        ctx.note(holding ? `holding in ${holding}; best is ${best.name} ${formatApy(best.apyBps)}` : `nothing to deposit (idle ${fmt(idle)})`);
        return null;
      }
      const calls: JobCall[] = movers.map((p) => vaultRedeemCall({ vault: p.vault, shares: p.shares, owner: m.buyer }));
      calls.push(...vaultDepositCalls({ vault: best.vault, asset: m.asset, amount: moved + topUp, receiver: m.buyer }));
      const parts = [
        ...movers.map((p) => `moving ${fmt(p.assets)} from ${p.name} ${formatApy(p.apyBps)}`),
        ...(topUp > 0n ? [`depositing ${fmt(topUp)}`] : []),
      ];
      ctx.note(`${parts.join(", ")} into ${best.name} ${formatApy(best.apyBps)} (position up to ${fmt(m.cap)})`);
      return calls;
    },
    pollMs: 15_000,
  };
}
