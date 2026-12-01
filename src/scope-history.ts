import { analyticsCompleteStatuses, type AnalyticsMilestone } from "./analytics.js";
import type { StoryMapHistory } from "./history.js";
import type { StoryStatus } from "./status.js";
import type { StoryHistoryEntry, StoryMapViewHistory } from "./view.js";

/**
 * Historical scope and completion (ESM-131): each story's release, status and estimate as they
 * stood at any time the history covers, and from them a release's daily scope, completed and
 * remaining work, in stories and points. Pure functions of the map and the history file, so the
 * board and the CLI get the same numbers.
 */

/** The fields of a story in the map today that its history starts from. */
export interface ScopeHistoryStory {
  id: string;
  release: string;
  status: StoryStatus;
  estimate?: number;
}

/** The parts of the history file the calculation reads. */
export type ScopeHistoryInput = Pick<StoryMapHistory, "events" | "complete" | "generatedAt">
  & Partial<Pick<StoryMapHistory, "scopeEvents" | "firstVersion" | "skippedCount">>;

/**
 * Rebuilds the parts of the history file the calculation reads from an internal view: the status
 * events from each story's `history`, and the rest from the view's `history`. Stories deleted from
 * the map are not in the view, and the calculation leaves them out anyway.
 */
export function scopeHistoryOfView(view: {
  stories: readonly { id: string; history?: readonly StoryHistoryEntry[] }[];
  history: StoryMapViewHistory;
}): ScopeHistoryInput {
  // Each story's history is newest first, so reversing it gives the file's order back.
  const events = view.stories.flatMap(story => [...(story.history ?? [])].reverse().map(entry => ({ storyId: story.id, ...entry })));
  const { generatedAt, complete, firstVersion, skippedCount, scopeEvents } = view.history;
  return {
    events,
    generatedAt,
    complete,
    ...(firstVersion ? { firstVersion } : {}),
    ...(skippedCount ? { skippedCount } : {}),
    ...(scopeEvents ? { scopeEvents } : {}),
  };
}

/** A story's place in the map at one time. */
export interface StoryScopeState {
  release: string;
  status: StoryStatus;
  /** Its agreed estimate then. Absent when it had none. */
  estimate?: number;
}

/** A story's state from one commit onwards. */
export interface StoryTimelineEntry extends StoryScopeState {
  /** UTC time the commit reached the history's branch. */
  at: string;
  commit: string;
  pullRequest?: number;
  /**
   * True for the story's state in the first version of the map the history could read. It was
   * already in the map then, so this is where its history starts, not a change anyone made.
   */
  start?: true;
}

/** Every state a story had, oldest first. The first entry is the story as it appeared. */
export interface StoryTimeline {
  storyId: string;
  entries: StoryTimelineEntry[];
}

export interface StoryTimelines {
  /** One for each story in the map that the history dates, in map order. */
  stories: StoryTimeline[];
  /** Stories in the map that the history does not record, such as ones added after the file was made, in map order. */
  undated: string[];
  /** When the history starts: its first readable version of the map. Absent when it records nothing. */
  knownFrom?: string;
  /** False when the history was made from a shallow clone, so its earliest changes are missing. */
  complete: boolean;
  /** When the history file was made. Later changes are not in it. */
  generatedAt: string;
  /**
   * False when the history file has no `scopeEvents`, because it was written before 0.8.3. Each
   * story's release and estimate are then its values in the map today, not at the time.
   */
  valuesAtTheTime: boolean;
}

interface Step {
  time: number;
  at: string;
  commit: string;
  pullRequest?: number;
  set: Partial<StoryScopeState> & { estimate?: number; clearEstimate?: true };
}

/** The history's first readable version: its `firstVersion`, or for older files the earliest event. */
function historyStart(history: ScopeHistoryInput): { at: string; commit: string } | undefined {
  if (history.firstVersion) return history.firstVersion;
  let earliest: { time: number; at: string; commit: string } | undefined;
  for (const event of history.events) {
    const time = Date.parse(event.at);
    if (!earliest || time < earliest.time) earliest = { time, at: event.at, commit: event.commit };
  }
  return earliest && { at: earliest.at, commit: earliest.commit };
}

