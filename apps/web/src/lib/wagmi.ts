import { createConfig } from "@privy-io/wagmi";
import { http } from "wagmi";
import { sepolia } from "viem/chains";
import { publicEnv } from "./env";

// Sepolia only. Without NEXT_PUBLIC_SEPOLIA_RPC_URL viem falls back to the
// chain's public RPC, which is rate-limited but fine for local development.
export const wagmiConfig = createConfig({
  chains: [sepolia],
  ssr: true,
  transports: {
    [sepolia.id]: http(publicEnv.sepoliaRpcUrl),
  },
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
