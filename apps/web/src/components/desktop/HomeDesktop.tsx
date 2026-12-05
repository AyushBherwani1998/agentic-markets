"use client";

import { useEffect, useId, useState } from "react";
import { Bazaar } from "@/components/bazaar/Bazaar";
import { useEnsAvatar, useSetEnsAvatar } from "@/hooks/useEnsAvatar";
import type { BuyerSmartAccount } from "@/lib/smart-account";
import { PixelIcon } from "@/components/retro/PixelIcon";
import { NoteAvatar } from "@/components/retro/Tile";
import { Window } from "@/components/retro/Window";
import { useClickSounds } from "@/components/sound/ClickSounds";
import { ensAppName } from "@/lib/chain";

function useClock() {
  const [now, setNow] = useState<string | null>(null);
  useEffect(() => {
    const fmt = () =>
      new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const first = setTimeout(() => setNow(fmt()), 0);
    const timer = setInterval(() => setNow(fmt()), 15_000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, []);
  return now;
}

/** Wallpaper: stepped sky bands, pixel clouds and two rows of hills. */
function Wallpaper() {
  return (
    <svg
      aria-hidden
      className="absolute inset-0 h-full w-full"
      viewBox="0 0 320 190"
      preserveAspectRatio="none"
      shapeRendering="crispEdges"
    >
      <rect x="0" y="0" width="320" height="40" fill="#3384e0" />
      <rect x="0" y="40" width="320" height="30" fill="#4f98ea" />
      <rect x="0" y="70" width="320" height="25" fill="#6cadf0" />
      <rect x="0" y="95" width="320" height="30" fill="#93c6f5" />
      <rect x="30" y="26" width="34" height="6" fill="#fff" />
      <rect x="36" y="22" width="20" height="4" fill="#fff" />
      <rect x="150" y="48" width="40" height="6" fill="#fff" />
      <rect x="158" y="44" width="22" height="4" fill="#fff" />
      <rect x="248" y="18" width="28" height="5" fill="#fff" />
      <rect x="0" y="118" width="40" height="72" fill="#5aa83a" />
      <rect x="40" y="112" width="40" height="78" fill="#5aa83a" />
      <rect x="80" y="108" width="50" height="82" fill="#5aa83a" />
      <rect x="130" y="110" width="40" height="80" fill="#5aa83a" />
      <rect x="170" y="116" width="40" height="74" fill="#5aa83a" />
      <rect x="210" y="124" width="50" height="66" fill="#5aa83a" />
      <rect x="260" y="130" width="60" height="60" fill="#5aa83a" />
      <rect x="0" y="146" width="60" height="44" fill="#3f8a2a" />
      <rect x="60" y="140" width="60" height="50" fill="#3f8a2a" />
      <rect x="120" y="150" width="70" height="40" fill="#3f8a2a" />
      <rect x="190" y="144" width="70" height="46" fill="#3f8a2a" />
      <rect x="260" y="138" width="60" height="52" fill="#3f8a2a" />
    </svg>
  );
}

/**
 * Placeholder desktop after onboarding: wallpaper, an (empty) Agent List with
 * the user's name card, a welcome balloon and the taskbar. Agents come later.
 */
export function HomeDesktop({
  name,
  verified,
  onLogOff,
  smartAccount,
}: {
  name: string;
  verified: boolean;
  onLogOff: () => void;
  smartAccount?: BuyerSmartAccount;
}) {
  const ensAvatar = useEnsAvatar(name);
  const setAvatar = useSetEnsAvatar(smartAccount, name);
  const clock = useClock();
  const { muted, toggleMuted } = useClickSounds();
  const [startOpen, setStartOpen] = useState(false);
  const [balloon, setBalloon] = useState(true);
  const listTitleId = useId();
  const menuId = useId();

  return (
    <div className="relative flex min-h-dvh w-full flex-col overflow-hidden bg-[#3a8ee6] text-ink">
      <Wallpaper />

      <div className="relative flex flex-1 flex-col gap-4 p-3 pb-16 md:h-dvh md:flex-row md:items-stretch md:p-4 md:pb-16">
        <Bazaar className="order-first w-full flex-1 md:order-none md:min-w-0" />
        <Window
          title="Agent List"
          titleId={listTitleId}
          icon="robot"
          className="w-full md:order-first md:w-[300px] md:shrink-0"
          bodyClassName="flex flex-col gap-3 p-3"
        >
          <div className="flex items-center gap-3 bg-[#0b3fb5] p-3 text-white">
            <NoteAvatar label={name.split(".")[0]} size={64} />
            <div className="flex min-w-0 flex-col gap-1">
              <strong className="text-base break-all">{name}</strong>
              <span className="text-sm text-[#a8f0b0]">● Online</span>
            </div>
          </div>
          <div className="rt-inset flex min-h-[220px] flex-col items-center justify-center gap-3 p-4 text-center">
            <PixelIcon name="robot" size={48} className="text-[#a7a49a]" />
            <p className="m-0 text-base leading-6 text-ink">No agents yet.</p>
            <p className="m-0 text-sm leading-5 text-ink-soft">
              Agents you hire show up here with what they&apos;re doing right now.
            </p>
          </div>
          <p className="m-0 text-sm leading-5 text-ink">
            Tip: tell the Bazaar the swap you want, like &ldquo;swap 1 ETH to USDC at 3,200 within 24 hours&rdquo;.
          </p>
        </Window>
      </div>

      {balloon ? (
        <div
          role="status"
          className="absolute right-3 bottom-[60px] left-3 z-10 flex gap-3 border-2 border-[#1d1d1d] bg-[#ffffe1] p-3 text-ink shadow-[4px_4px_0_rgba(0,0,0,.35)] sm:left-auto sm:w-[340px]"
        >
          <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center bg-go text-white">
            <PixelIcon name="check" size={18} />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1 text-base leading-5">
            <strong className="break-all">Welcome, {name}</strong>
            <span className="text-sm">
              {verified ? "✓ Verified on ENS both ways. " : "Your name is set up. "}
              <a
                href={ensAppName(name)}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#0b3fb5] underline"
              >
                View on ENS
              </a>
            </span>
          </div>
          <button
            type="button"
            aria-label="Close notification"
            onClick={() => setBalloon(false)}
            className="grid h-11 w-11 shrink-0 place-items-center self-start bg-transparent text-ink"
          >
            <PixelIcon name="close" size={12} />
          </button>
        </div>
      ) : null}

      {startOpen ? (
        <div
          id={menuId}
          className="absolute bottom-[44px] left-0 z-20 w-[260px] border-[3px] border-[#0b3fb5] bg-window shadow-[4px_4px_0_rgba(0,0,0,.35)]"
        >
          <div className="flex items-center gap-3 bg-titlebar p-3 text-white">
            <NoteAvatar label={name.split(".")[0]} size={44} />
            <strong className="text-base break-all">{name}</strong>
          </div>
          <div className="flex flex-col p-1">
            {ensAvatar.isSuccess && !ensAvatar.upToDate ? (
              <button
                type="button"
                onClick={() => setAvatar.mutate()}
                disabled={setAvatar.isPending || !smartAccount}
                className="flex min-h-11 items-center gap-3 px-3 text-left text-base text-ink hover:bg-[#dbe6fb] disabled:opacity-60"
              >
                <NoteAvatar label={name.split(".")[0]} size={22} />
                {setAvatar.isPending ? "Saving your ENS picture…" : "Set as my ENS picture"}
              </button>
            ) : null}
            {ensAvatar.upToDate ? (
              <span className="flex min-h-11 items-center gap-3 px-3 text-base text-ok-ink">
                <PixelIcon name="check" size={18} />
                ENS picture is set
              </span>
            ) : null}
            {setAvatar.isError ? (
              <span role="alert" className="px-3 pb-2 text-sm leading-5 text-bad-ink">
                Couldn&apos;t save it: {setAvatar.error.message}
              </span>
            ) : null}
            <button
              type="button"
              onClick={toggleMuted}
              className="flex min-h-11 items-center gap-3 px-3 text-left text-base text-ink hover:bg-[#dbe6fb]"
            >
              <PixelIcon name={muted ? "mute" : "speaker"} size={18} />
              {muted ? "Turn click sounds on" : "Turn click sounds off"}
            </button>
            <button
              type="button"
              onClick={onLogOff}
              className="flex min-h-11 items-center gap-3 px-3 text-left text-base text-ink hover:bg-[#dbe6fb]"
            >
              <span className="grid h-6 w-6 place-items-center bg-danger-close text-white">
                <PixelIcon name="power" size={14} />
              </span>
              Log off
            </button>
          </div>
        </div>
      ) : null}

      <nav
        aria-label="Taskbar"
        className="absolute right-0 bottom-0 left-0 z-20 flex h-11 items-center gap-2 bg-taskbar shadow-[inset_0_3px_0_#4f82ee]"
      >
        <button
          type="button"
          aria-expanded={startOpen}
          aria-controls={menuId}
          onClick={() => setStartOpen((v) => !v)}
          className="rt-press flex h-11 items-center gap-2 border-r-[3px] border-go-lo bg-go px-4 text-xl font-bold text-white shadow-[inset_0_3px_0_var(--color-go-hi)]"
        >
          <PixelIcon name="logo" size={20} />
          JobHook
        </button>
        <span className="hidden h-8 min-w-[140px] items-center border-2 border-[#0b3fb5] bg-[#3d7bf0] px-3 text-base text-white sm:flex">
          Agent List
        </span>
        <span className="hidden h-8 min-w-[180px] items-center border-2 border-[#0b3fb5] bg-[#1e4fbf] px-3 text-base text-white sm:flex">
          Bazaar · find an agent
        </span>
        <span className="flex-1" />
        <div className="flex h-11 items-center gap-3 bg-tray px-3 text-base text-white shadow-[inset_3px_0_0_#0b5fa0]">
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="h-2 w-2 bg-[#a8f0b0]" />
            Sepolia
          </span>
          <span className="font-mono text-xl">{clock ?? ""}</span>
        </div>
      </nav>
    </div>
  );
}
