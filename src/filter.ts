import { isStoryMapActionItemType, isStoryMapActionKind, type StoryMapActionFilter } from "./actions.js";
import { activeStoryStatuses, customerStoryStatuses, isActiveStatus, storyStatuses, type StoryStatusFilter } from "./status.js";
import { jobStatement } from "./personas.js";
import { dependencyGraphDepths, dependencyGraphShows, type DependencyGraphDepth, type DependencyGraphShow } from "./dependency-graph.js";
import {
  analyticsBurns, analyticsMeasures, analyticsMilestones, analyticsPeriods, analyticsTimeChoice, analyticsTimes, analyticsUnits, analyticsViews, analyticsWeekChoices,
  type AnalyticsBurn, type AnalyticsMeasure, type AnalyticsMilestone, type AnalyticsPeriod, type AnalyticsUnits, type AnalyticsView, type AnalyticsWeeks,
} from "./analytics.js";
import type { InternalActivityLabel, InternalStoryCard, StoryMapLabel, StoryMapView } from "./view.js";

/** The values `show` can take: each page's own views. */
export type StoryMapShow = DependencyGraphShow | AnalyticsView;

/** Windows offered by the board’s “Changed in” filter, in days. */
export const changedWithinOptions = [1, 7, 14, 30] as const;
export type ChangedWithinDays = (typeof changedWithinOptions)[number];

export interface StoryMapFilters {
  query?: string;
  /**
   * The statuses to show. A story is kept when its status is chosen, or when
   * `stalled` is chosen and the story is stalled. `all` chooses every status.
   * When absent or empty, only active stories (planned, in progress, merged and
   * shipped) are kept, and blocked and cut stories are hidden.
   */
  status?: StoryStatusFilter | "all" | readonly StoryStatusFilter[];
  /** Only stories added or changed in this many days. Needs history and an internal view. */
  changedWithinDays?: ChangedWithinDays;
  /** Persona IDs. Keeps stories for any of them. IDs the view does not have are ignored, and choosing every persona keeps every story. */
  persona?: string | readonly string[];
  /** Job IDs. Keeps stories that serve any of them. Internal views only; IDs the view does not have are ignored. */
  job?: string | readonly string[];
  /** Activity IDs. Keeps stories under any of them. IDs the view does not have are ignored. */
  activity?: string | readonly string[];
  /**
   * `personas` shows the Personas tab instead of the story map, with the first chosen `persona`
   * as its page, or how to add personas when the map has none. `analytics` shows the Analytics
   * tab, which counts every story whatever the other filters say. Internal views only; otherwise it is ignored.
   */
  view?: StoryMapPage;
  /** How far the Dependencies tab's graph follows links: `chain` (the default) or `direct`. */
  depth?: DependencyGraphDepth;
  /** `all` shows every story in the Dependencies tab's graph, where a large one leaves out merged and shipped prerequisites. */
  nodes?: "all";
  /**
   * The open page's view: on the Dependencies tab, a `graph` (the default) or a `list`; on the
   * Analytics tab, `periods` (Delivered, the default), `release` (Release progress), `lead`
   * (Lead time) or `flow` (Cumulative flow). `scope`, from older links, opens Release progress,
   * which shows the baseline. Each page ignores the other's values. On the Analytics tab,
   * `release` chooses the release Release progress shows, and narrows the Lead time and Flow views to it.
   */
  show?: StoryMapShow;
  /** The Analytics tab's period: `day` (the default), `week` or `month`, in UTC. */
  period?: AnalyticsPeriod;
  /** When the Analytics tab counts a story as completed: `merged` (the default) or `shipped`. */
  completed?: AnalyticsMilestone;
  /** The measure the Analytics tab charts: `stories` (the default), `points`, `tokens` or `spend`. */
  chart?: AnalyticsMeasure;
  /** Release progress's chart: `up` (burn-up, the default) or `down` (burn-down). */
  burn?: AnalyticsBurn;
  /** Release progress's units: `stories` (the default) or `points`. */
  units?: AnalyticsUnits;
  /** Weeks Release progress, and Delivered by week, show: 8 (the default) or 12, from `window`. */
  weeks?: AnalyticsWeeks;
  /**
   * What the Actions tab narrows its list to: a kind, a release, one story, release or persona,
   * and whether only actions a person must take. Internal views only; unknown values are ignored.
   */
  actions?: StoryMapActionFilter;
  /**
   * A story ID from a permalink. The story is kept whatever the other filters say, and the
   * board opens its panel. Ignored unless the story is in the view, so a customer board treats
   * an internal-only story like one that does not exist.
   */
  story?: string;
  /** A release ID from a permalink. The board opens its panel, or scrolls to its lane for customers. Ignored unless the release is in the view. */
  release?: string;
  /**
   * Shows every shipped story in one Released lane at the top of the board, instead of in its
   * release's lane. It changes the layout only, not which stories are kept. Internal views only.
   */
  released?: boolean;
  /**
   * Activity IDs to expand into their steps, or `all` for every activity with steps. It changes the
   * layout only, not which stories are kept. Activities without steps are ignored. Internal views only.
   */
  expand?: "all" | string | readonly string[];
}

