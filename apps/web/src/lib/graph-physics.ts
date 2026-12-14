import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationNodeDatum,
} from "d3";

/**
 * Layout of the knowledge graph.
 *
 * Connected nodes follow forces: links pull by their weight, nodes of one group
 * gather around their common center, and no two nodes overlap. Nodes without a
 * connection give no information to a force, so they form an ordered ring around
 * the graph instead of drifting to random places.
 */
export interface PhysicsNode extends SimulationNodeDatum {
  id: string;
  x: number;
  y: number;
  r: number;
  /** Nodes of one group attract each other. Empty: no group. */
  group: string;
  /** Sorts the nodes of the ring, so that equal kinds stay side by side. */
  order: string;
}

export interface PhysicsEdge {
  source: string;
  target: string;
  /** From 0 to 1: how well supported the connection is. */
  weight: number;
}

export interface PhysicsOptions {
  width: number;
  height: number;
  /** Width divided by height of the visible area. */
  aspect: number;
  /** The positions come from an earlier layout: adjust them, do not start over. */
  settled: boolean;
}

type PhysicsLink = {
  source: PhysicsNode;
  target: PhysicsNode;
  weight: number;
};

export const COLLISION_PADDING = 6;
export const VELOCITY_DECAY = 0.36;
const ALPHA_MIN = 0.004;
const RING_GAP = 44;
const RING_SPACING = 30;
const RING_MAX_SPACING = 52;

export class GraphPhysics {
  private readonly simulation: Simulation<PhysicsNode, undefined>;
  private readonly nodesById: Map<string, PhysicsNode>;
  private readonly connected: PhysicsNode[];
  private readonly ring: PhysicsNode[];
  private readonly centerX: number;
  private readonly centerY: number;
  private readonly stretchX: number;
  private readonly stretchY: number;
  private outline = { x: 0, y: 0, radiusX: 0, radiusY: 0 };

  constructor(
    readonly nodes: PhysicsNode[],
    edges: PhysicsEdge[],
    { width, height, aspect, settled }: PhysicsOptions,
  ) {
    this.centerX = width / 2;
    this.centerY = height / 2;
    this.nodesById = new Map(nodes.map((node) => [node.id, node]));
    // Use a wide screen without flattening the graph.
    const stretch = Math.sqrt(Math.min(1.7, Math.max(0.7, aspect)));
    this.stretchX = stretch;
    this.stretchY = 1 / stretch;

    const links: PhysicsLink[] = [];
    const degree = new Map<string, number>();
    const pairs = new Set<string>();
    for (const edge of edges) {
      const source = this.nodesById.get(edge.source);
      const target = this.nodesById.get(edge.target);
      if (!source || !target || source === target) continue;
      const pair = edge.source < edge.target
        ? `${edge.source}\0${edge.target}`
        : `${edge.target}\0${edge.source}`;
      // Several relations between two nodes are one spring.
      if (pairs.has(pair)) continue;
      pairs.add(pair);
      links.push({ source, target, weight: edge.weight });
      degree.set(source.id, (degree.get(source.id) || 0) + 1);
      degree.set(target.id, (degree.get(target.id) || 0) + 1);
    }
    this.connected = nodes.filter((node) => degree.has(node.id));
    this.ring = nodes
      .filter((node) => !degree.has(node.id))
      .sort((a, b) => a.order.localeCompare(b.order) || a.id.localeCompare(b.id));

    const sameGroup = (link: PhysicsLink) =>
      Boolean(link.source.group) && link.source.group === link.target.group;
    const large = this.connected.length > 1_500;
    this.simulation = forceSimulation<PhysicsNode>(this.connected)
      .stop()
      .alpha(settled ? 0.12 : 1)
      .alphaMin(ALPHA_MIN)
      .alphaDecay(large ? 0.045 : 0.026)
      .velocityDecay(VELOCITY_DECAY)
      .force(
        "charge",
        forceManyBody<PhysicsNode>()
          .strength((node) => -26 - node.r * 9)
          .theta(large ? 1.05 : 0.85)
          .distanceMin(6)
          .distanceMax(large ? 320 : 620),
      )
      .force(
        "link",
        forceLink<PhysicsNode, PhysicsLink>(links)
          .distance((link) =>
            link.source.r + link.target.r + (sameGroup(link) ? 22 : 46))
          .strength((link) => {
            const shared = Math.min(
              degree.get(link.source.id) || 1,
              degree.get(link.target.id) || 1,
            );
            return ((0.45 + 0.4 * link.weight) * (sameGroup(link) ? 1 : 0.55)) / shared;
          }),
      )
      .force("group", groupForce(this.connected))
      .force(
        "collide",
        forceCollide<PhysicsNode>()
          .radius((node) => node.r * 1.15 + COLLISION_PADDING)
          .strength(0.9)
          .iterations(large ? 1 : 2),
      )
      .force("x", forceX<PhysicsNode>(this.centerX).strength(0.045 / this.stretchX))
      .force("y", forceY<PhysicsNode>(this.centerY).strength(0.045 / this.stretchY));
    this.placeRing(true);
  }