function groupByStory<T extends { storyId: string }>(items: readonly T[]) {
  const grouped = new Map<string, T[]>();
  for (const item of items) {
    const list = grouped.get(item.storyId);
    if (list) list.push(item);
    else grouped.set(item.storyId, [item]);
  }
  return grouped;
}

/**
 * Rebuilds each story's release, status and estimate over time from the history file.
 *
 * A story's values when it appeared are the `from` of its first change of each kind, or its values
 * in the map today when it has none. Status comes from `events`, and release and estimate from
 * `scopeEvents`. A story deleted from the map is left out, because the history does not record
 * when it went. Changes in one commit are applied together.
 */
type StatusEvent = ScopeHistoryInput["events"][number];
type ScopeEvent = NonNullable<ScopeHistoryInput["scopeEvents"]>[number];
type Appearance = { at: string; commit: string; pullRequest?: number };

/** The story as it appeared: each value is the `from` of its first change, or today's value when it has none. */
function initialEntry(
  story: ScopeHistoryStory,
  statusEvents: readonly StatusEvent[],
  changes: readonly ScopeEvent[],
  appeared: Appearance,
  start: { commit: string } | undefined,
): StoryTimelineEntry {
  const added = statusEvents.find(event => event.type === "added");
  const firstStatus = statusEvents.find(event => event.type === "status");
  const firstRelease = changes.find(event => event.type === "release");
  const firstEstimate = changes.find(event => event.type === "estimate");
  const estimate = firstEstimate ? firstEstimate.from : story.estimate;
  return {
    at: appeared.at,
    commit: appeared.commit,
    ...(appeared.pullRequest !== undefined ? { pullRequest: appeared.pullRequest } : {}),
    release: firstRelease?.type === "release" ? firstRelease.from : story.release,
    status: added?.to ?? firstStatus?.from ?? story.status,
    ...(estimate !== undefined ? { estimate } : {}),
    ...(appeared.commit === start?.commit ? { start: true as const } : {}),
  };
}

/** The story's later changes, oldest first. Status comes from `events`, release and estimate from `scopeEvents`. */
function storySteps(statusEvents: readonly StatusEvent[], changes: readonly ScopeEvent[]): Step[] {
  const steps: Step[] = [];
  const step = (event: Appearance, set: Step["set"]) =>
    steps.push({ time: Date.parse(event.at), at: event.at, commit: event.commit, pullRequest: event.pullRequest, set });
  // A story deleted and added back has a second `added` event, with the status it came back with.
  const added = statusEvents.find(event => event.type === "added");
  for (const event of statusEvents) if (event !== added) step(event, { status: event.to });
  for (const event of changes) {
    if (event.type === "release") step(event, { release: event.to });
    else if (event.type === "estimate") step(event, event.to !== undefined ? { estimate: event.to } : { clearEstimate: true });
  }
  // Changes at the same time keep their commit together, in the order the history first lists each commit.
  const rank = new Map<string, number>();
  steps.forEach((item, index) => { if (!rank.has(item.commit)) rank.set(item.commit, index); });
  return steps.sort((a, b) => a.time - b.time || (rank.get(a.commit) ?? 0) - (rank.get(b.commit) ?? 0));
}

/** Applies each step to the entry before it. Changes from one commit make one entry. */
function applySteps(initial: StoryTimelineEntry, steps: readonly Step[]): StoryTimelineEntry[] {
  const entries = [initial];
  for (const { at, commit, pullRequest, set } of steps) {
    const last = entries[entries.length - 1];
    const { clearEstimate, ...fields } = set;
    const { start: _start, pullRequest: _pullRequest, ...previous } = last;
    const next: StoryTimelineEntry = { ...previous, ...fields, at, commit, ...(pullRequest !== undefined ? { pullRequest } : {}) };
    if (clearEstimate) delete next.estimate;
    if (last.commit === commit && last.at === at) entries[entries.length - 1] = { ...next, ...(last.start ? { start: true as const } : {}) };
    else entries.push(next);
  }
  return entries;
}

/**
 * Rebuilds each story's release, status and estimate over time from the history file.
 *
 * A story's values when it appeared are the `from` of its first change of each kind, or its values
 * in the map today when it has none. Status comes from `events`, and release and estimate from
 * `scopeEvents`. A story deleted from the map is left out, because the history does not record
 * when it went. Changes in one commit are applied together.
 */