/** The pages of an internal board: the story map, the Personas tab, the Actions tab or the Analytics tab. */
export type StoryMapPage = "map" | "personas" | "actions" | "analytics" | "dependencies";

export interface FilterOptions {
  /** Time to measure “changed in” windows from. Defaults to now. */
  now?: Date;
}

const maxQueryLength = 100;
const dayMs = 24 * 60 * 60 * 1000;

/** Most persona or job IDs read from one request. */
const maxIdParams = 20;
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/**
 * The Analytics bar's choices from a link (ESM-224). `measure` is what both Delivered and Release
 * progress count, and `time` the period and weeks. The older `chart`, `units`, `period` and `window`
 * still work, and the new names win when a link has both.
 */
function readAnalyticsParams(params: URLSearchParams) {
  const pick = <Value extends string | number>(values: readonly Value[], name: string) => values.find(value => String(value) === params.get(name));
  const measure = pick(analyticsMeasures, "measure");
  const time = pick(analyticsTimes, "time");
  const fromTime = time ? analyticsTimeChoice(time) : undefined;
  return {
    period: fromTime?.period ?? pick(analyticsPeriods, "period"),
    completed: pick(analyticsMilestones, "completed"),
    chart: measure ?? pick(analyticsMeasures, "chart"),
    burn: pick(analyticsBurns, "burn"),
    // Release progress counts stories or points, so a measure it can't count leaves it on stories.
    units: measure ? analyticsUnits.find(value => value === measure) : pick(analyticsUnits, "units"),
    weeks: fromTime?.weeks ?? pick(analyticsWeekChoices, "window"),
  };
}

/** Well-formed IDs from repeated parameters, without duplicates. Whether they exist is checked against the view. */
function readIds(values: readonly string[]) {
  return [...new Set(values.map(value => value.trim()).filter(value => idPattern.test(value)))].slice(0, maxIdParams);
}

/** The pages `view` can open. The map is the default, so it has no value. */
const pages = ["personas", "actions", "analytics", "dependencies"] as const;

const statusChoices: readonly StoryStatusFilter[] = [...storyStatuses, "stalled"];

/** The chosen statuses, in board order, without duplicates or unknown values. `all` means every status. */
function readStatuses(value: unknown): StoryStatusFilter[] {
  const values: unknown[] = Array.isArray(value) ? value : [value];
  if (values.includes("all")) return [...storyStatuses];
  return statusChoices.filter(choice => values.includes(choice));
}

/**
 * Reads the board’s `q`, `status`, `changed` (`1d`, `7d`, `14d` or `30d`),
 * `persona`, `job`, `activity` and `view` parameters, the Analytics tab's `show`, `measure`, `time`, `completed` and `burn`, with the older `period`, `chart`, `units` and `window`,
 * and a permalink's `story` or `release`. `status` can repeat, once for each chosen
 * status or `stalled`, and `status=all` chooses every status. `persona`, `job`
 * and `activity` repeat, once for each ID. `view=personas` opens the Personas
 * tab, `view=actions` the Actions tab, which reads `action-kind`, `action-item-type`, `action-release`,
 * `action-item` and `needs-person=1`, `view=analytics` the Analytics tab, and `view=dependencies` the
 * Dependencies tab, which reads `release` or `story` to focus on, `depth` (`chain` or `direct`), `show` (`graph` or `list`),
 * `status` and `nodes=all`. `released=1` puts shipped stories in one Released lane.
 * `expand` lists activity IDs to expand into their steps, separated by commas or repeated, or is `all`. Unknown values are ignored.
 */