  get active(): boolean {
    return this.connected.length > 0
      && (this.simulation.alpha() >= ALPHA_MIN || this.simulation.alphaTarget() > 0);
  }

  /** Advance until ``ticks`` are done, or until ``deadline`` (a performance time). */
  advance(ticks: number, deadline = Number.POSITIVE_INFINITY): void {
    for (let tick = 0; tick < ticks && this.active; tick += 1) {
      this.simulation.tick();
      if (performance.now() >= deadline) break;
    }
    this.placeRing(false);
  }

  /**
   * Do the unstable first part at once, then turn the graph so that its long
   * side follows the long side of the screen. What is left is a calm movement.
   */
  prepare(milliseconds: number): void {
    this.advance(90, performance.now() + milliseconds);
    if (this.connected.length < 3 || this.connected.some((node) => node.fx != null)) return;
    let varianceX = 0;
    let varianceY = 0;
    let covariance = 0;
    for (const node of this.connected) {
      const x = node.x - this.centerX;
      const y = node.y - this.centerY;
      varianceX += x * x;
      varianceY += y * y;
      covariance += x * y;
    }
    const axis = 0.5 * Math.atan2(2 * covariance, varianceX - varianceY);
    const turn = (this.stretchX >= 1 ? 0 : Math.PI / 2) - axis;
    const cosine = Math.cos(turn);
    const sine = Math.sin(turn);
    for (const node of this.connected) {
      const x = node.x - this.centerX;
      const y = node.y - this.centerY;
      const speedX = node.vx || 0;
      const speedY = node.vy || 0;
      node.x = this.centerX + x * cosine - y * sine;
      node.y = this.centerY + x * sine + y * cosine;
      node.vx = speedX * cosine - speedY * sine;
      node.vy = speedX * sine + speedY * cosine;
    }
    this.placeRing(true);
  }

  drag(id: string, x: number, y: number): void {
    const node = this.nodesById.get(id);
    if (!node) return;
    node.fx = x;
    node.fy = y;
    node.x = x;
    node.y = y;
    // The neighbours follow while the pointer holds the node.
    this.simulation.alphaTarget(0.22);
    this.simulation.alpha(Math.max(this.simulation.alpha(), 0.22));
  }

  release(id: string): void {
    const node = this.nodesById.get(id);
    this.simulation.alphaTarget(0);
    if (!node) return;
    // The node stays where the user left it.
    node.fx = node.x;
    node.fy = node.y;
  }

