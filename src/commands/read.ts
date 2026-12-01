import type { StoryMapJsonStory } from "../export-json.js";
import { deliveryOrderCaveat, deliveryOutsideText, deliveryRiskText, deliveryStepLabel } from "../delivery-order.js";
import { releaseEstimatesText } from "../export.js";
import { baselineChangeLabels, baselineChangePoints, baselineGapText, baselineScopeText, baselineSinceText, type BaselineChange } from "../release-baseline.js";
import { changedWithinOptions, type ChangedWithinDays } from "../filter.js";
import { jobStatement } from "../personas.js";
import { storyReadinessStates, storyReadinessText, type StoryReadinessState } from "../readiness.js";
import { findStories, getStories } from "../read.js";
import { storyStatuses, storyStatusLabels, type StoryStatusFilter } from "../status.js";
import { getStoryMapForViewer, type InternalReleaseLabel, type StoryDependency, type StoryMapView } from "../view.js";
import {
  ArgumentError,
  count,
  defineCommand,
  escapeLines,
  escapeText,
  loadMapAndInputsOrReport,
  optionValue,
  printJson,
  readFormat,
  versionJson,
} from "./shared.js";
import type { StoryMapVersion } from "../versions.js";

const formats = ["text", "json"] as const;
const statusChoices: readonly string[] = [...storyStatuses, "stalled", "all"];

interface ReadOptions {
  format: (typeof formats)[number];
  map: string;
  history?: string;
  tests?: string;
  /** A Git ref or date: read the map as it was then. */
  at?: string;
}

/** Parses the options every read command takes, handing the rest to `extra`. Returns null for an unknown option. */
function parseReadArgs(rest: string[], extra: (name: string, value: () => string) => boolean, positional?: string[]): ReadOptions | null {
  const options: ReadOptions = { format: "text", map: "product/story-map.yaml" };
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index];
    const name = arg.split("=")[0];
    const value = () => {
      const [found, next] = optionValue(rest, index, name);
      index = next;
      return found;
    };
    if (name === "--format") options.format = readFormat(value(), formats);
    else if (name === "--map") options.map = value();
    else if (name === "--history") options.history = value();
    else if (name === "--tests-index") options.tests = value();
    else if (name === "--at") options.at = value();
    else if (arg.startsWith("-")) {
      if (!extra(name, value)) return null;
    } else if (positional) positional.push(arg);
    else return null;
  }
  return options;
}

type InternalView = Extract<StoryMapView, { audience: "internal" }> & { mapVersion?: StoryMapVersion };

/** Loads the map, now or at `--at`, with its history and tests index as the internal view. Returns null, having reported why, when any cannot be read. */
async function loadView(options: ReadOptions): Promise<InternalView | null> {
  const loaded = await loadMapAndInputsOrReport(options);
  if (!loaded) return null;
  const { map, version, ...inputs } = loaded;
  // Whoever runs the CLI has the YAML file, so reads are always the internal view.
  const view = getStoryMapForViewer(map, {}, { canViewInternal: () => true, ...inputs }) as InternalView;
  return version ? Object.assign(view, { mapVersion: version }) : view;
}

const statusLabel = (story: StoryMapJsonStory) => `${story.status}${story.stalled ? " (stalled)" : ""}`;

type Titled = { id: string; title: string }[];

function labelled(view: { releases: Titled; activities: Titled; personas?: Titled }, kind: "releases" | "activities" | "personas", id: string) {
  const title = view[kind]?.find(item => item.id === id)?.title;
  return title ? `${escapeText(id)} (${escapeText(title)})` : escapeText(id);
}

/** A field whose value may span several lines, indented under its label. */
function field(lines: string[], label: string, value: string | undefined) {
  if (!value) return;
  const [first, ...more] = escapeLines(value);
  // Labels longer than the column, such as “Updated by:”, still get a space before the value.
  lines.push(`  ${`${label}:`.padEnd(10)} ${first}`);
  for (const line of more) lines.push(line ? `             ${line}` : "");
}

