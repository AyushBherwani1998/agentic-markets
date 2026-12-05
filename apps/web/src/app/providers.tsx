"use client";

import { PrivyProvider, type PrivyClientConfig } from "@privy-io/react-auth";
import { WagmiProvider } from "@privy-io/wagmi";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { sepolia } from "viem/chains";
import { isPrivyConfigured, publicEnv } from "@/lib/env";
import { wagmiConfig } from "@/lib/wagmi";

const privyConfig: PrivyClientConfig = {
  loginMethods: ["email", "google", "twitter", "discord"],
  appearance: {
    theme: "light",
    accentColor: "#8b2f23",
    walletChainType: "ethereum-only",
    showWalletLoginFirst: false,
  },
  embeddedWallets: {
    ethereum: { createOnLogin: "users-without-wallets" },
    // Silent signing: the embedded wallet signs user operations and (later)
    // ERC-7710 delegations built by this app without confirmation modals.
    // The app must show what is being signed before the user clicks.
    showWalletUIs: false,
  },
  defaultChain: sepolia,
  supportedChains: [sepolia],
};

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());

  if (!isPrivyConfigured) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  }

  return (
    <PrivyProvider
      appId={publicEnv.privyAppId}
      clientId={publicEnv.privyClientId}
      config={privyConfig}
    >
      <QueryClientProvider client={queryClient}>
        <WagmiProvider
          config={wagmiConfig}
          setActiveWalletForWagmi={({ wallets }) =>
            wallets.find((wallet) => wallet.walletClientType === "privy")
          }
        >
          {children}
        </WagmiProvider>
      </QueryClientProvider>
    </PrivyProvider>
  );
}
