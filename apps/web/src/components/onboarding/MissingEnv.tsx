"use client";

import { useBundlerStatus } from "@/hooks/useBuyerSmartAccount";
import { isEnsConfigured } from "@/lib/env";
import { Notice } from "../ui";

export function MissingEnv() {
  const bundler = useBundlerStatus();

  const rows: { name: string; ok: boolean | undefined; note: string }[] = [
    {
      name: "NEXT_PUBLIC_PRIVY_APP_ID",
      ok: false,
      note: "Required for login. Read at build time, so restart the dev server or rebuild after setting it.",
    },
    {
      name: "PIMLICO_API_KEY",
      ok: bundler.data?.bundlerConfigured,
      note: "Server-only. Sponsors the gas of the sign-up transaction.",
    },
    {
      name: "PRIVY_APP_SECRET",
      ok: bundler.data?.authConfigured,
      note: "Server-only. Verifies Privy access tokens before sponsoring gas; required in production.",
    },
    {
      name: "NEXT_PUBLIC_ENS_SUBNAME_REGISTRAR",
      ok: isEnsConfigured,
      note: "JobHook ENS registrar from the contracts deploy scripts. Needed to claim usernames.",
    },
  ];

  return (
    <section className="pixel-border bg-parchment-dark/60 p-5 sm:p-6">
      <h2 className="font-pixel mb-3 text-2xl">The gates are closed</h2>
      <p className="mb-4">
        JobHook needs a few environment variables before buyers can sign in.
        Copy <code className="font-mono">apps/web/.env.example</code> to{" "}
        <code className="font-mono">apps/web/.env.local</code>, fill in the
        values and restart the app. See the README for the Privy and Pimlico
        dashboard steps.
      </p>
      <ul className="mb-4 space-y-2">
        {rows.map((row) => (
          <li key={row.name} className="flex gap-3">
            <span
              aria-hidden
              className={`font-pixel w-6 shrink-0 text-center ${
                row.ok ? "text-moss" : row.ok === false ? "text-crimson" : "text-stone"
              }`}
            >
              {row.ok ? "✓" : row.ok === false ? "✗" : "?"}
            </span>
            <div>
              <code className="font-mono font-semibold">{row.name}</code>
              <span className="sr-only">{row.ok ? " set" : " missing"}</span>
              <p className="text-sm text-ink-soft">{row.note}</p>
            </div>
          </li>
        ))}
      </ul>
      <Notice>
        Optional: <code className="font-mono">NEXT_PUBLIC_SEPOLIA_RPC_URL</code>{" "}
        (falls back to a public Sepolia RPC) and{" "}
        <code className="font-mono">PIMLICO_SPONSORSHIP_POLICY_ID</code>.
      </Notice>
    </section>
  );
}
