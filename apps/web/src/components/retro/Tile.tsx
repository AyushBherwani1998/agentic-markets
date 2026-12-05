import type { ReactNode } from "react";
import { avatarColors, avatarPattern } from "@/lib/avatar";
import { PixelIcon } from "./PixelIcon";

/**
 * A buyer's picture, generated from their screen name: a mirrored 5x5 pixel
 * pattern on a palette colour. The same name always gets the same picture.
 * (Kept the NoteAvatar name so existing call sites don't change.)
 */
export function NoteAvatar({ label, size = 76 }: { label: string; size?: number }) {
  if (!label) {
    return (
      <span aria-hidden className="rt-avatar bg-[#dfe8fb] text-tile" style={{ width: size, height: size }}>
        <PixelIcon name="question" size={Math.round(size * 0.45)} />
      </span>
    );
  }
  const { bg, ink } = avatarColors(label);
  const cells = avatarPattern(label);
  return (
    <span aria-hidden className="rt-avatar overflow-hidden" style={{ width: size, height: size, background: bg }}>
      <svg
        viewBox="0 0 7 7"
        width={Math.round(size * 0.86)}
        height={Math.round(size * 0.86)}
        shapeRendering="crispEdges"
      >
        {cells.map((on, i) =>
          on ? <rect key={i} x={1 + (i % 5)} y={1 + Math.floor(i / 5)} width={1} height={1} fill={ink} /> : null,
        )}
      </svg>
    </span>
  );
}

/** A seller agent's picture: the robot face on a palette colour picked from its name. */
export function AgentAvatar({ name, size = 48, dim = false }: { name: string; size?: number; dim?: boolean }) {
  const { bg } = avatarColors(name);
  return (
    <span
      aria-hidden
      className={`grid shrink-0 place-items-center border-[3px] border-[#1d1d1d] text-white ${dim ? "opacity-60 grayscale" : ""}`}
      style={{ width: size, height: size, background: bg }}
    >
      <PixelIcon name="robot" size={Math.round(size * 0.62)} />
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
