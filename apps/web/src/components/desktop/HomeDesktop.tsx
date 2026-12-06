"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { Hex } from "viem";
import { Bazaar } from "@/components/bazaar/Bazaar";
import { AgentWindow } from "@/components/desktop/AgentWindow";
import { WalletBox } from "@/components/desktop/WalletBox";
import { HiredAgents } from "@/components/desktop/HiredAgents";
import { HireBalloon, HireRunners, HireTray, useVisibleJob } from "@/components/desktop/HireJobs";
import { BAZAAR_ID, DesktopWindowsProvider, useDesktopWindows } from "@/components/desktop/windows";
import { ErrorBoundary } from "@/components/retro/ErrorBoundary";
import { useBuyerOrders } from "@/hooks/useBuyerOrders";
import { useEnsAvatar, useSetEnsAvatar } from "@/hooks/useEnsAvatar";
import { formatAmount } from "@/lib/bazaar";
import type { OrderView } from "@/lib/jobhook/orders";
import type { BuyerSmartAccount } from "@/lib/smart-account";
import { PixelIcon } from "@/components/retro/PixelIcon";
import { AgentAvatar } from "@/components/retro/AgentAvatar";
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

type Note = { id: string; seller: string; agentId: bigint; orderId: Hex; title: string; body: string };

/**
 * Balloon notifications for the buyer's orders: when a refresh shows an order newly
 * filled or settled. The first load only records what's there, so nothing pops up for
 * old news.
 */
function useOrderNotes(smartAccount?: BuyerSmartAccount) {
  const orders = useBuyerOrders(smartAccount?.address);
  const seen = useRef<Map<string, OrderView["status"]> | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  useEffect(() => {
    if (!orders.data) return;
    const before = seen.current;
    seen.current = new Map(orders.data.map((o) => [o.orderId, o.status]));
    if (!before) return;
    const fresh: Note[] = [];
    for (const o of orders.data) {
      const was = before.get(o.orderId);
      if (was === o.status) continue;
      if (o.status === "Filled") {
        fresh.push({
          id: `${o.orderId}:filled`,
          seller: o.seller,
          agentId: o.agentId,
          orderId: o.orderId,
          title: `${o.seller} filled your order`,
          body: `${formatAmount(o.amountIn, o.tokenIn)} → ${formatAmount(o.amountOut, o.tokenOut)}. The fee is held so you can dispute.`,
        });
      } else if (o.status === "Settled") {
        fresh.push({
          id: `${o.orderId}:settled`,
          seller: o.seller,
          agentId: o.agentId,
          orderId: o.orderId,
          title: `Order with ${o.seller} settled`,
          body: `The fee of ${formatAmount(o.fee, o.tokenIn)} went to ${o.seller}.`,
        });
      }
    }
    // Deferred so the state update isn't synchronous inside the effect body.
    if (fresh.length) queueMicrotask(() => setNotes((n) => [...n, ...fresh]));
  }, [orders.data]);
  return { note: notes.at(-1), dismiss: (id: string) => setNotes((n) => n.filter((x) => x.id !== id)) };
}

type DesktopProps = {
  name: string;
  verified: boolean;
  onLogOff: () => void;
  smartAccount?: BuyerSmartAccount;
};

/**
 * The desktop after onboarding: wallpaper, the Agent List (the user's name card and the
 * agents they hired, read from JobMarket), the Bazaar, agent windows, balloons and the taskbar.
 */
export function HomeDesktop(props: DesktopProps) {
  return (
    <DesktopWindowsProvider>
      <Desktop {...props} />
    </DesktopWindowsProvider>
  );
}

