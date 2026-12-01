import type { StoryReadinessState } from "./readiness.js";
import type { StoryStatus } from "./schema.js";
import { isDeliveredStatus } from "./status.js";

/** What the graph needs of a story: an internal story card has all of it. */
export interface DependencyGraphStory {
  id: string;
  title: string;
  status: StoryStatus;
  release: string;
  dependsOn?: readonly { id: string }[];
  readiness?: { state: StoryReadinessState; blocking: readonly unknown[] };
}

/** `chain` follows every upstream link. `direct` keeps the release's stories and their direct prerequisites. */
export type DependencyGraphDepth = "direct" | "chain";
export const dependencyGraphDepths: readonly DependencyGraphDepth[] = ["chain", "direct"];

/** Whether the Dependencies tab shows the graph or the list, which holds the same content. */
export type DependencyGraphShow = "graph" | "list";
export const dependencyGraphShows: readonly DependencyGraphShow[] = ["graph", "list"];

/** A story in the graph, with its place in the layout. */
export interface DependencyGraphNode {
  id: string;
  title: string;
  status: StoryStatus;
  release: string;
  /** False for a prerequisite from another release. */
  inRelease: boolean;
  readiness?: StoryReadinessState;
  /** How many direct prerequisites are not merged or shipped yet. */
  waitingFor: number;
  /** IDs of its prerequisites in the graph, in `dependsOn` order. */
  prerequisites: string[];
  /** Its column, by longest path from a story with no prerequisite in the graph, and its row in that column. */
  layer: number;
  row: number;
  x: number;
  y: number;
}

/** An arrow from a prerequisite to the story that waits for it. */
export interface DependencyGraphEdge {
  from: string;
  to: string;
  /** True when the prerequisite is merged or shipped. */
  met: boolean;
  /** The SVG path from the prerequisite's right edge to the dependent's left edge. */
  path: string;
  /** The arrowhead at the dependent's end, as an SVG path. */
  arrow: string;
}

/**
 * A release's stories and their prerequisites as a left-to-right layered graph, worked out from
 * the recorded `dependsOn` links each time and never saved. Internal only.
 */
export interface DependencyGraph {
  /** In layout order: by column, then row, which is also the keyboard order. */
  nodes: DependencyGraphNode[];
  edges: DependencyGraphEdge[];
  width: number;
  height: number;
  /** How many nodes are in the release, and how many come from other releases. */
  inRelease: number;
  outside: number;
}

/** Node size and spacing in pixels: the mockup's, a little taller so a two-line title fits above a readiness label. */
export const dependencyGraphSizes = { nodeWidth: 198, nodeHeight: 104, gapX: 36, gapY: 16, padding: 18 } as const;

/** Down-and-up passes of the crossing reduction. A few are enough for a map this size. */
const sweeps = 4;

/** The stories in the graph: the release's, except cut ones, then the prerequisites they reach. */
function graphScope(stories: readonly DependencyGraphStory[], releaseId: string, depth: DependencyGraphDepth, prerequisitesOf: (id: string) => string[]) {
  const roots = stories.filter(story => story.release === releaseId && story.status !== "cut").map(story => story.id);
  const scope = new Set(roots);
  let frontier = roots;
  while (frontier.length) {
    const next = frontier.flatMap(prerequisitesOf).filter(id => !scope.has(id));
    for (const id of next) scope.add(id);
    frontier = depth === "chain" ? next : [];
  }
  return scope;
}

/** Each story's column: the longest path from a story with no prerequisite in the graph. `visiting` guards against a cycle in an unvalidated map. */
function layersOf(ids: readonly string[], prerequisitesOf: (id: string) => string[]) {
  const layers = new Map<string, number>();
  const visiting = new Set<string>();
  const layerOf = (id: string): number => {
    const known = layers.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const layer = Math.max(-1, ...prerequisitesOf(id).map(layerOf)) + 1;
    visiting.delete(id);
    layers.set(id, layer);
    return layer;
  };
  for (const id of ids) layerOf(id);
  return layers;
}

/**
 * Orders each column to reduce crossings, by the average row of each story's neighbours in the
 * column before (sweeping right) or after (sweeping left). Ties keep map order, so it is deterministic.
 */
function orderColumns(columns: string[][], neighbours: { before: (id: string) => string[]; after: (id: string) => string[] }) {
  const rows = new Map<string, number>();
  const number = (column: readonly string[]) => {
    for (const [index, id] of column.entries()) rows.set(id, index);
  };
  columns.forEach(number);
  const sortBy = (column: string[], linked: (id: string) => string[]) => {
    const centre = new Map(column.map((id, index) => {
      const known = linked(id).flatMap(other => rows.get(other) ?? []);
      return [id, known.length ? known.reduce((sum, row) => sum + row, 0) / known.length : index];
    }));
    column.sort((a, b) => (centre.get(a) ?? 0) - (centre.get(b) ?? 0));
    number(column);
  };
  for (let pass = 0; pass < sweeps; pass++) {
    for (let index = 1; index < columns.length; index++) sortBy(columns[index] ?? [], neighbours.before);
    for (let index = columns.length - 2; index >= 0; index--) sortBy(columns[index] ?? [], neighbours.after);
  }
  return rows;
}

