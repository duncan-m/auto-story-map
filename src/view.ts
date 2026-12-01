import { getStoryMapActions, type StoryMapActionFilter, type StoryMapActionGroup } from "./actions.js";
import { storyMapBrief, type StoryMapBriefOptions } from "./brief.js";
import { filterStoryMapView, readStoryMapFilters } from "./filter.js";
import { jobStepCounter, personaColourCount, personaInitials, storyPersonaResolver } from "./personas.js";
import type { AnalyticsBurn, AnalyticsMeasure, AnalyticsMilestone, AnalyticsPeriod, AnalyticsUnits, AnalyticsView, AnalyticsWeeks } from "./analytics.js";
import type { DependencyGraphDepth, DependencyGraphShow } from "./dependency-graph.js";
import type { StoryChange, StoryEstimateEvent, StoryHistoryEvent, StoryLastEdit, StoryMapHistory, StoryMapHistoryStart, StoryReleaseEvent } from "./history.js";
import { releaseDeliveryOrder, type ReleaseDeliveryOrder } from "./delivery-order.js";
import { releaseBaseline, type ReleaseBaseline } from "./release-baseline.js";
import { storyMapReadiness, type StoryReadiness } from "./readiness.js";
import { defaultStalledAfterWeeks, loadStoryMap, type EstimatePoints, type StoryPriority, type ReleaseImpact, type StoryMapDocument, type StoryMapJob, type StoryMapJobStep, type StoryMapPersonaContext } from "./schema.js";
import type { StoryMapTests, StoryTestEntry } from "./tests-index.js";
import { customerStatus, isActiveStatus, storyStatuses, type StoryStatus, type StoryStatusFilter } from "./status.js";
import { present } from "./present.js";
import { storyMapAtVersion, storyMapVersions, type StoryMapVersions } from "./view-versions.js";

export interface StoryMapViewer {
  roles?: readonly string[];
}

export interface StoryMapAccessOptions<Viewer extends StoryMapViewer = StoryMapViewer> {
  /**
   * Decides who sees the full internal map: IDs, engineering notes, sources and
   * editors. Everyone else gets the customer view when the map allows it.
   * Defaults to viewers with the `engineer` or `super-admin` role.
   */
  canViewInternal?: (viewer: Viewer) => boolean;
  /**
   * Status history from `story-map history`. Only internal viewers see it; the
   * customer view never includes dates or names from it.
   */
  history?: StoryMapHistory | null;
  /**
   * The tests index from `story-map tests`, parsed with `parseStoryMapTests`.
   * Only internal viewers see it; the customer view never includes test names
   * or file paths.
   */
  tests?: StoryMapTests | null;
  /**
   * Overrides the map’s `settings.stalledAfterWeeks`, such as from the host’s own
   * admin settings. 0 turns the stalled flag off.
   */
  stalledAfterWeeks?: number;
  /** Time to measure how long stories have been in progress from. Defaults to now. */
  now?: Date;
  /**
   * Writes an agent brief, with `storyMapBrief`, for each story still to build and each release
   * with planned or in-progress stories, for the board's Agent brief section. Pass `true`, or the
   * brief's options, such as `mapPath` and `readFirst`. Off by default. Internal views only.
   */
  brief?: true | StoryMapBriefOptions;
  /**
   * The map's YAML text and its path in the repository, such as `product/story-map.yaml`. With
   * them, each action on the Actions tab says its line, and links to it with the board's
   * `sourceBaseUrl`. Internal views only. Without them, actions still list, with no lines.
   */
  mapFile?: { path: string; source: string };
}

export const defaultInternalRoles: readonly string[] = ["engineer", "super-admin"];

function hasDefaultInternalRole(viewer: StoryMapViewer) {
  return defaultInternalRoles.some(role => viewer.roles?.includes(role));
}

export interface StoryMapLabel {
  id: string;
  title: string;
  summary?: string;
}

/** An activity as internal viewers see it, with its steps. Customers never see steps. */
export interface InternalActivityLabel extends StoryMapLabel {
  /** The activity's steps, left to right. Absent when it has none. */
  steps?: StoryMapLabel[];
}

/** A release as internal viewers see it, with its notes, expected impact and progress. */
export interface InternalReleaseLabel extends StoryMapLabel {
  /** Plain text. Blank lines separate paragraphs. */
  notes?: string;
  impact?: ReleaseImpact[];
  /** Stories in the release by status, counted before any filter is applied. */
  storyCounts: Record<StoryStatus, number>;
  /** Effort totals for the release. Absent when no story in the release has an estimate. */
  estimates?: ReleaseEstimates;
  /**
   * True when the view has history but it records nothing about the release's stories beyond
   * their being added already merged, shipped or cut, such as a release shipped before the
   * history starts, so there is no history to chart. Absent otherwise.
   */
  noHistory?: true;
  /**
   * The release's planned and in-progress stories and their unfinished prerequisites from other
   * releases as ordered steps, with the release's dependency risks, from the recorded `dependsOn`
   * links. Absent when the release has no planned or in-progress stories.
   */
  deliveryOrder?: ReleaseDeliveryOrder;
  /** The release's agent brief, when the view was asked for briefs and the release has planned or in-progress stories. */
  brief?: string;
  /**
   * The release's baseline from its `baselineDate`: the scope on the day the team agreed it,
   * rebuilt from the history, and each change since (ESM-136). Absent when it has no baseline.
   * Customers never receive it.
   */
  baseline?: ReleaseBaseline;
}

