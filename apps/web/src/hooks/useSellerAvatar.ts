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
 * loadable one, otherwise the robot generated from its name. Cached per name for the session.
 */
export function useSellerAvatar(name: string) {
  const publicClient = usePublicClient({ chainId: chain.id });
  const ensName = sellerEnsName(name);
  const query = useQuery({
    queryKey: ["seller-avatar", ensName],
    enabled: Boolean(publicClient && name),
    staleTime: 60 * 60_000,
    retry: 1,
    queryFn: async () => (await publicClient!.getEnsText({ name: ensName, key: "avatar" })) ?? null,
  });
  const fromRecord = avatarImageUrl(query.data);
  return { src: fromRecord ?? sellerAvatarUri(ensName), fromRecord: fromRecord != null, ...query };
}
