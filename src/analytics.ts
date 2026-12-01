import { scopeHistoryOfView, storyStateAt, storyTimelines, type StoryTimeline } from "./scope-history.js";
import type { StoryStatus } from "./status.js";
import type { InternalStoryCard, StoryHistoryEntry, StoryMapViewHistory } from "./view.js";

/** The periods the Analytics tab groups completed stories by, in UTC. */
export const analyticsPeriods = ["day", "week", "month"] as const;
export type AnalyticsPeriod = (typeof analyticsPeriods)[number];

/**
 * When a story counts as completed: `merged` counts stories that reached `merged` or
 * `shipped`, since shipping comes after merging, and `shipped` counts `shipped` only.
 */
export const analyticsMilestones = ["merged", "shipped"] as const;
export type AnalyticsMilestone = (typeof analyticsMilestones)[number];

/**
 * The Analytics tab's views, by their `show` parameter: `periods` is Delivered, the default,
 * `release` is Release progress, `lead` is Lead time and `flow` is Flow. `scope`, the Scope view
 * of 0.8.4's first builds, now opens Release progress, which draws the baseline. Other values open Delivered.
 */
export const analyticsViews = ["periods", "release", "scope", "lead", "flow"] as const;
export type AnalyticsView = (typeof analyticsViews)[number];

/** Release progress's charts, by their `burn` parameter: a burn-`up`, the default, or burn-`down`. */
export const analyticsBurns = ["up", "down"] as const;
export type AnalyticsBurn = (typeof analyticsBurns)[number];

/** Release progress's units, by their `units` parameter: `stories`, the default, or `points`. */
export const analyticsUnits = ["stories", "points"] as const;
export type AnalyticsUnits = (typeof analyticsUnits)[number];

/** How many weeks Release progress, and Delivered by week, show, by their `window` parameter. 8 is the default. */
export const analyticsWeekChoices = [8, 12] as const;
export type AnalyticsWeeks = (typeof analyticsWeekChoices)[number];

/** The measures the Analytics tab can chart. */
export const analyticsMeasures = ["stories", "points", "tokens", "spend"] as const;
export type AnalyticsMeasure = (typeof analyticsMeasures)[number];

/**
 * The Analytics bar's Time choices, by their `time` parameter: the last 8 days by day, 8 or 12
 * weeks by week, or 6 months by month. Release progress and Flow use the weeks only.
 */
export const analyticsTimes = ["8d", "8w", "12w", "6m"] as const;
export type AnalyticsTime = (typeof analyticsTimes)[number];

/** The period and weeks a Time choice stands for. */
export function analyticsTimeChoice(time: AnalyticsTime): { period: AnalyticsPeriod; weeks: AnalyticsWeeks } {
  if (time === "8d") return { period: "day", weeks: 8 };
  if (time === "6m") return { period: "month", weeks: 8 };
  return { period: "week", weeks: time === "12w" ? 12 : 8 };
}

/** The Time choice for a period and weeks, as Delivered shows them. */
export function analyticsTimeOf(period: AnalyticsPeriod, weeks: AnalyticsWeeks): AnalyticsTime {
  if (period === "day") return "8d";
  if (period === "month") return "6m";
  return weeks === 12 ? "12w" : "8w";
}

/** How many periods the Analytics tab shows, ending with the one that holds `now`. */
export const analyticsWindow: Readonly<Record<AnalyticsPeriod, number>> = Object.freeze({ day: 8, week: 8, month: 6 });

/** Stories completed in a period or window, and what they add up to. */
export interface AnalyticsTotals {
  /** Stories completed. */
  stories: number;
  /** IDs of those stories, in map order. */
  storyIds: string[];
  /** The sum of their `estimate`, today's values. Stories without one add nothing. */
  points: number;
  /** How many of them have an `estimate`. */
  estimated: number;
  /** The sum of their `tokens`, today's values. Stories without them add nothing. */
  tokens: number;
  /** How many of them have `tokens` recorded. */
  tokensRecorded: number;
  /** The sum of their `estimatedCostUsd`, today's values. */
  spendUsd: number;
  /** How many of them have `estimatedCostUsd` recorded. */
  spendRecorded: number;
  /** How many of them have `tokens` or `estimatedCostUsd` but not both, so the two coverages differ. */
  spendDiffers: number;
  /**
   * The sum of their estimates when each was completed: velocity. Today's estimates when the
   * history file has no values at the time. Stories without one then add nothing.
   */
  pointsAtTheTime: number;
  /** How many of them had an estimate when they were completed. */
  estimatedAtTheTime: number;
  /** How many had no estimate when they were completed but have one now, so they are in `points` but not in velocity. */
  estimatedLater: number;
}

