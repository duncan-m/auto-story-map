import { relative, resolve, sep } from "node:path";
import { diffStoryMaps, type StoryMapDiff } from "./diff.js";
import type { StoryMapHistory } from "./history.js";
import { commitFormat, git, mergedBy, parseCommits, StoryMapHistoryError, type Commit } from "./history-git.js";
import { formatStoryMapIssue, loadHistoricalStoryMap, StoryMapValidationError, type HistoricalStoryMap, type StoryMapDocument } from "./schema.js";
import { storyStatusLabels } from "./status.js";

// A version of the map is a commit on the branch's first-parent history that changed the map
// file. Git is the only store of versions: nothing here writes or records anything.

/** A version of the map: the commit, when it reached the branch, and the tags that point at it. */
export interface StoryMapVersion {
  /** What the person asked for: a ref, such as `v0.7.0` or `HEAD~3`, or a date, such as `2026-10-01`. */
  ref: string;
  commit: string;
  /** Committer time of the commit, in UTC: when it reached the branch. */
  committedAt: string;
  tags: string[];
}

/** The map could not be read at a version: it did not exist there, or was not valid even leniently. Exits 1. */
export class StoryMapVersionError extends Error {}

export interface StoryMapVersionOptions {
  /** Directory inside the Git repository. Defaults to the current directory. */
  cwd?: string;
  /** Path of the map, relative to `cwd`. Defaults to `product/story-map.yaml`. */
  map?: string;
}

const datePattern = /^\d{4}-\d{2}-\d{2}$/;

/** The map's path as Git names it at a commit, relative to the repository's working directory. */
function gitMapPath(cwd: string, map = "product/story-map.yaml") {
  return `./${relative(cwd, resolve(cwd, map)).split(sep).join("/")}`;
}

function checkRef(ref: string) {
  // Git arguments are not shell input, but a ref starting with - would be read as an option.
  if (ref.startsWith("-")) throw new StoryMapHistoryError(`'${ref}' is not a Git reference.`);
}

const shortCommit = (commit: string) => commit.slice(0, 7);

/** “12 Oct 2026”, in UTC so it reads the same on every machine. */
export function versionDate(at: string, month: "short" | "long" = "short") {
  return new Date(at).toLocaleDateString("en-GB", { day: "numeric", month, year: "numeric", timeZone: "UTC" });
}

/** The name a version is shown by: the ref asked for when it is a tag there, else its first tag, else the ref, else the short commit. */
export function versionName(version: StoryMapVersion) {
  if (version.tags.includes(version.ref)) return version.ref;
  if (version.tags.length) return version.tags[0];
  const isCommit = /^[0-9a-f]{4,40}$/i.test(version.ref) && version.commit.startsWith(version.ref.toLowerCase());
  return datePattern.test(version.ref) || isCommit ? shortCommit(version.commit) : version.ref;
}

/** “Map as of v0.7.0 (a1b2c3d, 12 Oct 2026)”, the line read commands print on stderr. */
export function describeStoryMapVersion(version: StoryMapVersion) {
  const name = versionName(version);
  const short = shortCommit(version.commit);
  return `Map as of ${name} (${name === short ? "" : `${short}, `}${versionDate(version.committedAt)})`;
}

/** Commits that point at each tag, with annotated tags followed to their commit. */
async function tagsByCommit(cwd: string) {
  const output = await git(cwd, ["for-each-ref", "--sort=-creatordate", "--format=%(objectname) %(*objectname) %(refname:short)", "refs/tags"]);
  const tags = new Map<string, string[]>();
  for (const line of output.split("\n").filter(Boolean)) {
    const [object, peeled, name] = line.split(" ");
    const commit = peeled || object;
    tags.set(commit, [...(tags.get(commit) ?? []), name]);
  }
  return tags;
}

async function isShallow(cwd: string) {
  return (await git(cwd, ["rev-parse", "--is-shallow-repository"])).trim() === "true";
}

