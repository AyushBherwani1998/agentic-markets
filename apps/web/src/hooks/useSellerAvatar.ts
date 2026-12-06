"use client";

import { useQuery } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import { avatarImageUrl, sellerAvatarUri } from "@/lib/avatar";
import { chain } from "@/lib/chain";

/** `fairfill` and `fairfill.eth` both mean the seller name `fairfill.eth`. */
export const sellerEnsName = (name: string) => {
  const n = name.trim().toLowerCase();
  return n.includes(".") ? n : `${n}.eth`;
};

/**
 * A seller's picture: its ENS `avatar` record (written at onboarding, ENSIP-12) when it has a
 * loadable one, otherwise the blockie of the address its name resolves to (the blockie of the name
 * until then). Cached per name for the session.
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
  const fromRecord = avatarImageUrl(query.data?.record);
  const fallback = sellerAvatarUri(query.data?.address ?? ensName);
  return { src: fromRecord ?? fallback, fallback, fromRecord: fromRecord != null, ...query };
}
