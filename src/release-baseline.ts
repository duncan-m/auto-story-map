import {
  releaseScopeAt,
  releaseScopeChanges,
  storyTimelines,
  type ReleaseScopeChange,
  type ScopeHistoryInput,
  type ScopeHistoryStory,
  type ScopeTotals,
  type ScopeTotalsWithStories,
  type StoryTimelines,
} from "./scope-history.js";

/**
 * Release baselines (ESM-136): a release's scope on the day the team agreed it, rebuilt from the
 * history file, and each change to that scope since. Only the date is saved, in the release's
 * `baselineDate`, so Git stays the record and no copy of the scope can drift from it.
 */

/**
 * What a change after the baseline did to the release's scope:
 * - `added`: a story entered the release, or a cut story in it was reinstated (`reinstated`).
 * - `moved-in` and `moved-out`: it moved from or to another release, named in `release`.
 * - `cut`: a story in the release became `cut`.
 * - `re-estimated`: the estimate of a story in scope changed, by the difference in points.
 * - `estimated-later`: a story in scope without an estimate got its first one. It was already in
 *   scope, so its points are totalled apart from growth.
 * - `estimate-removed`: a story in scope lost its estimate.
 */
export const baselineChangeKinds = ["added", "moved-in", "moved-out", "cut", "re-estimated", "estimated-later", "estimate-removed"] as const;
export type BaselineChangeKind = (typeof baselineChangeKinds)[number];

/** One change to a release's scope after its baseline. Status changes on the way to delivery are not scope changes. */
export interface BaselineChange {
  storyId: string;
  kind: BaselineChangeKind;
  /** UTC time the commit reached the history's branch. */
  at: string;
  commit: string;
  pullRequest?: number;
  /** For `moved-in` and `moved-out`: the other release. */
  release?: string;
  /** For `added`: true when a cut story was reinstated. */
  reinstated?: true;
  /** For `added` and `moved-in`: true when the story was already merged or shipped, so it has no lead time to measure. */
  alreadyComplete?: true;
  /** What it did to the scope: stories, points at the time, and stories with an estimate. */
  scope: ScopeTotals;
}

/**
 * Why there is nothing to compare:
 * - `no-history`: there is no history file.
 * - `before-history`: the baseline day ends before the history starts, such as in a shallow clone.
 * - `after-history`: the history file was made before the baseline day, so run `story-map history` again.
 * - `future`: the baseline day is after today.
 */
export type BaselineGap = "no-history" | "before-history" | "after-history" | "future";

/** A change kind's totals: how many changes, and what they did to the scope. */
export interface BaselineKindTotals extends ScopeTotals {
  count: number;
}

/** A release's baseline and the changes since, for internal viewers. */
export interface ReleaseBaseline {
  /** The release's `baselineDate`, such as `2026-12-02`. */
  date: string;
  /** The end of the baseline day, exclusive: the scope is the release as it stood then. */
  end: string;
  /** Why the scope on the baseline day is not known. Absent when it is known, and then `scope`, `today` and `totals` are present. */
  gap?: BaselineGap;
  /** When the history starts, for the message about a gap. */
  knownFrom?: string;
  /** The release's stories that were not `cut` at the end of the baseline day, with their estimates then. */
  scope?: ScopeTotalsWithStories;
  /** The release's active scope as the history last records it. Always `scope` plus every change, in stories and points. */
  today?: ScopeTotalsWithStories;
  /** Each change after the baseline day, newest first. Empty when there is a gap. */
  changes: BaselineChange[];
  /** The changes totalled by kind. Present when there is no gap. */
  totals?: Record<BaselineChangeKind, BaselineKindTotals>;
  /** Stories in the release today that the history does not record, in map order, so they are in no total. */
  undated: string[];
  /** When the history file was made. Later changes are not in it. Absent with no history. */
  generatedAt?: string;
}