const shallowAdvice = "This is a shallow clone, so the map's earlier versions may be missing. Fetch the full history " +
  "(for example `git fetch --unshallow`, or `fetch-depth: 0` in actions/checkout).";

/** The first-parent commits of `ref` that changed the map, newest first. */
async function mapCommits(cwd: string, mapPath: string, ref = "HEAD"): Promise<Commit[]> {
  return parseCommits(await git(cwd, ["log", "-z", "--first-parent", `--format=${commitFormat}`, ref, "--", mapPath]));
}

/**
 * Finds the version `at` names: any Git ref, or a date, which picks the last version of the
 * map on the current branch on or before that day, in UTC. Throws `StoryMapHistoryError` for
 * a ref Git does not know, and `StoryMapVersionError` for a date before the map's first version.
 */
export async function resolveStoryMapVersion(at: string, options: StoryMapVersionOptions = {}): Promise<StoryMapVersion> {
  checkRef(at);
  const cwd = resolve(options.cwd ?? ".");
  let commit: string;
  let committedAt: string;
  if (datePattern.test(at) && !Number.isNaN(Date.parse(`${at}T00:00:00Z`))) {
    const end = Date.parse(`${at}T23:59:59.999Z`);
    const commits = await mapCommits(cwd, gitMapPath(cwd, options.map));
    const found = commits.find(item => Date.parse(item.committedAt) <= end);
    if (!found) {
      const first = commits.at(-1);
      throw new StoryMapVersionError(first
        ? `The map has no version on or before ${at}. Its first version is ${shortCommit(first.sha)}, from ${versionDate(first.committedAt)}.`
        : "The map has no versions on this branch yet.");
    }
    ({ sha: commit, committedAt } = found);
  } else {
    try {
      commit = (await git(cwd, ["rev-parse", "--verify", `${at}^{commit}`])).trim();
    } catch {
      const advice = await isShallow(cwd) ? ` ${shallowAdvice}` : "";
      throw new StoryMapHistoryError(`${at} is not a tag, branch or commit in this repository.${advice}`);
    }
    committedAt = (await git(cwd, ["show", "-s", "--format=%cI", commit])).trim();
  }
  return { ref: at, commit, committedAt: new Date(committedAt).toISOString(), tags: (await tagsByCommit(cwd)).get(commit) ?? [] };
}

/**
 * Reads the map at `ref` leniently, since it may use an earlier format. Returns null when the
 * map did not exist there. Throws `StoryMapHistoryError` for a ref Git cannot read, and an
 * `Error` when the map there is not valid even leniently.
 */
export async function readStoryMapAt(ref: string, map: string, options: Pick<StoryMapVersionOptions, "cwd"> = {}): Promise<HistoricalStoryMap | null> {
  checkRef(ref);
  const cwd = resolve(options.cwd ?? ".");
  let source: string;
  try {
    source = await git(cwd, ["show", `${ref}:${gitMapPath(cwd, map)}`], 16 * 1024 * 1024);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/does not exist in|exists on disk, but not in/.test(message)) return null;
    const advice = /invalid object name|unknown revision|bad revision/i.test(message) && await isShallow(cwd) ? ` ${shallowAdvice}` : "";
    throw new StoryMapHistoryError(`${message || `Could not read ${map} at ${ref}.`}${advice}`);
  }
  return loadHistoricalStoryMap(source);
}

/** Why the map cannot be read at a commit, or null when it can. */
async function unreadable(cwd: string, commit: string, map: string): Promise<{ reason: string } | { loaded: HistoricalStoryMap }> {
  try {
    const loaded = await readStoryMapAt(commit, map, { cwd });
    return loaded ? { loaded } : { reason: "did not exist" };
  } catch (error) {
    if (error instanceof StoryMapHistoryError) throw error;
    const issues = error instanceof StoryMapValidationError ? error.issues : [];
    const first = issues[0] ? formatStoryMapIssue(issues[0]) : error instanceof Error ? error.message : String(error);
    return { reason: `was not valid (${first})` };
  }
}