function Desktop({ name, verified, onLogOff, smartAccount }: DesktopProps) {
  const ensAvatar = useEnsAvatar(name);
  const setAvatar = useSetEnsAvatar(smartAccount, name);
  const clock = useClock();
  const { muted, toggleMuted } = useClickSounds();
  const [startOpen, setStartOpen] = useState(false);
  const [balloon, setBalloon] = useState(true);
  const listTitleId = useId();
  const walletTitleId = useId();
  const menuId = useId();
  const desk = useDesktopWindows();
  const { note, dismiss } = useOrderNotes(smartAccount);
  const job = useVisibleJob();
  const buyerLabel = name.split(".")[0];
  // The window actually in front: the topmost of the Bazaar and the agent windows that aren't minimized.
  const topId =
    [...desk.stack].reverse().find((id) => id === BAZAAR_ID || desk.windows.some((w) => w.id === id && !w.minimized)) ?? BAZAAR_ID;

  return (
    <div className="relative flex min-h-dvh w-full flex-col overflow-hidden bg-[#3a8ee6] text-ink">
      <Wallpaper />

      <div className="relative flex flex-1 flex-col gap-4 p-3 pb-16 md:h-dvh md:flex-row md:items-stretch md:p-4 md:pb-16">
        {/* Stacks with the agent windows: in front when it was clicked last. */}
        <div
          className="relative order-first flex w-full flex-1 md:order-none md:min-w-0"
          style={{ zIndex: 30 + desk.stack.indexOf(BAZAAR_ID) }}
          onMouseDownCapture={() => desk.focus(BAZAAR_ID)}
          onFocusCapture={() => desk.focus(BAZAAR_ID)}
        >
          <Bazaar className="w-full min-w-0 flex-1" />
        </div>
        <div className="flex min-h-0 w-full flex-col gap-4 md:order-first md:w-[300px] md:shrink-0">
          <Window
            title="Agent List"
            titleId={listTitleId}
            icon="robot"
            className="flex min-h-0 w-full flex-1 flex-col"
            bodyClassName="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3"
          >
            <div className="flex items-center gap-3 bg-[#0b3fb5] p-3 text-white">
              <NoteAvatar label={name.split(".")[0]} size={64} />
              <div className="flex min-w-0 flex-col gap-1">
                <strong className="text-base break-all">{name}</strong>
                <span className="text-sm text-[#a8f0b0]">● Online</span>
              </div>
            </div>
            <ErrorBoundary label="Your agents">
              <HiredAgents smartAccount={smartAccount} />
            </ErrorBoundary>
            <p className="m-0 text-sm leading-5 text-ink">
              Tip: tell the Bazaar the swap you want, like &ldquo;swap 1 ETH to USDC at 3,200 within 24 hours&rdquo;.
            </p>
          </Window>
          <Window
            title="Wallet"
            titleId={walletTitleId}
            icon="coin"
            className="flex w-full shrink-0 flex-col"
            bodyClassName="flex flex-col p-3"
          >
            <ErrorBoundary label="Your wallet">
              <WalletBox account={smartAccount?.address} />
            </ErrorBoundary>
          </Window>
        </div>
      </div>

      {desk.windows
        .filter((w) => !w.minimized)
        .map((w) => (
          <ErrorBoundary key={w.id} label={`${w.seller}'s window`} onReset={() => desk.close(w.id)}>
            <AgentWindow
              win={w}
              smartAccount={smartAccount}
              buyerLabel={buyerLabel}
              z={30 + desk.stack.indexOf(w.id)}
              cascade={desk.windows.indexOf(w) % 4}
            />
          </ErrorBoundary>
        ))}

      <HireRunners smartAccount={smartAccount} />

      {job ? (
        <HireBalloon job={job} />
      ) : note ? (
        <div
          role="status"
          className="absolute right-3 bottom-[60px] left-3 z-[150] flex gap-3 border-2 border-[#1d1d1d] bg-[#ffffe1] p-3 text-ink shadow-[4px_4px_0_rgba(0,0,0,.35)] sm:left-auto sm:w-[360px]"
        >
          <AgentAvatar name={note.seller} size={32} />
          <div className="flex min-w-0 flex-1 flex-col gap-1 text-base leading-5">
            <strong className="break-all">{note.title}</strong>
            <span className="text-sm">{note.body}</span>
            <button
              type="button"
              onClick={() => {
                desk.openAgent(note.seller, note.agentId, { tab: "chat", orderId: note.orderId });
                dismiss(note.id);
              }}
              className="min-h-11 self-start text-sm text-[#0b3fb5] underline"
            >
              Open {note.seller}
            </button>
          </div>
          <button
            type="button"
            aria-label="Close notification"
            onClick={() => dismiss(note.id)}
            className="grid h-11 w-11 shrink-0 place-items-center self-start bg-transparent text-ink"
          >
            <PixelIcon name="close" size={12} />
          </button>
        </div>
      ) : balloon ? (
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
        <button
          type="button"
          aria-pressed={topId === BAZAAR_ID}
          title="Bring the Bazaar to the front"
          onClick={() => desk.raise(BAZAAR_ID)}
          className={`rt-press hidden h-8 min-w-[180px] items-center border-2 border-[#0b3fb5] px-3 text-base text-white sm:flex ${
            topId === BAZAAR_ID ? "bg-[#1e4fbf] shadow-[inset_2px_2px_0_rgba(0,0,0,.35)]" : "bg-[#3d7bf0]"
          }`}
        >
          Bazaar · find an agent
        </button>
        {desk.windows.map((w) => {
          const front = topId === w.id;
          return (
            <button
              key={w.id}
              type="button"
              aria-pressed={front}
              title={w.minimized ? `Restore ${w.seller}` : `Bring ${w.seller} to the front`}
              onClick={() => desk.raise(w.id)}
              className={`rt-press flex h-8 max-w-[180px] min-w-0 items-center gap-2 border-2 border-[#0b3fb5] px-2 text-base text-white ${
                front ? "bg-[#1e4fbf] shadow-[inset_2px_2px_0_rgba(0,0,0,.35)]" : "bg-[#3d7bf0]"
              }`}
            >
              <AgentAvatar name={w.seller} size={18} />
              <span className="truncate">{w.seller}</span>
            </button>
          );
        })}
        <span className="flex-1" />
        <div className="flex h-11 items-center gap-3 bg-tray px-3 text-base text-white shadow-[inset_3px_0_0_#0b5fa0]">
          <HireTray />
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="h-2 w-2 bg-[#a8f0b0]" />
            Sepolia
          </span>
          <span className="font-mono text-lg">{clock ?? ""}</span>
        </div>
      </nav>
    </div>
  );
}