export function readStoryMapFilters(params: URLSearchParams): StoryMapFilters {
  const query = params.get("q")?.trim().slice(0, maxQueryLength) || undefined;
  const chosen = readStatuses(params.getAll("status"));
  const status = chosen.length ? chosen : undefined;
  const changed = /^(\d+)d$/.exec(params.get("changed") ?? "")?.[1];
  const changedWithinDays = changedWithinOptions.find(days => String(days) === changed);
  const persona = readIds(params.getAll("persona"));
  const job = readIds(params.getAll("job"));
  const activity = readIds(params.getAll("activity"));
  const view = pages.find(page => page === params.get("view"));
  const { period, completed, chart, burn, units, weeks } = readAnalyticsParams(params);
  const depth = dependencyGraphDepths.find(value => value === params.get("depth"));
  const nodes = params.get("nodes") === "all" ? "all" as const : undefined;
  // Each page has its own `show` values, so only the open page's are read, and another page's never leak in.
  const showValues: readonly string[] = view === "analytics" ? analyticsViews : view === "dependencies" ? dependencyGraphShows : [];
  // `scope` stays as read, so `filterStoryMapView` can open Release progress on the release the Scope view chose.
  const show = showValues.find(value => value === params.get("show")) as StoryMapShow | undefined;
  const actionKind = params.get("action-kind") ?? undefined;
  const actionItemType = params.get("action-item-type") ?? undefined;
  const [actionRelease] = readIds(params.getAll("action-release"));
  const [actionItem] = readIds(params.getAll("action-item"));
  const actions: StoryMapActionFilter = {
    ...(isStoryMapActionKind(actionKind) ? { kind: actionKind } : {}),
    ...(isStoryMapActionItemType(actionItemType) ? { itemType: actionItemType } : {}),
    ...(actionRelease ? { release: actionRelease } : {}),
    ...(actionItem ? { item: actionItem } : {}),
    ...(params.get("needs-person") === "1" ? { needsPerson: true } : {}),
  };
  const [story] = readIds(params.getAll("story"));
  const [release] = readIds(params.getAll("release"));
  const expandValues = params.getAll("expand").flatMap(value => value.split(","));
  const expand = expandValues.some(value => value.trim() === "all") ? "all" as const : readIds(expandValues);
  return {
    query,
    status,
    ...(changedWithinDays ? { changedWithinDays } : {}),
    ...(persona.length ? { persona } : {}),
    ...(job.length ? { job } : {}),
    ...(activity.length ? { activity } : {}),
    ...(view ? { view } : {}),
    ...(period ? { period } : {}),
    ...(completed ? { completed } : {}),
    ...(chart ? { chart } : {}),
    ...(burn ? { burn } : {}),
    ...(units ? { units } : {}),
    ...(weeks ? { weeks } : {}),
    ...(depth ? { depth } : {}),
    ...(nodes ? { nodes } : {}),
    ...(show ? { show } : {}),
    ...(Object.keys(actions).length ? { actions } : {}),
    ...(story ? { story } : {}),
    ...(release ? { release } : {}),
    ...(params.get("released") === "1" ? { released: true } : {}),
    ...(expand === "all" || expand.length ? { expand } : {}),
  };
}

/**
 * Narrows a projected view to the stories that match the filters. Call it after
 * `getStoryMapForViewer`, so searches only see what the viewer is allowed to see.
 * Without a status filter, or when it chooses exactly the default statuses, blocked
 * and cut stories are hidden and counted in `filter.hidden`. The “changed in” and
 * `stalled` filters apply only to internal views with history; otherwise they are ignored.
 */