/**
 * A release’s story points, counted before any filter is applied, like `storyCounts`.
 * Cut stories are left out of all three numbers.
 */
export interface ReleaseEstimates {
  /** Points across every story in the release that is not cut. */
  total: number;
  /** Points on stories that are merged but not shipped yet: done by the team, waiting to reach users. */
  merged: number;
  /** Points on stories that are not merged or shipped yet: the work the team still has to do. */
  left: number;
  /** Stories in the total with no estimate. */
  unestimated: number;
}

export interface StoryCard extends StoryMapLabel {
  activity: string;
  release: string;
  status: StoryStatus;
  /**
   * IDs of the personas the story is for, primary first: the owners of its jobs, then the personas it lists.
   * Absent when it names none. Customer views list only the view's own personas, by their public IDs.
   */
  personas?: string[];
}

/** One step of a job as internal viewers see it, with how many stories it has. */
export interface PersonaJobStepLabel extends StoryMapJobStep {
  /**
   * Active stories that serve the job and sit in the step's activity, counted before any filter is applied.
   * 0 marks a gap. Absent when the step has no activity, because it has no stories of its own.
   */
  activeStories?: number;
}

/** A job to be done as internal viewers see it, with how many stories serve it. */
export interface PersonaJobLabel extends StoryMapJob {
  /** True on the persona's core job, the first in their list. Absent on the others. */
  core?: true;
  /** Stories that serve the job, by status, counted before any filter is applied, like a release's `storyCounts`. */
  storyCounts: Record<StoryStatus, number>;
  /** The job's workflow steps, in order, each with its stories. Absent when the job has none. */
  steps?: PersonaJobStepLabel[];
}

/** A persona as internal viewers see it, with what the board needs to draw its avatar. */
export interface PersonaLabel extends StoryMapLabel {
  /** Up to two letters for the avatar, from the title. */
  initials: string;
  /** 0 to 5, from the persona's place in the map. Pairs with `initials`, so colour is never the only cue. */
  colour: number;
  /** What success means to them, what they use today and their constraints. Absent when the map gives none. Internal only. */
  context?: StoryMapPersonaContext;
  /** The persona's jobs to be done, in map order, core job first, each with its stories by status. */
  jobs: PersonaJobLabel[];
  /** Active stories for the persona, counted before any filter is applied, like a release's `storyCounts`. */
  activeStories: number;
}

/** A story’s change as shown to internal viewers. */
export type StoryHistoryEntry = Omit<StoryHistoryEvent, "storyId">;

/** A pull request or direct commit that names a story, as internal viewers see it. */
export type StoryChangeEntry = Omit<StoryChange, "storyIds">;

/** Another story as a story's panel lists it under its dependencies. */
export interface StoryDependency {
  id: string;
  title: string;
  status: StoryStatus;
  /** The story's release ID. */
  release: string;
}

export interface InternalStoryCard extends StoryCard {
  /** ID of the story's step in its activity. Absent when it has none. */
  step?: string;
  /** Why the story is blocked or cut. */
  statusReason?: string;
  /** Effort estimate in story points. */
  estimate?: EstimatePoints;
  /** MoSCoW priority: must, should or could have. */
  priority?: StoryPriority;
  /** Model tokens used to deliver the story, recorded in the pull request that finished it. */
  tokens?: number;
  /** Estimated cost of those tokens in US dollars at API list prices. */
  estimatedCostUsd?: number;
  /** The stories this one depends on, in the order its `dependsOn` lists them. Absent when it has none. */
  dependsOn?: StoryDependency[];
  /** The stories whose `dependsOn` names this one, in map order. Absent when none do. */
  dependents?: StoryDependency[];
  /**
   * Whether a planned or in-progress story can start, and the prerequisites that are not merged or
   * shipped yet, worked out from the map's `dependsOn` links. Absent on other statuses.
   */
  readiness?: StoryReadiness;
  /** IDs of the jobs to be done the story serves, most important first. Absent when it names none. */
  jobs?: string[];
  updatedBy?: string;
  notes?: string;
  sources?: string[];
  /** When the story was added or last changed status. Present when the host supplied history. */
  lastChangedAt?: string;
  /** The story’s additions and status changes, newest first. */
  history?: StoryHistoryEntry[];
  /** The latest commit that changed any of the story’s fields, including moves. Present when the history records it. */
  lastEdit?: Omit<StoryLastEdit, "storyId">;
  /** When an in-progress story last became in progress. Present when the history records it. */
  inProgressSince?: string;
  /** True when the story has been in progress for longer than the view’s `stalledAfterWeeks`. */
  stalled?: boolean;
  /** Tests and groups tagged with the story’s ID, by file, then line. Present when the host supplied a tests index and at least one is tagged. */
  tests?: StoryTestLink[];
  /** Tagged tests the index left out because of its limits, counted per file. */
  moreTests?: { file: string; count: number }[];
  /** Pull requests and direct commits that name the story, newest first. Present when the history lists at least one. */
  changes?: StoryChangeEntry[];
  /** How many older changes the history left out for this story. */
  moreChanges?: number;
  /** The story's agent brief, when the view was asked for briefs and the story is planned, in progress or blocked. */
  brief?: string;
}

