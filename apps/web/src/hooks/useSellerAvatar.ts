"use client";

import { useQuery } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import { sellerAvatarUri, sellerOwnImage } from "@/lib/avatar";
import { chain } from "@/lib/chain";

/** `fairfill` and `fairfill.eth` both mean the seller name `fairfill.eth`. */
export const sellerEnsName = (name: string) => {
  const n = name.trim().toLowerCase();
  return n.includes(".") ? n : `${n}.eth`;
};

/**
 * A seller's picture: the blockie of its address (what MetaMask shows for it), for every seller.
 * Its ENS `avatar` record is used only when it's the seller's own image (`https://` or `ipfs://`);
 * generated `data:` pictures from older onboarding (robots) are replaced by the blockie. Until the
 * name resolves, the blockie of the name. Cached per name for the session.
 */
export function useSellerAvatar(name: string) {
  const publicClient = usePublicClient({ chainId: chain.id });
  const ensName = sellerEnsName(name);
  const query = useQuery({
    queryKey: ["seller-avatar", ensName],
    enabled: Boolean(publicClient && name),
    staleTime: 60 * 60_000,
    retry: 1,
    queryFn: async () => {
      const [record, address] = await Promise.all([
        publicClient!.getEnsText({ name: ensName, key: "avatar" }).catch(() => null),
        publicClient!.getEnsAddress({ name: ensName }).catch(() => null),
      ]);
      return { record: record ?? null, address: address ?? null };
    },
  });
  const own = sellerOwnImage(query.data?.record);
  const fallback = sellerAvatarUri(query.data?.address ?? ensName);
  return { src: own ?? fallback, fallback, fromRecord: own != null, ...query };
}
