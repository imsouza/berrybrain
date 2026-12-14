import { memo } from "react";

export type AgentState = "working" | "waiting" | "paused" | "idle" | "offline";

/*
 * The agents are drawn here, pixel by pixel, as little raspberries: one letter is
 * one pixel and "." is empty. Each one has the tool of its job.
 * b body, d shade, h light, g leaf, f dark leaf, w white, k ink, p cheek, t tool.
 * The ink of feet and tools is "l": it lies on the card, so it follows the theme.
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

const EYES_OPEN = [[4, 6, "k"], [4, 7, "k"], [9, 6, "k"], [9, 7, "k"], [5, 6, "w"], [10, 6, "w"]] as const;
const EYES_CLOSED = [[3, 7, "k"], [4, 7, "k"], [5, 7, "k"], [8, 7, "k"], [9, 7, "k"], [10, 7, "k"]] as const;
const FACE = [[6, 8, "k"], [7, 8, "k"], [3, 8, "p"], [10, 8, "p"]] as const;

const TOOLS: Record<string, string[]> = {
  // An open book.
  reader: [
    "........",
    "tttkkttt",
    "twwttwwt",
    "twwttwwt",
    "twwttwwt",
    "tttttttt",
    "...kk...",
  ],
  // A label with its string.
  concepts: [
    ".....kk.",
    "..tttk..",
    ".ttwttt.",
    "tttttttt",
    "tttttttt",
    ".tttttt.",
    "..tttt..",
  ],
  // A drawer of cards.
  memory: [
    ".wwwwww.",
    "tttttttt",
    "tttkkttt",
    "tttttttt",
    "tttttttt",
    "tttkkttt",
    "tttttttt",
  ],
  // Two nodes and their line.
  connector: [
    "......tt",
    "......tt",
    ".....k..",
    "...kk...",
    "..k.....",
    "tt......",
    "tt......",
  ],
  // A folded map with a route.
  cartographer: [
    "tt.ww.tt",
    "ttwwwwtt",
    "tkwwwwtt",
    "ttkwwktt",
    "ttwkkwtt",
    "ttwwwwtt",
    "tt.ww.tt",
  ],
  // A light bulb.
  insight: [
    "..tttt..",
    ".tthttt.",
    ".thtttt.",
    ".tttttt.",
    "..tttt..",
    "...kk...",
    "...kk...",
  ],
  // A judge's hammer.
  judge: [
    ".ttttt..",
    ".ttttt..",
    ".ttttt..",
    "...k....",
    "...k....",
    "...k....",
    "kkkkkkk.",
  ],
  // A magnifying glass.
  researcher: [
    "..kkk...",
    ".kwwwk..",
    ".kwtwk..",
    ".kwwwk..",
    "..kkkk..",
    ".....kk.",
    "......kk",
  ],
};

const SLEEP_PATH = pathsOf([
  ...pixelsOf(["zzzz", "..z.", ".z..", "zzzz"], 17, 4),
  ...pixelsOf(["zzz", ".z.", "zzz"], 22, 0),
])[0][1];

const COLORS: Record<string, { body: string; tool: string }> = {
  reader: { body: "#4F7CCB", tool: "#CC4168" },
  concepts: { body: "#D98A00", tool: "#4F7CCB" },
  memory: { body: "#8B6F9F", tool: "#D4A843" },
  connector: { body: "#2F9C82", tool: "#CC4168" },
  cartographer: { body: "#7FA04A", tool: "#D98A00" },
  insight: { body: "#C9A227", tool: "#F2CF4A" },
  judge: { body: "#CC4168", tool: "#9A6B3F" },
  researcher: { body: "#4A90A4", tool: "#A9D7E4" },
};

type Pixel = readonly [x: number, y: number, ink: string];

function pixelsOf(rows: string[], left: number, top: number): Pixel[] {
  return rows.flatMap((row, y) => [...row].flatMap((ink, x) => (
    ink === "." ? [] : [[left + x, top + y, ink] as const]
  )));
}

/** One path for each ink, with the pixels of a row joined. */
function pathsOf(pixels: readonly Pixel[]): Array<[ink: string, d: string]> {
  const byInk = new Map<string, Set<string>>();
  for (const [x, y, ink] of pixels) {
    byInk.set(ink, (byInk.get(ink) || new Set()).add(`${x},${y}`));
  }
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

const shift = (pixels: readonly Pixel[], left: number, top: number): Pixel[] => (
  pixels.map(([x, y, ink]) => [x + left, y + top, ink])
);

const LEFT = 1;
const TOP = 3;
const BODY_PATHS = pathsOf([...pixelsOf(BODY, LEFT, TOP), ...shift(FACE, LEFT, TOP)]);
const OPEN_PATHS = pathsOf(shift(EYES_OPEN, LEFT, TOP));
const CLOSED_PATHS = pathsOf(shift(EYES_CLOSED, LEFT, TOP));
const FEET = (["left", "right"] as const).map((side) => (
  [side, pathsOf([[side === "left" ? 5 : 8, 16, "l"], [side === "left" ? 6 : 9, 16, "l"]])] as const
));
const TOOL_PATHS = Object.fromEntries(
  Object.entries(TOOLS).map(([id, rows]) => [id, pathsOf(pixelsOf(rows.map((row) => row.replaceAll("k", "l")), 17, 9))]),
);

/** A picture only: the screen that uses it also writes the state as text. */
export const AgentSprite = memo(function AgentSprite({
  agent, state, className = "",
}: { agent: string; state: AgentState; className?: string }) {
  const colors = COLORS[agent] || COLORS.reader;
  const asleep = state === "offline" || state === "paused";
  const inks: Record<string, string> = {
    b: colors.body,
    d: `color-mix(in srgb, ${colors.body} 78%, #000)`,
    h: `color-mix(in srgb, ${colors.body} 55%, #FFF)`,
    g: "#96B55C",
    f: "#6E8A3C",
    w: "#FFFFFF",
    k: "#2B2420",
    l: "var(--bb-sprite-line)",
    p: `color-mix(in srgb, ${colors.body} 62%, #FFB3C6)`,
    t: colors.tool,
  };
  const draw = (paths: Array<[string, string]>) => paths.map(([ink, d]) => <path key={ink} d={d} fill={inks[ink]} />);
  return (
    <svg
      viewBox="0 0 26 18"
      className={`bb-sprite ${className}`}
      data-agent={agent}
      data-state={state}
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
    >
      <rect className="bb-sprite-shadow" x="3" y="17" width="10" height="1" />
      {FEET.map(([side, paths]) => <g key={side} className={`bb-sprite-foot bb-sprite-foot--${side}`}>{draw(paths)}</g>)}
      <g className="bb-sprite-body">
        {draw(BODY_PATHS)}
        {asleep ? draw(CLOSED_PATHS) : (
          <>
            <g className="bb-sprite-open">{draw(OPEN_PATHS)}</g>
            <g className="bb-sprite-closed">{draw(CLOSED_PATHS)}</g>
          </>
        )}
      </g>
      {!asleep && state !== "idle" && <g className="bb-sprite-tool">{draw(TOOL_PATHS[agent] || TOOL_PATHS.reader)}</g>}
      {state === "working" && (
        <g className="bb-sprite-sparks" fill={colors.tool}>
          <rect x="18" y="5" width="1" height="1" />
          <rect x="20" y="4" width="1" height="1" />
          <rect x="22" y="5" width="1" height="1" />
        </g>
      )}
      {state === "waiting" && (
        <g className="bb-sprite-dots" fill="var(--color-muted)">
          <rect x="18" y="5" width="1" height="1" />
          <rect x="20" y="5" width="1" height="1" />
          <rect x="22" y="5" width="1" height="1" />
        </g>
      )}
      {state === "paused" && (
        <path className="bb-sprite-sleep" fill="var(--color-muted)" d={SLEEP_PATH} />
      )}
    </svg>
  );
});
