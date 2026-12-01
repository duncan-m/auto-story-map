import { z } from "zod";
import { storyStatuses, type StoryStatus } from "./status.js";

/** One change to a story, as recorded by `story-map history`. */
export interface StoryHistoryEvent {
  storyId: string;
  /** `added`: the story first appeared in the map. `status`: its status changed. */
  type: "added" | "status";
  from?: StoryStatus;
  to: StoryStatus;
  /** The story’s `statusReason` when it became blocked or cut. */
  reason?: string;
  /** UTC time the change reached the history’s branch, usually `main`, such as `2026-11-12T15:30:00.000Z`. */
  at: string;
  /** Who made the edit: the story’s `updatedBy` when that edit set it, otherwise the Git commit author. */
  by?: string;
  /** Who merged the change, when Git records it. GitHub squash and rebase merges do not. */
  mergedBy?: string;
  /** Commit that brought the change onto the branch. */
  commit: string;
  /** Number of the pull request or merge request that commit came from, when its message records one. Absent in files written before 0.7.4. */
  pullRequest?: number;
}

/** The latest commit that changed any of a story’s fields, including moving it. */
export interface StoryLastEdit {
  storyId: string;
  /** UTC time the edit reached the history’s branch. */
  at: string;
  /** Who to credit: the story’s `updatedBy` when that edit set it, otherwise the commit author, or the merger when the author is a bot. */
  by?: string;
  commit: string;
  /** Number of the pull request or merge request the commit came from, when its message records one. Absent in files written before 0.7.4. */
  pullRequest?: number;
}

/** A version of the map that history could not read, so its changes are missing. */
export interface SkippedStoryMapVersion {
  commit: string;
  /** Why it could not be read, such as the map being missing or not valid YAML. */
  reason: string;
}

/**
 * A pull request or direct commit on the history's branch whose title, message
 * or branch name names one or more stories, found by `story-map history`.
 */
export interface StoryChange {
  /** Stories it names that are still in the map, in map order. */
  storyIds: string[];
  /** The pull request or merge request number, when the commit message records one. Absent for a direct commit. */
  pullRequest?: number;
  /** The pull request title, or the commit subject for a direct commit. Untrusted text. */
  title?: string;
  /** The merged branch, when the merge commit names it. Untrusted text. */
  branch?: string;
  /** Commit that brought the change onto the branch: the merge, squash or direct commit. */
  commit: string;
  /** UTC time the change reached the branch. */
  at: string;
  /** Who wrote it: the commit author, or for a merge the author of the branch's latest commit, or the merger when that is a bot. */
  by?: string;
  /** Who merged it, when Git records it. */
  mergedBy?: string;
  /** Commits on the merged branch, for a merge commit. */
  commitCount?: number;
}

/**
 * A change to a story's scope, as recorded by `story-map history`: its estimate changed
 * (`estimate`), it moved to another release (`release`), it was cut (`cut`), or it left `cut`
 * (`reinstated`). The status changes are in `events` too; they are repeated here so scope can be
 * rebuilt from this list alone. A story's first version adds none of these, so its values when it
 * was added are each first change's `from`, or its values in the map today when it has none.
 */
export type StoryScopeEvent = StoryEstimateEvent | StoryReleaseEvent | StoryCutEvent | StoryReinstatedEvent;

/** What every scope change records about when it happened and who made it. */
export interface StoryScopeEventBase {
  storyId: string;
  /** UTC time the change reached the history’s branch. */
  at: string;
  /** Who made the edit, credited as in `events`. */
  by?: string;
  /** Who merged the change, when Git records it. */
  mergedBy?: string;
  /** Commit that brought the change onto the branch. */
  commit: string;
  /** Number of the pull request or merge request that commit came from, when its message records one. */
  pullRequest?: number;
}

/** The story's estimate changed. `from` is absent when it had none, and `to` when it was removed. */
export interface StoryEstimateEvent extends StoryScopeEventBase {
  type: "estimate";
  from?: number;
  to?: number;
}