/** A curve from the right middle of one node to the left middle of the next. */
function edgePath(from: { x: number; y: number }, to: { x: number; y: number }) {
  const { nodeWidth, nodeHeight } = dependencyGraphSizes;
  const x1 = from.x + nodeWidth;
  const y1 = from.y + nodeHeight / 2;
  const x2 = to.x;
  const y2 = to.y + nodeHeight / 2;
  const bend = Math.max(12, (x2 - x1) / 2);
  // The curve ends level, so the arrowhead points right.
  return { path: `M${x1} ${y1} C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`, arrow: `M${x2} ${y2} l-8 -4.5 v9 z` };
}

/**
 * Lays out a release's stories and the prerequisites they depend on as a layered graph: columns by
 * longest path from a story with no prerequisite, rows ordered to reduce crossings, arrows from each
 * prerequisite to the story waiting for it. Returns undefined when the release has no stories to show.
 */
export function dependencyGraph(
  stories: readonly DependencyGraphStory[],
  releaseId: string,
  { depth = "chain" }: { depth?: DependencyGraphDepth } = {},
): DependencyGraph | undefined {
  const byId = new Map(stories.map(story => [story.id, story]));
  const position = new Map(stories.map((story, index) => [story.id, index]));
  const allPrerequisites = new Map(stories.map(story => [
    story.id,
    [...new Set((story.dependsOn ?? []).map(item => item.id))].filter(id => id !== story.id && byId.has(id)),
  ]));
  const prerequisitesOf = (id: string) => allPrerequisites.get(id) ?? [];
  const scope = graphScope(stories, releaseId, depth, prerequisitesOf);
  if (!scope.size) return undefined;

  const ids = [...scope].sort((a, b) => (position.get(a) ?? 0) - (position.get(b) ?? 0));
  const inScope = (id: string) => prerequisitesOf(id).filter(prerequisite => scope.has(prerequisite));
  const dependents = new Map<string, string[]>(ids.map(id => [id, []]));
  for (const id of ids) for (const prerequisite of inScope(id)) dependents.get(prerequisite)?.push(id);
  const layers = layersOf(ids, inScope);
  const columns: string[][] = [];
  for (const id of ids) {
    const layer = layers.get(id) ?? 0;
    columns[layer] ??= [];
    columns[layer].push(id);
  }
  const rows = orderColumns(columns, { before: inScope, after: id => dependents.get(id) ?? [] });

  const { nodeWidth, nodeHeight, gapX, gapY, padding } = dependencyGraphSizes;
  const nodes = columns.flatMap(column => column.map((id): DependencyGraphNode => {
    const story = byId.get(id) as DependencyGraphStory;
    const layer = layers.get(id) ?? 0;
    const row = rows.get(id) ?? 0;
    return {
      id,
      title: story.title,
      status: story.status,
      release: story.release,
      inRelease: story.release === releaseId,
      ...(story.readiness ? { readiness: story.readiness.state } : {}),
      waitingFor: story.readiness?.blocking.length ?? 0,
      prerequisites: inScope(id),
      layer,
      row,
      x: padding + layer * (nodeWidth + gapX),
      y: padding + row * (nodeHeight + gapY),
    };
  }));
  const placed = new Map(nodes.map(node => [node.id, node]));
  const edges = nodes.flatMap(node => node.prerequisites.map((id): DependencyGraphEdge => {
    const from = placed.get(id) as DependencyGraphNode;
    return { from: id, to: node.id, met: isDeliveredStatus(from.status), ...edgePath(from, node) };
  }));
  const tallest = Math.max(...columns.map(column => column.length));
  const inRelease = nodes.filter(node => node.inRelease).length;
  return {
    nodes,
    edges,
    width: padding * 2 + columns.length * nodeWidth + (columns.length - 1) * gapX,
    height: padding * 2 + tallest * nodeHeight + (tallest - 1) * gapY,
    inRelease,
    outside: nodes.length - inRelease,
  };
}

/** The release a Dependencies tab opens on by default: the first with a planned or in-progress story, else the first. */
export function defaultDependencyRelease(releases: readonly { id: string }[], stories: readonly DependencyGraphStory[]): string | undefined {
  const open = new Set(stories.filter(story => story.status === "planned" || story.status === "in-progress").map(story => story.release));
  return (releases.find(release => open.has(release.id)) ?? releases[0])?.id;
}
