import { storyStateAt, storyTimelines, type ScopeHistoryInput, type StoryTimelines } from "./scope-history.js";
import { storyStatuses, type StoryStatus } from "./status.js";
import type { InternalStoryCard } from "./view.js";

/**
 * Cumulative flow and waiting work (ESM-138): how many stories sat in each status at the end of
 * each UTC day, and which stories are blocked, in progress or merged but not shipped now, with how
 * long each has waited. Pure functions of the map and the history file, like ESM-131's series.
 */

/** The statuses whose stories are waiting: stopped, being built, or built but not released. */
export const flowWaitingStatuses = ["blocked", "in-progress", "merged"] as const satisfies readonly StoryStatus[];
export type FlowWaitingStatus = (typeof flowWaitingStatuses)[number];

/** One UTC day of the flow. */
export interface FlowDay {
  /** The UTC day, such as `2026-11-23`. */
  date: string;
  /** Start of the next day, exclusive: the counts are the map as it stood then. */
  end: string;
  /** Why the day is not known: it ends before the history starts, or starts after the file was made. */
  unknown?: "before-history" | "after-history";
  /** Stories in each status at the end of the day. Every story is in exactly one. Absent when the day is not known. */
  counts?: Record<StoryStatus, number>;
  /** All the stories counted that day: the sum of `counts`. */
  total?: number;
}

/** A story waiting now, with how long it has been in its status. */
export interface FlowWaitingStory {
  id: string;
  title: string;
  status: FlowWaitingStatus;
  release: string;
  /** When it last entered its status. Absent when that was before the history starts, or the history does not record it. */
  since?: string;
  /** Milliseconds from `since` to now. */
  waitedMs?: number;
}

export interface StoryMapFlow {
  /** The release the flow is narrowed to, by each story's release at the time. Absent for all releases. */
  release?: string;
  /** One for each UTC day in the window, oldest first, from the history's first day when that is later. */
  days: FlowDay[];
  /** Waiting stories in the map now, longest wait first, then those whose wait is not known, in map order. */
  waiting: FlowWaitingStory[];
  /** Stories in the map, and in the release when one is chosen, that the history does not record, so they are in no day. */
  undated: string[];
  knownFrom?: string;
  complete: boolean;
  generatedAt: string;
  /** False for history files written before 0.8.3, which have no release moves, so each story's release is today's. */
  valuesAtTheTime: boolean;
}

export interface StoryMapFlowOptions {
  /** Narrow to one release. A story counts in the release it was in on each day. */
  release?: string;
  /** How many days to show, ending today. Defaults to 28. The window starts later when the history does. */
  days?: number;
  now?: Date;
}

/** The default window: four weeks, so a month's flow fits without scrolling far. */
export const flowDefaultDays = 28;
/** The most days the Flow view can show, about a year. */
export const flowMaxDays = 366;

const dayMs = 24 * 60 * 60 * 1000;
const dayOf = (time: number) => Math.floor(time / dayMs) * dayMs;
const emptyCounts = () => Object.fromEntries(storyStatuses.map(status => [status, 0])) as Record<StoryStatus, number>;

/** The view's history as the history file's parts that ESM-131's timelines read. */
export function flowHistoryInput(
  stories: readonly Pick<InternalStoryCard, "id" | "history">[],
  history: Pick<ScopeHistoryInput, "generatedAt" | "complete" | "firstVersion" | "scopeEvents">,
): ScopeHistoryInput {
  // The view keeps each story's events newest first, so put them back in the order they happened.
  const events = stories.flatMap(story => [...(story.history ?? [])].reverse().map(entry => ({ storyId: story.id, ...entry })));
  return { ...history, events };
}

/** When the story last entered its status now, from its history, newest first. Undefined when the history does not say. */
function waitingSince(story: Pick<InternalStoryCard, "status" | "history">, firstCommit: string | undefined): string | undefined {
  const latest = story.history?.[0];
  if (!latest || latest.to !== story.status) return undefined;
  // A story already in its status in the history's first version may have been so for much longer.
  if (latest.type === "added" && latest.commit === firstCommit) return undefined;
  return latest.at;
}