/** The story moved from one release to another. */
export interface StoryReleaseEvent extends StoryScopeEventBase {
  type: "release";
  from: string;
  to: string;
}

/** The story was cut. `from` is its status before, and `reason` its `statusReason`. */
export interface StoryCutEvent extends StoryScopeEventBase {
  type: "cut";
  from: StoryStatus;
  reason?: string;
}

/** The story left `cut` for the status `to`. */
export interface StoryReinstatedEvent extends StoryScopeEventBase {
  type: "reinstated";
  to: StoryStatus;
}

/** The first version of the map that history could read. Changes before it are unknown. */
export interface StoryMapHistoryStart {
  commit: string;
  /** UTC time that version reached the history’s branch. */
  at: string;
}

/** Changes a story has beyond the ones listed for it. */
export interface StoryMoreChanges {
  storyId: string;
  count: number;
}

/** Most changes listed for one story. Older ones are counted in `moreChanges`. */
export const historyChangesPerStory = 30;
/** Most changes a history file lists. */
export const historyChangesMaxItems = 20_000;
/** The longest change `title` or `branch` a history file can hold, in Unicode code points. */
export const historyChangeTextMaxLength = 200;

/** Most skipped versions a history file lists. `skippedCount` counts them all. */
export const historySkippedMaxItems = 100;

/** Most named versions' maps a history file keeps in `snapshots`, the newest. */
export const historySnapshotsMaxItems = 30;
/** Most tags a snapshot lists, and the longest tag name, in Unicode code points. */
export const historySnapshotTagsMaxItems = 20;
export const historySnapshotTagMaxLength = 200;

/** Which versions `story-map history --snapshots` keeps the map of: none, the default, or the named versions. */
export const historySnapshotChoices = ["none", "named"] as const;
export type StoryMapHistorySnapshots = (typeof historySnapshotChoices)[number];

/** A release whose stories were all shipped, first at a snapshot's version. */
export interface StoryMapSnapshotRelease {
  id: string;
  title: string;
}

/**
 * A named version of the map and the map as it was then, from `story-map history --snapshots named`,
 * for the board's Version picker. A version is named when a tag points at it, or when it is the first
 * version in which every story in a release lane, other than cut ones, is shipped.
 */
export interface StoryMapSnapshot {
  /** The version's commit. */
  commit: string;
  /** UTC time it reached the history's branch. */
  at: string;
  /** Tags that point at the commit, newest first. Absent when none do. */
  tags?: string[];
  /** Releases whose stories were all shipped first at this version. Absent when none were. */
  shippedReleases?: StoryMapSnapshotRelease[];
  /** Stories added, removed or changed since the named version before it, or since the map began when it is the first. */
  storyIds: string[];
  /**
   * The map at that version, read leniently as `story-map diff` reads earlier versions. Its stories can
   * carry names in `updatedBy`, so the history file stays internal.
   */
  map: Record<string, unknown>;
}

export interface StoryMapHistory {
  version: 1;
  generatedAt: string;
  /** False when the Git history was shallow, so earlier changes are missing. */
  complete: boolean;
  events: StoryHistoryEvent[];
  /** Each current story’s last edit. Absent in files written before 0.4.0. */
  lastEdits?: StoryLastEdit[];
  /** The first versions of the map that could not be read, oldest first. Absent when none were skipped, and in files written before 0.6.1. */
  skipped?: SkippedStoryMapVersion[];
  /** How many versions were skipped in all, which can be more than `skipped` lists. */
  skippedCount?: number;
  /**
   * Pull requests and direct commits that name a story, newest first, at most
   * `historyChangesPerStory` for each story. Absent in files written before
   * 0.7.4, so an empty list means none were found.
   */
  changes?: StoryChange[];
  /** Stories with more changes than `changes` lists for them. */
  moreChanges?: StoryMoreChanges[];
  /**
   * The first version of the map history could read, where the history starts. In a shallow
   * clone it is the oldest version fetched, whose stories have no `added` event. Absent when no
   * version could be read, and in files written before 0.8.3.
   */
  firstVersion?: StoryMapHistoryStart;
  /**
   * Estimate changes, release moves, cuts and reinstatements, in the order they reached the
   * branch: by commit, then by the story's place in the map, then estimate, release, cut or
   * reinstated. Kept out of `events` so a board from before 0.8.3 still reads the file. Absent in
   * files written before 0.8.3, so an empty list means none were found.
   */
  scopeEvents?: StoryScopeEvent[];
  /**
   * The named versions' maps, newest first, at most `historySnapshotsMaxItems`. Only with
   * `story-map history --snapshots named`: absent by default, and in files written before 0.8.3.
   */
  snapshots?: StoryMapSnapshot[];
  /** How many older named versions `snapshots` left out. Absent when none were. */
  snapshotsSkipped?: number;
}

