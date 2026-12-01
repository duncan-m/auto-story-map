import { analyticsCompleteStatuses, storyCompletedAt, type AnalyticsMilestone } from "./analytics.js";
import type { InternalStoryCard, StoryHistoryEntry } from "./view.js";

/**
 * Why a story's lead time is not measured:
 * - `before-history`: it was in the map's first readable version, so when it entered is unknown.
 * - `added-complete`: it entered the map already in the milestone, so it never waited in the map.
 * - `not-in-history`: the history does not record when it reached the milestone, because that
 *   happened after the file was made or in a version the history could not read.
 */
export type LeadTimeGap = "before-history" | "added-complete" | "not-in-history";

/**
 * Why a shipped story's time from merged to shipped is not measured:
 * - `no-merged-step`: it reached `shipped` without passing through `merged`.
 * - `before-history`: it was already merged in the map's first readable version.
 * - `not-in-history`: the history does not record when it shipped.
 */
export type ShipDelayGap = "no-merged-step" | "before-history" | "not-in-history";

/** One story in the Lead time view. Times are UTC ISO strings, durations milliseconds. */
export interface StoryLeadTime {
  id: string;
  title: string;
  /** When the story first appeared in the map. Absent when that was before the history starts, or the history has no record of it. */
  enteredAt?: string;
  /** When the story last reached the milestone. Absent when the history does not record it. */
  completedAt?: string;
  /** From entering the map to its latest completion, including any time blocked or reopened. Absent when not measured. */
  leadMs?: number;
  /** Why `leadMs` is absent. */
  leadGap?: LeadTimeGap;
  /** Time spent blocked within the lead time. Absent when it was never blocked in that time. */
  blockedMs?: number;
  /** True when the story reached the milestone, left it, and reached it again. Its lead time runs to the latest completion. */
  reopened?: true;
  /** Shipped stories only: from their latest move to merged to their latest move to shipped. */
  shipDelayMs?: number;
  /** Shipped stories only: why `shipDelayMs` is absent. */
  shipDelayGap?: ShipDelayGap;
}

/** Median and 85th percentile of a set of durations. */
export interface LeadTimeStats {
  /** How many durations were measured. */
  count: number;
  /** The middle duration, or the mean of the two middle ones. Absent when none were measured. */
  medianMs?: number;
  /** The nearest-rank 85th percentile: the shortest measured duration that at least 85% of them are within. */
  p85Ms?: number;
  /** How many measured durations are within the 85th percentile. */
  withinP85: number;
}

/** One bar of the lead time distribution: durations from `fromMs`, inclusive, to `toMs`, exclusive. */
export interface LeadTimeBucket {
  fromMs: number;
  /** Absent on the last bar, which holds everything longer, so long-tail outliers stay visible without stretching the chart. */
  toMs?: number;
  count: number;
}

export interface StoryMapLeadTimes {
  milestone: AnalyticsMilestone;
  /** The release the view is narrowed to, by its ID today. Absent for every release. */
  release?: string;
  /** Every story in the milestone now: measured ones longest first, then the rest in map order. */
  stories: StoryLeadTime[];
  /** Lead time, from entering the map to the milestone. */
  lead: LeadTimeStats;
  /** Merged to shipped, for shipped stories. */
  shipDelay: LeadTimeStats;
  /** Shipped stories whose merged to shipped could not be measured. */
  shipDelayUnmeasured: number;
  /** How many stories' lead time is not measured, for each reason. */
  unmeasured: Record<LeadTimeGap, number>;
  /** The distribution of measured lead times: five bars of equal width, the last open-ended. Empty when none were measured. */
  buckets: LeadTimeBucket[];
  /** Stories in scope that are not in the milestone yet, so have no lead time. Cut stories are not counted. */
  notComplete: number;
  /** When the history starts. Absent when it has no events. */
  knownFrom?: string;
  complete: boolean;
  generatedAt: string;
}

export interface StoryMapLeadTimesOptions {
  milestone?: AnalyticsMilestone;
  /** A release ID. Only stories in it today are measured. */
  release?: string;
}

