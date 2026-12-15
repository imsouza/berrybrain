import { memo } from "react";

export type AgentState = "working" | "waiting" | "paused" | "idle" | "offline";

/*
 * The agents are drawn here, pixel by pixel, as little berries: one letter is one
 * pixel and "." is empty. Each one dresses for its job, holds its own tool and moves
 * in its own way. The picture has frames; the styles show one frame at a time.
 *
 * Inks: b body, d shade, h light, g leaf, f dark leaf, w white, k ink, p cheek,
 * l line on the card (it follows the theme). Each agent adds its own inks.
 */

const BODY = [
  "......ff......",
  "..gg..gg..gg..",
  "...ggggfggg...",
  "..bbggggggbb..",
  ".bbbbbggbbbbb.",
  ".bhbbbbbbbbbd.",
  ".bbbbbbbbbbbd.",
  ".bbbbbbbbbbbd.",
  ".bbbbbbbbbbdd.",
  "..bhbbbbbbbd..",
  "..bbbbbbhbdd..",
  "...bbbbbbdd...",
  "....bbbddd....",
];

/** Where the body starts in the picture, and the size of the picture. */
const BX = 4;
const BY = 4;
export const SPRITE_SIZE = { width: 34, height: 20 };

type Layer = { x: number; y: number; rows: string[] };
type Look = {
  name: string;
  inks: Record<string, string>;
  /** Behind the body: capes, backpacks, the curls of a wig. */
  back?: Layer[];
  /** On the body: clothes, glasses, hats. Coordinates are those of the body. */
  front: Layer[];
  /** No cheeks when glasses or a wig cover them. */
  cheeks?: boolean;
  mouthY?: number;
  /** The tool while it works: two or three frames. */
  work: Layer[][];
  /** The tool when it only waits. */
  rest?: Layer[];
  /** How the tool moves between frames: in steps, or slides. */
  motion: "frames" | "swing" | "sweep";
};

const at = (x: number, y: number, ...rows: string[]): Layer => ({ x, y, rows });

