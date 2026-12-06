"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Hex } from "viem";
import type { HireStep } from "@/hooks/useHire";
import type { DraftTerms } from "@/lib/bazaar";

/** A hire running in the background after the hire dialog closed. */
export type HireJob = {
  id: string;
  seller: string;
  agentId: bigint;
  draft: DraftTerms;
  /** Bumped by Try again: remounts the runner, which starts the hire afresh. */
  attempt: number;
  status: "running" | "done" | "error";
  step: HireStep | null;
  error?: string;
  orderId?: Hex;
  executorName?: string;
  /** The buyer closed its balloon; the job keeps going. */
  hidden: boolean;
};

export type AgentTab = "chat" | "orders" | "profile" | "activity";

/** One open agent window on the desktop. */
export type AgentWin = {
  id: string;
  seller: string;
  agentId: bigint;
  tab: AgentTab;
  /** The order the Chat tab shows; the agent's most relevant order when unset. */
  orderId?: Hex;
  minimized: boolean;
};

type Api = {
  windows: AgentWin[];
  /** Back to front: the last id is the focused window. */
  stack: string[];
  openAgent: (seller: string, agentId: bigint, opts?: { tab?: AgentTab; orderId?: Hex }) => void;
  update: (id: string, patch: Partial<Pick<AgentWin, "tab" | "orderId">>) => void;
  focus: (id: string) => void;
  close: (id: string) => void;
  /** Taskbar click: restore and focus, or minimize when it's already in front. */
  toggle: (id: string) => void;
  jobs: HireJob[];
  startHire: (seller: string, agentId: bigint, draft: DraftTerms) => void;
  updateJob: (id: string, patch: Partial<HireJob>) => void;
  retryJob: (id: string) => void;
  /** Forget a finished or failed job (a running one is only hidden). */
  dismissJob: (id: string) => void;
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
  const [jobs, setJobs] = useState<HireJob[]>([]);

  const toFront = useCallback((id: string) => setStack((s) => [...s.filter((x) => x !== id), id]), []);

  const openAgent = useCallback<Api["openAgent"]>(
    (seller, agentId, opts) => {
      const id = idFor(seller);
      setWindows((ws) => {
        const existing = ws.find((w) => w.id === id);
        if (existing) {
          return ws.map((w) =>
            w.id === id ? { ...w, minimized: false, tab: opts?.tab ?? w.tab, orderId: opts?.orderId ?? w.orderId } : w,
          );
        }
        return [...ws, { id, seller, agentId, tab: opts?.tab ?? "chat", orderId: opts?.orderId, minimized: false }];
      });
      toFront(id);
    },
    [toFront],
  );

  // Job functions only use functional updates, so they keep one identity: runners list
  // updateJob in effect deps, and a changing identity would re-run those effects forever.
  const startHire = useCallback<Api["startHire"]>(
    (seller, agentId, draft) =>
      setJobs((js) => [
        ...js,
        {
          id: `hire:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
          seller,
          agentId,
          draft,
          attempt: 0,
          status: "running",
          step: null,
          hidden: false,
        },
      ]),
    [],
  );
  const updateJob = useCallback<Api["updateJob"]>(
    (id, patch) =>
      setJobs((js) => {
        const j = js.find((x) => x.id === id);
        if (!j || (Object.keys(patch) as (keyof HireJob)[]).every((k) => j[k] === patch[k])) return js;
        return js.map((x) => (x.id === id ? { ...x, ...patch } : x));
      }),
    [],
  );
  const retryJob = useCallback<Api["retryJob"]>(
    (id) =>
      setJobs((js) =>
        js.map((j) => (j.id === id ? { ...j, attempt: j.attempt + 1, status: "running", step: null, error: undefined, hidden: false } : j)),
      ),
    [],
  );
  const dismissJob = useCallback<Api["dismissJob"]>(
    (id) => setJobs((js) => js.flatMap((j) => (j.id !== id ? [j] : j.status === "running" ? [{ ...j, hidden: true }] : []))),
    [],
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
      jobs,
      startHire,
      updateJob,
      retryJob,
      dismissJob,
    }),
    [windows, stack, jobs, openAgent, toFront, startHire, updateJob, retryJob, dismissJob],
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
