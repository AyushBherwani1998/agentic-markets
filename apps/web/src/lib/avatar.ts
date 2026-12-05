// Deterministic profile pictures from a name: the same name always gets the
// same colour and pattern, drawn only from the JobHook palette. Used for buyer
// pictures (5x5 mirrored pixel pattern) and seller agents (robot on a colour).

/** Background colours from the theme palette, each paired with a readable ink. */
export const AVATAR_PALETTE = [
  { bg: "#f2c14e", ink: "#1d1d1d" }, // amber
  { bg: "#5bb867", ink: "#1d1d1d" }, // green
  { bg: "#6cadf0", ink: "#1d1d1d" }, // sky
  { bg: "#e0533b", ink: "#ffffff" }, // red
  { bg: "#2c55c4", ink: "#ffffff" }, // tile blue
  { bg: "#a868d8", ink: "#1d1d1d" }, // purple
  { bg: "#f08a24", ink: "#1d1d1d" }, // orange
  { bg: "#3fb8a8", ink: "#1d1d1d" }, // teal
] as const;

export type AvatarColors = (typeof AVATAR_PALETTE)[number];

/** FNV-1a 32-bit hash of the lowercased name. */
export function hashName(name: string): number {
  let h = 0x811c9dc5;
  const s = name.trim().toLowerCase();
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function avatarColors(name: string): AvatarColors {
  return AVATAR_PALETTE[hashName(name) % AVATAR_PALETTE.length];
}

// ---- SVG versions, stored on ENS as the `avatar` text record (ENSIP-12) ----
// Must match what NoteAvatar / AgentAvatar draw in the app.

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

/** Buyer picture: mirrored 5x5 pattern on the hashed palette colour (7x7 with margin). */
export function buyerAvatarSvg(label: string): string {
  const { bg, ink } = avatarColors(label);
  const rects = avatarPattern(label)
    .map((on, i) => (on ? `<rect x="${1 + (i % 5)}" y="${1 + Math.floor(i / 5)}" width="1" height="1" fill="${ink}"/>` : ""))
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 7 7" shape-rendering="crispEdges"><rect width="7" height="7" fill="${bg}"/>${rects}</svg>`;
}

/** Seller picture: the robot (white face) on the hashed palette colour (12x12 with margin). */
export function sellerAvatarSvg(name: string): string {
  const { bg } = avatarColors(name);
  let rects = "";
  ROBOT_ROWS.forEach((row, y) =>
    [...row].forEach((ch, x) => {
      if (ch === "k") rects += `<rect x="${x + 1}" y="${y + 1}" width="1" height="1" fill="#1d1d1d"/>`;
      if (ch === "f") rects += `<rect x="${x + 1}" y="${y + 1}" width="1" height="1" fill="#ffffff"/>`;
    }),
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" shape-rendering="crispEdges"><rect width="12" height="12" fill="${bg}"/>${rects}</svg>`;
}

/** `data:` URL for an SVG, small enough to store on-chain as the ENS avatar. */
export function svgDataUri(svg: string): string {
  const b64 =
    typeof btoa === "function"
      ? btoa(svg)
      : (globalThis as { Buffer?: { from(s: string): { toString(enc: string): string } } }).Buffer!.from(svg).toString(
          "base64",
        );
  return `data:image/svg+xml;base64,${b64}`;
}

/** The ENS `avatar` value for a buyer screen name label (e.g. "ayush"). */
export const buyerAvatarUri = (label: string) => svgDataUri(buyerAvatarSvg(label));

/**
 * A 5x5 pattern mirrored left to right (like a classic identicon). Returns 25
 * booleans, row by row. Uses hash bits other than the colour's, and never
 * returns an empty or completely full grid.
 */
export function avatarPattern(name: string): boolean[] {
  // Second, independent hash so pattern and colour don't move together.
  let bits = hashName(`${name}#pattern`);
  const half: boolean[] = [];
  for (let i = 0; i < 15; i++) {
    half.push((bits & 1) === 1);
    bits >>>= 1;
  }
  const filled = half.filter(Boolean).length;
  if (filled < 4) [0, 6, 12].forEach((i) => (half[i] = true));
  if (filled > 12) [1, 7, 13].forEach((i) => (half[i] = false));

  const cells: boolean[] = [];
  for (let row = 0; row < 5; row++) {
    const [a, b, c] = [half[row * 3], half[row * 3 + 1], half[row * 3 + 2]];
    cells.push(a, b, c, b, a);
  }
  return cells;
}