export function filterStoryMapView<View extends StoryMapView>(
  view: View,
  filters: StoryMapFilters = {},
  options: FilterOptions = {},
): View {
  const query = filters.query?.trim().slice(0, maxQueryLength) || undefined;
  const needle = query?.toLocaleLowerCase();
  const internal = view.audience === "internal";
  // Customers only see their own statuses, and every one of them by default.
  const offered = internal ? statusChoices.filter(choice => choice !== "stalled" || view.stalledAfterWeeks) : customerStoryStatuses;
  const defaults: readonly StoryStatusFilter[] = internal ? activeStoryStatuses : customerStoryStatuses;
  const requested = readStatuses(filters.status).filter(choice => offered.includes(choice as never));
  const isDefault = requested.length === defaults.length && defaults.every(choice => requested.includes(choice));
  const status = requested.length && !isDefault ? requested : undefined;
  const chosen = new Set<StoryStatusFilter>(status ?? defaults);
  const requestedDays = filters.changedWithinDays;
  const changedWithinDays = internal && view.history && requestedDays !== undefined && changedWithinOptions.includes(requestedDays)
    ? requestedDays
    : undefined;
  const since = changedWithinDays ? (options.now ?? new Date()).getTime() - changedWithinDays * dayMs : undefined;

  // Only personas and jobs the view has count, in map order, so unknown IDs are ignored and customers
  // can only choose the personas their view shows, by their public IDs. Customers never see jobs.
  const personas: readonly StoryMapLabel[] = view.personas ?? [];
  const internalPersonas = internal ? view.personas ?? [] : [];
  const listed = (value: string | readonly string[] | undefined) => new Set(typeof value === "string" ? [value] : value ?? []);
  const wantedPersonas = listed(filters.persona);
  const wantedJobs = listed(filters.job);
  const chosenPersonas = personas.filter(item => wantedPersonas.has(item.id)).map(item => item.id);
  // Choosing every persona shows everyone, as the menu does by default, so stories for no one stay.
  const persona = chosenPersonas.length < personas.length ? chosenPersonas : [];
  const job = internalPersonas.flatMap(item => item.jobs).filter(item => wantedJobs.has(item.id)).map(item => item.id);
  const personaSet = new Set(persona);
  const jobSet = new Set(job);
  const wantedActivities = listed(filters.activity);
  const activity = view.activities.filter(item => wantedActivities.has(item.id)).map(item => item.id);
  const activitySet = new Set(activity);
  // Only internal viewers get the Personas tab, which shows how to add personas when the map has none. Customers never do, because jobs never reach them.
  const personasPage = filters.view === "personas" && internal;
  // Nor do customers get the Analytics tab or its options: points, tokens and spend never reach them.
  const analyticsPage = filters.view === "analytics" && internal;
  const actionsPage = filters.view === "actions" && internal;
  // Nor the Dependencies tab: customers get no dependency data.
  const dependenciesPage = filters.view === "dependencies" && internal;
  // Both count every story whatever the other filters say.
  const everyStory = analyticsPage || dependenciesPage;
  // Action filters only count for values the view has, so customers and unknown IDs change nothing.
  const actionFilter: StoryMapActionFilter = {};
  if (internal && filters.actions) {
    const { kind, itemType, release, item, needsPerson } = filters.actions;
    const itemIds = new Set(view.actions.flatMap(group => group.actions.flatMap(action => "id" in action.item ? [action.item.id] : [])));
    if (isStoryMapActionKind(kind)) actionFilter.kind = kind;
    if (isStoryMapActionItemType(itemType)) actionFilter.itemType = itemType;
    if (release !== undefined && view.releases.some(entry => entry.id === release)) actionFilter.release = release;
    if (item !== undefined && itemIds.has(item)) actionFilter.item = item;
    if (needsPerson === true) actionFilter.needsPerson = true;
  }
  // Search also matches the titles of a story's personas and the statements of its jobs, for internal viewers.
  const personaTitles = new Map(internalPersonas.map(item => [item.id, item.title]));
  const statements = new Map(internalPersonas.flatMap(item => item.jobs.map(entry => [entry.id, jobStatement(entry)] as const)));
  // And the title of a story's step.
  const stepTitles = new Map(internal ? (view.activities as InternalActivityLabel[]).flatMap(item => (item.steps ?? []).map(step => [`${item.id}:${step.id}`, step.title] as const)) : []);

  // A permalink only counts for a story or release the viewer can see.
  const linkedStory = filters.story !== undefined ? view.stories.find(item => item.id === filters.story)?.id : undefined;
  const linkedRelease = filters.release !== undefined ? view.releases.find(item => item.id === filters.release)?.id : undefined;
  const scopeRelease = filters.show === "scope" && view.audience === "internal" ? view.releases.find(item => item.baseline)?.id : undefined;
  const stale = {
    ...(filters.story !== undefined && !linkedStory ? { story: filters.story } : {}),
    // A focused story decides the view, so a stale release alongside it changes nothing.
    ...(filters.release !== undefined && !linkedRelease && !linkedStory ? { release: filters.release } : {}),
  };
  // Only activities with steps can expand, and only internal views have steps.
  const wantedExpand = filters.expand === "all" ? undefined : listed(filters.expand);
  const expand = internal
    ? (view.activities as InternalActivityLabel[]).filter(item => item.steps?.length && (!wantedExpand || wantedExpand.has(item.id))).map(item => item.id)
    : [];

  const hidden = { blocked: 0, cut: 0 };
  // The Analytics and Dependencies tabs count every story, so they keep them all. The filters stay in the state, for the tabs' links back to the map.
  const stories = everyStory ? view.stories as InternalStoryCard[] : (view.stories as InternalStoryCard[]).filter(story => {
    if (story.id === linkedStory) return true;
    if (status && !chosen.has(story.status) && !(chosen.has("stalled") && story.stalled)) return false;
    if (since !== undefined && !(story.lastChangedAt && Date.parse(story.lastChangedAt) >= since)) return false;
    if (personaSet.size && !story.personas?.some(id => personaSet.has(id))) return false;
    if (jobSet.size && !story.jobs?.some(id => jobSet.has(id))) return false;
    if (activitySet.size && !activitySet.has(story.activity)) return false;
    if (needle) {
      const fields = internal
        ? [
          story.id, story.title, story.summary, story.notes, story.statusReason,
          story.step === undefined ? undefined : stepTitles.get(`${story.activity}:${story.step}`),
          ...(story.personas ?? []).map(id => personaTitles.get(id)),
          ...(story.jobs ?? []).map(id => statements.get(id)),
        ]
        : [story.title, story.summary];
      if (!fields.some(field => field?.toLocaleLowerCase().includes(needle))) return false;
    }
    if (!status && !isActiveStatus(story.status)) {
      hidden[story.status as keyof typeof hidden]++;
      return false;
    }
    return true;
  });

  return {
    ...view,
    stories,
    filter: {
      query,
      status,
      ...(changedWithinDays ? { changedWithinDays } : {}),
      ...(persona.length ? { persona } : {}),
      ...(job.length ? { job } : {}),
      ...(activity.length ? { activity } : {}),
      ...(personasPage ? { view: "personas" as const } : actionsPage ? { view: "actions" as const } : {}),
      ...(Object.keys(actionFilter).length ? { actions: actionFilter } : {}),
      ...(analyticsPage ? {
        view: "analytics" as const,
        analytics: {
          period: analyticsPeriods.find(value => value === filters.period) ?? "day",
          completed: analyticsMilestones.find(value => value === filters.completed) ?? "merged",
          chart: analyticsMeasures.find(value => value === filters.chart) ?? "stories",
          // The Scope view joined Release progress (ESM-224), so its links open that, and without a release on the first with a baseline, as Scope did.
          show: filters.show === "scope" ? "release" : analyticsViews.find(value => value === filters.show) ?? "periods",
          burn: analyticsBurns.find(value => value === filters.burn) ?? "up",
          units: analyticsUnits.find(value => value === filters.units) ?? "stories",
          weeks: analyticsWeekChoices.find(value => value === filters.weeks) ?? 8,
          // On the Analytics tab a release chooses Release progress's release and narrows Lead time, instead of opening a panel.
          ...(linkedRelease ?? scopeRelease ? { release: linkedRelease ?? scopeRelease } : {}),
        },
      } : {}),
      ...(dependenciesPage ? {
        view: "dependencies" as const,
        dependencies: {
          depth: dependencyGraphDepths.find(value => value === filters.depth) ?? "chain",
          show: dependencyGraphShows.find(value => value === filters.show) ?? "graph",
          // The tab shows every status by default, so the board's default statuses still narrow it when chosen.
          ...(requested.length && !storyStatuses.every(choice => requested.includes(choice)) ? { status: requested } : {}),
          ...(filters.nodes === "all" ? { nodes: "all" as const } : {}),
          ...(linkedStory ? { story: linkedStory } : {}),
          // Only internal viewers get the tab, so only they are told a link names a story or release the view lacks.
          ...(stale.story || stale.release ? { stale } : {}),
        },
      } : {}),
      ...(linkedStory && !everyStory ? { story: linkedStory } : {}),
      ...(linkedRelease && !analyticsPage ? { release: linkedRelease } : {}),
      ...(internal && filters.released === true ? { released: true as const } : {}),
      ...(expand.length ? { expand } : {}),
      total: view.stories.length,
      ...(hidden.blocked || hidden.cut ? { hidden } : {}),
    },
  };
}