/** The longest `by` or `mergedBy` name a history file can hold, in Unicode code points. */
export const historyNameMaxLength = 120;
/** The longest blocked or cut `reason` a history file can hold, in Unicode code points. */
export const historyReasonMaxLength = 500;

const codePoints = (text: string) => Array.from(text).length;

/**
 * Fits text to the history format: trimmed, and cut to `max` code points
 * ending in “…” when it is longer, so emoji and other surrogate pairs are
 * never split. Returns `undefined` for empty text. The writer passes every
 * name and reason through this, so `parseStoryMapHistory` accepts its output.
 */
export function fitHistoryText(text: string | undefined, max: number): string | undefined {
  const trimmed = text?.trim();
  if (!trimmed) return undefined;
  const characters = Array.from(trimmed);
  if (characters.length <= max) return trimmed;
  return `${characters.slice(0, max - 1).join("").trimEnd()}…`;
}

const withinCodePoints = (max: number) => (text: string) => codePoints(text) <= max;
const name = z.string().trim().min(1)
  .refine(withinCodePoints(historyNameMaxLength), `Use at most ${historyNameMaxLength} characters.`);
const reason = z.string()
  .refine(withinCodePoints(historyReasonMaxLength), `Use at most ${historyReasonMaxLength} characters.`);
const at = z.iso.datetime({ offset: true });
const commit = z.string().regex(/^[0-9a-f]{7,64}$/);
const changeText = z.string().trim().min(1)
  .refine(withinCodePoints(historyChangeTextMaxLength), `Use at most ${historyChangeTextMaxLength} characters.`);
const storyId = z.string().min(1).max(64);
const pullRequest = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const scopeEventBase = {
  storyId,
  at,
  by: name.optional(),
  mergedBy: name.optional(),
  commit,
  pullRequest: pullRequest.optional(),
};
const points = z.number().nonnegative().max(1000);
const releaseId = z.string().min(1).max(64);

