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

/** Buyer picture: mirrored 5x5 pattern on the hashed palette colour (7x7 with margin). */
export function buyerAvatarSvg(label: string): string {
  const { bg, ink } = avatarColors(label);
  const rects = avatarPattern(label)
    .map((on, i) => (on ? `<rect x="${1 + (i % 5)}" y="${1 + Math.floor(i / 5)}" width="1" height="1" fill="${ink}"/>` : ""))
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 7 7" shape-rendering="crispEdges"><rect width="7" height="7" fill="${bg}"/>${rects}</svg>`;
}

// ---- Seller robots ----
// The same generator as packages/seller-sdk/src/avatar.ts (keep them in sync): onboarding writes
// a robot from a random seed to the seller's ENS `avatar` record; sellers without one are drawn
// here from their name.

const BACKGROUNDS = ["#f2c14e", "#5bb867", "#6cadf0", "#e0533b", "#2c55c4", "#a868d8", "#f08a24", "#3fb8a8"];
const FACES = ["#ffffff", "#f4ecd8", "#d9dde3", "#cdeccf", "#ffd6e0", "#d6e6ff"];
const ACCENTS = ["#e0533b", "#f2c14e", "#3fb8a8", "#a868d8", "#2c55c4", "#f08a24"];
const INK = "#1d1d1d";
const SIZE = 16;

export const AVATAR_TRAITS = {
  head: ["square", "wide", "tall"],
  corners: ["sharp", "round"],
  eyes: ["dots", "square", "visor", "cyclops", "sleepy"],
  mouth: ["line", "grin", "grill", "o"],
  antenna: ["none", "single", "double", "spikes"],
  ears: ["none", "bolts"],
  cheeks: ["none", "blush"],
} as const;

export type AvatarTraits = {
  background: string;
  face: string;
  accent: string;
} & { [K in keyof typeof AVATAR_TRAITS]: (typeof AVATAR_TRAITS)[K][number] };

/** FNV-1a 32-bit hash of the lowercased, trimmed seed. */
function hashSeed(seed: string): number {
  let h = 0x811c9dc5;
  const s = seed.trim().toLowerCase();
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: a small deterministic PRNG, so one seed always gives the same robot. */
function prng(seed: string): (n: number) => number {
  let a = hashSeed(seed);
  return (n: number) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) % n) >>> 0;
  };
}

/** The robot's traits for `seed` (a random hex seed from onboarding, or a name). */
export function avatarTraits(seed: string): AvatarTraits {
  const r = prng(seed);
  const pick = <T>(xs: readonly T[]) => xs[r(xs.length)];
  const background = pick(BACKGROUNDS);
  let accent = pick(ACCENTS);
  if (accent === background) accent = ACCENTS[(ACCENTS.indexOf(accent) + 1) % ACCENTS.length];
  return {
    background,
    face: pick(FACES),
    accent,
    head: pick(AVATAR_TRAITS.head),
    corners: pick(AVATAR_TRAITS.corners),
    eyes: pick(AVATAR_TRAITS.eyes),
    mouth: pick(AVATAR_TRAITS.mouth),
    antenna: pick(AVATAR_TRAITS.antenna),
    ears: pick(AVATAR_TRAITS.ears),
    cheeks: pick(AVATAR_TRAITS.cheeks),
  };
}