/** One period of the Analytics tab. */
export interface AnalyticsBucket extends AnalyticsTotals {
  /** Start of the period, inclusive, in UTC, such as `2026-11-23T00:00:00.000Z`. */
  start: string;
  /** Start of the next period, exclusive. */
  end: string;
  /**
   * `before-history` when the period ends before the history starts, and `after-history` when it
   * starts after the file was made, so what was completed in it is not known, never zero.
   * `partial` when the history starts or ends during it, and `so-far` for the period that holds
   * `now`. Absent for a whole period the history covers.
   */
  coverage?: "before-history" | "after-history" | "partial" | "so-far";
}

export interface StoryMapAnalytics {
  period: AnalyticsPeriod;
  milestone: AnalyticsMilestone;
  /** The periods in the window, oldest first, including those with nothing completed. */
  buckets: AnalyticsBucket[];
  /** Everything completed in the window. */
  totals: AnalyticsTotals;
  /**
   * Velocity as a rate: the points at the time completed in the window, divided by how many periods
   * of it the history covers. A period the history covers only in part, such as the one it starts
   * in, the one the file was made in or the one that holds `now`, counts as that share of a period,
   * so 2 days of a week count as 2/7 of a week. `periods` is that sum, so it can be fractional.
   * Absent when the history covers none of the window.
   */
  rate?: { points: number; periods: number; stories: number; estimated: number };
  /** False when the history file has no values at the time, so points at the time are today's estimates. */
  valuesAtTheTime: boolean;
  /**
   * When the history starts: the time of its first readable version of the map. Stories that
   * were already complete then were completed at an unknown time, so they are never counted.
   * Absent when the history has no events.
   */
  knownFrom?: string;
  /** False when the history was made from a shallow clone, so its earliest changes are missing. */
  complete: boolean;
  /** When the history file was made. Later completions are not in it. */
  generatedAt: string;
  /**
   * Stories in the milestone now whose completion the history does not date, because they were
   * complete when the history starts or became complete after the file was made.
   */
  undated: number;
}

export interface StoryMapAnalyticsOptions {
  period?: AnalyticsPeriod;
  milestone?: AnalyticsMilestone;
  /** How many weeks to show by week: 8, the default, or 12. Days and months keep their windows. */
  weeks?: AnalyticsWeeks;
  /** The window ends with the period that holds this time. Defaults to now. */
  now?: Date;
}

const dayMs = 24 * 60 * 60 * 1000;

/** The start of the UTC day, Monday-based week or month that holds `time`. */
function periodStart(time: number, period: AnalyticsPeriod) {
  const date = new Date(time);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  if (period === "month") return Date.UTC(year, month, 1);
  const day = Date.UTC(year, month, date.getUTCDate());
  if (period === "day") return day;
  // getUTCDay is 0 on Sunday, and weeks start on Monday, as ISO weeks do.
  return day - ((date.getUTCDay() + 6) % 7) * dayMs;
}

/** The start of the period `count` periods after the one starting at `start`. */
function shiftPeriod(start: number, period: AnalyticsPeriod, count: number) {
  if (period === "day") return start + count * dayMs;
  if (period === "week") return start + count * 7 * dayMs;
  const date = new Date(start);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + count, 1);
}

function emptyTotals(): AnalyticsTotals {
  return {
    stories: 0, storyIds: [], points: 0, estimated: 0, tokens: 0, tokensRecorded: 0, spendUsd: 0, spendRecorded: 0, spendDiffers: 0,
    pointsAtTheTime: 0, estimatedAtTheTime: 0, estimatedLater: 0,
  };
}

