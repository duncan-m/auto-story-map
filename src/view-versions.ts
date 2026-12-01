import { diffStoryMaps, type StoryMapDiff } from "./diff.js";
import { historyAsOf, type StoryMapHistory, type StoryMapSnapshot } from "./history.js";
import { parseHistoricalStoryMap, type StoryMapDocument } from "./schema.js";
import { storyStatusLabels } from "./status.js";

// The internal board's Version picker (ESM-115). Named versions' maps come from the history file's
// `snapshots`, so the board never needs Git. Nothing here runs for customers: getStoryMapPage only
// calls it for internal viewers, and the customer view ignores `?version`.

/** A named version on the board's Version picker. */
export interface StoryMapNamedVersion {
  /** The `?version=` value that shows it: its first tag, or its short commit when it has none. */
  id: string;
  commit: string;
  /** UTC time the version reached the history's branch. */
  at: string;
  /** Tags that point at it, newest first. */
  tags: string[];
  /** Titles of the releases whose stories were all shipped first at this version. */
  shippedReleases: string[];
}

/** A named version that changed one story, with a one-line summary of the change. */
export interface StoryMapStoryVersion {
  id: string;
  summary: string;
}

/** The named versions an internal board can show, from the history file's `snapshots`. */
export interface StoryMapVersions {
  /** Named versions, newest first. */
  named: StoryMapNamedVersion[];
  /** How many older named versions the history file left out. Absent when none were. */
  skipped?: number;
  /** The version the board shows, when `?version=` names one, with what changed from it to the current map. */
  shown?: StoryMapNamedVersion & { changes: StoryMapDiff };
  /** With `?versionsOf=`: the named versions that changed that story, newest first. */
  story?: { id: string; versions: StoryMapStoryVersion[] };
}

type Story = StoryMapDocument["stories"][number];

const shortCommit = (commit: string) => commit.slice(0, 7);

/**
 * The `?version=` value of an untagged snapshot: its short commit, or 12 characters when another
 * untagged snapshot starts with the same 7, so each version keeps a link of its own.
 */
function snapshotId(snapshot: StoryMapSnapshot, snapshots: readonly StoryMapSnapshot[]) {
  if (snapshot.tags?.length) return snapshot.tags[0];
  const short = shortCommit(snapshot.commit);
  const shared = snapshots.some(other => other !== snapshot && !other.tags?.length && other.commit.startsWith(short));
  return shared ? snapshot.commit.slice(0, 12) : short;
}

function label(snapshot: StoryMapSnapshot, snapshots: readonly StoryMapSnapshot[]): StoryMapNamedVersion {
  return {
    id: snapshotId(snapshot, snapshots),
    commit: snapshot.commit,
    at: snapshot.at,
    tags: snapshot.tags ?? [],
    shippedReleases: (snapshot.shippedReleases ?? []).map(release => release.title),
  };
}

/** The snapshot `id` names: one of its tags, or the start of its commit, at least 7 characters. */
function findSnapshot(history: StoryMapHistory, id: string) {
  const snapshots = history.snapshots ?? [];
  const byTag = snapshots.find(snapshot => snapshot.tags?.includes(id));
  if (byTag) return byTag;
  return /^[0-9a-f]{7,64}$/.test(id) ? snapshots.find(snapshot => snapshot.commit.startsWith(id)) : undefined;
}

/** The snapshot's map, or undefined when it does not validate even leniently, so the board shows the current map. */
function snapshotMap(snapshot: StoryMapSnapshot): StoryMapDocument | undefined {
  try {
    return parseHistoricalStoryMap(snapshot.map).map;
  } catch {
    return undefined;
  }
}

/** The map to show for `?version=`, with the history and time as they were then. Undefined for the current map. */
export function storyMapAtVersion(history: StoryMapHistory | null | undefined, version: string | null | undefined) {
  if (!history?.snapshots?.length || !version || version === "current") return undefined;
  const snapshot = findSnapshot(history, version);
  const map = snapshot && snapshotMap(snapshot);
  if (!snapshot || !map) return undefined;
  return { snapshot, map, history: historyAsOf(history, { committedAt: snapshot.at }), now: new Date(snapshot.at) };
}