/** The 16x16 pixel grid (a colour per cell) for `traits`. */
export function avatarGrid(t: AvatarTraits): string[][] {
  const g: string[][] = Array.from({ length: SIZE }, () => Array<string>(SIZE).fill(t.background));
  const set = (x: number, y: number, c: string) => {
    if (x >= 0 && x < SIZE && y >= 0 && y < SIZE) g[y][x] = c;
  };
  const rect = (x: number, y: number, w: number, h: number, c: string) => {
    for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) set(x + dx, y + dy, c);
  };

  const [w, h] = t.head === "wide" ? [12, 8] : t.head === "tall" ? [8, 10] : [10, 9];
  const x0 = (SIZE - w) / 2;
  const y0 = SIZE - 1 - h; // the head's bottom row is 14
  const x1 = x0 + w - 1;
  const y1 = y0 + h - 1;
  const cx = SIZE / 2; // the two centre columns are cx - 1 and cx

  // Head: ink outline, face fill.
  rect(x0, y0, w, h, INK);
  rect(x0 + 1, y0 + 1, w - 2, h - 2, t.face);
  if (t.corners === "round") {
    for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) set(x, y, t.background);
    for (const [x, y] of [[x0 + 1, y0 + 1], [x1 - 1, y0 + 1], [x0 + 1, y1 - 1], [x1 - 1, y1 - 1]]) set(x, y, INK);
  }

  // Antenna above the head.
  if (t.antenna === "single") {
    rect(cx - 1, y0 - 2, 2, 2, INK);
    rect(cx - 1, y0 - 4, 2, 2, t.accent);
  } else if (t.antenna === "double") {
    for (const x of [x0 + 2, x1 - 2]) {
      rect(x, y0 - 2, 1, 2, INK);
      set(x, y0 - 3, t.accent);
    }
  } else if (t.antenna === "spikes") {
    for (const x of [cx - 3, cx - 1, cx, cx + 2]) set(x, y0 - 1, INK);
    set(cx - 1, y0 - 2, INK);
    set(cx, y0 - 2, INK);
  }

  // Ears: bolts on both sides.
  if (t.ears === "bolts") {
    const ey = y0 + Math.floor(h / 2) - 1;
    rect(x0 - 1, ey, 1, 2, t.accent);
    rect(x1 + 1, ey, 1, 2, t.accent);
  }

  // Eyes.
  const ey = y0 + 2;
  const lx = x0 + 2;
  const rx = x1 - 3;
  if (t.eyes === "dots") {
    set(lx + 1, ey + 1, INK);
    set(rx, ey + 1, INK);
  } else if (t.eyes === "square") {
    rect(lx, ey, 2, 2, INK);
    rect(rx, ey, 2, 2, INK);
    set(lx, ey, t.face === "#ffffff" ? "#d9dde3" : "#ffffff");
    set(rx, ey, t.face === "#ffffff" ? "#d9dde3" : "#ffffff");
  } else if (t.eyes === "visor") {
    rect(x0 + 1, ey, w - 2, 2, INK);
    rect(lx, ey, 2, 1, t.accent);
    rect(rx, ey, 2, 1, t.accent);
  } else if (t.eyes === "cyclops") {
    rect(cx - 2, ey, 4, 2, INK);
    rect(cx - 1, ey, 2, 1, t.accent);
  } else {
    rect(lx, ey + 1, 2, 1, INK);
    rect(rx, ey + 1, 2, 1, INK);
  }

  // Cheeks.
  if (t.cheeks === "blush") {
    set(lx - 1 < x0 + 1 ? x0 + 1 : lx - 1, ey + 3, "#f4a6b7");
    set(rx + 2 > x1 - 1 ? x1 - 1 : rx + 2, ey + 3, "#f4a6b7");
  }

  // Mouth.
  const my = y1 - 2;
  const mw = Math.max(w - 6, 4);
  const mx = cx - mw / 2;
  if (t.mouth === "line") {
    rect(mx, my, mw, 1, INK);
  } else if (t.mouth === "grin") {
    rect(mx + 1, my, mw - 2, 1, INK);
    set(mx, my - 1, INK);
    set(mx + mw - 1, my - 1, INK);
  } else if (t.mouth === "grill") {
    rect(mx, my - 1, mw, 2, INK);
    for (let x = mx + 1; x < mx + mw; x += 2) set(x, my - 1, t.face);
  } else {
    rect(cx - 1, my - 1, 2, 2, INK);
  }
  return g;
}

/** SVG for a grid: one path per colour, each row's runs merged, so the record stays small. */
function gridSvg(g: string[][]): string {
  const paths = new Map<string, string>();
  g.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const c = row[x];
      let n = 1;
      while (x + n < row.length && row[x + n] === c) n++;
      paths.set(c, `${paths.get(c) ?? ""}M${x} ${y}h${n}v1h-${n}z`);
      x += n;
    }
  });
  const bg = g[0][0];
  let body = `<rect width="${SIZE}" height="${SIZE}" fill="${bg}"/>`;
  for (const [c, d] of paths) if (c !== bg) body += `<path fill="${c}" d="${d}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE} ${SIZE}" shape-rendering="crispEdges">${body}</svg>`;
}

/** Seller picture for `seed` (the seller's name, for sellers without an avatar record). */
export function sellerAvatarSvg(seed: string): string {
  return gridSvg(avatarGrid(avatarTraits(seed)));
}

/** `data:` URL of the generated picture for a seller name. */
export const sellerAvatarUri = (name: string) => svgDataUri(sellerAvatarSvg(name));

/**
 * A browser-loadable URL for an ENS `avatar` value (ENSIP-12): `data:image/…`, `https://` and
 * `ipfs://` (through a public gateway). NFT avatars (`eip155:…`) and anything else give null, and
 * the caller falls back to the generated robot.
 */
export function avatarImageUrl(value: string | null | undefined): string | null {
  const v = value?.trim();
  if (!v) return null;
  if (/^data:image\//i.test(v) || /^https:\/\//i.test(v)) return v;
  if (/^ipfs:\/\//i.test(v)) return `https://ipfs.io/ipfs/${v.replace(/^ipfs:\/\/(ipfs\/)?/i, "")}`;
  return null;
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