export const storyMapHistorySchema = z.object({
  version: z.literal(1),
  generatedAt: z.iso.datetime({ offset: true }),
  complete: z.boolean(),
  events: z.array(z.object({
    storyId: z.string().min(1).max(64),
    type: z.enum(["added", "status"]),
    from: z.enum(storyStatuses).optional(),
    to: z.enum(storyStatuses),
    reason: reason.optional(),
    at,
    by: name.optional(),
    mergedBy: name.optional(),
    commit,
    pullRequest: pullRequest.optional(),
  })).max(100_000),
  lastEdits: z.array(z.object({
    storyId: z.string().min(1).max(64),
    at,
    by: name.optional(),
    commit,
    pullRequest: pullRequest.optional(),
  })).max(100_000).optional(),
  skipped: z.array(z.object({
    commit,
    reason: reason.min(1),
  })).max(historySkippedMaxItems).optional(),
  skippedCount: z.number().int().min(0).optional(),
  changes: z.array(z.object({
    storyIds: z.array(storyId).min(1).max(1000),
    pullRequest: pullRequest.optional(),
    title: changeText.optional(),
    branch: changeText.optional(),
    commit,
    at,
    by: name.optional(),
    mergedBy: name.optional(),
    commitCount: z.number().int().positive().optional(),
  })).max(historyChangesMaxItems).optional(),
  moreChanges: z.array(z.object({
    storyId,
    count: z.number().int().positive(),
  })).max(100_000).optional(),
  firstVersion: z.object({ commit, at }).optional(),
  scopeEvents: z.array(z.discriminatedUnion("type", [
    z.object({ ...scopeEventBase, type: z.literal("estimate"), from: points.optional(), to: points.optional() }),
    z.object({ ...scopeEventBase, type: z.literal("release"), from: releaseId, to: releaseId }),
    z.object({ ...scopeEventBase, type: z.literal("cut"), from: z.enum(storyStatuses), reason: reason.optional() }),
    z.object({ ...scopeEventBase, type: z.literal("reinstated"), to: z.enum(storyStatuses) }),
  ])).max(100_000).optional(),
  snapshots: z.array(z.object({
    commit,
    at,
    tags: z.array(z.string().min(1).refine(withinCodePoints(historySnapshotTagMaxLength), `Use at most ${historySnapshotTagMaxLength} characters.`))
      .min(1).max(historySnapshotTagsMaxItems).optional(),
    shippedReleases: z.array(z.object({ id: releaseId, title: z.string().min(1).max(500) })).min(1).max(1000).optional(),
    storyIds: z.array(storyId).max(1000),
    map: z.record(z.string(), z.unknown()),
  })).max(historySnapshotsMaxItems).optional(),
  snapshotsSkipped: z.number().int().positive().optional(),
});

// The interfaces above document the format and the schema checks it. Fail the
// build if they ever describe different shapes.
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
true satisfies Same<z.infer<typeof storyMapHistorySchema>, StoryMapHistory>;

/** Parses the JSON written by `story-map history`. Throws if it is not a valid history file. */
export function parseStoryMapHistory(json: string | unknown): StoryMapHistory {
  const data = typeof json === "string" ? JSON.parse(json) : json;
  const result = storyMapHistorySchema.safeParse(data);
  if (!result.success) {
    throw new Error(`Invalid story map history: ${result.error.issues.map(issue =>
      `${issue.path.join(".") || "file"}: ${issue.message}`).slice(0, 5).join("; ")}`);
  }
  return result.data;
}

/**
 * The history as it stood at a version: events, last edits and changes after it are left out,
 * so dates and the Changed filter read as they did then. Snapshots are left out too, so a board at
 * an earlier version offers no Version picker of its own.
 */
export function historyAsOf(history: StoryMapHistory, version: { committedAt: string }): StoryMapHistory {
  const end = Date.parse(version.committedAt);
  const before = <Item extends { at: string }>(items: readonly Item[] | undefined) => items?.filter(item => Date.parse(item.at) <= end);
  // moreChanges counts changes the file does not list, which may be before or after the version, so it is left out.
  const { moreChanges: _more, snapshots: _snapshots, snapshotsSkipped: _skipped, ...rest } = history;
  const events = before(history.events) ?? [];
  // A story edited again after the version keeps its last known edit before it: its latest status event then.
  const lastEdits = history.lastEdits?.flatMap(edit => {
    if (Date.parse(edit.at) <= end) return [edit];
    const event = events.filter(item => item.storyId === edit.storyId).at(-1);
    return event ? [{ storyId: event.storyId, at: event.at, ...(event.by ? { by: event.by } : {}), commit: event.commit, ...(event.pullRequest ? { pullRequest: event.pullRequest } : {}) }] : [];
  });
  return {
    ...rest,
    generatedAt: new Date(Math.min(Date.parse(history.generatedAt), end)).toISOString(),
    events,
    ...(lastEdits ? { lastEdits } : {}),
    ...(history.changes ? { changes: before(history.changes) } : {}),
    ...(history.scopeEvents ? { scopeEvents: before(history.scopeEvents) } : {}),
  };
}