const LOOKS: Record<string, Look> = {
  // Glasses and a striped scarf. Turns the pages of an open book.
  reader: {
    name: "Reader",
    inks: { b: "#4F7CCB", t: "#CC4168", o: "#5E3E22", L: "#D8E6FA", r: "#CC4168" },
    cheeks: false,
    mouthY: 9,
    front: [
      at(4, 5, "oo...oo"),
      at(3, 6, "o..ooo..o"),
      at(3, 7, "o..o.o..o"),
      at(4, 8, "oo...oo"),
      at(5, 7, "L"), at(10, 7, "L"),
      at(2, 10, "rrwrrwrrwr"),
      at(1, 11, "rr"), at(1, 12, "w"), at(1, 13, "r"),
    ],
    work: [
      [at(15, 8, "tttlltt.", "twwtwwwt", "tkwtwkwt", "twwtwwwt", "tkwtwkwt", "tttttttt", "...ll...")],
      [at(15, 6, "....ww..", "....wwt.", "tttlwwtt", "twwtwwwt", "tkwtwwwt", "twwtwwwt", "tkwtwkwt", "tttttttt", "...ll...")],
    ],
    rest: [at(15, 9, "tttttt", "twwwwt", "tttttt", ".l..l.")],
    motion: "frames",
  },
  // A blue scarf on the head and a white apron. Keeps each concept in a jar.
  concepts: {
    name: "Concept keeper",
    inks: { b: "#E08A1E", t: "#4F7CCB", B: "#4F7CCB", G: "#CFE6EE", c: "#CC4168", a: "#FFF8EE" },
    front: [
      at(1, 4, ".BBwBBBBwBBB."),
      at(2, 5, "B.........B"),
      at(13, 5, "BB"), at(14, 6, "B"),
      at(4, 9, "aaaaaa"), at(3, 10, "aaaaaaaa"), at(4, 11, "aaaaaa"), at(5, 12, "aaaa"),
      at(6, 10, "tt"),
    ],
    work: [
      [at(16, 4, "...c....", "..ccc...", "...c....", ".......", ".ttttt..", ".G...G..", ".GaaaG..", ".GcccG..", ".GGGGG..")],
      [at(16, 4, "........", "........", "........", "...c....", ".ttttt..", ".G.c.G..", ".GaaaG..", ".GcccG..", ".GGGGG..")],
      [at(16, 4, "........", "........", "........", "........", ".ttttt..", ".GtttG..", ".GakaG..", ".GcccG..", ".GGGGG..")],
    ],
    rest: [at(16, 8, ".ttttt..", ".GtttG..", ".GakaG..", ".GcccG..", ".GGGGG..")],
    motion: "frames",
  },
  // A green visor and a red bow tie. Files each card in its drawer.
  memory: {
    name: "Memory",
    inks: { b: "#8B6F9F", t: "#C99A3A", T: "#CC4168", V: "#3E8E7E", v: "#7CC3B4", D: "#8C6420" },
    front: [
      at(2, 4, "VVVVVVVVVV"),
      at(1, 5, "vvvvvvvvvvvv"),
      at(5, 9, "T.T"), at(5, 10, "TkT"), at(5, 11, "T.T"),
    ],
    work: [
      [at(16, 5, "...ww...", "...ww...", "tttttttt", "tDDDDDDt", "tDDkkDDt", "tttttttt", "tDDDDDDt", "tDDkkDDt", "tttttttt", ".l....l.")],
      [at(16, 5, "........", "........", "tttttttt", "ttwwtttt", "tDwwDDDt", "tttttttt", "tDDDDDDt", "tDDkkDDt", "tttttttt", ".l....l.")],
      [at(14, 5, "........", "........", "..tttttttt", "tDDDDDDt..", "tDDkkDDttt", "..tttttttt", "..tDDDDDDt", "..tDDkkDDt", "..tttttttt", "...l....l.")],
    ],
    rest: [at(16, 7, "tttttttt", "tDDDDDDt", "tDDkkDDt", "tttttttt", "tDDDDDDt", "tDDkkDDt", "tttttttt", ".l....l.")],
    motion: "frames",
  },
  // A yellow helmet with a lamp, and a vest with a stripe. Pulls a cable between two nodes.
  connector: {
    name: "Connector",
    inks: { b: "#2F9C82", t: "#CC4168", Y: "#F2C230", y: "#C99A12", O: "#F08A3C", s: "#FFF3B0", c: "#2B2420" },
    front: [
      at(4, 1, "YYYYYY"),
      at(3, 2, "YYYsYYYY"),
      at(2, 3, "YYYYYYYYYY"),
      at(1, 4, "yyyyyyyyyyyy"),
      at(2, 9, "OOO", ), at(9, 9, "OOO"),
      at(2, 10, "wwww"), at(8, 10, "wwww"),
      at(3, 11, "OO"), at(9, 11, "OO"),
    ],
    work: [
      [at(15, 5, "......tt.", "......tt.", ".....c...", "....c....", "...s.....", "..c......", "tt.......", "tt.......")],
      [at(15, 5, "......tt.", "......tt.", ".....c...", "....s....", "...c.....", "..c......", "tt.......", "tt.......")],
      [at(15, 5, "......tt.", "......tt.", ".....s...", "....c....", "...c.....", "..c......", "tt.......", "tt.......")],
    ],
    rest: [at(15, 12, "tt...cc..", "tt.cc..cc")],
    motion: "frames",
  },
  // A safari hat and a backpack. Draws the route on a map.
  cartographer: {
    name: "Cartographer",
    inks: { b: "#6E9A3A", t: "#E9D9AE", H: "#9A6B3F", n: "#5E3E22", P: "#7A5030", r: "#CC4168", m: "#4F7CCB" },
    back: [at(-2, 7, "PP.", "PPP", "PPP", "PPP", ".PP")],
    front: [
      at(4, 1, "HHHHHH"),
      at(4, 2, "nnnnnn"),
      at(0, 3, "HHHHHHHHHHHHHH"),
      at(2, 8, "n"), at(3, 9, "n"), at(4, 10, "n"),
    ],
    work: [
      [at(16, 6, "tttttttt", "tr.ttmtt", "ttrtmmtt", "tttmtttt", "ttmtt.tt", "tmtttttt", "tttttttt", "l......l")],
      [at(16, 6, "tttttttt", "tr.ttmtt", "ttrtmmtt", "tttmtrtt", "ttmttrtt", "tmttrttt", "tttttttt", "l......l")],
      [at(16, 6, "tttttttt", "tr.ttmtt", "ttrtmmtt", "tttmtrtt", "ttmttrtt", "tmttrrtt", "ttttkrkt", "l......l")],
    ],
    rest: [at(16, 9, "tttttttt", "tmmttttt", "ttttmmtt", "tttttttt", "l......l")],
    motion: "frames",
  },
  // Goggles on the head and a lab coat. Has ideas: the bulb lights up.
  insight: {
    name: "Insight finder",
    inks: { b: "#D9A51C", t: "#F2CF4A", x: "#8A8378", G: "#7CC3E8", c: "#FFFFFF", e: "#2B2420", z: "#FFF3B0" },
    front: [
      at(1, 4, "kkkkkkkkkkkk"),
      at(2, 3, "GGG"), at(9, 3, "GGG"),
      at(2, 4, "GwG"), at(9, 4, "GwG"),
      at(1, 9, "cc"), at(11, 9, "cc"),
      at(2, 10, "cc"), at(10, 10, "cc"),
      at(3, 11, "c"), at(10, 11, "c"),
    ],
    work: [
      [at(16, 4, "..........", "...xxxx...", "..xxxxxx..", "..xxxxxx..", "..xxxxxx..", "...xxxx...", "....ee....", "....ee....")],
      [at(16, 4, "z...z...z.", "...tttt...", "z.tzzttt.z", "..tzttttt.", "..tttttt..", "...tttt...", "....ee....", "z...ee...z")],
    ],
    rest: [at(17, 8, "..xxxx..", ".xxxxxx.", ".xxxxxx.", "..xxxx..", "...ee...")],
    motion: "frames",
  },
  // A white wig and a black robe. Checks the evidence and strikes the gavel.
  judge: {
    name: "Judge",
    inks: { b: "#CC4168", t: "#9A6B3F", W: "#F7F4EE", V: "#B9B1A4", R: "#2B2420", n: "#5E3E22" },
    cheeks: false,
    back: [at(-1, 4, ".VW", "VWW", "WVV", "VWW", "WVV", ".VW")],
    front: [
      at(3, 3, "VWWVVWWV"),
      at(2, 4, "VWWVWWVWWV"),
      at(12, 5, "WV"), at(12, 6, "WWV"), at(12, 7, "VVW"), at(12, 8, "WWV"), at(13, 9, "V"),
      at(2, 9, "RRR"), at(6, 9, "ww"), at(9, 9, "RRR"),
      at(2, 10, "RRRR"), at(6, 10, "ww"), at(8, 10, "RRRR"),
      at(3, 11, "RRRRRRRR"), at(4, 12, "RRRRRR"),
    ],
    work: [
      [at(16, 2, "ttttt...", "ttttt...", "ttttt...", "..n.....", "..n.....", "..n.....", "..n.....", "..n.....", "........", "........", ".nnnnnn.", "l......l")],
      [at(16, 2, "........", "........", "........", "........", "........", "........", "w......w", "..ttttt.", ".nnttttt", "w.ttttt.", ".nnnnnn.", "l......l")],
    ],
    rest: [at(16, 10, "...ttt..", "nnnttt..", ".nnnnnn.", "l......l")],
    motion: "frames",
  },
  // A checked hunting cap and a cape. Searches the sources with a magnifier.
  researcher: {
    name: "Researcher",
    inks: { b: "#4A90A4", t: "#A9D7E4", U: "#A07850", u: "#7A5A3A", C: "#7A5A3A", c: "#A07850" },
    back: [at(-1, 8, ".CC", "CCC", "CCC", ".CC")],
    front: [
      at(4, 1, "UuUuUu"),
      at(3, 2, "uUuUuUuU"),
      at(2, 3, "UuUuUuUuUu"),
      at(0, 4, "uuUuUuUuUuUu.."),
      at(2, 5, "U"), at(11, 5, "U"),
      at(2, 9, "CC"), at(10, 9, "CC"),
      at(6, 9, "cc"),
    ],
    work: [
      [at(15, 5, "..kkk.....", ".kwtwk....", ".ktwtk....", ".kwttk....", "..kkkk....", ".....kk...", "......kk..")],
      [at(17, 7, "..kkk.....", ".kwtwk....", ".ktwtk....", ".kwttk....", "..kkkk....", ".....kk...", "......kk..")],
      [at(16, 9, "..kkk...", ".kwtwk..", ".ktwtk..", ".kwttk..", "..kkkk..", ".....kk.", "......kk")],
    ],
    rest: [at(17, 12, "..kkk...", ".kwwwk..", "..kkkkk.")],
    motion: "sweep",
  },
};

