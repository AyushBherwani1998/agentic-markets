// Tiny pixel-art icons drawn from character grids. Each non-"." character is a
// filled pixel; the palette maps characters to colours ("c" = currentColor).

type Palette = Record<string, string>;

const ICONS = {
  arrowRight: {
    rows: ["........", "....c...", "....cc..", ".ccccccc", ".ccccccc", "....cc..", "....c...", "........"],
  },
  arrowLeft: {
    rows: ["........", "...c....", "..cc....", "ccccccc.", "ccccccc.", "..cc....", "...c....", "........"],
  },
  power: {
    rows: ["...cc...", ".c.cc.c.", "c..cc..c", "c..cc..c", "c......c", "c......c", ".c....c.", "..cccc.."],
  },
  check: {
    rows: ["........", ".......c", "......cc", "c....cc.", "cc..cc..", ".cccc...", "..cc....", "........"],
  },
  cross: {
    rows: ["cc....cc", "ccc..ccc", ".cccccc.", "..cccc..", "..cccc..", ".cccccc.", "ccc..ccc", "cc....cc"],
  },
  plus: {
    rows: ["........", "...cc...", "...cc...", ".cccccc.", ".cccccc.", "...cc...", "...cc...", "........"],
  },
  minus: {
    rows: ["........", "........", "........", ".cccccc.", ".cccccc.", "........", "........", "........"],
  },
  question: {
    rows: ["..cccc..", ".cc..cc.", ".....cc.", "....cc..", "...cc...", "...cc...", "........", "...cc..."],
  },
  close: {
    rows: ["cc....cc", ".cc..cc.", "..cccc..", "...cc...", "..cccc..", ".cc..cc.", "cc....cc", "........"],
  },
  speaker: {
    rows: ["....c...", "...cc...", "cccccc.c", "cccccc..", "cccccc.c", "...cc...", "....c...", "........"],
  },
  mute: {
    rows: ["....c...", "...cc...", "cccccc.c", "cccccc..", "cccccc.c", "...cc...", "....c...", "c......c"],
  },
  logo: {
    rows: ["yyyy.rrr", "yyyy.rrr", "yyyy.rrr", "yyyy.rrr", "........", "bbbb.ggg", "bbbb.ggg", "bbbb.ggg"],
    palette: { y: "#f2c14e", r: "#e0533b", b: "#9fd0ff", g: "#7fd98a" },
  },
  coin: {
    rows: ["..kkkkkk..", ".kyyyyyyk.", "kywyyyyyyk", "kyyyddyyyk", "kyyyddyyyk", "kyyyddyyyk", "kyyyddyyyk", "kyyyyyyyyk", ".kyyyyyyk.", "..kkkkkk.."],
    palette: { k: "#1d1d1d", y: "#f2c14e", w: "#fff6c8", d: "#a8740b" },
  },
  trophy: {
    rows: [".kkkkkkkk.", "ykyywyyyky", "ykyywyyyky", ".kyyyyyyk.", "..kyyyyk..", "...kyyk...", "....kk....", "...kddk...", "..kddddk..", "..kkkkkk.."],
    palette: { k: "#1d1d1d", y: "#f2c14e", w: "#fff6c8", d: "#8a5a2b" },
  },
  shield: {
    rows: ["kkkkkkkkkk", "kggggggggk", "kggggggggk", "kgggggwggk", "kgwggwgggk", "kggwwggggk", ".kggggggk.", "..kggggk..", "...kggk...", "....kk...."],
    palette: { k: "#1d1d1d", g: "#2f8a3a", w: "#ffffff" },
  },
  warn: {
    rows: ["....kk....", "...kyyk...", "...kyyk...", "..kykkyk..", "..kykkyk..", ".kyykkyyk.", ".kyyyyyyk.", "kyyykkyyyk", "kyyyyyyyyk", "kkkkkkkkkk"],
    palette: { k: "#1d1d1d", y: "#f2c14e" },
  },
  gear: {
    rows: ["....kk....", ".k.kkkk.k.", "..kggggk..", ".kggkkggk.", "kkgk..kgkk", "kkgk..kgkk", ".kggkkggk.", "..kggggk..", ".k.kkkk.k.", "....kk...."],
    palette: { k: "#1d1d1d", g: "#a7a49a" },
  },
  token: {
    rows: ["..kkkkkk..", ".kbbbbbbk.", "kbwwwwwwbk", "kbbbwwbbbk", "kbbbwwbbbk", "kbbbwwbbbk", "kbbbwwbbbk", "kbbbbbbbbk", ".kbbbbbbk.", "..kkkkkk.."],
    palette: { k: "#1d1d1d", b: "#3fb8a8", w: "#ffffff" },
  },
  robot: {
    rows: ["....kk....", "....kk....", ".kkkkkkkk.", ".kffffffk.", ".kfkffkfk.", ".kffffffk.", ".kfkkkkfk.", ".kffffffk.", ".kkkkkkkk.", ".........."],
    palette: { k: "#1d1d1d", f: "currentColor" },
  },
} satisfies Record<string, { rows: string[]; palette?: Palette }>;

export type PixelIconName = keyof typeof ICONS;

export function PixelIcon({
  name,
  size = 20,
  className,
  title,
}: {
  name: PixelIconName;
  size?: number;
  className?: string;
  /** Accessible label. Omit for decorative icons. */
  title?: string;
}) {
  const icon = ICONS[name];
  const palette: Palette = { c: "currentColor", ...("palette" in icon ? icon.palette : {}) };
  const height = icon.rows.length;
  const width = icon.rows[0].length;
  const rects: { x: number; y: number; fill: string }[] = [];
  icon.rows.forEach((row, y) =>
    [...row].forEach((ch, x) => {
      if (ch !== ".") rects.push({ x, y, fill: palette[ch] ?? "currentColor" });
    }),
  );
  return (
    <svg
      width={size}
      height={(size * height) / width}
      viewBox={`0 0 ${width} ${height}`}
      shapeRendering="crispEdges"
      className={className}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      {rects.map((r) => (
        <rect key={`${r.x}-${r.y}`} x={r.x} y={r.y} width={1} height={1} fill={r.fill} />
      ))}
    </svg>
  );
}
