"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";

// Mouse press / release clicks for every button, tile and button-styled link.
// Sounds: Kenney UI SFX Set (CC0), see public/sounds/CREDITS.md.

const SOUNDS = { press: "/sounds/mouse-press.wav", release: "/sounds/mouse-release.wav" } as const;
type SoundKey = keyof typeof SOUNDS;

const CLICKABLE = "button:not(:disabled), a[data-click], [role='button']:not([aria-disabled='true'])";
const MUTE_KEY = "jobhook:sound-muted";
const VOLUME = 0.6;

// ---- persisted mute flag (localStorage may throw in private mode) ----
const muteListeners = new Set<() => void>();

function readMuted(): boolean {
  try {
    return window.localStorage.getItem(MUTE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeMuted(muted: boolean) {
  try {
    window.localStorage.setItem(MUTE_KEY, muted ? "1" : "0");
  } catch {
    // ignore: the toggle still works for this page view
  }
  memoryMuted = muted;
  muteListeners.forEach((fn) => fn());
}

let memoryMuted: boolean | undefined;
const getMuted = () => (memoryMuted ??= readMuted());
const subscribeMuted = (fn: () => void) => {
  muteListeners.add(fn);
  return () => muteListeners.delete(fn);
};

type ClickSoundsValue = { muted: boolean; toggleMuted: () => void };
const ClickSoundsContext = createContext<ClickSoundsValue>({
  muted: false,
  toggleMuted: () => {},
});

export const useClickSounds = () => useContext(ClickSoundsContext);

export function ClickSoundsProvider({ children }: { children: ReactNode }) {
  const muted = useSyncExternalStore(subscribeMuted, getMuted, () => false);
  const ctxRef = useRef<AudioContext | null>(null);
  const raw = useRef<Partial<Record<SoundKey, ArrayBuffer>>>({});
  const buffers = useRef<Partial<Record<SoundKey, AudioBuffer>>>({});

  // Fetch the files up front; decoding waits for the first gesture, when the
  // AudioContext is allowed to start.
  useEffect(() => {
    let cancelled = false;
    (Object.keys(SOUNDS) as SoundKey[]).forEach((key) => {
      fetch(SOUNDS[key])
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
        .then((buf) => {
          if (!cancelled) raw.current[key] = buf;
        })
        .catch(() => {});
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const ensureContext = () => {
      if (ctxRef.current) return ctxRef.current;
      const AC =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      ctxRef.current = new AC();
      return ctxRef.current;
    };

    const play = async (key: SoundKey) => {
      if (getMuted()) return;
      const ctx = ensureContext();
      if (!ctx) return;
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      let buffer = buffers.current[key];
      if (!buffer) {
        const data = raw.current[key];
        if (!data) return;
        try {
          buffer = await ctx.decodeAudioData(data.slice(0));
          buffers.current[key] = buffer;
        } catch {
          return;
        }
      }
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const gain = ctx.createGain();
      gain.gain.value = VOLUME;
      source.connect(gain).connect(ctx.destination);
      source.start();
    };

    let held = false;
    const onDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const target = event.target as Element | null;
      if (target?.closest?.(CLICKABLE)) {
        held = true;
        void play("press");
      }
    };
    const onUp = () => {
      if (!held) return;
      held = false;
      void play("release");
    };

    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("pointerup", onUp, true);
    document.addEventListener("pointercancel", onUp, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("pointerup", onUp, true);
      document.removeEventListener("pointercancel", onUp, true);
      ctxRef.current?.close().catch(() => {});
      ctxRef.current = null;
    };
  }, []);

  const toggleMuted = useCallback(() => writeMuted(!getMuted()), []);

  return (
    <ClickSoundsContext.Provider value={{ muted, toggleMuted }}>
      {children}
    </ClickSoundsContext.Provider>
  );
}