/** “ESM-105 (planned), ESM-116 (planned)”. */
const dependencyList = (stories: readonly StoryDependency[]) => stories.map(story => `${story.id} (${story.status})`).join(", ");

function storyText(view: Extract<StoryMapView, { audience: "internal" }>, story: StoryMapJsonStory): string {
  const lines = [`${escapeText(story.id)}  ${escapeText(story.title)}`];
  field(lines, "Status", statusLabel(story));
  field(lines, "Reason", story.statusReason);
  field(lines, "Release", labelled(view, "releases", story.release));
  field(lines, "Activity", labelled(view, "activities", story.activity));
  if (story.step !== undefined) {
    const step = view.activities.find(item => item.id === story.activity)?.steps?.find(item => item.id === story.step);
    field(lines, "Step", step ? `${escapeText(step.id)} (${escapeText(step.title)})` : escapeText(story.step));
  }
  if (story.estimate) field(lines, "Estimate", `${story.estimate} pts`);
  if (story.priority) field(lines, "Priority", `${story.priority[0].toUpperCase()}${story.priority.slice(1)} have`);
  if (story.tokens !== undefined) field(lines, "Tokens used", story.tokens.toLocaleString("en-US"));
  if (story.estimatedCostUsd !== undefined) field(lines, "Est. cost", `$${story.estimatedCostUsd.toFixed(2)}`);
  if (story.dependsOn?.length) field(lines, "Depends on", dependencyList(story.dependsOn));
  if (story.dependents?.length) field(lines, "Waiting for it", dependencyList(story.dependents));
  if (story.readiness) field(lines, "Readiness", storyReadinessText(story.readiness, id => labelled(view, "releases", id)));
  if (story.personas?.length) field(lines, "For", story.personas.map(id => labelled(view, "personas", id)).join(", "));
  if (story.jobs?.length) {
    const jobs = new Map((view.personas ?? []).flatMap(persona => persona.jobs.map(job => [job.id, { job, persona }] as const)));
    lines.push("  Jobs:");
    for (const id of story.jobs) {
      const found = jobs.get(id);
      const detail = found ? `  ${jobStatement(found.job)} (${found.persona.title})${found.job.core ? " [core job]" : ""}${found.job.draft ? " [draft]" : ""}` : "";
      lines.push(`    ${escapeText(id)}${escapeText(detail)}`);
    }
  }
  field(lines, "Summary", story.summary);
  field(lines, "Notes", story.notes);
  if (story.updatedBy) field(lines, "Updated by", story.updatedBy);
  if (story.sources?.length) {
    lines.push("  Sources:");
    for (const source of story.sources) lines.push(`    ${escapeText(source)}`);
  }
  if (story.history?.length) {
    lines.push("  History:");
    for (const entry of story.history) {
      const change = entry.type === "added" ? `added as ${entry.to}` : `${entry.from ?? "?"} → ${entry.to}`;
      const by = entry.by ? ` by ${escapeText(entry.by)}` : "";
      const reason = entry.reason ? `: ${escapeText(entry.reason)}` : "";
      lines.push(`    ${entry.at.slice(0, 10)}  ${change}${by} (${escapeText(entry.commit.slice(0, 7))})${reason}`);
    }
  }
  if (story.changes?.length || story.moreChanges) {
    lines.push("  Changes:");
    for (const change of story.changes ?? []) {
      const ref = change.pullRequest !== undefined ? `#${change.pullRequest}` : change.commit.slice(0, 7);
      const by = change.by ? ` by ${escapeText(change.by)}` : "";
      lines.push(`    ${change.at.slice(0, 10)}  ${escapeText(ref)} ${escapeText(change.title ?? "")}${by}`.trimEnd());
    }
    if (story.moreChanges) lines.push(`    ${count(story.moreChanges, "more change", "more changes")}`);
  }
  if (story.testCount !== undefined) {
    lines.push(`  Tests:     ${count(story.testCount, "tagged test", "tagged tests")}`);
    for (const test of story.tests ?? []) lines.push(`    ${escapeText(test.file)}:${test.line}  ${escapeText(test.name)}`);
    for (const more of story.moreTests ?? []) lines.push(`    ${escapeText(more.file)}: ${count(more.count, "more test", "more tests")}`);
  }
  return lines.join("\n");
}

