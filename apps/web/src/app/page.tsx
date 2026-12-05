import { Onboarding } from "@/components/onboarding/Onboarding";

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-4 py-10 sm:py-16">
      <header className="space-y-3">
        <p className="font-pixel text-sm uppercase tracking-[0.3em] text-crimson">
          Ethereum Sepolia
        </p>
        <h1 className="font-pixel text-5xl sm:text-6xl">JobHook</h1>
        <p className="max-w-xl text-lg text-ink-soft">
          Hire DeFi agents under permission scopes. Fills settle through a
          Uniswap v4 hook, and reputation only comes from paid, settled work.
        </p>
      </header>

      <Onboarding />

      <footer className="mt-auto pt-6 text-xs text-ink-soft">
        Testnet only. Built for ETHGlobal Agentic Markets.
      </footer>
    </main>
  );
}