export const AGENT_LOOKS = LOOKS;

type Pixel = readonly [x: number, y: number, ink: string];

function pixelsOf(layers: Layer[], left: number, top: number): Pixel[] {
  return layers.flatMap(({ x, y, rows }) => rows.flatMap((row, dy) => [...row].flatMap((ink, dx) => (
    ink === "." ? [] : [[left + x + dx, top + y + dy, ink] as const]
  ))));
}

/** One path for each ink, with the pixels of a row joined. A later pixel covers an earlier one. */
function pathsOf(pixels: readonly Pixel[]): Array<[ink: string, d: string]> {
  const owner = new Map<string, string>();
  for (const [x, y, ink] of pixels) owner.set(`${x},${y}`, ink);
  const byInk = new Map<string, Set<string>>();
  for (const [cell, ink] of owner) byInk.set(ink, (byInk.get(ink) || new Set()).add(cell));
  return [...byInk].map(([ink, cells]) => {
    let d = "";
    for (const cell of cells) {
      const [x, y] = cell.split(",").map(Number);
      if (cells.has(`${x - 1},${y}`)) continue;
      let width = 1;
      while (cells.has(`${x + width},${y}`)) width += 1;
      d += `M${x} ${y}h${width}v1h${-width}z`;
    }
    return [ink, d];
  });
}

