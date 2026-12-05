"use client";

import { usePrivy } from "@privy-io/react-auth";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { encodeFunctionData } from "viem";
import { usePublicClient } from "wagmi";
import { buyerAvatarUri } from "@/lib/avatar";
import { chain } from "@/lib/chain";
import { dnsEncode, permissionedResolverAbi } from "@/lib/ens/claim-calls";
import { sendSponsoredCalls, type BuyerSmartAccount } from "@/lib/smart-account";

const avatarKey = (name: string | null) => ["ens-avatar", name] as const;

/**
 * The buyer's ENS `avatar` record compared with their generated picture.
 * `upToDate` is false for users who claimed their name before pictures existed.
 */
export function useEnsAvatar(name: string | null) {
  const publicClient = usePublicClient({ chainId: chain.id });
  const label = name?.split(".")[0] ?? "";
  const expected = label ? buyerAvatarUri(label) : null;
  const query = useQuery({
    queryKey: avatarKey(name),
    enabled: Boolean(publicClient && name),
    queryFn: () => publicClient!.getEnsText({ name: name!, key: "avatar" }),
  });
  return { ...query, expected, upToDate: query.data != null && query.data === expected };
}

/** Writes the generated picture to the buyer's `avatar` record in one sponsored user operation. */
export function useSetEnsAvatar(smartAccount: BuyerSmartAccount | undefined, name: string | null) {
  const { getAccessToken } = usePrivy();
  const publicClient = usePublicClient({ chainId: chain.id });
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async () => {
      if (!smartAccount || !publicClient || !name) throw new Error("Your account is still loading.");
      const resolver = await publicClient.getEnsResolver({ name });
      const value = buyerAvatarUri(name.split(".")[0]);
      await sendSponsoredCalls({
        smartAccount,
        publicClient,
        accessToken: await getAccessToken(),
        calls: [
          {
            to: resolver,
            value: 0n,
            data: encodeFunctionData({
              abi: permissionedResolverAbi,
              functionName: "setText",
              args: [dnsEncode(name), "avatar", value],
            }),
          },
        ],
      });
      return value;
    },
    onSuccess: (value) => queryClient.setQueryData(avatarKey(name), value),
  });
}
