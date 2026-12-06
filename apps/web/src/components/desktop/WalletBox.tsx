"use client";

import type { Address } from "viem";
import { useMandateClaimable } from "@/hooks/useBuyerMandates";
import { useClaimable } from "@/hooks/useBuyerOrders";
import { useWallet } from "@/hooks/useWallet";
import { formatAmount, TOKENS } from "@/lib/bazaar";
import { etherscanAddress, shortAddress } from "@/lib/chain";

/**
 * The buyer's smart account: its address (linked to Etherscan), ETH, USDC and WETH, the USDC value of
 * its vault positions (where yield jobs put it), and refunds waiting to be claimed. Refreshes every
 * 15 seconds, so a fill or a deposit shows up here.
 */
export function WalletBox({ account }: { account?: Address }) {
  const wallet = useWallet(account);
  const refund = (useClaimable(account).data ?? 0n) + (useMandateClaimable(account).data ?? 0n);
  if (!account) return null;
  const w = wallet.data;
  const inVaults = w?.vaults.reduce((s, v) => s + v.value, 0n) ?? 0n;

  return (
    <section aria-label="Your wallet" className="rt-inset flex flex-col gap-2 p-3 text-sm">
      <a
        href={etherscanAddress(account)}
        target="_blank"
        rel="noopener noreferrer"
        title={`${account} on Etherscan`}
        className="self-start font-mono text-[#0b3fb5] underline-offset-2 hover:underline"
      >
        {shortAddress(account)}
      </a>

      {wallet.isPending ? (
        <p className="m-0 text-ink-soft">Reading your balances…</p>
      ) : wallet.isError ? (
        <p className="m-0 text-ink-soft">Couldn&apos;t read your balances; retrying.</p>
      ) : w ? (
        <>
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <Row label="USDC" value={formatAmount(w.usdc, TOKENS.USDC)} />
            <Row label="ETH" value={formatAmount(w.eth, TOKENS.ETH)} />
            {w.weth > 0n ? <Row label="WETH" value={formatAmount(w.weth, TOKENS.WETH)} /> : null}
          </dl>
          <div className="flex flex-col gap-1 border-t border-[#e3e0d2] pt-2">
            <span className="text-xs text-ink-soft">
              In vaults · {w.vaults.length ? formatAmount(inVaults, TOKENS.USDC) : "nothing yet"}
            </span>
            {w.vaults.length ? (
              <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                {w.vaults.map((v) => (
                  <Row
                    key={v.vault}
                    label={v.name}
                    value={formatAmount(v.value, TOKENS.USDC)}
                    hint={v.apyBps === null ? undefined : `${(v.apyBps / 100).toFixed(2)}%`}
                    href={etherscanAddress(v.vault)}
                  />
                ))}
              </dl>
            ) : null}
          </div>
          {refund > 0n ? (
            <p className="m-0 border-t border-[#e3e0d2] pt-2 text-xs leading-4 text-ink">
              {formatAmount(refund, TOKENS.USDC)} in refunds to claim: open the agent and use Claim refund.
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function Row({ label, value, hint, href }: { label: string; value: string; hint?: string; href?: string }) {
  return (
    <>
      <dt className="truncate text-ink-soft">
        {href ? (
          <a href={href} target="_blank" rel="noopener noreferrer" className="underline-offset-2 hover:underline">
            {label}
          </a>
        ) : (
          label
        )}
      </dt>
      <dd className="m-0 text-right font-mono text-ink">
        {value}
        {hint ? <span className="ml-1 font-sans text-xs text-ink-soft">{hint}</span> : null}
      </dd>
    </>
  );
}
