"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, animate, m, useInView } from "motion/react";
import { Check, Cloud, Copy, FileText, Laptop } from "lucide-react";
import { AgentSprite } from "@/components/agents/agent-sprite";

const EASE = [0.22, 1, 0.36, 1] as const;

/* ---------- Write ---------- */

const NOTE_LINES = [
  { text: "# Coffee and sleep", kind: "title" },
  { text: "Caffeine stays in the body for about six hours.", kind: "text" },
  { text: "Coffee at 6\u00a0p.m. means a short night.", kind: "text" },
  { text: "#caffeine #sleep", kind: "tags" },
] as const;
const NOTE_LENGTH = NOTE_LINES.reduce((total, line) => total + line.text.length, 0);

export function WritingNote({ still }: { still: boolean }) {
  const card = useRef<HTMLDivElement>(null);
  const seen = useInView(card, { once: true, amount: 0.5 });
  const [typed, setTyped] = useState(0);

  useEffect(() => {
    if (!seen || still) return;
    const typing = animate(0, NOTE_LENGTH, {
      duration: 4.2,
      delay: 0.5,
      ease: "linear",
      onUpdate: (value) => setTyped(Math.round(value)),
    });
    return () => typing.stop();
  }, [seen, still]);

  const shown = still ? NOTE_LENGTH : typed;
  const done = shown >= NOTE_LENGTH;
  let before = 0;
  return (
    <m.div
      ref={card}
      className="bb-paper"
      role="img"
      aria-label="A Markdown note about coffee and sleep, saved as coffee-and-sleep.md"
      initial={{ opacity: 0, y: 90, rotate: 5 }}
      whileInView={{ opacity: 1, y: 0, rotate: -2 }}
      viewport={{ once: true, amount: 0.3 }}
      transition={{ type: "spring", stiffness: 70, damping: 15 }}
    >
      <div className="bb-paper-bar">
        <span className="flex min-w-0 items-center gap-2"><FileText className="size-5 shrink-0 text-accent" /><span className="truncate">coffee-and-sleep.md</span></span>
        <span className="flex shrink-0 items-center gap-2 text-muted"><span className={`size-2.5 rounded-full ${done ? "bg-success" : "bg-warning"}`} />{done ? "Saved" : "Writing"}</span>
      </div>
      <div className="bb-paper-text">
        {NOTE_LINES.map((line) => {
          const here = Math.min(Math.max(shown - before, 0), line.text.length);
          const writing = !done && shown >= before && here < line.text.length;
          before += line.text.length;
          return (
            <p key={line.text} data-kind={line.kind}>
              {line.text.slice(0, here)}
              {writing && <span className="bb-caret" />}
              {/* The rest keeps its place, so the card does not grow while it is written. */}
              <span className="opacity-0">{line.text.slice(here)}</span>
            </p>
          );
        })}
      </div>
    </m.div>
  );
}

/* ---------- Connect ---------- */

type GraphNode = { id: string; label: string; note?: boolean; wide: [number, number]; narrow: [number, number] };

const GRAPH_NODES: GraphNode[] = [
  { id: "coffee", label: "Coffee and sleep", note: true, wide: [0.13, 0.3], narrow: [0.3, 0.14] },
  { id: "log", label: "Weekly log", note: true, wide: [0.74, 0.16], narrow: [0.76, 0.3] },
  { id: "evening", label: "Evening routine", note: true, wide: [0.17, 0.82], narrow: [0.3, 0.74] },
  { id: "run", label: "Morning run", note: true, wide: [0.82, 0.86], narrow: [0.74, 0.9] },
  { id: "caffeine", label: "caffeine", wide: [0.43, 0.02], narrow: [0.7, 0.08] },
  { id: "sleep", label: "sleep", wide: [0.42, 0.5], narrow: [0.46, 0.44] },
  { id: "monday", label: "Monday", wide: [0.93, 0.44], narrow: [0.84, 0.5] },
  { id: "energy", label: "energy", wide: [0.67, 0.58], narrow: [0.7, 0.66] },
  { id: "habits", label: "habits", wide: [0.5, 0.96], narrow: [0.46, 0.92] },
];
const GRAPH_EDGES = [
  ["coffee", "caffeine"], ["coffee", "sleep"], ["evening", "sleep"], ["evening", "habits"], ["log", "monday"],
  ["log", "sleep"], ["caffeine", "log"], ["run", "energy"], ["run", "habits"], ["sleep", "energy"], ["monday", "energy"],
] as const;