const dayMs = 24 * 60 * 60 * 1000;
const dayOf = (time: number) => Math.floor(time / dayMs) * dayMs;

/** ESM-131's change kinds as scope changes. Completion changes are delivery, not scope, so they are left out. */
function baselineKind(change: ReleaseScopeChange): Pick<BaselineChange, "kind" | "reinstated"> | undefined {
  switch (change.kind) {
    case "added": return { kind: "added" };
    case "reinstated": return { kind: "added", reinstated: true };
    case "moved-in": return { kind: "moved-in" };
    case "moved-out": return { kind: "moved-out" };
    case "cut": return { kind: "cut" };
    case "re-estimated": return { kind: "re-estimated" };
    case "estimated": return { kind: "estimated-later" };
    case "unestimated": return { kind: "estimate-removed" };
    default: return undefined;
  }
}

/** The release's scope changes at or after `after`, newest first. Changes in one commit keep their order. */
function changesAfter(timelines: StoryTimelines, release: string, after: number): BaselineChange[] {
  const found: BaselineChange[] = [];
  for (const change of releaseScopeChanges(timelines, release)) {
    const kind = baselineKind(change);
    if (!kind || Date.parse(change.at) < after) continue;
    found.push({
      storyId: change.storyId,
      ...kind,
      at: change.at,
      commit: change.commit,
      ...(change.pullRequest !== undefined ? { pullRequest: change.pullRequest } : {}),
      ...(change.release ? { release: change.release } : {}),
      ...(change.alreadyComplete && kind.kind !== "moved-out" ? { alreadyComplete: true as const } : {}),
      scope: change.scope,
    });
  }
  // Oldest first becomes newest first, keeping each commit's changes in the map's order.
  const byTime = new Map<string, BaselineChange[]>();
  for (const change of found) byTime.set(change.at, [...(byTime.get(change.at) ?? []), change]);
  return [...byTime.values()].reverse().flat();
}

/** Why the scope on the baseline day is not known, or undefined when it is. */
function baselineGap(end: number, timelines: StoryTimelines, now: number): BaselineGap | undefined {
  if (end - dayMs > dayOf(now)) return "future";
  const knownFrom = timelines.knownFrom ? Date.parse(timelines.knownFrom) : undefined;
  if (knownFrom === undefined || end <= knownFrom) return "before-history";
  if (end - dayMs > Date.parse(timelines.generatedAt)) return "after-history";
  return undefined;
}

/**
 * A release's baseline: its scope at the end of the UTC day `date`, and each scope change after
 * it, up to the end of the history. The baseline scope plus every change equals `today`, in
 * stories and in points. With no history, a baseline day before the history starts or after the
 * file was made, or a baseline after today, `gap` says why and there are no counts.
 *
 * Pass the stories of the map today and the history file, or `null` when there is none. The same
 * map, history and date always give the same result.
 */
export function releaseBaseline(
  stories: readonly ScopeHistoryStory[],
  history: ScopeHistoryInput | null | undefined,
  release: string,
  date: string,
  options: { now?: Date } = {},
): ReleaseBaseline {
  const end = Date.parse(`${date}T00:00:00Z`) + dayMs;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(end)) throw new RangeError(`'${date}' is not a calendar date.`);
  const base = { date, end: new Date(end).toISOString(), changes: [] as BaselineChange[] };
  const now = (options.now ?? new Date()).getTime();
  if (!history) return { ...base, gap: end - dayMs > dayOf(now) ? "future" : "no-history", undated: [] };

  const timelines = storyTimelines(stories, history);
  const inRelease = new Set(stories.filter(story => story.release === release).map(story => story.id));
  const known = {
    ...(timelines.knownFrom ? { knownFrom: timelines.knownFrom } : {}),
    undated: timelines.undated.filter(id => inRelease.has(id)),
    generatedAt: timelines.generatedAt,
  };
  const gap = baselineGap(end, timelines, now);
  if (gap) return { ...base, gap, ...known };

  const changes = changesAfter(timelines, release, end);
  const totals = Object.fromEntries(baselineChangeKinds.map(kind => [kind, { count: 0, stories: 0, points: 0, estimated: 0 }])) as Record<BaselineChangeKind, BaselineKindTotals>;
  for (const change of changes) {
    const total = totals[change.kind];
    total.count++;
    total.stories += change.scope.stories;
    total.points += change.scope.points;
    total.estimated += change.scope.estimated;
  }
  return {
    ...base,
    scope: releaseScopeAt(timelines, release, end).scope,
    today: releaseScopeAt(timelines, release, Number.POSITIVE_INFINITY).scope,
    changes,
    totals,
    ...known,
  };
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0");