export const story = defineCommand({
  parse(rest: string[]) {
    const ids: string[] = [];
    const options = parseReadArgs(rest, () => false, ids);
    return options && ids.length ? { ...options, ids } : null;
  },

  async run(options) {
    const view = await loadView(options);
    if (!view) return;
    const { stories, missing } = getStories(view, options.ids);
    if (missing.length) process.exitCode = 1;
    if (options.format === "json") {
      printJson("stories", { ...versionJson(view.mapVersion), stories, ...(missing.length ? { missing } : {}) });
      return;
    }
    if (stories.length) console.log(stories.map(found => storyText(view, found)).join("\n\n"));
    for (const { id, suggestions } of missing) {
      const hint = suggestions.length ? ` Did you mean ${suggestions.map(escapeText).join(", ")}?` : "";
      console.error(`${escapeText(id)}: no story with this ID in ${escapeText(options.map)}.${hint}`);
    }
  },
});

export const stories = defineCommand({
  parse(rest: string[]) {
    const statuses: StoryStatusFilter[] = [];
    const releases: string[] = [];
    const activities: string[] = [];
    const personas: string[] = [];
    const jobs: string[] = [];
    const readiness: StoryReadinessState[] = [];
    let query: string | undefined;
    let changedWithinDays: ChangedWithinDays | undefined;
    const options = parseReadArgs(rest, (name, value) => {
      if (name === "--status") {
        for (const status of value().split(",").map(part => part.trim()).filter(Boolean)) {
          if (!statusChoices.includes(status)) throw new ArgumentError(`--status must be ${statusChoices.join(", ")}, not ${status}`);
          statuses.push(...(status === "all" ? storyStatuses : [status as StoryStatusFilter]));
        }
      } else if (name === "--release") {
        releases.push(...value().split(",").map(part => part.trim()).filter(Boolean));
      } else if (name === "--activity") {
        activities.push(...value().split(",").map(part => part.trim()).filter(Boolean));
      } else if (name === "--persona") {
        personas.push(...value().split(",").map(part => part.trim()).filter(Boolean));
      } else if (name === "--job") {
        jobs.push(...value().split(",").map(part => part.trim()).filter(Boolean));
      } else if (name === "--readiness") {
        for (const state of value().split(",").map(part => part.trim()).filter(Boolean)) {
          if (!(storyReadinessStates as readonly string[]).includes(state)) throw new ArgumentError(`--readiness must be ${storyReadinessStates.join(", ")}, not ${state}`);
          if (!readiness.includes(state as StoryReadinessState)) readiness.push(state as StoryReadinessState);
        }
      } else if (name === "--query") {
        query = value();
      } else if (name === "--changed-within") {
        const days = value();
        changedWithinDays = changedWithinOptions.find(option => String(option) === days.replace(/d$/, ""));
        if (!changedWithinDays) throw new ArgumentError(`--changed-within must be ${changedWithinOptions.join(", ")} days, not ${days}`);
      } else {
        return false;
      }
      return true;
    });
    return options && { ...options, statuses, releases, activities, personas, jobs, readiness, query, changedWithinDays };
  },

  async run(options) {
    const view = await loadView(options);
    if (!view) return;
    let unknown = false;
    const choices = {
      release: view.releases,
      activity: view.activities,
      persona: view.personas ?? [],
      job: (view.personas ?? []).flatMap(persona => persona.jobs),
    };
    const asked = [["release", options.releases], ["activity", options.activities], ["persona", options.personas], ["job", options.jobs]] as const;
    for (const [kind, ids] of asked) {
      const known = new Set(choices[kind].map(item => item.id));
      for (const id of ids.filter(id => !known.has(id))) {
        console.error(`--${kind} ${escapeText(id)}: no ${kind} with this ID in ${escapeText(options.map)}.`);
        unknown = true;
      }
    }
    if (unknown) {
      process.exitCode = 1;
      return;
    }
    if (!view.history && (options.changedWithinDays || options.statuses.includes("stalled"))) {
      console.error(`warning: --${options.changedWithinDays ? "changed-within" : "status stalled"} needs --history, so it is ignored`);
    }
    const found = findStories(view, {
      query: options.query,
      status: options.statuses,
      changedWithinDays: options.changedWithinDays,
      releases: options.releases,
      activities: options.activities,
      readiness: options.readiness,
      ...(options.personas.length ? { persona: options.personas } : {}),
      ...(options.jobs.length ? { job: options.jobs } : {}),
    });
    if (options.format === "json") {
      printJson("stories", { ...versionJson(view.mapVersion), filter: found.filter, stories: found.stories });
      return;
    }
    const idWidth = Math.max(0, ...found.stories.map(item => item.id.length));
    const statusWidth = Math.max(0, ...found.stories.map(item => statusLabel(item).length));
    const releaseWidth = Math.max(0, ...found.stories.map(item => item.release.length));
    for (const item of found.stories) {
      console.log([escapeText(item.id).padEnd(idWidth), statusLabel(item).padEnd(statusWidth), escapeText(item.release).padEnd(releaseWidth), escapeText(item.title)].join("  "));
    }
    const hidden = found.filter.hidden;
    const hiddenText = hidden && [hidden.blocked && `${hidden.blocked} blocked`, hidden.cut && `${hidden.cut} cut`].filter(Boolean).join(" and ");
    console.error(`${count(found.stories.length, "story", "stories")} of ${found.filter.total}${hiddenText ? `; ${hiddenText} hidden, shown with --status all` : ""}`);
  },
});