export function GrowingGraph({ still }: { still: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const seen = useInView(box, { once: true, amount: 0.4 });
  const visible = useInView(box, { amount: 0.2 });
  const [size, setSize] = useState({ width: 820, height: 600 });

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) setSize({ width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const narrow = size.width < 560;
  const radius = narrow ? 11 : Math.max(15, Math.min(30, size.width / 32));
  const font = narrow ? 14 : Math.max(17, Math.min(28, size.width / 34));
  const at = (id: string) => {
    const [x, y] = GRAPH_NODES.find((node) => node.id === id)![narrow ? "narrow" : "wide"];
    return { x: x * size.width, y: y * (size.height - font * 2.4) + radius };
  };

  return (
    <div ref={box} className="bb-graph-stage" role="img" aria-label="Four notes joined by five ideas: caffeine, sleep, Monday, energy and habits">
      <svg viewBox={`0 0 ${size.width} ${size.height}`} aria-hidden="true">
        {GRAPH_EDGES.map(([from, to], index) => {
          const [a, b] = [at(from), at(to)];
          return (
            <m.line
              key={`${from}-${to}`}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              className="bb-graph-edge"
              initial={{ pathLength: 0 }}
              animate={{ pathLength: seen ? 1 : 0 }}
              transition={{ duration: 0.9, delay: 0.7 + index * 0.12, ease: "easeInOut" }}
            />
          );
        })}
        {!still && visible && GRAPH_EDGES.filter((_, index) => index % 2 === 0).map(([from, to], index) => {
          const [a, b] = [at(from), at(to)];
          return (
            <m.circle
              key={`signal-${from}-${to}`}
              r={narrow ? 3 : 5}
              className="bb-graph-signal"
              initial={{ cx: a.x, cy: a.y, opacity: 0 }}
              animate={{ cx: [a.x, b.x], cy: [a.y, b.y], opacity: [0, 1, 1, 0] }}
              transition={{ duration: 2.2, delay: 2.4 + index * 0.6, repeat: Infinity, repeatDelay: 1.6, ease: "easeInOut" }}
            />
          );
        })}
        {GRAPH_NODES.map((node, index) => {
          const { x, y } = at(node.id);
          return (
            <m.g
              key={node.id}
              initial={{ scale: 0, opacity: 0 }}
              animate={seen ? { scale: 1, opacity: 1 } : {}}
              transition={{ type: "spring", stiffness: 220, damping: 14, delay: 0.15 + index * 0.09 }}
            >
              {node.note
                ? <circle cx={x} cy={y} r={radius} className="bb-graph-note" />
                : <rect x={x - radius * 0.8} y={y - radius * 0.8} width={radius * 1.6} height={radius * 1.6} rx="3" transform={`rotate(45 ${x} ${y})`} className="bb-graph-idea" />}
              <text x={x} y={y + radius + font * 1.15} fontSize={font} fontWeight={node.note ? 700 : 500} textAnchor="middle">{node.label}</text>
            </m.g>
          );
        })}
      </svg>
    </div>
  );
}

/* ---------- Ask ---------- */

const ANSWER = "On Sundays you drink coffee at 6\u00a0p.m. Caffeine stays for about six hours, so the night is short.";

export function AskedQuestion() {
  const words = ANSWER.split(" ");
  return (
    <m.div className="bb-talk" initial="hidden" whileInView="shown" viewport={{ once: true, amount: 0.45 }}>
      <m.p
        className="bb-talk-question"
        variants={{ hidden: { opacity: 0, x: 80, scale: 0.9 }, shown: { opacity: 1, x: 0, scale: 1 } }}
        transition={{ type: "spring", stiffness: 120, damping: 16 }}
      >
        Why am I tired on Mondays?
      </m.p>
      <m.div
        className="bb-talk-answer"
        variants={{ hidden: { opacity: 0, x: -80, scale: 0.94 }, shown: { opacity: 1, x: 0, scale: 1 } }}
        transition={{ type: "spring", stiffness: 110, damping: 17, delay: 0.8 }}
      >
        <m.p variants={{ shown: { transition: { staggerChildren: 0.07, delayChildren: 1.2 } } }}>
          {words.map((word, index) => (
            <m.span key={index} variants={{ hidden: { opacity: 0 }, shown: { opacity: 1 } }}>{word}{index < words.length - 1 ? " " : ""}</m.span>
          ))}
        </m.p>
        <ul aria-label="Notes used in the answer">
          {["Weekly log", "Coffee and sleep"].map((note, index) => (
            <m.li
              key={note}
              variants={{ hidden: { opacity: 0, y: 24, scale: 0.8 }, shown: { opacity: 1, y: 0, scale: 1 } }}
              transition={{ type: "spring", stiffness: 260, damping: 16, delay: 2.9 + index * 0.2 }}
            >
              <FileText className="size-5 text-accent" aria-hidden="true" />{note}
            </m.li>
          ))}
        </ul>
      </m.div>
    </m.div>
  );
}

/* ---------- Agents ---------- */

const AGENTS = [
  ["reader", "Reader", "Reads each new note."],
  ["concepts", "Concept keeper", "Finds the ideas in it."],
  ["memory", "Memory", "Makes it easy to find."],
  ["connector", "Connector", "Links what belongs together."],
  ["cartographer", "Cartographer", "Draws the map."],
  ["insight", "Insight finder", "Looks for patterns and gaps."],
  ["judge", "Judge", "Checks the evidence."],
  ["researcher", "Researcher", "Compares with the web."],
] as const;

export function AgentParade({ still }: { still: boolean }) {
  const stage = useRef<HTMLDivElement>(null);
  const seen = useInView(stage, { once: true, amount: 0.4 });
  const [spot, setSpot] = useState(0);
  const [chosen, setChosen] = useState(false);

  // Each one is presented once; after that, the reader chooses.
  useEffect(() => {
    if (!seen || still || chosen || spot >= AGENTS.length - 1) return;
    const next = setTimeout(() => setSpot(spot + 1), spot === 0 ? 2600 : 1000);
    return () => clearTimeout(next);
  }, [seen, still, chosen, spot]);

  const [, name, job] = AGENTS[spot];
  return (
    <div ref={stage} className="bb-parade">
      <div className="bb-parade-caption">
        <AnimatePresence mode="wait" initial={false}>
          <m.p key={name} initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -18 }} transition={{ duration: 0.18 }}>
            <strong>{name}</strong> {job}
          </m.p>
        </AnimatePresence>
      </div>
      <div className="bb-parade-ground" role="group" aria-label="The agents">
        {AGENTS.map(([id, label], index) => (
          <m.button
            key={id}
            type="button"
            aria-pressed={index === spot}
            aria-label={label}
            className="bb-parade-agent"
            style={{ "--bb-sprite-offset": `${index * -0.37}s` } as React.CSSProperties}
            initial={{ x: "-110vw" }}
            animate={{ x: seen ? "0vw" : "-110vw" }}
            transition={{ duration: 1.7, delay: (AGENTS.length - 1 - index) * 0.1, ease: [0.2, 0.7, 0.3, 1] }}
            onClick={() => {
              setChosen(true);
              setSpot(index);
            }}
          >
            <AgentSprite agent={id} state={index === spot ? "working" : "idle"} />
          </m.button>
        ))}
      </div>
    </div>
  );
}