/** A release's short name, such as `0.7.6` for “0.7.6: Triage, readiness and agent access”. */
const releaseName = (map: StoryMapDocument, id: string) => {
  const title = map.releases.find(release => release.id === id)?.title ?? id;
  return title.split(":")[0].trim() || title;
};

/** “Status: Planned → Shipped, release 0.8.0 → 0.8.2, estimate 8”, comparing one story in two versions. */
export function storyVersionSummary(before: { map: StoryMapDocument; story?: Story } | undefined, after: { map: StoryMapDocument; story?: Story }) {
  const { story } = after;
  if (!before) return story ? "In the map at its first named version" : "Not in the map";
  const earlier = before.story;
  if (!story) return earlier ? "Removed" : "Not in the map";
  if (!earlier) return "Added";
  const text = storyChangeParts(before.map, earlier, after.map, story).join(", ") || "edited";
  return `${text[0].toUpperCase()}${text.slice(1)}`;
}

const priorityLabels = { must: "Must have", should: "Should have", could: "Could have" } as const;

function storyChangeParts(beforeMap: StoryMapDocument, earlier: Story, afterMap: StoryMapDocument, story: Story) {
  const optional = (name: string, value: string | number | undefined) => value === undefined ? `${name} removed` : `${name} ${value}`;
  return [
    earlier.status !== story.status && `status ${storyStatusLabels[earlier.status]} → ${storyStatusLabels[story.status]}`,
    earlier.release !== story.release && `release ${releaseName(beforeMap, earlier.release)} → ${releaseName(afterMap, story.release)}`,
    earlier.title !== story.title && "renamed",
    earlier.estimate !== story.estimate && optional("estimate", story.estimate),
    earlier.priority !== story.priority && optional("priority", story.priority && priorityLabels[story.priority]),
  ].filter((part): part is string => !!part);
}

/** The named versions that added, removed or changed a story, newest first, each compared with the named version before it. */
function storyVersions(history: StoryMapHistory, storyId: string): StoryMapStoryVersion[] {
  const snapshots = history.snapshots ?? [];
  // Each map is read at most once, since each is the `before` of the one after it.
  const maps = new Map<StoryMapSnapshot, StoryMapDocument | undefined>();
  const read = (snapshot: StoryMapSnapshot | undefined) => {
    if (!snapshot) return undefined;
    if (!maps.has(snapshot)) maps.set(snapshot, snapshotMap(snapshot));
    const map = maps.get(snapshot);
    return map && { map, story: map.stories.find(story => story.id === storyId) };
  };
  const found: StoryMapStoryVersion[] = [];
  for (const [index, snapshot] of snapshots.entries()) {
    if (!snapshot.storyIds.includes(storyId)) continue;
    const after = read(snapshot);
    if (!after) continue;
    const older = snapshots[index + 1];
    // The oldest kept snapshot has an earlier named version only when the file left some out.
    const summary = older || !history.snapshotsSkipped ? storyVersionSummary(read(older), after) : "Changed since the named version before it";
    found.push({ id: snapshotId(snapshot, snapshots), summary });
  }
  return found;
}

/**
 * The Version picker's data for an internal view: the named versions, the one shown when
 * `shown` is set, compared with the current map, and the versions that changed `storyId`.
 * Undefined when the history has no snapshots.
 */
export function storyMapVersions(
  history: StoryMapHistory | null | undefined,
  current: StoryMapDocument,
  { shown, storyId }: { shown?: { snapshot: StoryMapSnapshot; map: StoryMapDocument }; storyId?: string | null } = {},
): StoryMapVersions | undefined {
  if (!history?.snapshots?.length) return undefined;
  const snapshots = history.snapshots;
  const named = snapshots.map(snapshot => label(snapshot, snapshots));
  // A story ID is only looked up, never shown unless a snapshot has it, so an unknown one lists nothing.
  const story = storyId && /^[A-Za-z0-9_.-]{1,64}$/.test(storyId) ? { id: storyId, versions: storyVersions(history, storyId) } : undefined;
  return {
    named,
    ...(history.snapshotsSkipped ? { skipped: history.snapshotsSkipped } : {}),
    ...(shown ? { shown: { ...label(shown.snapshot, snapshots), changes: diffStoryMaps(shown.map, current) } } : {}),
    ...(story ? { story } : {}),
  };
}