export function storyTimelines(stories: readonly ScopeHistoryStory[], history: ScopeHistoryInput): StoryTimelines {
  const start = historyStart(history);
  const events = groupByStory(history.events);
  const scopeEvents = groupByStory((history.scopeEvents ?? []).filter(event => event.type === "estimate" || event.type === "release"));
  const timelines: StoryTimeline[] = [];
  const undated: string[] = [];

  for (const story of stories) {
    const statusEvents = events.get(story.id) ?? [];
    const changes = scopeEvents.get(story.id) ?? [];
    const added = statusEvents.find(event => event.type === "added");
    // A shallow clone's oldest version adds no events: its stories were there when the history starts.
    const appeared: Appearance | undefined = added ?? (!history.complete ? start : undefined);
    if (!appeared) {
      undated.push(story.id);
      continue;
    }
    const initial = initialEntry(story, statusEvents, changes, appeared, start);
    timelines.push({ storyId: story.id, entries: applySteps(initial, storySteps(statusEvents, changes)) });
  }

  return {
    stories: timelines,
    undated,
    ...(start ? { knownFrom: new Date(start.at).toISOString() } : {}),
    complete: history.complete,
    generatedAt: history.generatedAt,
    valuesAtTheTime: history.scopeEvents !== undefined,
  };
}

/** Each timeline's parsed entry times, so a series of many days parses them once. */
const entryTimes = new WeakMap<readonly StoryTimelineEntry[], number[]>();

/**
 * A story's state just before `time`, so a change at exactly `time` is not yet in it. Undefined
 * when the story was not in the map yet, as far as the history knows.
 */
export function storyStateAt(timeline: StoryTimeline, time: Date | string | number): StoryTimelineEntry | undefined {
  const limit = typeof time === "number" ? time : typeof time === "string" ? Date.parse(time) : time.getTime();
  let times = entryTimes.get(timeline.entries);
  if (!times) {
    times = timeline.entries.map(entry => Date.parse(entry.at));
    entryTimes.set(timeline.entries, times);
  }
  let found: StoryTimelineEntry | undefined;
  for (const [index, entry] of timeline.entries.entries()) {
    if (times[index] >= limit) break;
    found = entry;
  }
  return found;
}

/** Stories and points in one part of a release's scope. */
export interface ScopeTotals {
  stories: number;
  /** The sum of their estimates at the time. A story with no estimate adds nothing, and is not counted in `estimated`. */
  points: number;
  /** How many of the stories had an estimate, so points cover `estimated` of `stories`. */
  estimated: number;
}

export interface ScopeTotalsWithStories extends ScopeTotals {
  /** The stories, in map order. */
  storyIds: string[];
}

/** A release's scope at one time. `remaining` is always `scope` minus `completed`, in every unit. */
export interface ReleaseScopeSnapshot {
  /** Its stories that were not `cut`. */
  scope: ScopeTotalsWithStories;
  /** Those in the milestone: `merged` or `shipped` for merged, `shipped` for shipped. */
  completed: ScopeTotalsWithStories;
  remaining: ScopeTotalsWithStories;
}

/**
 * What a change did to a release:
 * - `added`: a story entered the map in the release.
 * - `moved-in` and `moved-out`: it moved from or to another release, named in `release`.
 * - `cut` and `reinstated`: it became `cut`, or left `cut`.
 * - `estimated`, `re-estimated` and `unestimated`: a story in scope got its first estimate, a new one, or lost it.
 * - `completed` and `reopened`: a story in scope entered or left the milestone. Only these change
 *   completed stories, so additions and cuts never count as delivery.
 */
export const scopeChangeKinds = ["added", "moved-in", "moved-out", "cut", "reinstated", "estimated", "re-estimated", "unestimated", "completed", "reopened"] as const;
export type ScopeChangeKind = (typeof scopeChangeKinds)[number];

