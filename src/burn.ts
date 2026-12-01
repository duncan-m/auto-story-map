import type { AnalyticsMilestone, AnalyticsWeeks } from "./analytics.js";
import { releaseScopeSeries, scopeHistoryOfView, type ReleaseScopeChange, type ReleaseScopeDay, type ScopeHistoryStory } from "./scope-history.js";
import type { StoryHistoryEntry, StoryMapViewHistory } from "./view.js";

/**
 * Release progress (ESM-132): a release's burn-up or burn-down for the Analytics tab, from
 * ESM-131's daily series. Pure functions of the view, so the board and any CLI output agree.
 */

/** Stories and points, side by side, for a day's additions or removals. */
export interface BurnAmount {
  stories: number;
  points: number;
}

/** One UTC day of Release progress. */
export interface ReleaseBurnDay extends ReleaseScopeDay {
  /** What the day added to scope, in both units: stories added, moved in or reinstated, and estimates that rose. */
  added: BurnAmount;
  /** What the day took out of scope, as positive numbers: stories moved out or cut, and estimates that fell. */
  removed: BurnAmount;
  /** Stories that entered scope that day with no estimate, so points leave them out. */
  addedUnestimated: number;
  /** The day's changes that entered scope, left it, or changed completion, for the table's notes. */
  entered: ReleaseScopeChange[];
  left: ReleaseScopeChange[];
  completion: ReleaseScopeChange[];
}

/**
 * Why there is nothing to chart: `no-stories` when the history never records a story in the
 * release, and `no-history` when it records nothing about them beyond being there when it starts,
 * already complete, such as a release shipped before the history begins.
 */
export type ReleaseBurnGap = "no-stories" | "no-history";

export interface ReleaseBurn {
  release: string;
  milestone: AnalyticsMilestone;
  weeks: AnalyticsWeeks;
  /** The days shown, oldest first: from the release's first story, or the start of the window if that is later, to today. */
  days: ReleaseBurnDay[];
  /** Why there is no chart. Absent when there is one. */
  gap?: ReleaseBurnGap;
  /** True when the release's first story came before the window, so the chart starts part way through. */
  clipped: boolean;
  firstStoryAt?: string;
  knownFrom?: string;
  complete: boolean;
  generatedAt: string;
  valuesAtTheTime: boolean;
  /** Stories in the release now that the history does not record, so they are in no day. */
  undated: string[];
  skippedVersions: number;
}

export interface ReleaseBurnOptions {
  release: string;
  milestone?: AnalyticsMilestone;
  weeks?: AnalyticsWeeks;
  /** Defaults to now. The last day shown is the UTC day that holds it. */
  now?: Date;
}

const dayMs = 24 * 60 * 60 * 1000;
const dayOf = (time: number) => Math.floor(time / dayMs) * dayMs;

function splitDay(day: ReleaseScopeDay): ReleaseBurnDay {
  const added = { stories: 0, points: 0 };
  const removed = { stories: 0, points: 0 };
  let addedUnestimated = 0;
  const entered: ReleaseScopeChange[] = [];
  const left: ReleaseScopeChange[] = [];
  const completion: ReleaseScopeChange[] = [];
  for (const change of day.changes) {
    for (const unit of ["stories", "points"] as const) {
      const value = change.scope[unit];
      if (value > 0) added[unit] += value;
      else removed[unit] -= value;
    }
    if (change.scope.stories > 0) {
      entered.push(change);
      if (change.scope.estimated === 0) addedUnestimated++;
    } else if (change.scope.stories < 0) left.push(change);
    else if (change.kind === "completed" || change.kind === "reopened") completion.push(change);
  }
  return { ...day, added, removed, addedUnestimated, entered, left, completion };
}

/**
 * The release a Release progress view opens on when none is chosen: the first, in map order, with
 * a story in progress, then the first with a planned story, then the last release.
 */
export function defaultBurnRelease(releases: readonly { id: string; storyCounts: Readonly<Record<string, number>> }[]): string | undefined {
  return releases.find(release => release.storyCounts["in-progress"] > 0)?.id
    ?? releases.find(release => release.storyCounts.planned > 0)?.id
    ?? releases.at(-1)?.id;
}

/**
 * A release's scope, completed and remaining work at the end of each UTC day, from its first
 * story, or the start of the last 8 or 12 weeks if that is later, to today, with what each day
 * added and removed in stories and points. Values are each story's at the time.
 *
 * Pass the internal view's stories before filtering, its `history`, and whether the view marks the
 * release `noHistory`.
 */
export function releaseBurn(
  view: { stories: readonly (ScopeHistoryStory & { history?: readonly StoryHistoryEntry[] })[]; history: StoryMapViewHistory },
  options: ReleaseBurnOptions & { noHistory?: boolean },
): ReleaseBurn {
  const milestone = options.milestone ?? "merged";
  const weeks = options.weeks ?? 8;
  const now = options.now ?? new Date();
  const history = scopeHistoryOfView(view);
  // A first pass finds when the release got its first story, so the window can start then.
  const probe = releaseScopeSeries(view.stories, history, { release: options.release, milestone, from: new Date(dayOf(now.getTime())), now });
  const today = dayOf(now.getTime());
  const windowStart = today - (weeks * 7 - 1) * dayMs;
  const firstDay = probe.firstStoryAt ? dayOf(Date.parse(probe.firstStoryAt)) : undefined;
  const gap: ReleaseBurnGap | undefined = firstDay === undefined ? "no-stories" : options.noHistory ? "no-history" : undefined;
  const from = firstDay === undefined || firstDay > today ? today : Math.max(firstDay, windowStart);
  const series = gap ? probe : releaseScopeSeries(view.stories, history, { release: options.release, milestone, from: new Date(from), now });
  return {
    release: options.release,
    milestone,
    weeks,
    days: gap ? [] : series.days.map(splitDay),
    ...(gap ? { gap } : {}),
    clipped: firstDay !== undefined && firstDay < windowStart,
    ...(series.firstStoryAt ? { firstStoryAt: series.firstStoryAt } : {}),
    ...(series.knownFrom ? { knownFrom: series.knownFrom } : {}),
    complete: series.complete,
    generatedAt: series.generatedAt,
    valuesAtTheTime: series.valuesAtTheTime,
    undated: series.undated,
    skippedVersions: series.skippedVersions,
  };
}