/** A scope's size, such as “3 stories, 18 points” or “3 stories, 13 points, 1 without an estimate”. */
export function baselineScopeText(scope: ScopeTotals): string {
  const missing = scope.stories - scope.estimated;
  return `${count(scope.stories, "story", "stories")}, ${count(scope.points, "point", "points")}${missing > 0 ? `, ${missing} without an estimate` : ""}`;
}

/**
 * The net change since the baseline: the stories that came and went, then the points, such as
 * “6 added, 5 moved in; +17 points with them, +20 estimated later”, or “no changes”.
 */
export function baselineSinceText(totals: Record<BaselineChangeKind, BaselineKindTotals>): string {
  const stories: [BaselineChangeKind, string][] = [["added", "added"], ["moved-in", "moved in"], ["moved-out", "moved out"], ["cut", "cut"]];
  const storyParts = stories.filter(([kind]) => totals[kind].count).map(([kind, word]) => `${totals[kind].count} ${word}`);
  const withThem = stories.reduce((sum, [kind]) => sum + totals[kind].points, 0);
  const points = (n: number) => `${signed(n)} ${n === 1 || n === -1 ? "point" : "points"}`;
  const pointParts = withThem ? [`${points(withThem)} with them`] : [];
  const later: [BaselineChangeKind, string][] = [["re-estimated", "re-estimated"], ["estimated-later", "estimated later"], ["estimate-removed", "with estimates removed"]];
  for (const [kind, word] of later) {
    if (totals[kind].count) pointParts.push(`${pointParts.length ? signed(totals[kind].points) : points(totals[kind].points)} ${word}`);
  }
  if (!storyParts.length && !pointParts.length) return "no changes";
  return [storyParts.join(", "), pointParts.join(", ")].filter(Boolean).join("; ");
}

/** Why there is nothing to compare, in one short sentence. `date` formats a UTC time as a day. */
export function baselineGapText(baseline: ReleaseBaseline, date: (at: string) => string): string {
  switch (baseline.gap) {
    case "future": return "The baseline is after today, so there is nothing to compare yet.";
    case "no-history": return "Scope on the baseline date is unknown: there is no history file. Run story-map history to make one.";
    case "after-history": return `Scope on the baseline date is unknown: the history file was made on ${date(baseline.generatedAt ?? "")}, before it. Run story-map history again.`;
    default: return baseline.knownFrom
      ? `Scope on the baseline date is unknown: the history starts on ${date(baseline.knownFrom)}.`
      : "Scope on the baseline date is unknown: the history has no changes yet.";
  }
}

/** Each kind of change as the board and the CLI name it. */
export const baselineChangeLabels: Readonly<Record<BaselineChangeKind, string>> = {
  added: "Added",
  "moved-in": "Moved in",
  "moved-out": "Moved out",
  cut: "Cut",
  "re-estimated": "Re-estimated",
  "estimated-later": "Estimated later",
  "estimate-removed": "Estimate removed",
};

/** A change's points, such as “+3”, “−5” or “no estimate” for a story counted only in stories. */
export function baselineChangePoints(change: BaselineChange): string {
  if (change.scope.stories !== 0 && change.scope.estimated === 0) return "no estimate";
  return signed(change.scope.points);
}