/** How many stories, in the release when one is given, had each status just before `end`. */
function statusCounts(timelines: StoryTimelines, end: number, release: string | undefined) {
  const counts = emptyCounts();
  for (const timeline of timelines.stories) {
    const state = storyStateAt(timeline, end);
    if (state && (!release || state.release === release)) counts[state.status]++;
  }
  return counts;
}

/** Each day of the window, ending today, with its stories by status, or why it is not known. */
function flowDays(timelines: StoryTimelines, { size, now, generatedAt, release }: { size: number; now: number; generatedAt: number; release?: string }): FlowDay[] {
  const knownFrom = timelines.knownFrom ? Date.parse(timelines.knownFrom) : undefined;
  const days: FlowDay[] = [];
  const last = dayOf(now);
  // The window starts on the history's first day when that is later, so it is not mostly unknown.
  const first = Math.max(last - (size - 1) * dayMs, knownFrom === undefined ? Number.NEGATIVE_INFINITY : Math.min(last, dayOf(knownFrom)));
  for (let start = first; start <= last; start += dayMs) {
    const end = start + dayMs;
    const day = { date: new Date(start).toISOString().slice(0, 10), end: new Date(end).toISOString() };
    const unknown = knownFrom === undefined || end <= knownFrom ? "before-history" : start > generatedAt ? "after-history" : undefined;
    if (unknown) {
      days.push({ ...day, unknown });
      continue;
    }
    const counts = statusCounts(timelines, end, release);
    days.push({ ...day, counts, total: Object.values(counts).reduce((sum, n) => sum + n, 0) });
  }
  return days;
}

/** The stories waiting now, longest first, then those whose wait the history does not know, in map order. */
function waitingStories(stories: readonly InternalStoryCard[], firstCommit: string | undefined, now: number): FlowWaitingStory[] {
  const waiting = stories
    .filter((story): story is InternalStoryCard & { status: FlowWaitingStatus } => (flowWaitingStatuses as readonly string[]).includes(story.status))
    .map((story): FlowWaitingStory => {
      const since = waitingSince(story, firstCommit);
      return {
        id: story.id,
        title: story.title,
        status: story.status,
        release: story.release,
        ...(since ? { since, waitedMs: Math.max(0, now - Date.parse(since)) } : {}),
      };
    });
  const known = waiting.filter(story => story.waitedMs !== undefined).sort((a, b) => (b.waitedMs ?? 0) - (a.waitedMs ?? 0));
  return [...known, ...waiting.filter(story => story.waitedMs === undefined)];
}

/**
 * Each day's stories by status and the stories waiting now. Pass the internal view's stories
 * before filtering, from `getStoryMapForViewer` with `history`, and its `history`.
 *
 * Each story counts once a day, in the status it had at the end of the day, under the ID it has in
 * the map today. A story the history does not record, such as one added after the file was made, is
 * in no day and listed in `undated`. Days before the history starts, or after the file was made,
 * are marked unknown rather than zero. The same map and history always give the same result.
 */
export function storyMapFlow(
  view: { stories: readonly InternalStoryCard[]; history: Pick<ScopeHistoryInput, "generatedAt" | "complete" | "firstVersion" | "scopeEvents"> },
  options: StoryMapFlowOptions = {},
): StoryMapFlow {
  const now = (options.now ?? new Date()).getTime();
  const size = Math.max(1, Math.min(flowMaxDays, Math.floor(options.days ?? flowDefaultDays)));
  const input = flowHistoryInput(view.stories, view.history);
  const timelines = storyTimelines(view.stories, input);
  const generatedAt = Date.parse(view.history.generatedAt);

  const days = flowDays(timelines, { size, now, generatedAt, release: options.release });
  const inRelease = (story: InternalStoryCard) => !options.release || story.release === options.release;
  const waiting = waitingStories(view.stories.filter(inRelease), input.firstVersion?.commit, now);
  const releaseStories = new Set(view.stories.filter(inRelease).map(story => story.id));
  return {
    ...(options.release ? { release: options.release } : {}),
    days,
    waiting,
    undated: timelines.undated.filter(id => releaseStories.has(id)),
    ...(timelines.knownFrom ? { knownFrom: timelines.knownFrom } : {}),
    complete: timelines.complete,
    generatedAt: timelines.generatedAt,
    valuesAtTheTime: timelines.valuesAtTheTime,
  };
}