/** How many earlier versions to try when looking for the nearest readable one. */
const nearestReadableTries = 50;

/**
 * Finds the version `at` names and reads the map there. When the map did not exist there, or
 * cannot be read, throws `StoryMapVersionError` naming the nearest readable version before it.
 */
export async function loadStoryMapVersion(at: string, options: StoryMapVersionOptions = {}): Promise<{ version: StoryMapVersion; loaded: HistoricalStoryMap }> {
  const cwd = resolve(options.cwd ?? ".");
  const map = options.map ?? "product/story-map.yaml";
  const version = await resolveStoryMapVersion(at, { cwd, map });
  const read = await unreadable(cwd, version.commit, map);
  if ("loaded" in read) return { version, loaded: read.loaded };

  const what = `The map ${read.reason} at ${describeStoryMapVersion(version).replace(/^Map as of /, "")}`;
  // The newest map-changing commit at or before this one holds the same map, so look before it.
  const earlier = (await mapCommits(cwd, gitMapPath(cwd, map), version.commit)).slice(0, nearestReadableTries + 1);
  const same = earlier[0]?.sha;
  for (const commit of earlier) {
    if (commit.sha === same) continue;
    if ("loaded" in await unreadable(cwd, commit.sha, map)) {
      const tags = (await tagsByCommit(cwd)).get(commit.sha) ?? [];
      const name = tags[0] ?? shortCommit(commit.sha);
      throw new StoryMapVersionError(`${what}. The nearest readable version before it is ${name}${tags.length ? ` (${shortCommit(commit.sha)})` : ""}, from ${versionDate(commit.committedAt)}: run again with --at ${name}.`);
    }
  }
  throw new StoryMapVersionError(`${what}, and there is no readable version of it before then.`);
}

/** A note on what a lenient read left out of an older map, or undefined when it left nothing out. */
export function droppedNote(loaded: HistoricalStoryMap, name: string) {
  const { dropped } = loaded;
  if (!dropped.fields && !dropped.stories) return undefined;
  const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  const parts = [
    dropped.fields && `${plural(dropped.fields, "field")} the format no longer has`,
    dropped.stories && `${plural(dropped.stories, "story")} that no longer ${dropped.stories === 1 ? "validates" : "validate"}${dropped.storyIds.length ? ` (${dropped.storyIds.join(", ")})` : ""}`,
  ].filter(Boolean);
  return `The map at ${name} uses an older format, so this leaves out ${parts.join(" and ")} from it.`;
}

/**
 * The history as it stood at a version: events, last edits and changes after it are left out,
 * so dates and the Changed filter read as they did then.
 */
export function historyAsOf(history: StoryMapHistory, version: Pick<StoryMapVersion, "committedAt">): StoryMapHistory {
  const end = Date.parse(version.committedAt);
  const before = <Item extends { at: string }>(items: readonly Item[] | undefined) => items?.filter(item => Date.parse(item.at) <= end);
  // moreChanges counts changes the file does not list, which may be before or after the version, so it is left out.
  const { moreChanges: _more, ...rest } = history;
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
  };
}

// ---------------------------------------------------------------------------
// Listing versions (ESM-114).

/** One version in `story-map versions`, with what changed in it from the version before. */
export interface StoryMapVersionEntry {
  commit: string;
  committedAt: string;
  tags: string[];
  /** Who to credit, by the history's rules: the author, or for a merge the author of the branch's last map edit, or whoever merged a bot's work. */
  by?: string;
  pullRequest?: number;
  /** The commit's subject. */
  subject: string;
  /** A one-line count of what changed, such as “+1 story, 2 shipped”. */
  summary: string;
  /** Stories this version added, removed or changed. */
  storyIds: string[];
  /** True when the map at this version could not be read, so nothing is compared. */
  unreadable?: boolean;
}