/** A test or group tagged with a story, as internal viewers see it. */
export type StoryTestLink = Omit<StoryTestEntry, "storyIds" | "inheritedIds"> & {
  /** True when the test is linked to the story only by a tagged `describe` or `suite` block around it. */
  inherited?: true;
};

/** Present when the host has applied `filterStoryMapView`. The board shows its search toolbar only then. */
export interface StoryMapFilterState {
  query?: string;
  /**
   * The chosen statuses, in board order. Absent means the default: active stories
   * for internal views, and every status for customers. `stalled` keeps stalled stories.
   */
  status?: StoryStatusFilter[];
  /** Only stories added or changed in this many days. */
  changedWithinDays?: number;
  /** IDs of the chosen personas, in map order. A story is kept when it is for any of them. Customers choose from their view's personas. */
  persona?: string[];
  /** IDs of the chosen jobs, in map order. A story is kept when it serves any of them. Internal views only. */
  job?: string[];
  /** IDs of the chosen activities, in map order. A story is kept when it sits under any of them. */
  activity?: string[];
  /**
   * `personas` when the board shows the Personas tab, with the first of `persona` as its page, or the
   * first persona when none is chosen. `analytics` when it shows the Analytics tab, and `dependencies`
   * the Dependencies tab. Internal views only.
   */
  view?: "personas" | "actions" | "analytics" | "dependencies";
  /**
   * The Dependencies tab's choices, with defaults filled in: how far the graph follows links, and
   * whether it shows as a graph or a list. Present with `view: "dependencies"`. Its release is `release`,
   * unless it focuses on `story`. `status` narrows the graph, which shows every status without it, and
   * `nodes: "all"` shows a large graph in full. `stale` holds a linked story or release the view does not have.
   */
  dependencies?: {
    depth: DependencyGraphDepth;
    show: DependencyGraphShow;
    status?: StoryStatusFilter[];
    nodes?: "all";
    story?: string;
    stale?: { story?: string; release?: string };
  };
  /** What the Actions tab narrows its list to, keeping only values the view has. Internal views only. */
  actions?: StoryMapActionFilter;
  /** The Analytics tab's choices, with defaults filled in. Present with `view: "analytics"`. */
  analytics?: {
    period: AnalyticsPeriod;
    completed: AnalyticsMilestone;
    chart: AnalyticsMeasure;
    /** The view: `periods` (Delivered), `release` (Release progress) or `lead` (Lead time). */
    show: AnalyticsView;
    /** Release progress's chart: a burn-`up` (the default) or burn-`down`. */
    burn: AnalyticsBurn;
    /** Release progress's units: `stories` (the default) or `points`. */
    units: AnalyticsUnits;
    /** How many weeks Release progress and Delivered by week show: 8 (the default) or 12. */
    weeks: AnalyticsWeeks;
    /** The release Release progress shows and Lead time is narrowed to, when it is in the view. */
    release?: string;
  };
  /** The story a permalink opened, when it is in the view. It is kept whatever the other filters say. */
  story?: string;
  /** The release a permalink opened, when it is in the view. */
  release?: string;
  /** True when the board shows every shipped story in one Released lane. Internal views only. */
  released?: true;
  /** IDs of the activities expanded into their steps, in map order. Only activities with steps, and internal views only. */
  expand?: string[];
  /** The named version the board shows, from `?version=`, when the history has its snapshot. Internal views only. */
  version?: string;
  /** Number of stories in the view before filtering. */
  total: number;
  /** Blocked and cut stories that match the other filters but are hidden by the default status filter. */
  hidden?: { blocked: number; cut: number };
}

interface StoryMapBaseView {
  title: string;
  summary?: string;
  filter?: StoryMapFilterState;
  /** Present on internal views when the host supplied history. */
  history?: StoryMapViewHistory;
}

/**
 * What an internal view keeps of the history file beyond each story's `history`: enough for the
 * Analytics tab to rebuild values at the time, and no names.
 */