/** One change to a release's scope or completion, with what it did to each total. */
export interface ReleaseScopeChange {
  storyId: string;
  kind: ScopeChangeKind;
  at: string;
  commit: string;
  pullRequest?: number;
  /** For `moved-in` and `moved-out`: the other release. */
  release?: string;
  /**
   * For `added`, `moved-in` and `reinstated`: true when the story was already in the milestone,
   * so it added scope and completed it at once. Counted as both, as the plan agreed.
   */
  alreadyComplete?: true;
  /** For `added`: true when the story was in the history's first version, so when it was added is unknown. */
  start?: true;
  /** The change in scope. */
  scope: ScopeTotals;
  /**
   * The change in completed work. Non-zero for `completed` and `reopened`, for a story that
   * enters or leaves scope already complete, and for an estimate change to a completed story,
   * which adds points to scope and completed alike, so remaining work is unchanged.
   */
  completed: ScopeTotals;
}

/** One UTC day of a release's series. */
export interface ReleaseScopeDay {
  /** The UTC day, such as `2026-11-23`. */
  date: string;
  /** Start of the day, inclusive, such as `2026-11-23T00:00:00.000Z`. */
  start: string;
  /** Start of the next day, exclusive. The snapshot is the release as it stood then. */
  end: string;
  /**
   * Why the day is not known: `before-history` for a day that ends before the history starts, and
   * `after-history` for one that starts after the file was made. Absent for a known day.
   */
  unknown?: "before-history" | "after-history";
  /** The release at the end of the day. Absent when the day is not known. */
  snapshot?: ReleaseScopeSnapshot;
  /** What changed during the day, in order. Empty when the day is not known. */
  changes: ReleaseScopeChange[];
}

export interface ReleaseScopeSeries {
  release: string;
  milestone: AnalyticsMilestone;
  /** One for each UTC day in the range, oldest first, including days with no change. */
  days: ReleaseScopeDay[];
  /** When the release first had a story in scope, as far as the history knows. */
  firstStoryAt?: string;
  /** Stories in the release now that the history does not record, in map order. They are in no snapshot. */
  undated: string[];
  knownFrom?: string;
  complete: boolean;
  generatedAt: string;
  valuesAtTheTime: boolean;
  /** Versions of the map the history could not read, so their changes are missing. */
  skippedVersions: number;
}

export interface ReleaseScopeSeriesOptions {
  release: string;
  milestone?: AnalyticsMilestone;
  /** The first day, as a date such as `2026-11-01` or any time in it. Defaults to the day the release first had a story, or the history's first day. */
  from?: Date | string;
  /** The last day. Defaults to the day that holds `now`. */
  to?: Date | string;
  /** Defaults to now. */
  now?: Date;
}

/** The most days one series can hold, about ten years. */
export const releaseScopeSeriesMaxDays = 3660;

const dayMs = 24 * 60 * 60 * 1000;
const dayOf = (time: number) => Math.floor(time / dayMs) * dayMs;

function toTime(value: Date | string, name: string) {
  const time = typeof value === "string" ? Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value) : value.getTime();
  if (Number.isNaN(time)) throw new RangeError(`'${String(value)}' is not a date for ${name}.`);
  return time;
}

const emptyTotals = (): ScopeTotals => ({ stories: 0, points: 0, estimated: 0 });
const totalsOf = (state: StoryScopeState | undefined, sign = 1): ScopeTotals => state
  ? { stories: sign, points: sign * (state.estimate ?? 0), estimated: state.estimate === undefined ? 0 : sign }
  : emptyTotals();
const plus = (a: ScopeTotals, b: ScopeTotals): ScopeTotals =>
  ({ stories: a.stories + b.stories, points: a.points + b.points, estimated: a.estimated + b.estimated });
const minus = (a: ScopeTotals, b: ScopeTotals): ScopeTotals => plus(a, { stories: -b.stories, points: -b.points, estimated: -b.estimated });

/** A release's scope at `time`, from the stories' timelines. */
export function releaseScopeAt(
  timelines: Pick<StoryTimelines, "stories">,
  release: string,
  time: Date | string | number,
  milestone: AnalyticsMilestone = "merged",
): ReleaseScopeSnapshot {
  const complete = analyticsCompleteStatuses(milestone);
  const scope: ScopeTotalsWithStories = { ...emptyTotals(), storyIds: [] };
  const completed: ScopeTotalsWithStories = { ...emptyTotals(), storyIds: [] };
  const remaining: ScopeTotalsWithStories = { ...emptyTotals(), storyIds: [] };
  for (const timeline of timelines.stories) {
    const state = storyStateAt(timeline, time);
    if (!state || state.release !== release || state.status === "cut") continue;
    for (const totals of [scope, complete.includes(state.status) ? completed : remaining]) {
      Object.assign(totals, plus(totals, totalsOf(state)));
      totals.storyIds.push(timeline.storyId);
    }
  }
  return { scope, completed, remaining };
}

