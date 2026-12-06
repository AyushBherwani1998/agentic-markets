"use client";

import { useState } from "react";
import { useSellerAvatar } from "@/hooks/useSellerAvatar";
import { sellerAvatarUri } from "@/lib/avatar";

/**
 * A seller agent's picture, from its ENS `avatar` record (the robot onboarding generated, or the
 * seller's own image). Falls back to the robot drawn from its name while loading, when there's no
 * record, or when the image fails to load.
 */
export function AgentAvatar({ name, size = 48, dim = false }: { name: string; size?: number; dim?: boolean }) {
  const { src } = useSellerAvatar(name);
  const [failed, setFailed] = useState<string | null>(null);
  const shown = failed === src ? sellerAvatarUri(name.includes(".") ? name : `${name}.eth`) : src;
  return (
    <span
      aria-hidden
      className={`block shrink-0 overflow-hidden border-[3px] border-[#1d1d1d] bg-[#dfe8fb] ${dim ? "opacity-60 grayscale" : ""}`}
      style={{ width: size, height: size }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- data: and arbitrary ENS avatar URLs */}
      <img
        src={shown}
        alt=""
        width={size}
        height={size}
        className="block h-full w-full object-cover"
        style={{ imageRendering: "pixelated" }}
        onError={() => setFailed(src)}
      />
    </span>
  );
}