export interface StoryMapViewHistory {
  generatedAt: string;
  complete: boolean;
  /** The first version of the map the history could read. Absent in files written before 0.8.3. */
  firstVersion?: StoryMapHistoryStart;
  /** Versions of the map the history could not read. Absent when it read them all. */
  skippedCount?: number;
  /**
   * The history's estimate changes and release moves, without who made them, in the file's order.
   * Absent in files written before 0.8.3, so values are today's.
   */
  scopeEvents?: StoryMapViewScopeEvent[];
}

/** An estimate change or release move, as an internal view keeps it. */
export type StoryMapViewScopeEvent =
  | Omit<StoryEstimateEvent, "by" | "mergedBy">
  | Omit<StoryReleaseEvent, "by" | "mergedBy">;

/** The history file's summary for an internal view: no names, and only the scope changes the Analytics tab reads. */
function viewHistory(history: StoryMapHistory): StoryMapViewHistory {
  const scopeEvents = history.scopeEvents?.flatMap((event): StoryMapViewScopeEvent[] => {
    if (event.type !== "estimate" && event.type !== "release") return [];
    const { by: _by, mergedBy: _mergedBy, ...kept } = event;
    return [kept];
  });
  return {
    generatedAt: history.generatedAt,
    complete: history.complete,
    ...(history.firstVersion ? { firstVersion: { ...history.firstVersion } } : {}),
    ...(history.skippedCount ? { skippedCount: history.skippedCount } : {}),
    ...(scopeEvents ? { scopeEvents } : {}),
  };
}

/** How far back from the latest update `recentUpdates` looks for the releases that changed. */
export const recentUpdateDays = 14;

/** When the map last changed, and which releases most changes were in. Internal views with history only. */
export interface StoryMapRecentUpdates {
  /** The latest edit to any story. */
  at: string;
  /** Who to credit for that edit, when the history records it. */
  by?: string;
  /** The window, ending at `at`, that `releases` covers. */
  days: number;
  /** Releases with stories changed in the window, most changed first. */
  releases: { id: string; title: string; stories: number }[];
}

export type StoryMapView =
  | (StoryMapBaseView & {
    audience: "internal";
    activities: InternalActivityLabel[];
    releases: InternalReleaseLabel[];
    stories: InternalStoryCard[];
    /** The map's personas, in map order. Absent when the map has none. */
    personas?: PersonaLabel[];
    /** Present when the view has history and the stalled flag is on: the threshold it used. */
    stalledAfterWeeks?: number;
    /** Present when the history records at least one story change. */
    recentUpdates?: StoryMapRecentUpdates;
    /** True when the host supplied a tests index, so a story without `tests` has none tagged. */
    testsIndexed?: true;
    /** When the tests index was generated. Present with `testsIndexed`. */
    testsGeneratedAt?: string;
    /** True when the history lists changes, so a story without `changes` has none that name it. */
    changesIndexed?: true;
    /**
     * What validate warns about, grouped by kind, for the Actions tab and the panels' Actions rows.
     * Built before any filter, so counts do not change with the filters. Internal views only.
     */
    actions: StoryMapActionGroup[];
    /** When the actions were worked out, so an empty tab can say when the map was checked. */
    actionsCheckedAt: string;
    /** The map's path in the repository, from `mapFile`, for linking each action's line. */
    mapPath?: string;
    /**
     * The named versions for the board's Version picker, when the history has `snapshots` and the
     * view came from `getStoryMapPage`. Internal views only: the customer view ignores `?version`.
     */
    versions?: StoryMapVersions;
  })
  | (StoryMapBaseView & {
    audience: "all-users";
    activities: StoryMapLabel[];
    releases: StoryMapLabel[];
    stories: StoryCard[];
    /**
     * Personas with approved customer copy that a story in the view is for, in map order, with
     * public IDs such as `persona-1`. Absent when there are none. Customers never see jobs.
     */
    personas?: StoryMapLabel[];
  });

const weekMs = 7 * 24 * 60 * 60 * 1000;

function stalledThreshold(map: StoryMapDocument, override: number | undefined) {
  if (typeof override === "number" && Number.isFinite(override) && override >= 0) return override;
  return map.settings?.stalledAfterWeeks ?? defaultStalledAfterWeeks;
}

function projectLabel(item: StoryMapLabel): StoryMapLabel {
  return { id: item.id, title: item.title, summary: item.summary };
}

/**
 * Each story's dependencies and the stories waiting for it, with what a panel
 * shows of them, so they stay complete when a filter hides those stories.
 */
