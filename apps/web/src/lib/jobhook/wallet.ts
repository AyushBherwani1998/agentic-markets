// The buyer's smart account on Sepolia: what it holds (ETH, USDC, WETH) and what it has in the
// vaults the app knows (USDC value of its shares). Shown on the desktop so a buyer can see a swap
// or a vault deposit land without leaving the app.

import type { Address, PublicClient } from "viem";
import { TOKENS } from "../bazaar.ts";
import { DEMO_VAULTS, demoVaultAbi, erc20Abi } from "./contracts.ts";

export type VaultPosition = {
  vault: Address;
  name: string;
  /** USDC units the buyer's shares are worth now. */
  value: bigint;
  /** The vault's advertised or live rate in basis points, when it reports one. */
  apyBps: number | null;
};

export type WalletView = { eth: bigint; usdc: bigint; weth: bigint; vaults: VaultPosition[] };

/** Balances and vault positions; vaults the buyer has no shares in are left out. */
export async function readWallet(client: PublicClient, account: Address, vaults: Address[] = DEMO_VAULTS): Promise<WalletView> {
  const [eth, usdc, weth, positions] = await Promise.all([
    client.getBalance({ address: account }),
    client.readContract({ address: TOKENS.USDC.address, abi: erc20Abi, functionName: "balanceOf", args: [account] }),
    client.readContract({ address: TOKENS.WETH.address, abi: erc20Abi, functionName: "balanceOf", args: [account] }),
    Promise.all(
      vaults.map(async (vault): Promise<VaultPosition | null> => {
        const v = { address: vault, abi: demoVaultAbi } as const;
        const shares = await client.readContract({ ...v, functionName: "balanceOf", args: [account] }).catch(() => 0n);
        if (shares === 0n) return null;
        const [value, name, apy] = await Promise.all([
          client.readContract({ ...v, functionName: "convertToAssets", args: [shares] }),
          client.readContract({ ...v, functionName: "name" }).catch(() => vault),
          client.readContract({ ...v, functionName: "apyBps" }).then(Number, () => null),
        ]);
        return { vault, name: shortVaultName(name), value, apyBps: apy };
      }),
    ),
  ]);
  return { eth, usdc, weth, vaults: positions.filter((p): p is VaultPosition => p !== null) };
}

/** "JobHook Compound USDC (testnet)" → "Compound USDC"; "JobHook Demo Vault A (testnet)" → "Demo Vault A". */
export function shortVaultName(name: string): string {
  return name.replace(/^JobHook\s+/i, "").replace(/\s*\(testnet\)\s*$/i, "").trim() || name;
}