const hourMs = 60 * 60 * 1000;
const dayMs = 24 * hourMs;

/** Bar widths for the distribution, shortest first. The view picks the first one that puts the 85th percentile within four bars. */
export const leadTimeBucketWidths: readonly number[] = Object.freeze([hourMs, 6 * hourMs, dayMs, 2 * dayMs, 7 * dayMs, 14 * dayMs, 28 * dayMs, 91 * dayMs]);

/** The median and nearest-rank 85th percentile of `values`. */
export function leadTimeStats(values: readonly number[]): LeadTimeStats {
  if (!values.length) return { count: 0, withinP85: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const medianMs = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  const p85Ms = sorted[Math.ceil(0.85 * sorted.length) - 1];
  return { count: sorted.length, medianMs, p85Ms, withinP85: sorted.filter(value => value <= p85Ms).length };
}

/** Five equal bars, wide enough that four of them reach the 85th percentile, so outliers fall in the open-ended fifth. */
export function leadTimeBuckets(values: readonly number[], p85Ms: number | undefined): LeadTimeBucket[] {
  if (!values.length || p85Ms === undefined) return [];
  const width = leadTimeBucketWidths.find(step => 4 * step >= p85Ms) ?? leadTimeBucketWidths[leadTimeBucketWidths.length - 1];
  const buckets: LeadTimeBucket[] = Array.from({ length: 5 }, (_, index) => ({ fromMs: index * width, ...(index < 4 ? { toMs: (index + 1) * width } : {}), count: 0 }));
  for (const value of values) buckets[Math.min(4, Math.floor(value / width))].count++;
  return buckets;
}

/**
 * The map's first readable version: its commit, which every story it held was added in. The
 * history file records it from 0.8.3; older files fall back to the earliest change.
 */
function firstVersion(stories: readonly InternalStoryCard[], recorded?: { at: string; commit: string }) {
  if (recorded) return { time: Date.parse(recorded.at), commit: recorded.commit };
  let first: { time: number; commit: string } | undefined;
  for (const story of stories) {
    for (const entry of story.history ?? []) {
      const time = Date.parse(entry.at);
      if (!first || time < first.time) first = { time, commit: entry.commit };
    }
  }
  return first;
}

/** Milliseconds the story spent blocked between `from` and `to`, from its history, oldest change first. */
function blockedWithin(oldestFirst: readonly StoryHistoryEntry[], from: number, to: number) {
  let total = 0;
  for (const [index, entry] of oldestFirst.entries()) {
    if (entry.to !== "blocked") continue;
    const next = oldestFirst[index + 1];
    const start = Math.max(from, Date.parse(entry.at));
    const end = Math.min(to, next ? Date.parse(next.at) : to);
    if (end > start) total += end - start;
  }
  return total;
}

function measureLead(story: InternalStoryCard, milestone: AnalyticsMilestone, firstCommit: string | undefined): Omit<StoryLeadTime, "id" | "title" | "shipDelayMs" | "shipDelayGap"> {
  const history = story.history ?? [];
  const oldestFirst = [...history].reverse();
  const added = oldestFirst.find(entry => entry.type === "added");
  const completed = storyCompletedAt(story, milestone);
  const enteredAt = added && added.commit !== firstCommit ? added.at : undefined;
  const result = { ...(enteredAt ? { enteredAt } : {}), ...(completed ? { completedAt: completed.at } : {}) };
  if (!added || added.commit === firstCommit) return { ...result, leadGap: "before-history" };
  if (!completed) return { ...result, leadGap: "not-in-history" };
  if (completed === added) return { ...result, leadGap: "added-complete" };
  const from = Date.parse(added.at);
  const to = Date.parse(completed.at);
  const blockedMs = blockedWithin(oldestFirst, from, to);
  const complete = analyticsCompleteStatuses(milestone);
  // An earlier completion than the latest one means the story was reopened in between.
  const reopened = history.some(entry => entry !== completed && Date.parse(entry.at) <= to && complete.includes(entry.to) && !(entry.from && complete.includes(entry.from)));
  return { ...result, leadMs: Math.max(0, to - from), ...(blockedMs ? { blockedMs } : {}), ...(reopened ? { reopened: true as const } : {}) };
}

function measureShipDelay(story: InternalStoryCard, firstCommit: string | undefined): Pick<StoryLeadTime, "shipDelayMs" | "shipDelayGap"> {
  if (story.status !== "shipped") return {};
  const shipped = storyCompletedAt(story, "shipped");
  if (!shipped) return { shipDelayGap: "not-in-history" };
  const merged = storyCompletedAt(story, "merged");
  // The latest move into merged or shipped is the move to shipped itself, so it skipped merged.
  if (!merged || merged === shipped) return { shipDelayGap: shipped.type === "added" && shipped.commit === firstCommit ? "before-history" : "no-merged-step" };
  if (merged.type === "added" && merged.commit === firstCommit) return { shipDelayGap: "before-history" };
  return { shipDelayMs: Math.max(0, Date.parse(shipped.at) - Date.parse(merged.at)) };
}

/**
 * Lead time for the Analytics tab's Lead time view: for each story in the milestone now, the time
 * from its first appearance in the map to its latest completion, and, for shipped stories, the
 * time from merged to shipped. The policy, which the guide documents:
 *
 * - **Entered the map** is the story's first `added` event. Stories in the map's first readable
 *   version entered before the history starts, so they are not measured rather than guessed.
 * - **Re-openings** count once: the lead time runs to the latest completion, so time spent
 *   reopened is part of it, and the story is flagged `reopened`.
 * - **Blocked periods** are part of the lead time, since waiting is what it measures, and the
 *   time blocked is reported beside it.
 * - **Added already complete** stories never waited in the map, so they are not measured, never zero.
 * - **Outliers** stay in: the median and nearest-rank 85th percentile are not pulled by them, and the
 *   distribution's last bar is open-ended.
 *
 * Pass the internal view's stories before filtering, from `getStoryMapForViewer` with `history`,
 * and its `history`. The same map and history always give the same result.
 */
export function storyMapLeadTimes(
  view: { stories: readonly InternalStoryCard[]; history: { generatedAt: string; complete: boolean; firstVersion?: { at: string; commit: string } } },
  options: StoryMapLeadTimesOptions = {},
): StoryMapLeadTimes {
  const milestone = options.milestone ?? "merged";
  const complete = analyticsCompleteStatuses(milestone);
  // The first version is the whole map's, not the release's, so a release added later still has a known start.
  const first = firstVersion(view.stories, view.history.firstVersion);
  const inScope = view.stories.filter(story => options.release === undefined || story.release === options.release);
  const unmeasured: Record<LeadTimeGap, number> = { "before-history": 0, "added-complete": 0, "not-in-history": 0 };
  const stories: StoryLeadTime[] = [];
  for (const story of inScope) {
    if (!complete.includes(story.status)) continue;
    const lead = measureLead(story, milestone, first?.commit);
    if (lead.leadGap) unmeasured[lead.leadGap]++;
    stories.push({ id: story.id, title: story.title, ...lead, ...measureShipDelay(story, first?.commit) });
  }
  // Longest first, then the unmeasured ones. The sort is stable, so ties keep map order.
  stories.sort((a, b) => (b.leadMs ?? -1) - (a.leadMs ?? -1));
  const leads = stories.flatMap(story => story.leadMs === undefined ? [] : [story.leadMs]);
  const lead = leadTimeStats(leads);
  const delays = stories.flatMap(story => story.shipDelayMs === undefined ? [] : [story.shipDelayMs]);
  return {
    milestone,
    ...(options.release !== undefined ? { release: options.release } : {}),
    stories,
    lead,
    shipDelay: leadTimeStats(delays),
    shipDelayUnmeasured: stories.filter(story => story.shipDelayGap).length,
    unmeasured,
    buckets: leadTimeBuckets(leads, lead.p85Ms),
    notComplete: inScope.filter(story => story.status !== "cut").length - stories.length,
    ...(first ? { knownFrom: new Date(first.time).toISOString() } : {}),
    complete: view.history.complete,
    generatedAt: view.history.generatedAt,
  };
}