function storyDependencies(map: StoryMapDocument) {
  const byId = new Map(map.stories.map(story => [story.id, story]));
  const summary = (story: StoryMapDocument["stories"][number]): StoryDependency =>
    ({ id: story.id, title: story.title, status: story.status, release: story.release });
  const dependents = new Map<string, StoryDependency[]>();
  for (const story of map.stories) {
    for (const id of new Set(story.dependsOn ?? [])) {
      if (id === story.id || !byId.has(id)) continue;
      const list = dependents.get(id);
      if (list) list.push(summary(story));
      else dependents.set(id, [summary(story)]);
    }
  }
  return (story: StoryMapDocument["stories"][number]): { dependsOn?: StoryDependency[]; dependents?: StoryDependency[] } => {
    const dependsOn = (story.dependsOn ?? []).flatMap(id => byId.get(id) ?? []).map(summary);
    const storyDependents = dependents.get(story.id);
    return {
      ...(dependsOn.length ? { dependsOn } : {}),
      ...(storyDependents ? { dependents: storyDependents } : {}),
    };
  };
}

/** Statuses of the stories a brief can hand to an agent: work that is still to do. */
const briefStatuses: ReadonlySet<StoryStatus> = new Set(["planned", "in-progress", "blocked"]);

/**
 * Adds the agent briefs to an internal view before any filter, because a brief lists the stories
 * around its target. Filters keep them on the stories and releases they keep.
 */
function attachBriefs(view: StoryMapView, options: StoryMapBriefOptions) {
  if (view.audience !== "internal") return;
  const briefs = view.stories.map(story => briefStatuses.has(story.status) ? storyMapBrief(view, { ...options, story: story.id }) : undefined);
  const releaseBriefs = view.releases.map(release =>
    release.storyCounts.planned + release.storyCounts["in-progress"] > 0 ? storyMapBrief(view, { ...options, release: release.id }) : undefined);
  view.stories.forEach((story, index) => { if (briefs[index]) story.brief = briefs[index]; });
  view.releases.forEach((release, index) => { if (releaseBriefs[index]) release.brief = releaseBriefs[index]; });
}

/**
 * The stories with delivery history to chart: a change the history records other than being
 * added already merged, shipped or cut. A story added already done, such as one shipped before
 * the history starts, or one only in a shallow clone's oldest version, has none. Undefined without history.
 */
function chartedStories(history: StoryMapHistory | null | undefined) {
  if (!history) return undefined;
  const charted = new Set<string>();
  for (const event of history.events) {
    if (event.type !== "added" || !inactiveOrDone.has(event.to)) charted.add(event.storyId);
  }
  for (const event of history.scopeEvents ?? []) charted.add(event.storyId);
  return charted;
}
const inactiveOrDone: ReadonlySet<StoryStatus> = new Set(["merged", "shipped", "cut"]);
function deliveryOrderField(order: ReleaseDeliveryOrder | undefined): { deliveryOrder?: ReleaseDeliveryOrder } {
  return order ? { deliveryOrder: order } : {};
}

/** Leaves the totals out when nothing in the release is estimated, so “no estimates” differs from “0 points”. */
function releaseEstimates(totals: (ReleaseEstimates & { estimated: number }) | undefined): { estimates?: ReleaseEstimates } {
  if (!totals?.estimated) return {};
  return { estimates: { total: totals.total, merged: totals.merged, left: totals.left, unestimated: totals.unestimated } };
}

/** Leaves both out for a story that names no one, so a map without personas projects as before. */
function personaFields(personas: string[], jobs: string[] | undefined): Pick<InternalStoryCard, "personas" | "jobs"> {
  return {
    ...(personas.length ? { personas } : {}),
    ...(jobs?.length ? { jobs: [...jobs] } : {}),
  };
}

function summariseRecentUpdates(
  map: StoryMapDocument,
  byStory: Map<string, StoryHistoryEntry[]>,
  lastEdits: Map<string, Omit<StoryLastEdit, "storyId">>,
): StoryMapRecentUpdates | undefined {
  // A story's last edit covers every field, so prefer it; older history files only have status events.
  const latest = map.stories.flatMap(story => {
    const edit = lastEdits.get(story.id) ?? byStory.get(story.id)?.[0];
    return edit ? [{ release: story.release, at: edit.at, time: Date.parse(edit.at), by: edit.by }] : [];
  });
  if (latest.length === 0) return undefined;
  const newest = latest.reduce((a, b) => (b.time > a.time ? b : a));
  const since = newest.time - recentUpdateDays * 24 * 60 * 60 * 1000;
  const counts = new Map<string, number>();
  for (const { release, time } of latest) {
    if (time >= since) counts.set(release, (counts.get(release) ?? 0) + 1);
  }
  const releases = map.releases
    .flatMap(release => {
      const stories = counts.get(release.id);
      return stories === undefined ? [] : [{ id: release.id, title: release.title, stories }];
    })
    .sort((a, b) => b.stories - a.stories);
  return { at: newest.at, ...(newest.by ? { by: newest.by } : {}), days: recentUpdateDays, releases };
}

