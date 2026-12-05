import type { ReactNode } from "react";
import { PixelIcon, type PixelIconName } from "./PixelIcon";

/** A desktop window: blue title bar over a beige body. */
export function Window({
  title,
  icon,
  onClose,
  className = "",
  bodyClassName = "",
  children,
  titleId,
}: {
  title: string;
  icon?: PixelIconName;
  onClose?: () => void;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
  titleId?: string;
}) {
  return (
    <section className={`rt-window ${className}`} aria-labelledby={titleId}>
      <div className="rt-titlebar">
        {icon ? <PixelIcon name={icon} size={18} className="text-amber" /> : null}
        <h2 id={titleId} className="m-0 flex-1 truncate text-lg font-semibold">
          {title}
        </h2>
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            aria-label={`Close ${title}`}
            className="rt-square rt-press rt-red h-7! w-7!"
          >
            <PixelIcon name="close" size={12} />
          </button>
        ) : null}
      </div>
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}

/** Message box with an icon, text and buttons (errors, confirmations). */
export function Dialog({
  title,
  tone = "error",
  children,
  actions,
  titleId,
}: {
  title: string;
  tone?: "error" | "info";
  children: ReactNode;
  actions: ReactNode;
  titleId: string;
}) {
  return (
    <div role="alertdialog" aria-labelledby={titleId} className="w-full max-w-lg">
      <Window title={title} titleId={titleId} bodyClassName="flex flex-col gap-4 p-4 sm:p-5">
        <div className="flex gap-4">
          <span
            aria-hidden
            className={`grid h-12 w-12 shrink-0 place-items-center border-2 border-[#1d1d1d] text-white ${
              tone === "error" ? "bg-danger" : "bg-titlebar"
            }`}
          >
            <PixelIcon name={tone === "error" ? "cross" : "question"} size={24} />
          </span>
          <div className="flex min-w-0 flex-col gap-2 text-base leading-6">{children}</div>
        </div>
        <div className="flex flex-wrap justify-end gap-2">{actions}</div>
      </Window>
    </div>
  );
}
