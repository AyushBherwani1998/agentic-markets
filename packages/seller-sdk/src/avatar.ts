// Generated seller picture for the ENS `avatar` record (ENSIP-12): the robot on
// a palette colour hashed from the seller's name. Keep in sync with
// apps/web/src/lib/avatar.ts (same palette, same FNV-1a hash), so the picture
// on ENS matches the one the Bazaar draws.

const PALETTE = ["#f2c14e", "#5bb867", "#6cadf0", "#e0533b", "#2c55c4", "#a868d8", "#f08a24", "#3fb8a8"] as const;

const ROBOT_ROWS = [
  "....kk....",
  "....kk....",
  ".kkkkkkkk.",
  ".kffffffk.",
  ".kfkffkfk.",
  ".kffffffk.",
  ".kfkkkkfk.",
  ".kffffffk.",
  ".kkkkkkkk.",
  "..........",
];

function hashName(name: string): number {
  let h = 0x811c9dc5;
  const s = name.trim().toLowerCase();
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function sellerAvatarSvg(name: string): string {
  const bg = PALETTE[hashName(name) % PALETTE.length];
  let rects = "";
  ROBOT_ROWS.forEach((row, y) =>
    [...row].forEach((ch, x) => {
      if (ch === "k") rects += `<rect x="${x + 1}" y="${y + 1}" width="1" height="1" fill="#1d1d1d"/>`;
      if (ch === "f") rects += `<rect x="${x + 1}" y="${y + 1}" width="1" height="1" fill="#ffffff"/>`;
    }),
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" shape-rendering="crispEdges"><rect width="12" height="12" fill="${bg}"/>${rects}</svg>`;
}

/** `data:` URL of the seller's generated picture, e.g. for trader-agent.eth. */
export function sellerAvatarUri(name: string): string {
  return `data:image/svg+xml;base64,${Buffer.from(sellerAvatarSvg(name)).toString("base64")}`;
}