export function getStoryMapForViewer<Viewer extends StoryMapViewer>(
  map: StoryMapDocument,
  viewer: Viewer | null,
  options: StoryMapAccessOptions<Viewer> = {},
): StoryMapView | null {
  if (!viewer) return null;

  const canViewInternal = options.canViewInternal ?? hasDefaultInternalRole;
  if (canViewInternal(viewer) === true) {
    const history = options.history;
    const byStory = new Map<string, StoryHistoryEntry[]>();
    for (const { storyId, ...entry } of history?.events ?? []) {
      const entries = byStory.get(storyId);
      if (entries) entries.push(entry);
      else byStory.set(storyId, [entry]);
    }
    // Reverse before the stable sort so entries with equal timestamps stay latest-supplied first.
    for (const entries of byStory.values()) {
      entries.reverse().sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    }
    const testsByStory = new Map<string, StoryTestLink[]>();
    for (const { storyIds, inheritedIds, ...test } of options.tests?.tests ?? []) {
      for (const id of new Set(storyIds)) {
        const link: StoryTestLink = inheritedIds?.includes(id) ? { ...test, inherited: true } : { ...test };
        const entries = testsByStory.get(id);
        if (entries) entries.push(link);
        else testsByStory.set(id, [link]);
      }
    }
    const moreTestsByStory = new Map<string, { file: string; count: number }[]>();
    for (const { storyId, file, count } of options.tests?.omitted ?? []) {
      const entries = moreTestsByStory.get(storyId);
      if (entries) entries.push({ file, count });
      else moreTestsByStory.set(storyId, [{ file, count }]);
    }
    const lastEdits = new Map((history?.lastEdits ?? []).map(({ storyId, ...edit }) => [storyId, edit]));
    const changesByStory = new Map<string, StoryChangeEntry[]>();
    for (const { storyIds, ...change } of history?.changes ?? []) {
      for (const id of new Set(storyIds)) {
        const entries = changesByStory.get(id);
        if (entries) entries.push({ ...change });
        else changesByStory.set(id, [{ ...change }]);
      }
    }
    for (const entries of changesByStory.values()) entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const moreChanges = new Map((history?.moreChanges ?? []).map(({ storyId, count }) => [storyId, count]));
    const charted = chartedStories(history);
    const releasesWithStories = new Set(map.stories.map(story => story.release));
    const chartedReleases = new Set(map.stories.filter(story => charted?.has(story.id)).map(story => story.release));
    const storyCounts = new Map(map.releases.map(release => [
      release.id,
      Object.fromEntries(storyStatuses.map(status => [status, 0])) as Record<StoryStatus, number>,
    ]));
    const estimates = new Map<string, ReleaseEstimates & { estimated: number }>();
    for (const story of map.stories) {
      const counts = storyCounts.get(story.release);
      if (!counts) continue;
      counts[story.status]++;
      // Cut stories have left the release, so they add nothing, as in release progress.
      if (story.status === "cut") continue;
      let totals = estimates.get(story.release);
      if (!totals) {
        totals = { total: 0, merged: 0, left: 0, unestimated: 0, estimated: 0 };
        estimates.set(story.release, totals);
      }
      if (story.estimate === undefined) {
        totals.unestimated++;
        continue;
      }
      totals.estimated++;
      totals.total += story.estimate;
      if (story.status === "merged") totals.merged += story.estimate;
      else if (story.status !== "shipped") totals.left += story.estimate;
    }
    const dependencies = storyDependencies(map);
    const readiness = storyMapReadiness(map);
    // Stalled needs to know when the story became in progress, so it only works with history.
    const stalledAfterWeeks = history ? stalledThreshold(map, options.stalledAfterWeeks) : 0;
    const stalledBefore = (options.now ?? new Date()).getTime() - stalledAfterWeeks * weekMs;
    const recentUpdates = summariseRecentUpdates(map, byStory, lastEdits);
    const resolvePersonas = storyPersonaResolver(map);
    const stepStories = jobStepCounter(map);
    const personaCounts = new Map<string, number>();
    const jobCounts = new Map<string, Record<StoryStatus, number>>();
    for (const story of map.stories) {
      for (const id of new Set(story.jobs ?? [])) {
        let counts = jobCounts.get(id);
        if (!counts) {
          counts = Object.fromEntries(storyStatuses.map(status => [status, 0])) as Record<StoryStatus, number>;
          jobCounts.set(id, counts);
        }
        counts[story.status]++;
      }
      if (!isActiveStatus(story.status)) continue;
      for (const id of resolvePersonas(story)) personaCounts.set(id, (personaCounts.get(id) ?? 0) + 1);
    }
    const personas: PersonaLabel[] = (map.personas ?? []).map((persona, index) => ({
      ...projectLabel(persona),
      initials: personaInitials(persona.title),
      colour: index % personaColourCount,
      ...(persona.context ? { context: structuredClone(persona.context) } : {}),
      jobs: (persona.jobs ?? []).map((job, jobIndex) => ({
        ...job,
        ...(jobIndex === 0 ? { core: true as const } : {}),
        storyCounts: jobCounts.get(job.id) ?? Object.fromEntries(storyStatuses.map(status => [status, 0])) as Record<StoryStatus, number>,
        ...(job.steps ? {
          steps: job.steps.map(step => ({
            ...step,
            ...(step.activity !== undefined ? { activeStories: stepStories(job.id, step.activity) } : {}),
          })),
        } : {}),
      })),
      activeStories: personaCounts.get(persona.id) ?? 0,
    }));
    let locate;
    if (options.mapFile) {
      try {
        locate = loadStoryMap(options.mapFile.source).locate;
      } catch {
        // A source that no longer parses gives no lines; the actions still list from the map.
      }
    }
    const actions = getStoryMapActions(map, { tests: options.tests, locate });
    const internalView: StoryMapView = {
      audience: "internal",
      title: map.title,
      summary: map.summary,
      activities: map.activities.map(activity => ({
        ...projectLabel(activity),
        ...(activity.steps?.length ? { steps: activity.steps.map(projectLabel) } : {}),
      })),
      ...(personas.length ? { personas } : {}),
      releases: map.releases.map(release => ({
        ...projectLabel(release),
        notes: release.notes,
        impact: release.impact?.map(item => ({ ...item })),
        storyCounts: present(storyCounts.get(release.id), `the story counts of ${release.id}`),
        ...releaseEstimates(estimates.get(release.id)),
        ...(charted && releasesWithStories.has(release.id) && !chartedReleases.has(release.id) ? { noHistory: true as const } : {}),
        ...deliveryOrderField(releaseDeliveryOrder(map, release.id, readiness)),
        ...(release.baselineDate ? { baseline: releaseBaseline(map.stories, history, release.id, release.baselineDate, { now: options.now }) } : {}),
      })),
      stories: map.stories.map(story => {
        const entries = byStory.get(story.id);
        // Only trust the newest entry: if it is not the move to in progress, the history is
        // older than the map, and the start date is unknown.
        const inProgressSince = story.status === "in-progress" && entries?.[0].to === "in-progress" ? entries[0].at : undefined;
        const stalled = !!inProgressSince && stalledAfterWeeks > 0 && Date.parse(inProgressSince) < stalledBefore;
        const storyReadiness = readiness.get(story.id)?.readiness;
        const lastEdit = lastEdits.get(story.id);
        const tests = testsByStory.get(story.id);
        const moreTests = moreTestsByStory.get(story.id);
        const changes = changesByStory.get(story.id);
        const storyMoreChanges = moreChanges.get(story.id);
        return {
          ...projectLabel(story),
          activity: story.activity,
          ...(story.step !== undefined ? { step: story.step } : {}),
          release: story.release,
          status: story.status,
          statusReason: story.statusReason,
          ...(story.estimate !== undefined ? { estimate: story.estimate } : {}),
          ...(story.priority !== undefined ? { priority: story.priority } : {}),
          ...(story.tokens !== undefined ? { tokens: story.tokens } : {}),
          ...(story.estimatedCostUsd !== undefined ? { estimatedCostUsd: story.estimatedCostUsd } : {}),
          ...dependencies(story),
          ...(storyReadiness ? { readiness: storyReadiness } : {}),
          ...personaFields(resolvePersonas(story), story.jobs),
          updatedBy: story.updatedBy,
          notes: story.notes,
          sources: story.sources,
          ...(entries ? { lastChangedAt: entries[0].at, history: entries } : {}),
          ...(lastEdit !== undefined ? { lastEdit: { ...lastEdit } } : {}),
          ...(inProgressSince ? { inProgressSince } : {}),
          ...(stalled ? { stalled } : {}),
          ...(tests !== undefined ? { tests } : {}),
          ...(moreTests !== undefined ? { moreTests } : {}),
          ...(changes !== undefined ? { changes } : {}),
          ...(storyMoreChanges !== undefined ? { moreChanges: storyMoreChanges } : {}),
        };
      }),
      ...(history ? { history: viewHistory(history) } : {}),
      ...(stalledAfterWeeks > 0 ? { stalledAfterWeeks } : {}),
      ...(recentUpdates ? { recentUpdates } : {}),
      ...(options.tests ? { testsIndexed: true as const, testsGeneratedAt: options.tests.generatedAt } : {}),
      ...(history?.changes ? { changesIndexed: true as const } : {}),
      actions,
      actionsCheckedAt: (options.now ?? new Date()).toISOString(),
      ...(options.mapFile && locate ? { mapPath: options.mapFile.path } : {}),
    };
    if (options.brief) attachBriefs(internalView, options.brief === true ? {} : options.brief);
    return internalView;
  }

  if (map.visibility !== "all-users" || !map.customer) return null;

  // Blocked and cut stories are never shown to customers, and do not make their activity or release visible.
  const publishedStories = map.stories.flatMap(story =>
    story.customer && isActiveStatus(story.status) ? [{ story, copy: story.customer }] : []
  );
  const activityIds = new Set(publishedStories.map(({ story }) => story.activity));
  const releaseIds = new Set(publishedStories.map(({ story }) => story.release));

  function projectGroups(
    groups: readonly { id: string; customer?: { title: string; summary?: string } }[],
    visible: Set<string>,
    prefix: string,
  ) {
    const ids = new Map<string, string>();
    const entries: StoryMapLabel[] = [];
    for (const { id, customer } of groups) {
      if (!visible.has(id) || !customer) continue;
      const publicId = `${prefix}-${entries.length + 1}`;
      ids.set(id, publicId);
      entries.push({ id: publicId, title: customer.title, summary: customer.summary });
    }
    return { entries, ids };
  }

  const activities = projectGroups(map.activities, activityIds, "activity");
  const releases = projectGroups(map.releases, releaseIds, "release");
  const resolvePersonas = storyPersonaResolver(map);
  const shown = publishedStories.flatMap(({ story, copy }) => {
    const activity = activities.ids.get(story.activity);
    const release = releases.ids.get(story.release);
    return activity && release ? [{ story, copy, activity, release, personaIds: resolvePersonas(story) }] : [];
  });
  // Only personas with approved copy that a shown story is for, renumbered so internal IDs never leak.
  const personas = projectGroups(map.personas ?? [], new Set(shown.flatMap(({ personaIds }) => personaIds)), "persona");
  const stories: StoryCard[] = shown.map(({ story, copy, activity, release, personaIds }, index) => {
    const storyPersonas = personaIds.flatMap(id => personas.ids.get(id) ?? []);
    return {
      id: `story-${index + 1}`,
      title: copy.title,
      summary: copy.summary,
      activity,
      release,
      // A merged story is not available to customers yet.
      status: customerStatus(story.status),
      ...(storyPersonas.length ? { personas: storyPersonas } : {}),
    };
  });

  return {
    audience: "all-users",
    title: map.customer.title,
    summary: map.customer.summary,
    activities: activities.entries,
    releases: releases.entries,
    ...(personas.entries.length ? { personas: personas.entries } : {}),
    stories,
  };
}