export interface ListStoryMapVersionsOptions extends StoryMapVersionOptions {
  /** Branch or commit whose versions to list. Defaults to `HEAD`. */
  ref?: string;
  /** Most versions to list. Defaults to 20. */
  limit?: number;
  /** Only versions on or after this day, `YYYY-MM-DD`, in UTC. */
  since?: string;
  /** Only versions a tag points at. */
  named?: boolean;
  /** Only versions that added, removed or changed this story. */
  story?: string;
  /** Commit authors that are bots, as for `story-map history`. */
  botNames?: readonly string[];
}

export const defaultVersionsLimit = 20;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Stories whose status changed, by the new status, then moves by release, then other edits: “2 shipped, 3 moved to 0.7.6, 1 edited”. */
function updateParts(updated: StoryMapDiff["stories"]["updated"]) {
  const tally = (into: Map<string, number>, key: string) => into.set(key, (into.get(key) ?? 0) + 1);
  const statuses = new Map<string, number>();
  const moves = new Map<string, number>();
  let edited = 0;
  for (const story of updated) {
    if (story.status) tally(statuses, storyStatusLabels[story.status.to].toLowerCase());
    if (story.release) tally(moves, story.release.to);
    if (!story.status && !story.release) edited++;
  }
  return [
    ...[...statuses].map(([status, n]) => `${n} ${status}`),
    ...[...moves].map(([release, n]) => `${n} moved to ${release}`),
    ...(edited ? [`${edited} edited`] : []),
  ];
}

/** Counts of what changed, grouped: “+6 stories, 2 shipped, 3 moved to 0.7.6, release 0.7.0 added”. */
export function summarizeStoryMapDiff(diff: StoryMapDiff): string {
  const parts: string[] = [];
  const { added, removed, updated } = diff.stories;
  if (diff.created) parts.push("map created");
  if (added.length) parts.push(`+${plural(added.length, "story", "stories")}`);
  if (removed.length) parts.push(`${plural(removed.length, "story", "stories")} removed`);
  parts.push(...updateParts(updated));
  const groups = (changes: StoryMapDiff["releases"], noun: string) => {
    if (changes.added.length === 1) parts.push(`${noun} ${changes.added[0].title} added`);
    else if (changes.added.length) parts.push(`${changes.added.length} ${noun}s added`);
    if (changes.removed.length) parts.push(`${plural(changes.removed.length, noun, `${noun}s`)} removed`);
  };
  // A new map adds every release and activity, so only its stories are counted.
  if (!diff.created) {
    groups(diff.releases, "release");
    groups(diff.activities, "activity");
  }
  if (diff.releaseDetails.length && !parts.length) parts.push(`${plural(diff.releaseDetails.length, "release's notes or impact", "releases' notes or impact")} changed`);
  return parts.join(", ") || "other changes";
}

/** Story IDs a comparison touched, in the order the diff lists them. */
function changedStoryIds(diff: StoryMapDiff) {
  return [...new Set([...diff.stories.added, ...diff.stories.removed, ...diff.stories.updated].map(story => story.id))];
}

/** Who to credit for a version, by the history's rules: the author, or for a merge the author of the branch's last map edit, or whoever merged a bot's work. */
function versionCredit(cwd: string, mapPath: string, botNames: readonly string[] = []) {
  const bots = new Set(botNames.map(name => name.trim().toLowerCase()).filter(Boolean));
  const isBot = (name: string) => name.toLowerCase().endsWith("[bot]") || bots.has(name.toLowerCase());
  return async (commit: Commit) => {
    let author = commit.authorName;
    if (commit.parents.length > 1) {
      author = (await git(cwd, ["log", "-1", "--format=%an", `${commit.parents[0]}..${commit.sha}`, "--no-merges", "--", mapPath])).trim() || author;
    }
    const merger = mergedBy(commit);
    return isBot(author) && merger && !isBot(merger) ? merger : author;
  };
}

/** Reads the map at each commit once: the map, null when it did not exist, or undefined when it could not be read. */
function cachedMapReader(cwd: string, map: string) {
  const maps = new Map<string, StoryMapDocument | null | undefined>();
  return async (sha: string) => {
    if (!maps.has(sha)) {
      const read = await unreadable(cwd, sha, map);
      maps.set(sha, "loaded" in read ? read.loaded.map : read.reason === "did not exist" ? null : undefined);
    }
    return maps.get(sha);
  };
}