interface ChangeContext {
  base: Pick<ReleaseScopeChange, "storyId" | "at" | "commit" | "pullRequest">;
  release: string;
  isComplete: (state: StoryScopeState | undefined) => boolean;
}

/** A story that enters the release's scope: added, moved in or reinstated, perhaps already complete. */
function entering(before: StoryTimelineEntry | undefined, after: StoryTimelineEntry, { base, release, isComplete }: ChangeContext): ReleaseScopeChange {
  const kind: ScopeChangeKind = !before ? "added" : before.release !== release ? "moved-in" : "reinstated";
  const done = isComplete(after);
  return {
    ...base,
    kind,
    ...(kind === "moved-in" && before ? { release: before.release } : {}),
    ...(done ? { alreadyComplete: true as const } : {}),
    ...(kind === "added" && after.start ? { start: true as const } : {}),
    scope: totalsOf(after),
    completed: done ? totalsOf(after) : emptyTotals(),
  };
}

/** A story that leaves the release's scope: moved out or cut. */
function leaving(before: StoryTimelineEntry, after: StoryTimelineEntry, { base, release, isComplete }: ChangeContext): ReleaseScopeChange {
  const moved = after.release !== release;
  return {
    ...base,
    kind: moved ? "moved-out" : "cut",
    ...(moved ? { release: after.release } : {}),
    scope: totalsOf(before, -1),
    completed: isComplete(before) ? totalsOf(before, -1) : emptyTotals(),
  };
}

/**
 * A story that stays in scope. An estimate change applies first, at the old completion, then any
 * completion change at the new estimate, so each change's totals add up to the day's difference.
 */
function staying(before: StoryTimelineEntry, after: StoryTimelineEntry, { base, isComplete }: ChangeContext): ReleaseScopeChange[] {
  const found: ReleaseScopeChange[] = [];
  const wasDone = isComplete(before);
  const isDone = isComplete(after);
  if (before.estimate !== after.estimate) {
    const estimate = minus(totalsOf(after), totalsOf(before));
    found.push({
      ...base,
      kind: before.estimate === undefined ? "estimated" : after.estimate === undefined ? "unestimated" : "re-estimated",
      scope: estimate,
      completed: wasDone ? estimate : emptyTotals(),
    });
  }
  if (wasDone !== isDone) {
    found.push({ ...base, kind: isDone ? "completed" : "reopened", scope: emptyTotals(), completed: totalsOf(after, isDone ? 1 : -1) });
  }
  return found;
}

/** How one commit changed a story's part in a release, as zero, one or two changes. */
function changesBetween(
  before: StoryTimelineEntry | undefined,
  after: StoryTimelineEntry,
  storyId: string,
  release: string,
  complete: readonly StoryStatus[],
): ReleaseScopeChange[] {
  const inScope = (state: StoryScopeState | undefined) => !!state && state.release === release && state.status !== "cut";
  const context: ChangeContext = {
    base: { storyId, at: after.at, commit: after.commit, ...(after.pullRequest !== undefined ? { pullRequest: after.pullRequest } : {}) },
    release,
    isComplete: state => !!state && complete.includes(state.status),
  };
  const wasIn = inScope(before);
  const isIn = inScope(after);
  if (!before || !wasIn) return isIn ? [entering(before, after, context)] : [];
  return isIn ? staying(before, after, context) : [leaving(before, after, context)];
}

/**
 * Every change to a release's scope and completion that the stories' timelines record, oldest
 * first. Changes at the same time keep the order of the stories, then of their changes.
 */
