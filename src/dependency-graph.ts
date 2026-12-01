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
  /** False for a story from another release: another than the release shown, or the focused story's. */
  inRelease: boolean;
  /** True for the story the view is focused on. */
  focus?: boolean;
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
  /** The story the view is focused on, with how many of its prerequisites and dependents the graph shows. */
  focus?: { id: string; prerequisites: number; dependents: number };
  /** Stories the `keep` filter leaves out. */
  filtered: number;
  /** Merged and shipped stories left out because the graph was larger than its limit. */
  truncated: number;
}

/** What the graph covers and leaves out. Every option is optional. */
export interface DependencyGraphOptions {
  /** How far the links are followed. Defaults to `chain`. */
  depth?: DependencyGraphDepth;
  /**
   * Focuses on this story instead of the release: the story, its prerequisites and the stories
   * waiting for it, from any release. Another release's stories are those outside the story's own.
   */
  story?: string;
  /** Leaves out the stories it returns false for, such as by status. The focused story always stays. */
  keep?: (story: DependencyGraphStory) => boolean;
  /**
   * Above this many stories, merged and shipped stories outside the focus are left out, and so are
   * the links reached only through them. Unfinished prerequisites always stay, so no blocking link is hidden.
   */
  limit?: number;
}

/** How many stories a graph shows before it leaves out merged and shipped prerequisites. */
export const dependencyGraphLimit = 20;

/** Node size and spacing in pixels: the mockup's, a little taller so a two-line title fits above a readiness label. */
export const dependencyGraphSizes = { nodeWidth: 198, nodeHeight: 104, gapX: 36, gapY: 16, padding: 18 } as const;

/** Down-and-up passes of the crossing reduction. A few are enough for a map this size. */
const sweeps = 4;

/**
 * The stories reached from the roots: their prerequisites, then the stories waiting for them, one link
 * away or every link away. Only stories `through` accepts are added, and only they lead on.
 */
function graphScope(roots: readonly string[], depth: DependencyGraphDepth, links: readonly ((id: string) => string[])[], through: (id: string) => boolean) {
  const scope = new Set(roots);
  const reached = links.map(next => {
    const found = new Set<string>();
    let frontier = roots;
    while (frontier.length) {
      const step = [...new Set(frontier.flatMap(next))].filter(id => !scope.has(id) && through(id));
      for (const id of step) {
        scope.add(id);
        found.add(id);
      }
      frontier = depth === "chain" ? step : [];
    }
    return found;
  });
  return { scope, reached };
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

/** Each story's known prerequisites, once each and never itself, and the stories waiting for it. */
function storyLinks(stories: readonly DependencyGraphStory[]) {
  const byId = new Map(stories.map(story => [story.id, story]));
  const prerequisites = new Map(stories.map(story => [
    story.id,
    [...new Set((story.dependsOn ?? []).map(item => item.id))].filter(id => id !== story.id && byId.has(id)),
  ]));
  const prerequisitesOf = (id: string) => prerequisites.get(id) ?? [];
  const dependents = new Map<string, string[]>(stories.map(story => [story.id, []]));
  for (const story of stories) for (const id of prerequisitesOf(story.id)) dependents.get(id)?.push(story.id);
  return { byId, prerequisitesOf, dependentsOf: (id: string) => dependents.get(id) ?? [] };
}

/**
 * The stories a graph shows: the roots and the stories linked to them, less those `keep` leaves out.
 * Above `limit`, only unfinished stories lead on, so no blocking link is hidden. Counts what each left out.
 */
function visibleScope(
  byId: ReadonlyMap<string, DependencyGraphStory>,
  roots: readonly string[],
  links: readonly ((id: string) => string[])[],
  { depth, keep, limit }: { depth: DependencyGraphDepth; keep: (id: string) => boolean; limit: number },
) {
  const visible = (through: (id: string) => boolean) => {
    const { scope, reached } = graphScope(roots, depth, links, through);
    const shown = (ids: Set<string>) => new Set([...ids].filter(keep));
    return { all: scope.size, scope: shown(scope), reached: reached.map(shown) };
  };
  const everything = visible(() => true);
  const narrowed = everything.scope.size > limit ? visible(id => !isDeliveredStatus((byId.get(id) as DependencyGraphStory).status)) : everything;
  return { ...narrowed, filtered: everything.all - everything.scope.size, truncated: everything.scope.size - narrowed.scope.size };
}

/**
 * Lays out a release's stories, or one story, and the stories linked to them as a layered graph: columns by
 * longest path from a story with no prerequisite, rows ordered to reduce crossings, arrows from each
 * prerequisite to the story waiting for it. Returns undefined when there are no stories to show.
 */
export function dependencyGraph(
  stories: readonly DependencyGraphStory[],
  releaseId: string,
  { depth = "chain", story: focusId, keep = () => true, limit = Number.POSITIVE_INFINITY }: DependencyGraphOptions = {},
): DependencyGraph | undefined {
  const { byId, prerequisitesOf, dependentsOf } = storyLinks(stories);
  const position = new Map(stories.map((story, index) => [story.id, index]));
  const focus = focusId === undefined ? undefined : byId.get(focusId);
  const home = focus?.release ?? releaseId;
  const roots = focus ? [focus.id] : stories.filter(story => story.release === releaseId && story.status !== "cut").map(story => story.id);
  const links = focus ? [prerequisitesOf, dependentsOf] : [prerequisitesOf];
  const kept = (id: string) => id === focus?.id || keep(byId.get(id) as DependencyGraphStory);
  const { scope, reached, filtered, truncated } = visibleScope(byId, roots, links, { depth, keep: kept, limit });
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
      inRelease: story.release === home,
      ...(id === focus?.id ? { focus: true } : {}),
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
    ...(focus ? { focus: { id: focus.id, prerequisites: reached[0]?.size ?? 0, dependents: reached[1]?.size ?? 0 } } : {}),
    filtered,
    truncated,
  };
}

/** The release a Dependencies tab opens on by default: the first with a planned or in-progress story, else the first. */
export function defaultDependencyRelease(releases: readonly { id: string }[], stories: readonly DependencyGraphStory[]): string | undefined {
  const open = new Set(stories.filter(story => story.status === "planned" || story.status === "in-progress").map(story => story.release));
  return (releases.find(release => open.has(release.id)) ?? releases[0])?.id;
}