/** The release's suggested order and risks, as `story-map releases` prints them. */
function deliveryOrderLines(view: Extract<StoryMapView, { audience: "internal" }>, release: InternalReleaseLabel): string[] {
  const order = release.deliveryOrder;
  if (!order) return [];
  const name = (id: string) => labelled(view, "releases", id);
  const lines = ["  Suggested order:"];
  order.steps.forEach((step, index) => {
    lines.push(`    ${index + 1}. ${deliveryStepLabel(index, step.stories.length)}`);
    for (const story of step.stories) {
      const where = story.inRelease ? "" : `, ${escapeText(story.release)}`;
      lines.push(`       ${escapeText(story.id)} (${story.status}${where})  ${escapeText(story.title)}`);
    }
  });
  if (order.noLinks) lines.push("    No dependencies are recorded for these stories, so the order says nothing yet.");
  const outside = deliveryOutsideText(order, escapeText(release.id));
  if (order.risks.length || outside) {
    lines.push("  Risks:");
    for (const risk of order.risks) lines.push(`    ${escapeText(deliveryRiskText(risk, name))}`);
    if (outside) lines.push(`    ${outside}`);
  } else {
    lines.push("  Risks:    No prerequisites are cut, blocked or in a later release.");
  }
  lines.push(...escapeLines(deliveryOrderCaveat).map(line => `  ${line}`));
  return lines;
}

/** One scope change, such as “2026-11-27  ESM-157  Moved in from v0-8-0  no estimate  #166”. */
function baselineChangeText(view: Extract<StoryMapView, { audience: "internal" }>, change: BaselineChange) {
  const other = change.release ? ` ${change.kind === "moved-in" ? "from" : "to"} ${labelled(view, "releases", change.release)}` : "";
  const label = change.reinstated ? "Added (reinstated)" : baselineChangeLabels[change.kind];
  const source = change.pullRequest !== undefined ? `#${change.pullRequest}` : change.commit.slice(0, 7);
  return `${change.at.slice(0, 10)}  ${escapeText(change.storyId)}  ${label}${other}  ${baselineChangePoints(change)}  ${source}`;
}