export function releaseScopeChanges(timelines: Pick<StoryTimelines, "stories">, release: string, milestone: AnalyticsMilestone = "merged"): ReleaseScopeChange[] {
  const complete = analyticsCompleteStatuses(milestone);
  const changes: ReleaseScopeChange[] = [];
  for (const timeline of timelines.stories) {
    timeline.entries.forEach((entry, index) => {
      changes.push(...changesBetween(timeline.entries[index - 1], entry, timeline.storyId, release, complete));
    });
  }
  return changes.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** The first and last day of a series, as the start of each UTC day. */
function seriesRange(options: ReleaseScopeSeriesOptions, fallback: string | undefined) {
  const first = options.from !== undefined ? dayOf(toTime(options.from, "from")) : fallback ? dayOf(Date.parse(fallback)) : undefined;
  const last = dayOf(options.to !== undefined ? toTime(options.to, "to") : (options.now ?? new Date()).getTime());
  if (first !== undefined && first > last) throw new RangeError("The series' from date is after its to date.");
  if (first !== undefined && (last - first) / dayMs + 1 > releaseScopeSeriesMaxDays) {
    throw new RangeError(`A series can hold at most ${releaseScopeSeriesMaxDays} days.`);
  }
  return { first, last };
}

/** Why a day is not known: it ends before the history starts, or starts after the file was made. */
function dayUnknown(start: number, knownFrom: number | undefined, generatedAt: number): ReleaseScopeDay["unknown"] {
  if (knownFrom === undefined || start + dayMs <= knownFrom) return "before-history";
  return start > generatedAt ? "after-history" : undefined;
}

/** Each day from `first` to `last`, with its snapshot and the changes during it, which are sorted by time. */
function seriesDays(
  timelines: StoryTimelines,
  changes: readonly ReleaseScopeChange[],
  { first, last }: { first?: number; last: number },
  { release, milestone, generatedAt }: { release: string; milestone: AnalyticsMilestone; generatedAt: number },
): ReleaseScopeDay[] {
  const knownFrom = timelines.knownFrom ? Date.parse(timelines.knownFrom) : undefined;
  const times = changes.map(change => Date.parse(change.at));
  const days: ReleaseScopeDay[] = [];
  let next = 0;
  for (let start = first ?? last + 1; start <= last; start += dayMs) {
    const end = start + dayMs;
    while (next < times.length && times[next] < start) next++;
    const from = next;
    while (next < times.length && times[next] < end) next++;
    const unknown = dayUnknown(start, knownFrom, generatedAt);
    days.push({
      date: new Date(start).toISOString().slice(0, 10),
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
      ...(unknown ? { unknown, changes: [] } : {
        snapshot: releaseScopeAt(timelines, release, end, milestone),
        changes: changes.slice(from, next),
      }),
    });
  }
  return days;
}

/**
 * A release's scope, completed and remaining work at the end of each UTC day, in stories and
 * points, with each day's changes. Values are each story's at the time: a story that later moved
 * to another release still counts where it was that day, and an estimate added after a story was
 * completed counts only from the day it was added. Days before the history starts, or after the
 * file was made, are marked unknown rather than zero.
 *
 * Pass the stories of the map today, such as the internal view's stories before filtering, and the
 * history file. The calculation is deterministic: the same map, history and options give the same result.
 */
export function releaseScopeSeries(
  stories: readonly ScopeHistoryStory[],
  history: ScopeHistoryInput,
  options: ReleaseScopeSeriesOptions,
): ReleaseScopeSeries {
  const { release } = options;
  const milestone = options.milestone ?? "merged";
  const timelines = storyTimelines(stories, history);
  const changes = releaseScopeChanges(timelines, release, milestone);
  const firstStoryAt = changes.find(change => change.scope.stories > 0)?.at;
  const range = seriesRange(options, firstStoryAt ?? timelines.knownFrom);
  const days = seriesDays(timelines, changes, range, { release, milestone, generatedAt: Date.parse(history.generatedAt) });

  const inRelease = new Set(stories.filter(story => story.release === release).map(story => story.id));
  return {
    release,
    milestone,
    days,
    ...(firstStoryAt ? { firstStoryAt } : {}),
    undated: timelines.undated.filter(id => inRelease.has(id)),
    ...(timelines.knownFrom ? { knownFrom: timelines.knownFrom } : {}),
    complete: timelines.complete,
    generatedAt: timelines.generatedAt,
    valuesAtTheTime: timelines.valuesAtTheTime,
    skippedVersions: history.skippedCount ?? 0,
  };
}
