import type { ButtonHTMLAttributes, ReactNode } from "react";

export type StepState = "locked" | "active" | "done";

const stateBadge: Record<StepState, { label: string; className: string }> = {
  locked: { label: "Locked", className: "bg-stone text-parchment" },
  active: { label: "In progress", className: "bg-gold text-ink" },
  done: { label: "Done", className: "bg-moss text-parchment" },
};

export function StepCard({
  index,
  title,
  state,
  children,
}: {
  index: number;
  title: string;
  state: StepState;
  children: ReactNode;
}) {
  const badge = stateBadge[state];
  return (
    <section
      className={`pixel-border bg-parchment-dark/60 p-5 sm:p-6 ${
        state === "locked" ? "opacity-60" : ""
      }`}
    >
      <header className="mb-4 flex items-center justify-between gap-3">
        <h2 className="font-pixel text-xl sm:text-2xl">
          <span className="mr-2 text-crimson">{index}.</span>
          {title}
        </h2>
        <span
          className={`font-pixel px-2 py-0.5 text-xs uppercase tracking-wider ${badge.className}`}
        >
          {badge.label}
        </span>
      </header>
      <div className="space-y-4 text-sm leading-6 sm:text-base">{children}</div>
    </section>
  );
}

export function Button({
  variant = "primary",
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary";
}) {
  const colors =
    variant === "primary"
      ? "bg-crimson text-parchment hover:bg-crimson-dark"
      : "bg-parchment text-ink hover:bg-parchment-dark";
  return (
    <button
      type="button"
      className={`pixel-button font-pixel px-4 py-2 text-base disabled:cursor-not-allowed disabled:opacity-50 ${colors} ${className}`}
      {...props}
    />
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 sm:grid-cols-[10rem_1fr] sm:items-baseline">
      <dt className="font-pixel text-ink-soft">{label}</dt>
      <dd className="min-w-0 break-all font-mono text-sm">{children}</dd>
    </div>
  );
}

export function ExternalLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-crimson underline decoration-2 underline-offset-2 hover:text-crimson-dark"
    >
      {children}
    </a>
  );
}

export function Notice({
  tone = "info",
  children,
}: {
  tone?: "info" | "warn" | "error";
  children: ReactNode;
}) {
  const colors = {
    info: "border-ink-soft bg-parchment",
    warn: "border-gold bg-gold/15",
    error: "border-crimson bg-crimson/10",
  }[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`border-l-4 p-3 text-sm ${colors}`}>
      {children}
    </div>
  );
}