/* ---------- Your data ---------- */

const PLACES = {
  local: { label: "My computer", ai: "Ollama, on your computer", cost: "No API cost" },
  cloud: { label: "Cloud", ai: "The provider that you choose", cost: "Tokens and cost on screen" },
} as const;

export function WhereItRuns() {
  const [place, setPlace] = useState<keyof typeof PLACES>("local");
  const facts = [
    ["Your notes", "Markdown files on your disk", false],
    ["The AI", PLACES[place].ai, true],
    ["The cost", PLACES[place].cost, true],
  ] as const;
  return (
    <div className="bb-place">
      <div className="bb-place-switch" role="group" aria-label="Where the AI runs">
        <m.span
          aria-hidden="true"
          className="bb-place-thumb"
          initial={false}
          animate={{ x: place === "local" ? "0%" : "100%" }}
          transition={{ type: "spring", stiffness: 260, damping: 24 }}
        />
        {(Object.keys(PLACES) as Array<keyof typeof PLACES>).map((id) => {
          const Icon = id === "local" ? Laptop : Cloud;
          return (
            <button key={id} type="button" aria-pressed={place === id} onClick={() => setPlace(id)}>
              <Icon aria-hidden="true" />{PLACES[id].label}
            </button>
          );
        })}
      </div>
      <dl aria-live="polite">
        {facts.map(([term, value, changes]) => (
          <div key={term}>
            <dt>{term}</dt>
            <dd>
              <AnimatePresence mode="wait" initial={false}>
                <m.span
                  key={changes ? `${place}-${term}` : term}
                  initial={{ opacity: 0, y: 22 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -22 }}
                  transition={{ duration: 0.22, ease: EASE }}
                >
                  {value}
                </m.span>
              </AnimatePresence>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/* ---------- Start ---------- */

const COMMANDS = [
  "git clone https://github.com/imsouza/berrybrain && cd berrybrain",
  "cp .env.example .env",
  "docker compose up -d",
] as const;

export function StartCommands() {
  const [copied, setCopied] = useState(false);
  return (
    <m.div className="bb-terminal" initial="hidden" whileInView="shown" viewport={{ once: true, amount: 0.4 }} transition={{ staggerChildren: 0.35, delayChildren: 0.3 }}>
      <ol tabIndex={0} aria-label="Commands to start BerryBrain">
        {COMMANDS.map((command) => (
          <m.li key={command} variants={{ hidden: { opacity: 0, x: -30 }, shown: { opacity: 1, x: 0 } }}>
            <span aria-hidden="true">$ </span><code>{command}</code>
          </m.li>
        ))}
      </ol>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard?.writeText(COMMANDS.join("\n")).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
          });
        }}
      >
        {copied ? <Check className="size-5" aria-hidden="true" /> : <Copy className="size-5" aria-hidden="true" />}
        {copied ? "Copied" : "Copy commands"}
      </button>
    </m.div>
  );
}