const EYES_OPEN = [at(4, 6, "k"), at(4, 7, "k"), at(9, 6, "k"), at(9, 7, "k"), at(5, 6, "w"), at(10, 6, "w")];
const EYES_CLOSED = [at(3, 7, "kkk"), at(8, 7, "kkk")];
const EYES_HAPPY = [at(3, 6, ".k."), at(3, 7, "k.k"), at(8, 6, ".k."), at(8, 7, "k.k")];

type Drawn = {
  body: Array<[string, string]>;
  back: Array<[string, string]>;
  open: Array<[string, string]>;
  closed: Array<[string, string]>;
  happy: Array<[string, string]>;
  work: Array<Array<[string, string]>>;
  rest: Array<[string, string]>;
};

const DRAWN: Record<string, Drawn> = Object.fromEntries(Object.entries(LOOKS).map(([id, look]) => {
  const mouthY = look.mouthY ?? 8;
  const face = [at(6, mouthY, "kk"), ...(look.cheeks === false ? [] : [at(3, 8, "p"), at(10, 8, "p")])];
  const body = pixelsOf([{ x: 0, y: 0, rows: BODY }, ...face, ...look.front], BX, BY);
  const lineInk = (layers: Layer[]) => layers.map((layer) => ({ ...layer, rows: layer.rows.map((row) => row.replaceAll("k", "l")) }));
  return [id, {
    body: pathsOf(body),
    back: pathsOf(pixelsOf(look.back || [], BX, BY)),
    // Glasses keep the eyes inside them: they are drawn after the eyes.
    open: pathsOf(pixelsOf([...EYES_OPEN, ...look.front.filter((layer) => layer.rows.some((row) => row.includes("o")))], BX, BY)),
    closed: pathsOf(pixelsOf(EYES_CLOSED, BX, BY)),
    happy: pathsOf(pixelsOf(EYES_HAPPY, BX, BY)),
    work: look.work.map((frame) => pathsOf(pixelsOf(lineInk(frame), BX, BY))),
    rest: pathsOf(pixelsOf(lineInk(look.rest || look.work[0]), BX, BY)),
  }];
}));