  private placeRing(initial: boolean): void {
    if (!this.ring.length) return;
    if (!this.connected.length) {
      // Nothing to surround: an even disc, starting at the center.
      this.ring.forEach((node, index) => {
        const radius = index === 0 ? 0 : 20 * Math.sqrt(index);
        const angle = index * 2.399963229728653;
        this.place(
          node,
          this.centerX + radius * Math.cos(angle) * this.stretchX,
          this.centerY + radius * Math.sin(angle) * this.stretchY,
        );
      });
      return;
    }
    const target = enclosingEllipse(this.connected);
    const follow = initial ? 1 : 0.3;
    this.outline = {
      x: this.outline.x + (target.x - this.outline.x) * follow,
      y: this.outline.y + (target.y - this.outline.y) * follow,
      radiusX: this.outline.radiusX + (target.radiusX - this.outline.radiusX) * follow,
      radiusY: this.outline.radiusY + (target.radiusY - this.outline.radiusY) * follow,
    };
    let next = 0;
    for (let ring = 0; next < this.ring.length; ring += 1) {
      const gap = RING_GAP + ring * RING_SPACING;
      const outline = ellipseOutline(this.outline.radiusX + gap, this.outline.radiusY + gap);
      const capacity = Math.max(1, Math.floor(outline.length / RING_SPACING));
      const count = Math.min(capacity, this.ring.length - next);
      const spacing = Math.min(outline.length / count, RING_MAX_SPACING);
      // A few nodes make a short row under the graph; many close the ring.
      const start = outline.length / 4 - ((count - 1) * spacing) / 2;
      for (let index = 0; index < count; index += 1) {
        const [x, y] = outline.at(start + index * spacing);
        this.place(this.ring[next + index], this.outline.x + x, this.outline.y + y);
      }
      next += count;
    }
  }

  private place(node: PhysicsNode, x: number, y: number): void {
    node.x = node.fx ?? x;
    node.y = node.fy ?? y;
  }
}

/** Pulls the nodes of a group toward their common center. */
function groupForce(nodes: PhysicsNode[]) {
  const groups = new Map<string, PhysicsNode[]>();
  for (const node of nodes) {
    if (!node.group) continue;
    const members = groups.get(node.group);
    if (members) members.push(node);
    else groups.set(node.group, [node]);
  }
  const populated = [...groups.values()].filter((members) => members.length > 2);
  return (alpha: number) => {
    for (const members of populated) {
      let x = 0;
      let y = 0;
      for (const node of members) {
        x += node.x;
        y += node.y;
      }
      x /= members.length;
      y /= members.length;
      const pull = alpha * 0.16;
      for (const node of members) {
        node.vx = (node.vx || 0) + (x - node.x) * pull;
        node.vy = (node.vy || 0) + (y - node.y) * pull;
      }
    }
  };
}

/** A small ellipse, parallel to the axes, with every node inside. */
function enclosingEllipse(nodes: PhysicsNode[]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    minX = Math.min(minX, node.x - node.r);
    maxX = Math.max(maxX, node.x + node.r);
    minY = Math.min(minY, node.y - node.r);
    maxY = Math.max(maxY, node.y + node.r);
  }
  const x = (minX + maxX) / 2;
  const y = (minY + maxY) / 2;
  const halfWidth = Math.max(1, (maxX - minX) / 2);
  const halfHeight = Math.max(1, (maxY - minY) / 2, halfWidth / 2.2);
  let scale = 0;
  for (const node of nodes) {
    scale = Math.max(scale, Math.hypot((node.x - x) / halfWidth, (node.y - y) / halfHeight));
  }
  return { x, y, radiusX: halfWidth * scale, radiusY: halfHeight * scale };
}

/** Points at an equal distance along an ellipse. */
function ellipseOutline(radiusX: number, radiusY: number) {
  const steps = 180;
  const lengths = [0];
  for (let step = 1; step <= steps; step += 1) {
    const before = ((step - 1) / steps) * Math.PI * 2;
    const after = (step / steps) * Math.PI * 2;
    lengths.push(lengths[step - 1] + Math.hypot(
      radiusX * (Math.cos(after) - Math.cos(before)),
      radiusY * (Math.sin(after) - Math.sin(before)),
    ));
  }
  const length = lengths[steps];
  return {
    length,
    at(distance: number): [number, number] {
      const wanted = ((distance % length) + length) % length;
      let low = 0;
      let high = steps;
      while (high - low > 1) {
        const middle = (low + high) >> 1;
        if (lengths[middle] <= wanted) low = middle;
        else high = middle;
      }
      const part = (wanted - lengths[low]) / Math.max(1e-6, lengths[high] - lengths[low]);
      const angle = ((low + part) / steps) * Math.PI * 2;
      return [radiusX * Math.cos(angle), radiusY * Math.sin(angle)];
    },
  };
}