/** One line of the list, from the version's map and the one before it. */
function versionEntry(commit: Commit, tags: string[], by: string, after: StoryMapDocument | null | undefined, before: StoryMapDocument | null): StoryMapVersionEntry {
  const diff = after ? diffStoryMaps(before, after) : undefined;
  return {
    commit: commit.sha,
    committedAt: new Date(commit.committedAt).toISOString(),
    tags,
    ...(by ? { by } : {}),
    ...(commit.pullRequest ? { pullRequest: commit.pullRequest } : {}),
    subject: commit.subject,
    summary: diff ? summarizeStoryMapDiff(diff) : after === null ? "map removed" : "could not be read",
    storyIds: diff ? changedStoryIds(diff) : [],
    ...(after === undefined ? { unreadable: true } : {}),
  };
}

/**
 * Lists the map's versions on the first-parent history of `ref`, newest first, each with its
 * tags, date, who to credit, pull request and a one-line count of what changed from the
 * version before. Each version's map is read once. Unreadable versions are listed and marked.
 */
export async function listStoryMapVersions(options: ListStoryMapVersionsOptions = {}): Promise<{ versions: StoryMapVersionEntry[]; complete: boolean; more: boolean }> {
  const cwd = resolve(options.cwd ?? ".");
  const map = options.map ?? "product/story-map.yaml";
  const ref = options.ref ?? "HEAD";
  checkRef(ref);
  const limit = options.limit ?? defaultVersionsLimit;
  const mapPath = gitMapPath(cwd, map);
  const shallow = await isShallow(cwd);
  const commits = await mapCommits(cwd, mapPath, ref);
  const tags = await tagsByCommit(cwd);
  const since = options.since ? Date.parse(`${options.since}T00:00:00Z`) : undefined;

  const credit = versionCredit(cwd, mapPath, options.botNames);
  const mapAt = cachedMapReader(cwd, map);
  // The version before is the next older one that can be read, or null before the first.
  const previousReadable = async (index: number) => {
    for (const older of commits.slice(index + 1)) {
      const found = await mapAt(older.sha);
      if (found !== undefined) return found;
    }
    return null;
  };

  // Commits are newest first, so --since keeps a leading run of them.
  const candidates = commits.flatMap((commit, index) => {
    const commitTags = tags.get(commit.sha) ?? [];
    const kept = (since === undefined || Date.parse(commit.committedAt) >= since) && (!options.named || commitTags.length > 0);
    return kept ? [{ commit, index, commitTags }] : [];
  });
  const versions: StoryMapVersionEntry[] = [];
  let more = false;
  for (const { commit, index, commitTags } of candidates) {
    const entry = versionEntry(commit, commitTags, await credit(commit), await mapAt(commit.sha), await previousReadable(index));
    if (options.story && !entry.storyIds.includes(options.story)) continue;
    // Past the limit, one more match is enough to say there are more.
    if (versions.length >= limit) {
      more = true;
      break;
    }
    versions.push(entry);
  }
  return { versions, complete: !shallow, more };
}

/** Throws `StoryMapVersionError` when `ref` is not a version that can be compared. Used by `diff` for its second ref. */
export async function readStoryMapAtOrFail(ref: string, map: string, options: Pick<StoryMapVersionOptions, "cwd"> = {}): Promise<HistoricalStoryMap> {
  const loaded = await readStoryMapAt(ref, map, options).catch(error => {
    if (error instanceof StoryMapHistoryError) throw error;
    throw new StoryMapVersionError(`The map at ${ref} is not valid, so it cannot be compared:\n${error instanceof Error ? error.message : String(error)}`);
  });
  if (!loaded) throw new StoryMapVersionError(`The map did not exist at ${ref}, so there is nothing to compare it with.`);
  return loaded;
}
