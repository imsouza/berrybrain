import { GraphPhysics, type PhysicsEdge, type PhysicsNode, type PhysicsOptions } from "@/lib/graph-physics";

type LayoutMessage =
  | ({ type: "init"; nodes: PhysicsNode[]; edges: PhysicsEdge[]; still: boolean } & PhysicsOptions)
  | { type: "drag"; id: string; x: number; y: number }
  | { type: "release"; id: string };

/** Positions are ``x, y`` pairs in the order of the nodes of the first message. */
export type LayoutUpdate = { done: boolean; positions: Float32Array };

const FRAME_MS = 16;
let physics: GraphPhysics | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

function publish(done: boolean) {
  if (!physics) return;
  const positions = new Float32Array(physics.nodes.length * 2);
  physics.nodes.forEach((node, index) => {
    positions[index * 2] = node.x;
    positions[index * 2 + 1] = node.y;
  });
  const update: LayoutUpdate = { done, positions };
  self.postMessage(update, { transfer: [positions.buffer] });
}

function run() {
  timer = null;
  if (!physics) return;
  physics.advance(2, performance.now() + FRAME_MS);
  publish(!physics.active);
  if (physics.active) timer = setTimeout(run, FRAME_MS);
}

function schedule() {
  if (timer === null) timer = setTimeout(run, 0);
}

self.onmessage = ({ data }: MessageEvent<LayoutMessage>) => {
  if (data.type === "drag") {
    physics?.drag(data.id, data.x, data.y);
    schedule();
    return;
  }
  if (data.type === "release") {
    physics?.release(data.id);
    schedule();
    return;
  }
  if (timer !== null) clearTimeout(timer);
  timer = null;
  physics = new GraphPhysics(data.nodes, data.edges, data);
  if (!data.settled) {
    // Nothing is shown until this first answer: most of the way is done here, out of
    // sight, so that what the screen shows afterwards is only a small calm movement.
    physics.prepare(data.still ? 800 : 500);
    if (!data.still) physics.advance(260, performance.now() + 900);
  }
  if (data.still) {
    physics.advance(400, performance.now() + 2_000);
    publish(true);
    return;
  }
  publish(!physics.active);
  if (physics.active) schedule();
};
