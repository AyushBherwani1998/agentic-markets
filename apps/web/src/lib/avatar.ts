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

// ---- Seller blockies ----
// The same generator as packages/seller-sdk/src/avatar.ts (keep them in sync): onboarding writes
// the blockie of the seller's address to its ENS `avatar` record (what MetaMask shows for that
// address); sellers without one are drawn here from their address, or their name until it resolves.

const SIZE = 8;

/** Xorshift state seeded like ethereum-blockies (Java String.hashCode over 4 words). */
function blockieRandom(seed: string): () => number {
  const s = [0, 0, 0, 0];
  for (let i = 0; i < seed.length; i++) s[i % 4] = (s[i % 4] << 5) - s[i % 4] + seed.charCodeAt(i);
  return () => {
    const t = s[0] ^ (s[0] << 11);
    s[0] = s[1];
    s[1] = s[2];
    s[2] = s[3];
    s[3] = s[3] ^ (s[3] >> 19) ^ t ^ (t >> 8);
    return (s[3] >>> 0) / ((1 << 31) >>> 0);
  };
}

export type Blockie = {
  /** CSS hsl() colours, in ethereum-blockies' draw order. */
  color: string;
  bgcolor: string;
  spotcolor: string;
  /** 64 cells, row by row: 0 background, 1 colour, 2 spot colour. */
  cells: number[];
};

/** The blockie for `seed` (an address; lowercased like MetaMask). */
export function blockie(seed: string): Blockie {
  const rand = blockieRandom(seed.toLowerCase());
  const color = () => {
    const h = Math.floor(rand() * 360);
    const s = rand() * 60 + 40;
    const l = (rand() + rand() + rand() + rand()) * 25;
    return `hsl(${h},${+s.toFixed(3)}%,${+l.toFixed(3)}%)`;
  };
  const fg = color();
  const bg = color();
  const spot = color();
  const half = Math.ceil(SIZE / 2);
  const cells: number[] = [];
  for (let y = 0; y < SIZE; y++) {
    const row: number[] = [];
    for (let x = 0; x < half; x++) row.push(Math.floor(rand() * 2.3));
    cells.push(...row, ...row.slice(0, SIZE - half).reverse());
  }
  return { color: fg, bgcolor: bg, spotcolor: spot, cells };
}

/** The blockie as SVG: one path per colour, each row's runs merged, so the record stays small. */
export function blockieSvg(seed: string): string {
  const b = blockie(seed);
  const fill = [b.bgcolor, b.color, b.spotcolor];
  const paths = ["", "", ""];
  for (let y = 0; y < SIZE; y++) {
    let x = 0;
    while (x < SIZE) {
      const v = b.cells[y * SIZE + x];
      let n = 1;
      while (x + n < SIZE && b.cells[y * SIZE + x + n] === v) n++;
      if (v) paths[v] += `M${x} ${y}h${n}v1h-${n}z`;
      x += n;
    }
  }
  let body = `<rect width="${SIZE}" height="${SIZE}" fill="${fill[0]}"/>`;
  for (const v of [1, 2]) if (paths[v]) body += `<path fill="${fill[v]}" d="${paths[v]}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE} ${SIZE}" shape-rendering="crispEdges">${body}</svg>`;
}

/** Seller picture: the blockie of `seed` (its address, else its name), as SVG. */
export const sellerAvatarSvg = (seed: string) => blockieSvg(seed);

/** `data:` URL of a seller's blockie. */
export const sellerAvatarUri = (seed: string) => svgDataUri(sellerAvatarSvg(seed));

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

/**
 * A seller's own picture from its ENS `avatar` record: an `https://` or `ipfs://` image. Generated
 * `data:` pictures (written by older onboarding) and anything else give null, so the app shows the
 * seller's address blockie instead.
 */
export function sellerOwnImage(value: string | null | undefined): string | null {
  const url = avatarImageUrl(value);
  return url && !url.startsWith("data:") ? url : null;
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
