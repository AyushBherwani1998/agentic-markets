// The sellers on JobMarket, read from the chain: every SellerRegistered event,
// then each seller's live state. The Bazaar lists these instead of a hard-coded list.

import { isAddressEqual, parseAbiItem, zeroAddress, type Address, type PublicClient } from "viem";
import { jobhookContracts, jobMarketAbi } from "./contracts.ts";
import { logWindows } from "./logs.ts";

const sellerRegistered = parseAbiItem(
  "event SellerRegistered(uint256 indexed agentId, address indexed account, string label, address resolver, address executorRegistry, uint128 bond)",
);

export type SellerOnChain = {
  name: string;
  agentId: bigint;
  account: Address;
  feeBps: number;
  /** Bond in the bond token's base units (USDC, 6 decimals). */
  bond: bigint;
  settledJobs: number;
  disputesLost: number;
  activeOrders: number;
  listed: boolean;
  delisted: boolean;
  /** Listed, not delisted or exiting, bond at least the minimum: takes new orders. */
  active: boolean;
};

/** Every seller currently registered on JobMarket (exited sellers are skipped). */
export async function readSellers(client: PublicClient): Promise<SellerOnChain[]> {
  const latest = await client.getBlockNumber();
  const logs = (
    await Promise.all(
      logWindows(latest).map((w) => client.getLogs({ address: jobhookContracts.jobMarket, event: sellerRegistered, ...w })),
    )
  ).flat();
  // One entry per agentId: a seller that exited and came back registers again.
  const agentIds = [...new Set(logs.map((l) => l.args.agentId!))];
  const market = { address: jobhookContracts.jobMarket, abi: jobMarketAbi } as const;
  const sellers = await Promise.all(
    agentIds.map(async (agentId) => {
      const [s, active] = await Promise.all([
        client.readContract({ ...market, functionName: "getSeller", args: [agentId] }),
        client.readContract({ ...market, functionName: "isSellerActive", args: [agentId] }),
      ]);
      if (isAddressEqual(s.account, zeroAddress)) return null; // exited
      return {
        name: `${s.label}.eth`,
        agentId,
        account: s.account,
        feeBps: s.feeBps,
        bond: s.bond,
        settledJobs: s.settledJobs,
        disputesLost: s.disputesLost,
        activeOrders: s.activeOrders,
        listed: s.listed,
        delisted: s.delisted,
        active,
      } satisfies SellerOnChain;
    }),
  );
  return sellers.filter((s): s is SellerOnChain => s !== null);
}