export interface StoryMapPageOptions<Viewer extends StoryMapViewer = StoryMapViewer> extends StoryMapAccessOptions<Viewer> {
  /**
   * The request's query parameters, such as `url.searchParams`. The `q`,
   * `status`, `changed`, `persona`, `job` and `activity` filters, the `view`, the Analytics tab's `show`, `period`, `completed`, `chart`, `burn`, `units` and `window`, `released` and `expand`, and a permalink's `story` or `release` are read from them, and anything else is ignored.
   * For internal viewers, `version` shows a named version from the history's `snapshots`, and
   * `versionsOf` lists the named versions that changed a story. The customer view ignores both.
   */
  searchParams?: URLSearchParams;
}

/**
 * Builds what a viewer sees on the story map page or JSON endpoint in one
 * call: projects the map for the viewer, then reads the filters from
 * `searchParams` and applies them. Filtering always runs on the projection, so
 * a search only ever sees what the viewer may see. Returns `null` when the
 * viewer has no access: answer 401 for a guest and 403 otherwise.
 *
 * The same as `filterStoryMapView(getStoryMapForViewer(...), readStoryMapFilters(searchParams), { now })`,
 * which remain available for hosts that need the steps separately.
 */
export function getStoryMapPage<Viewer extends StoryMapViewer>(
  map: StoryMapDocument,
  viewer: Viewer | null,
  options: StoryMapPageOptions<Viewer> = {},
): StoryMapView | null {
  const { searchParams, ...access } = options;
  const params = searchParams ?? new URLSearchParams();
  // Only internal viewers can choose a version, so the customer view never reads `?version`.
  const internal = !!viewer && (access.canViewInternal ?? hasDefaultInternalRole)(viewer) === true;
  const at = internal ? storyMapAtVersion(access.history, params.get("version")) : undefined;
  // At a version, the map, history and time are as they were then. The map file's lines are today's, and a
  // brief would hand an agent stories as they were then, so both are left out.
  const shownAccess = at ? { ...access, history: at.history, now: at.now, mapFile: undefined, brief: undefined } : access;
  const view = getStoryMapForViewer(at?.map ?? map, viewer, shownAccess);
  const filtered = view && filterStoryMapView(view, readStoryMapFilters(params), { now: shownAccess.now });
  if (filtered?.audience !== "internal") return filtered;
  const versions = storyMapVersions(access.history, map, { ...(at ? { shown: at } : {}), storyId: params.get("versionsOf") });
  if (!versions) return filtered;
  return {
    ...filtered,
    ...(filtered.filter && versions.shown ? { filter: { ...filtered.filter, version: versions.shown.id } } : {}),
    versions,
  };
}

/**
 * Headers for every story map response, page or JSON. The content differs per
 * viewer, so it must never be cached or shared, and browsers must not guess its type.
 */
export const storyMapResponseHeaders: Readonly<Record<"Cache-Control" | "X-Content-Type-Options", string>> = Object.freeze({
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
});
