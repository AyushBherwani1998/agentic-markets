// Seller pictures for the ENS `avatar` record (ENSIP-12): the classic Ethereum blockie of the
// seller's address, the same picture MetaMask and block explorers show for it. Onboarding writes it
// once, with the seller's main resolver. Keep in sync with apps/web/src/lib/avatar.ts, which draws
// the same blockie for sellers without an avatar record.
//
// The algorithm is ethereum-blockies' (an 8x8 grid, left half random and mirrored, three HSL
// colours, xorshift seeded from the lowercased address), drawn as an SVG instead of a PNG.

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

/** The seller's picture: the blockie of `seed` (its address), as SVG. */
export const sellerAvatarSvg = (seed: string) => blockieSvg(seed);

/** `data:` URL of the seller's blockie: what goes in the ENS `avatar` record. */
export function sellerAvatarUri(seed: string): string {
  return `data:image/svg+xml;base64,${Buffer.from(sellerAvatarSvg(seed)).toString("base64")}`;
}