/** The release's baseline and each change since, as `story-map releases` prints them (ESM-136). */
function baselineLines(view: Extract<StoryMapView, { audience: "internal" }>, release: InternalReleaseLabel): string[] {
  const baseline = release.baseline;
  if (!baseline) return [];
  const day = (at: string) => at.slice(0, 10);
  if (baseline.gap === "no-history") return [`  Baseline: ${baseline.date}. Pass --history <file> to compare its scope with today.`];
  if (!baseline.scope || !baseline.today || !baseline.totals) return [`  Baseline: ${baseline.date}. ${baselineGapText(baseline, day)}`];
  const lines = [
    `  Baseline: ${baseline.date}: ${baselineScopeText(baseline.scope)}`,
    `    Since:  ${baselineSinceText(baseline.totals)}`,
    `    Today:  ${baselineScopeText(baseline.today)}`,
  ];
  if (baseline.changes.length) {
    lines.push("    Changes, newest first:");
    for (const change of baseline.changes) lines.push(`      ${baselineChangeText(view, change)}`);
  }
  if (baseline.undated.length) lines.push(`    Not in the history: ${baseline.undated.map(escapeText).join(", ")}. Run story-map history again to count them.`);
  return lines;
}

function releaseText(view: Extract<StoryMapView, { audience: "internal" }>, release: InternalReleaseLabel): string {
  const total = Object.values(release.storyCounts).reduce((sum, n) => sum + n, 0);
  const counts = storyStatuses.filter(status => release.storyCounts[status]).map(status => `${release.storyCounts[status]} ${storyStatusLabels[status].toLowerCase()}`);
  const lines = [`${escapeText(release.id)}  ${escapeText(release.title)}`];
  field(lines, "Stories", `${total}${counts.length ? ` (${counts.join(", ")})` : ""}`);
  if (release.estimates) {
    field(lines, "Estimate", releaseEstimatesText(release.estimates));
  }
  field(lines, "Summary", release.summary);
  field(lines, "Notes", release.notes);
  if (release.impact?.length) {
    lines.push("  Impact:");
    for (const item of release.impact) {
      lines.push(`    ${item.draft ? "[draft] " : ""}${escapeText(item.metric)}`);
      lines.push(`      Expected: ${escapeText(item.expected)}`);
      if (item.solves) lines.push(`      Solves:   ${escapeText(item.solves)}`);
      if (item.actual) lines.push(`      Actual:   ${escapeText(item.actual)}`);
    }
  }
  lines.push(...baselineLines(view, release));
  lines.push(...deliveryOrderLines(view, release));
  return lines.join("\n");
}

export const releases = defineCommand({
  parse(rest: string[]) {
    const ids: string[] = [];
    const options = parseReadArgs(rest, () => false, ids);
    return options && { ...options, ids };
  },

  async run(options) {
    const view = await loadView(options);
    if (!view) return;
    const known = new Set(view.releases.map(release => release.id));
    const missing = options.ids.filter(id => !known.has(id));
    const chosen = options.ids.length ? view.releases.filter(release => options.ids.includes(release.id)) : view.releases;
    if (missing.length) process.exitCode = 1;
    if (options.format === "json") {
      printJson("releases", { ...versionJson(view.mapVersion), releases: chosen, ...(missing.length ? { missing } : {}) });
      return;
    }
    if (chosen.length) console.log(chosen.map(release => releaseText(view, release)).join("\n\n"));
    for (const id of missing) console.error(`${escapeText(id)}: no release with this ID in ${escapeText(options.map)}.`);
  },
});
