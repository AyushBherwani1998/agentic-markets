"use client";

import { useId } from "react";
import { LogOnBrand, LogOnShell } from "@/components/retro/LogOnShell";
import { PixelIcon } from "@/components/retro/PixelIcon";
import { Window } from "@/components/retro/Window";
import { useBundlerStatus } from "@/hooks/useBuyerSmartAccount";
import { isEnsConfigured } from "@/lib/env";

export function MissingEnv() {
  const bundler = useBundlerStatus();
  const titleId = useId();

  const rows: { name: string; ok: boolean | undefined; note: string }[] = [
    {
      name: "NEXT_PUBLIC_PRIVY_APP_ID",
      ok: false,
      note: "Required for sign-in. Read at build time, so restart the dev server or rebuild after setting it.",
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
      note: "JobHook ENS registrar from the contracts deploy scripts. Needed to claim screen names.",
    },
  ];

  return (
    <LogOnShell
      left={<LogOnBrand prompt="JobHook can't start yet" />}
      right={
        <Window
          title="Setup needed"
          titleId={titleId}
          icon="question"
          className="w-full max-w-[520px]"
          bodyClassName="flex flex-col gap-3 p-4"
        >
          <p className="m-0 text-base leading-6">
            Copy <code className="font-mono text-base">apps/web/.env.example</code> to{" "}
            <code className="font-mono text-base">apps/web/.env.local</code>, fill in the values and
            restart the app.
          </p>
          <ul className="rt-inset m-0 flex list-none flex-col gap-3 p-3">
            {rows.map((row) => (
              <li key={row.name} className="flex gap-3">
                <span
                  aria-hidden
                  className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center text-white ${
                    row.ok ? "bg-go" : row.ok === false ? "bg-danger" : "bg-[#7a776c]"
                  }`}
                >
                  <PixelIcon
                    name={row.ok ? "check" : row.ok === false ? "cross" : "question"}
                    size={14}
                  />
                </span>
                <div className="min-w-0">
                  <code className="font-mono text-base break-all">{row.name}</code>
                  <span className="sr-only">
                    {row.ok ? " is set" : row.ok === false ? " is missing" : " status unknown"}
                  </span>
                  <p className="m-0 text-sm leading-5 text-ink-soft">{row.note}</p>
                </div>
              </li>
            ))}
          </ul>
          <p className="m-0 text-sm leading-5 text-ink-soft">
            Optional: <code className="font-mono text-sm">NEXT_PUBLIC_SEPOLIA_RPC_URL</code> (falls
            back to a public RPC) and <code className="font-mono text-sm">PIMLICO_SPONSORSHIP_POLICY_ID</code>.
          </p>
        </Window>
      }
      bottomRight="See the README for the Privy and Pimlico dashboard steps."
    />
  );
}