const SLEEP_PATH = pathsOf(pixelsOf([at(0, 0, "zzzz", "..z.", ".z..", "zzzz"), at(5, -3, "zzz", ".z.", "zzz")], 17, 4))[0][1];
const FEET = (["left", "right"] as const).map((side) => (
  [side, pathsOf([[BX + (side === "left" ? 4 : 7), BY + 13, "l"], [BX + (side === "left" ? 5 : 8), BY + 13, "l"]])] as const
));

/** A picture only: the screen that uses it also writes the state as text. */
export const AgentSprite = memo(function AgentSprite({
  agent, state, className = "", celebrate = false, compact = false,
}: {
  agent: string;
  state: AgentState;
  className?: string;
  /** A little jump with happy eyes, when a job has just finished. */
  celebrate?: boolean;
  /** Only the agent, without its tool: for small places. */
  compact?: boolean;
}) {
  const look = LOOKS[agent] || LOOKS.reader;
  const drawn = DRAWN[agent] || DRAWN.reader;
  const asleep = state === "offline" || state === "paused";
  const inks: Record<string, string> = {
    d: `color-mix(in srgb, ${look.inks.b} 76%, #000)`,
    h: `color-mix(in srgb, ${look.inks.b} 55%, #FFF)`,
    g: "#96B55C",
    f: "#6E8A3C",
    w: "#FFFFFF",
    k: "#2B2420",
    l: "var(--bb-sprite-line)",
    p: `color-mix(in srgb, ${look.inks.b} 62%, #FFB3C6)`,
    ...look.inks,
  };
  const draw = (paths: Array<[string, string]>) => paths.map(([ink, d]) => <path key={ink} d={d} fill={inks[ink] || inks.k} />);
  const working = state === "working" && !compact;
  const frames = drawn.work;
  return (
    <svg
      viewBox={compact ? `${BX - 1} 0 16 ${SPRITE_SIZE.height}` : `0 0 ${SPRITE_SIZE.width} ${SPRITE_SIZE.height}`}
      className={`bb-sprite ${compact ? "bb-sprite--compact" : ""} ${celebrate ? "bb-sprite--finished" : ""} ${className}`}
      data-agent={agent}
      data-state={state}
      data-motion={look.motion}
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
    >
      <rect className="bb-sprite-shadow" x={BX + 2} y={BY + 14} width="10" height="1" />
      {FEET.map(([side, paths]) => <g key={side} className={`bb-sprite-foot bb-sprite-foot--${side}`}>{draw(paths)}</g>)}
      <g className="bb-sprite-body">
        {draw(drawn.back)}
        {draw(drawn.body)}
        {celebrate ? draw(drawn.happy) : asleep ? draw(drawn.closed) : (
          <>
            <g className="bb-sprite-open">{draw(drawn.open)}</g>
            <g className="bb-sprite-closed">{draw(drawn.closed)}</g>
          </>
        )}
      </g>
      {!compact && !asleep && (working ? (
        <g className={`bb-sprite-tool bb-sprite-frames bb-sprite-frames--${frames.length}`}>
          {frames.map((frame, index) => <g key={index} className="bb-sprite-frame">{draw(frame)}</g>)}
        </g>
      ) : state !== "idle" ? <g className="bb-sprite-tool">{draw(drawn.rest)}</g> : null)}
      {celebrate && (
        <g className="bb-sprite-stars" fill="#F2C230">
          <rect x={BX - 2} y={BY - 1} width="1" height="1" />
          <rect x={BX + 15} y={BY - 2} width="1" height="1" />
          <rect x={BX + 7} y={0} width="1" height="1" />
        </g>
      )}
      {state === "waiting" && !compact && (
        <g className="bb-sprite-dots" fill="var(--color-muted)">
          <rect x="22" y="1" width="1" height="1" />
          <rect x="24" y="1" width="1" height="1" />
          <rect x="26" y="1" width="1" height="1" />
        </g>
      )}
      {state === "paused" && <path className="bb-sprite-sleep" fill="var(--color-muted)" d={SLEEP_PATH} />}
    </svg>
  );
});