function addStory(totals: AnalyticsTotals, story: InternalStoryCard, estimateThen: number | undefined) {
  totals.stories++;
  totals.storyIds.push(story.id);
  if (story.estimate !== undefined) {
    totals.points += story.estimate;
    totals.estimated++;
  }
  if (story.tokens !== undefined) {
    totals.tokens += story.tokens;
    totals.tokensRecorded++;
  }
  if (story.estimatedCostUsd !== undefined) {
    totals.spendUsd += story.estimatedCostUsd;
    totals.spendRecorded++;
  }
  if ((story.tokens === undefined) !== (story.estimatedCostUsd === undefined)) totals.spendDiffers++;
  if (estimateThen !== undefined) {
    totals.pointsAtTheTime += estimateThen;
    totals.estimatedAtTheTime++;
  } else if (story.estimate !== undefined) totals.estimatedLater++;
}

/**
 * A story's estimate when it was completed, including any change in the commit that completed it.
 * Today's estimate when the history has no values at the time or does not date the story.
 */
function estimateWhenCompleted(story: InternalStoryCard, completedAt: string, timeline: StoryTimeline | undefined, valuesAtTheTime: boolean) {
  if (!valuesAtTheTime || !timeline) return story.estimate;
  return storyStateAt(timeline, Date.parse(completedAt) + 1)?.estimate;
}

/** The statuses that count as complete for a milestone. */
export function analyticsCompleteStatuses(milestone: AnalyticsMilestone): readonly StoryStatus[] {
  return milestone === "merged" ? ["merged", "shipped"] : ["shipped"];
}

/**
 * When a story last became complete, from its history, newest first: the newest entry that moved
 * it into the milestone from outside it, or added it already complete. A story reopened and
 * completed again counts from its latest completion. Undefined when the story is not complete now,
 * or its history does not record the change.
 */
export function storyCompletedAt(story: Pick<InternalStoryCard, "status" | "history">, milestone: AnalyticsMilestone): StoryHistoryEntry | undefined {
  const complete = analyticsCompleteStatuses(milestone);
  if (!complete.includes(story.status)) return undefined;
  return story.history?.find(entry => complete.includes(entry.to) && !(entry.from && complete.includes(entry.from)));
}

/** The first readable version of the map: every story in it was added then, whatever its status. */
function earliestVersion(stories: readonly InternalStoryCard[]) {
  let earliest: { time: number; commit: string } | undefined;
  for (const story of stories) {
    for (const entry of story.history ?? []) {
      const time = Date.parse(entry.at);
      if (!earliest || time < earliest.time) earliest = { time, commit: entry.commit };
    }
  }
  return earliest;
}

/** The window's empty periods, oldest first, ending with the one that holds `now`. */
function windowBuckets(period: AnalyticsPeriod, now: number, weeks: AnalyticsWeeks | undefined) {
  const count = period === "week" && weeks && analyticsWeekChoices.includes(weeks) ? weeks : analyticsWindow[period];
  const first = shiftPeriod(periodStart(now, period), period, 1 - count);
  return Array.from({ length: count }, (_, index) => {
    const start = shiftPeriod(first, period, index);
    return { start, end: shiftPeriod(start, period, 1), totals: emptyTotals() };
  });
}

/**
 * How much of the period, from `start` to `end`, the history covers, from 0 to 1: from when it
 * starts to the earlier of when the file was made and `now`.
 */
function bucketShare(start: number, end: number, now: number, knownFrom: number | undefined, generatedAt: number) {
  if (knownFrom === undefined) return 0;
  const covered = Math.min(end, now, generatedAt) - Math.max(start, knownFrom);
  return Math.max(0, Math.min(1, covered / (end - start)));
}

/**
 * Velocity as a rate: the points at the time completed in the periods the history covers, over the
 * share of those periods it covers, so a partial period does not drag the rate down. Undefined when
 * it covers none.
 */
