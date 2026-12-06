"use client";

import type { ReactNode } from "react";
import { PixelIcon, type PixelIconName } from "@/components/retro/PixelIcon";

/*
 * The agent window's task pane: a column of boxes beside the tab's content, each a
 * blue header strip over white. Every box is a plain block that fills the pane's
 * width, so nothing inside can lay itself out sideways.
 */

/** The pane itself. Under md it stacks below the content; from md it's a fixed 240px column that scrolls on its own. */
export function SidePane({ label, children }: { label: string; children: ReactNode }) {
  return (
    <aside aria-label={label} className="flex w-full shrink-0 flex-col gap-2.5 md:min-h-0 md:w-[240px] md:overflow-y-auto">
      {children}
    </aside>
  );
}

export function PaneBox({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex w-full min-w-0 shrink-0 flex-col border-2 border-[#7f9db9] bg-white">
      <h3 className="m-0 bg-[#2358d8] px-2.5 py-1 text-sm font-semibold text-white shadow-[inset_0_2px_0_#4f82ee]">{title}</h3>
      {children}
    </section>
  );
}

export function PaneList({ children }: { children: ReactNode }) {
  return <ul className="m-0 flex w-full list-none flex-col p-1">{children}</ul>;
}

const TASK =
  "flex min-h-10 w-full min-w-0 items-center gap-2 px-2 py-1 text-left text-sm leading-5 hover:underline disabled:cursor-not-allowed disabled:text-[#8a877c] disabled:no-underline";

/**
 * One task: a green arrow and a link-blue label (red for the kill switch). `pressed`
 * marks the chosen option in a set, such as the Activity filter.
 */
export function PaneTask({
  onClick,
  disabled,
  title,
  icon = "arrowRight",
  danger = false,
  pressed,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  icon?: PixelIconName | null;
  danger?: boolean;
  pressed?: boolean;
  children: ReactNode;
}) {
  const tone = pressed
    ? "bg-[#316ac5] text-white hover:no-underline"
    : danger
      ? "text-bad-ink hover:bg-[#fbe4e0]"
      : "text-[#0b3fb5] hover:bg-[#dbe6fb]";
  return (
    <li className="w-full">
      <button type="button" onClick={onClick} disabled={disabled} title={title} aria-pressed={pressed} className={`${TASK} ${tone}`}>
        {icon ? <PixelIcon name={icon} size={14} className={`shrink-0 ${danger || pressed ? "" : "text-go"}`} /> : null}
        <span className="min-w-0 break-words">{children}</span>
      </button>
    </li>
  );
}

/** A link in a pane list; external links open in a new tab. */
export function PaneLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <li className="w-full">
      <a href={href} target="_blank" rel="noopener noreferrer" className={`${TASK} text-[#0b3fb5] hover:bg-[#dbe6fb]`}>
        <span className="min-w-0 break-all">{children}</span>
      </a>
    </li>
  );
}

/** Label / value rows. The value column shrinks and wraps; labels keep their width. */
export function PaneFacts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="m-0 grid w-full grid-cols-[max-content_minmax(0,1fr)] gap-x-2.5 gap-y-1 px-2.5 py-2 text-[13px] leading-[18px]">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-ink-soft">{k}</dt>
          <dd className="m-0 min-w-0 break-words text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A "▸ See more" row at the bottom of a box that opens extra detail under it. */
export function PaneFold({
  open,
  onToggle,
  label,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  label: [closed: string, open: string];
  children: ReactNode;
}) {
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex min-h-9 w-full items-center gap-1.5 border-t-2 border-[#e3e0d2] bg-[#f4f3ee] px-2.5 text-left text-[13px] text-[#0b3fb5] hover:bg-[#dbe6fb] hover:underline"
      >
        <span aria-hidden className="w-3 shrink-0">
          {open ? "▾" : "▸"}
        </span>
        {open ? label[1] : label[0]}
      </button>
      {open ? <div className="w-full border-t-2 border-[#e3e0d2] px-2.5 py-2">{children}</div> : null}
    </>
  );
}

/** Pending / done / failed message for the pane's last action. */
export function PaneStatus({ tone, children }: { tone: "busy" | "ok" | "bad"; children: ReactNode }) {
  const look = tone === "ok" ? "border-go bg-[#e9f9ea]" : tone === "bad" ? "border-bar bg-white" : "border-[#7f9db9] bg-white";
  return (
    <p role={tone === "bad" ? "alert" : "status"} className={`m-0 w-full border-2 p-2 text-[13px] leading-[18px] break-words ${look}`}>
      {children}
    </p>
  );
}
