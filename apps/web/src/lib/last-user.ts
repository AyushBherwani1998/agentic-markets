"use client";

import { useSyncExternalStore } from "react";

// JobHook has one user per browser. After sign-up we remember who it was, so a
// returning visit shows only that user's tile (the email is needed to resend
// the log-on code). Stored only in this browser; cleared by "Not you?".

export type LastUser = { name: string; email: string };

const KEY = "jobhook:last-user";
const listeners = new Set<() => void>();
let cached: LastUser | null | undefined;
let cachedRaw: string | null | undefined;

function read(): LastUser | null {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(KEY);
  } catch {
    return cached ?? null;
  }
  if (raw === cachedRaw) return cached ?? null;
  cachedRaw = raw;
  try {
    const parsed = raw ? (JSON.parse(raw) as Partial<LastUser>) : null;
    cached =
      parsed && typeof parsed.name === "string" && typeof parsed.email === "string"
        ? { name: parsed.name, email: parsed.email }
        : null;
  } catch {
    cached = null;
  }
  return cached;
}

function write(value: LastUser | null) {
  try {
    if (value) window.localStorage.setItem(KEY, JSON.stringify(value));
    else window.localStorage.removeItem(KEY);
  } catch {
    // storage blocked: keep it in memory for this page view
  }
  cachedRaw = undefined;
  cached = value;
  listeners.forEach((fn) => fn());
}

export function useLastUser() {
  const lastUser = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    read,
    () => null,
  );
  return { lastUser, setLastUser: write };
}

/** "ayush@gmail.com" → "ay•••@gmail.com" */
export function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!domain) return email;
  return `${local.slice(0, 2)}•••@${domain}`;
}
