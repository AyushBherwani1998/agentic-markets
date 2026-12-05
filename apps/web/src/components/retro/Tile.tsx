import type { ReactNode } from "react";
import { PixelIcon } from "./PixelIcon";

/** The sticky-note picture on a user tile, showing the screen name. */
export function NoteAvatar({ label, size = 76 }: { label: string; size?: number }) {
  return (
    <span
      aria-hidden
      className="rt-avatar overflow-hidden bg-amber"
      style={{ width: size, height: size }}
    >
      <span className="block max-w-[90%] -rotate-6 truncate text-base font-bold text-[#1d1d1d]">
        {label || "?"}
      </span>
    </span>
  );
}

export function NewUserAvatar() {
  return (
    <span aria-hidden className="rt-avatar bg-[#dfe8fb] text-tile">
      <PixelIcon name="plus" size={40} />
    </span>
  );
}

/**
 * A user tile on the log-on screen. Clicking it expands the box under it
 * (`children`), the way the classic welcome screen shows the password field.
 */
export function UserTile({
  picture,
  name,
  sub,
  expanded,
  onSelect,
  controlsId,
  children,
}: {
  picture: ReactNode;
  name: string;
  sub?: ReactNode;
  expanded: boolean;
  onSelect: () => void;
  controlsId: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex w-full max-w-[480px] flex-col">
      <button
        type="button"
        className="rt-tile rt-press"
        aria-expanded={expanded}
        aria-controls={controlsId}
        onClick={onSelect}
      >
        {picture}
        <span className="flex min-w-0 flex-col gap-1 pt-1">
          <span className="break-all text-2xl leading-7 font-semibold">{name}</span>
          {sub ? <span className="text-base leading-5">{sub}</span> : null}
        </span>
      </button>
      <div id={controlsId} hidden={!expanded} className="pt-2 pl-0 sm:pl-[106px]">
        {expanded ? children : null}
      </div>
    </div>
  );
}
