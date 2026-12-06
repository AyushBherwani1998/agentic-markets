"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Hex } from "viem";

export type AgentTab = "chat" | "orders" | "mandates" | "profile" | "activity";

/** One open agent window on the desktop. */
export type AgentWin = {
  id: string;
  seller: string;
  agentId: bigint;
  tab: AgentTab;
  /** The order the Chat tab shows; the agent's most relevant order when unset. */
  orderId?: Hex;
  /** The mandate the Mandates tab shows; the most relevant one when unset. */
  mandateId?: Hex;
  minimized: boolean;
};

type Api = {
  windows: AgentWin[];
  /** Back to front: the last id is the focused window. */
  stack: string[];
  openAgent: (seller: string, agentId: bigint, opts?: { tab?: AgentTab; orderId?: Hex; mandateId?: Hex }) => void;
  update: (id: string, patch: Partial<Pick<AgentWin, "tab" | "orderId" | "mandateId">>) => void;
  focus: (id: string) => void;
  close: (id: string) => void;
  /** Taskbar click: restore and focus, or minimize when it's already in front. */
  toggle: (id: string) => void;
};

const Ctx = createContext<Api | null>(null);

const idFor = (seller: string) => `agent:${seller.toLowerCase()}`;

/**
 * Open windows on the desktop (one per agent), their stacking order and minimized state.
 * Windows don't dim the desktop; each gets a taskbar button.
 */
export function DesktopWindowsProvider({ children }: { children: ReactNode }) {
  const [windows, setWindows] = useState<AgentWin[]>([]);
  const [stack, setStack] = useState<string[]>([]);

  const toFront = useCallback((id: string) => setStack((s) => [...s.filter((x) => x !== id), id]), []);

  const openAgent = useCallback<Api["openAgent"]>(
    (seller, agentId, opts) => {
      const id = idFor(seller);
      setWindows((ws) => {
        const existing = ws.find((w) => w.id === id);
        if (existing) {
          return ws.map((w) =>
            w.id === id
              ? {
                  ...w,
                  minimized: false,
                  tab: opts?.tab ?? w.tab,
                  orderId: opts?.orderId ?? w.orderId,
                  mandateId: opts?.mandateId ?? w.mandateId,
                }
              : w,
          );
        }
        return [
          ...ws,
          { id, seller, agentId, tab: opts?.tab ?? "chat", orderId: opts?.orderId, mandateId: opts?.mandateId, minimized: false },
        ];
      });
      toFront(id);
    },
    [toFront],
  );

  const api = useMemo<Api>(
    () => ({
      windows,
      stack,
      openAgent,
      update: (id, patch) => setWindows((ws) => ws.map((w) => (w.id === id ? { ...w, ...patch } : w))),
      focus: toFront,
      close: (id) => {
        setWindows((ws) => ws.filter((w) => w.id !== id));
        setStack((s) => s.filter((x) => x !== id));
      },
      toggle: (id) => {
        const w = windows.find((x) => x.id === id);
        if (!w) return;
        const front = stack.at(-1) === id;
        if (!w.minimized && front) {
          setWindows((ws) => ws.map((x) => (x.id === id ? { ...x, minimized: true } : x)));
          setStack((s) => [id, ...s.filter((x) => x !== id)]);
        } else {
          setWindows((ws) => ws.map((x) => (x.id === id ? { ...x, minimized: false } : x)));
          toFront(id);
        }
      },
    }),
    [windows, stack, openAgent, toFront],
  );

  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

export function useDesktopWindows(): Api {
  const api = useContext(Ctx);
  if (!api) throw new Error("useDesktopWindows needs DesktopWindowsProvider");
  return api;
}

/**
 * Moves keyboard focus into a window or dialog when it opens (so Escape and Tab work
 * inside it) and back to whatever had focus when it closes.
 */
export function useFocusOnOpen<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    return () => {
      if (before && document.contains(before)) before.focus();
    };
  }, []);
  return ref;
}