function velocityRate(covered: readonly { totals: AnalyticsTotals; share: number }[]): StoryMapAnalytics["rate"] {
  const known = covered.filter(item => item.share > 0);
  const periods = known.reduce((total, item) => total + item.share, 0);
  if (!periods) return undefined;
  const sum = (field: "pointsAtTheTime" | "stories" | "estimatedAtTheTime") => known.reduce((total, item) => total + item.totals[field], 0);
  return { points: sum("pointsAtTheTime") / periods, periods, stories: sum("stories"), estimated: sum("estimatedAtTheTime") };
}

/**
 * Where the history starts: its first version. Files from before 0.8.3 do not record it, so their
 * earliest change stands in.
 */
function historyStart(history: StoryMapViewHistory, earliest: { time: number; commit: string } | undefined) {
  if (history.firstVersion) return history.firstVersion;
  return earliest ? { commit: earliest.commit, at: new Date(earliest.time).toISOString() } : undefined;
}

/** Whether the history covers the whole period, from `start` to `end`. */
function bucketCoverage(start: number, end: number, now: number, knownFrom: number | undefined, generatedAt: number): AnalyticsBucket["coverage"] {
  if (knownFrom === undefined || end <= knownFrom) return "before-history";
  if (start > generatedAt) return "after-history";
  if (start < knownFrom) return "partial";
  if (now < end) return "so-far";
  return generatedAt < end ? "partial" : undefined;
}

/**
 * Counts the stories, points, tokens and spend completed in each UTC day, week or month, for the
 * Analytics tab: the last 8 days, 8 or 12 weeks or 6 months, ending with the period that holds
 * `now`, with empty periods kept. Points, tokens and spend are each story's values in the map
 * today, and points at the time, velocity, are each story's estimate when it was completed.
 *
 * Pass the internal view's stories before filtering, from `getStoryMapForViewer` with `history`,
 * and its `history`. The calculation is deterministic: the same map, history and `now` give the
 * same result.
 */
export function storyMapAnalytics(
  view: { stories: readonly InternalStoryCard[]; history: StoryMapViewHistory },
  options: StoryMapAnalyticsOptions = {},
): StoryMapAnalytics {
  const period = options.period ?? "day";
  const milestone = options.milestone ?? "merged";
  const now = (options.now ?? new Date()).getTime();
  const buckets = windowBuckets(period, now, options.weeks);
  const totals = emptyTotals();
  const earliest = earliestVersion(view.stories);
  const timelines = storyTimelines(view.stories, scopeHistoryOfView(view));
  const timelineOf = new Map(timelines.stories.map(timeline => [timeline.storyId, timeline]));
  const start = historyStart(view.history, earliest);
  const knownFrom = start ? Date.parse(start.at) : undefined;

  let undated = 0;
  for (const story of view.stories) {
    if (!analyticsCompleteStatuses(milestone).includes(story.status)) continue;
    const completed = storyCompletedAt(story, milestone);
    // Complete before the history starts, so when is unknown.
    if (!completed || (completed.type === "added" && completed.commit === start?.commit)) {
      undated++;
      continue;
    }
    const time = Date.parse(completed.at);
    const bucket = buckets.find(item => time >= item.start && time < item.end);
    if (!bucket) continue;
    const estimateThen = estimateWhenCompleted(story, completed.at, timelineOf.get(story.id), timelines.valuesAtTheTime);
    addStory(bucket.totals, story, estimateThen);
    addStory(totals, story, estimateThen);
  }

  const generatedAt = Date.parse(view.history.generatedAt);
  const covered = buckets.map(bucket => ({ ...bucket, coverage: bucketCoverage(bucket.start, bucket.end, now, knownFrom, generatedAt) }));
  const rate = velocityRate(covered.map(bucket => ({ totals: bucket.totals, share: bucketShare(bucket.start, bucket.end, now, knownFrom, generatedAt) })));

  return {
    period,
    milestone,
    buckets: covered.map(({ start, end, totals: bucket, coverage }) => ({
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
      ...(coverage ? { coverage } : {}),
      ...bucket,
    })),
    totals,
    ...(rate ? { rate } : {}),
    valuesAtTheTime: timelines.valuesAtTheTime,
    ...(knownFrom !== undefined ? { knownFrom: new Date(knownFrom).toISOString() } : {}),
    complete: view.history.complete,
    generatedAt: view.history.generatedAt,
    undated,
  };
}
