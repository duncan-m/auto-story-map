import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseStoryMap } from "auto-story-map";
import { buildStoryMapHistory } from "../dist/history-git.js";
import { mergeStoryMaps } from "../dist/merge.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const ownMap = await readFile(new URL("../product/story-map.yaml", import.meta.url), "utf8");

// ---------------------------------------------------------------------------
// The merge itself, on text.

const map = (...stories) => [
  "# Demo map",
  "version: 1",
  "id: demo",
  "title: Demo",
  "settings:",
  "  storyIds: next",
  "activities:",
  "  - id: build",
  "    title: Build",
  "releases:",
  "  - id: mvp",
  "    title: MVP",
  "stories:",
  ...stories.flat(),
  "",
].join("\n");

const story = (id, fields = {}) => [
  `  - id: ${id}`,
  `    title: ${fields.title ?? `Story ${id}`}`,
  "    activity: build",
  "    release: mvp",
  `    status: ${fields.status ?? "planned"}`,
  ...(fields.sources ? ["    sources:", ...fields.sources.map(source => `      - ${source}`)] : []),
  ...(fields.extra ?? []),
];

test("ESM-231: merging a map with itself, or with one side unchanged, gives that text back byte for byte", () => {
  assert.equal(mergeStoryMaps(ownMap, ownMap, ownMap).source, ownMap);
  const changed = ownMap.replace("    status: planned\n", "    status: in-progress\n");
  assert.deepEqual(mergeStoryMaps(ownMap, ownMap, changed), { source: changed, conflicts: 0 });
  assert.deepEqual(mergeStoryMaps(ownMap, changed, ownMap), { source: changed, conflicts: 0 });
});

test("ESM-231: stories added on both sides are both kept, ours first, with each side's comments", () => {
  const base = map(story("B-101"));
  const ours = map(story("B-101"), "  # Added by the first pull request", story("B-102"));
  const theirs = map(story("B-101"), story("B-103", { extra: ["    summary: |-", "      Two lines,", "", "      with a gap."] }));
  const merged = mergeStoryMaps(base, ours, theirs);
  assert.equal(merged.conflicts, 0);
  assert.equal(merged.source, map(story("B-101"), "  # Added by the first pull request", story("B-102"), story("B-103", { extra: ["    summary: |-", "      Two lines,", "", "      with a gap."] })));
  assert.deepEqual(parseStoryMap(merged.source).stories.map(entry => entry.id), ["B-101", "B-102", "B-103"]);
});

test("ESM-231: changes to different fields of one story, and to different stories, are each taken", () => {
  const base = map(story("B-101"), story("B-102"));
  const ours = map(story("B-101", { status: "in-progress" }), story("B-102"));
  const theirs = map(story("B-101", { title: "Renamed", sources: ["docs/plan.md"] }), story("B-102", { status: "cut", extra: ["    statusReason: Dropped."] }));
  const merged = mergeStoryMaps(base, ours, theirs);
  assert.equal(merged.conflicts, 0);
  assert.equal(merged.source, map(story("B-101", { status: "in-progress", title: "Renamed", sources: ["docs/plan.md"] }), story("B-102", { status: "cut", extra: ["    statusReason: Dropped."] })));
});

test("ESM-231: sources added to one story on both sides are both kept", () => {
  const base = map(story("B-101", { sources: ["docs/a.md"] }));
  const merged = mergeStoryMaps(base, map(story("B-101", { sources: ["docs/a.md", "docs/b.md"] })), map(story("B-101", { sources: ["docs/a.md", "docs/c.md"] })));
  assert.equal(merged.conflicts, 0);
  assert.deepEqual(parseStoryMap(merged.source).stories[0].sources, ["docs/a.md", "docs/b.md", "docs/c.md"]);
});

test("ESM-231: one field changed differently on both sides conflicts, with markers around that field only", () => {
  const base = map(story("B-101"), story("B-102"));
  const merged = mergeStoryMaps(base, map(story("B-101", { status: "in-progress" }), story("B-102", { status: "merged" })), map(story("B-101", { status: "blocked" }), story("B-102")), { markerSize: 7 });
  assert.equal(merged.conflicts, 1);
  assert.match(merged.source, /\n {4}release: mvp\n<{7} ours\n {4}status: in-progress\n={7}\n {4}status: blocked\n>{7} theirs\n {2}- id: B-102\n/);
  assert.match(merged.source, /B-102\n(?:.*\n){3} {4}status: merged\n/);
});

test("ESM-231: the same story ID added on both sides with different content conflicts as a whole story", () => {
  const base = map(story("B-101"));
  const merged = mergeStoryMaps(base, map(story("B-101"), story("B-102", { title: "Pay a builder" })), map(story("B-101"), story("B-102", { title: "Send an invoice" })));
  assert.equal(merged.conflicts, 1);
  assert.match(merged.source, /<{7} ours\n {2}- id: B-102\n {4}title: Pay a builder\n(?:.*\n)*={7}\n {2}- id: B-102\n {4}title: Send an invoice\n/);
  // The same story added on both sides is kept once.
  const same = mergeStoryMaps(base, map(story("B-101"), story("B-102")), map(story("B-101"), story("B-102")));
  assert.equal(same.conflicts, 0);
  assert.equal(parseStoryMap(same.source).stories.length, 2);
});

test("ESM-231: a story deleted on one side and changed on the other conflicts", () => {
  const base = map(story("B-101"), story("B-102"));
  const merged = mergeStoryMaps(base, map(story("B-101")), map(story("B-101"), story("B-102", { status: "in-progress" })));
  assert.equal(merged.conflicts, 1);
  assert.match(merged.source, /<{7} ours\n={7}\n {2}- id: B-102\n/);
});

test("ESM-231: a story moved on one side keeps its new place, and a story the other side added after it follows it", () => {
  const base = map(story("B-101"), story("B-102"));
  const merged = mergeStoryMaps(base, map(story("B-102"), story("B-101")), map(story("B-101"), story("B-102"), story("B-103")));
  assert.equal(merged.conflicts, 0);
  assert.deepEqual(parseStoryMap(merged.source).stories.map(entry => entry.id), ["B-102", "B-103", "B-101"]);
});

test("ESM-231: settings, releases and activities merge by key and ID", () => {
  const base = map(story("B-101"));
  const ours = base.replace("  storyIds: next\n", "  storyIds: next\n  plans: docs/plans\n").replace("    title: MVP\n", "    title: MVP\n  - id: later\n    title: Later\n");
  const theirs = base.replace("    title: Build\n", "    title: Build things\n  - id: pay\n    title: Pay\n");
  const merged = mergeStoryMaps(base, ours, theirs);
  assert.equal(merged.conflicts, 0);
  const parsed = parseStoryMap(merged.source);
  assert.equal(parsed.settings.plans, "docs/plans");
  assert.deepEqual(parsed.activities.map(activity => `${activity.id} ${activity.title}`), ["build Build things", "pay Pay"]);
  assert.deepEqual(parsed.releases.map(release => release.id), ["mvp", "later"]);
});

test("ESM-231: a map it cannot split is left for a line merge", () => {
  const base = map(story("B-101"));
  assert.equal(mergeStoryMaps(base.replace(/\n/g, "\r\n"), base, base), null);
  // One ID listed twice cannot be matched by ID.
  assert.equal(mergeStoryMaps(map(story("B-101"), story("B-101")), map(story("B-101"), story("B-101"), story("B-102")), map(story("B-101"), story("B-101"), story("B-103"))), null);
});

// ---------------------------------------------------------------------------
// The scripted Git experiment from ESM-229: four pull requests from one commit, in one activity.

const fixture = [
  "version: 1",
  "id: demo",
  "title: Demo",
  "settings:",
  "  storyIds: next",
  "activities:",
  "  - id: build",
  "    title: Build",
  "  - id: pay",
  "    title: Pay",
  "releases:",
  "  - id: mvp",
  "    title: MVP",
  "stories:",
  ...["B-101", "B-102", "B-103", "B-104"].flatMap(id => [
    `  - id: ${id}`, `    title: Story ${id}`, "    activity: build", "    release: mvp", "    status: planned",
    `    summary: What ${id} does.`,
  ]),
  "  - id: B-105",
  "    title: Story B-105",
  "    activity: pay",
  "    release: mvp",
  "    status: planned",
  "",
].join("\n");

async function repository(t) {
  const root = await mkdtemp(join(tmpdir(), "story-map-merge-git-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = date => ({
    ...process.env,
    GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "a@example.test",
    GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "c@example.test",
    GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date,
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  });
  const git = (args, date = "2026-12-01T10:00:00Z") => spawnSync("git", args, { cwd: root, encoding: "utf8", env: env(date) });
  const ok = (args, date) => {
    const result = git(args, date);
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}${result.stdout}`);
    return result.stdout;
  };
  const storyMap = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8", env: env("2026-12-01T10:00:00Z") });
  const storyMapOk = (...args) => {
    const result = storyMap(...args);
    assert.equal(result.status, 0, `story-map ${args.join(" ")}: ${result.stderr}${result.stdout}`);
    return result.stdout;
  };
  const commit = (message, date) => {
    ok(["add", "-A"]);
    ok(["commit", "-q", "-m", message], date);
  };
  /** Merges a branch into main as a pull request would. Returns false when Git reports a conflict, and leaves main as it was. */
  const merge = (branch, date) => {
    ok(["checkout", "-q", "main"]);
    const result = git(["merge", "--no-ff", "-q", "-m", `Merge pull request from demo/${branch}`, branch], date);
    if (result.status === 0) return true;
    ok(["merge", "--abort"]);
    return false;
  };
  ok(["init", "-q", "-b", "main"]);
  await mkdir(join(root, "product"), { recursive: true });
  await writeFile(join(root, "product/story-map.yaml"), fixture);
  return { root, git, ok, storyMap, storyMapOk, commit, merge };
}

/** Installs the driver, run from this checkout's build. */
function installDriver({ storyMapOk, commit }) {
  storyMapOk("merge-driver", "--install", "--command", `"${process.execPath}" "${cli}"`);
  commit("Merge the story map story by story", "2026-12-01T11:00:00Z");
}

const branches = {
  "status-b101": ["edit", "B-101", "--status", "merged", "--write"],
  "status-b103": ["edit", "B-103", "--status", "in-progress", "--write"],
  "add-b106": ["add", "--id", "B-106", "--title", "Story B-106", "--activity", "build", "--release", "mvp", "--write"],
  "add-b107": ["add", "--id", "B-107", "--title", "Story B-107", "--activity", "build", "--release", "mvp", "--write"],
};

/** Makes the four pull requests from one commit, after B-101 has started, and merges them in turn. */
async function experiment(t, withDriver) {
  const repo = await repository(t);
  const { ok, storyMapOk, commit, merge } = repo;
  commit("Add the map", "2026-12-01T10:00:00Z");
  if (withDriver) installDriver(repo);
  storyMapOk("edit", "B-101", "--status", "in-progress", "--write");
  commit("B-101: start", "2026-12-02T10:00:00Z");
  for (const [branch, args] of Object.entries(branches)) {
    ok(["checkout", "-q", "-b", branch, "main"]);
    storyMapOk(...args);
    commit(`${branch.toUpperCase()}: change one story`, "2026-12-04T10:00:00Z");
  }
  const merged = {};
  let day = 5;
  for (const branch of Object.keys(branches)) merged[branch] = merge(branch, `2026-12-${String(day++).padStart(2, "0")}T10:00:00Z`);
  ok(["checkout", "-q", "main"]);
  return { ...repo, merged };
}

const eventsFor = (history, id) => history.events.filter(event => event.storyId === id).map(event => `${event.at.slice(0, 10)} ${event.from ?? "new"}→${event.to}`);

test("ESM-231: without the driver, two pull requests that add stories clash, though status edits merge", async t => {
  const { merged } = await experiment(t, false);
  assert.deepEqual(merged, { "status-b101": true, "status-b103": true, "add-b106": true, "add-b107": false });
});

test("ESM-231: with the driver, all four pull requests merge, and history dates each change", async t => {
  const { root, merged, storyMapOk } = await experiment(t, true);
  assert.deepEqual(merged, { "status-b101": true, "status-b103": true, "add-b106": true, "add-b107": true });
  const source = await readFile(join(root, "product/story-map.yaml"), "utf8");
  assert.doesNotMatch(source, /^[<=>]{7}/m);
  assert.deepEqual(parseStoryMap(source).stories.map(entry => `${entry.id} ${entry.status}`), [
    "B-101 merged", "B-102 planned", "B-103 in-progress", "B-104 planned", "B-105 planned", "B-106 planned", "B-107 planned",
  ]);
  storyMapOk("validate", "product/story-map.yaml");

  const history = await buildStoryMapHistory({ cwd: root, map: "product/story-map.yaml" });
  assert.deepEqual(history.skipped ?? [], []);
  assert.deepEqual(eventsFor(history, "B-101"), ["2026-12-01 new→planned", "2026-12-02 planned→in-progress", "2026-12-05 in-progress→merged"]);
  assert.deepEqual(eventsFor(history, "B-103"), ["2026-12-01 new→planned", "2026-12-06 planned→in-progress"]);
  assert.deepEqual(eventsFor(history, "B-106"), ["2026-12-07 new→planned"]);
  assert.deepEqual(eventsFor(history, "B-107"), ["2026-12-08 new→planned"]);
});

test("ESM-231: with the driver, two pull requests that set one story's status differently still conflict", async t => {
  const repo = await repository(t);
  const { root, ok, git, storyMapOk, commit } = repo;
  commit("Add the map", "2026-12-01T10:00:00Z");
  installDriver(repo);
  for (const [branch, status] of [["ours", "in-progress"], ["theirs", "blocked"]]) {
    ok(["checkout", "-q", "-b", branch, "main"]);
    storyMapOk("edit", "B-102", "--status", status, ...(status === "blocked" ? ["--reason", "Waiting on a supplier."] : []), "--write");
    commit(`B-102: ${status}`, "2026-12-02T10:00:00Z");
  }
  ok(["checkout", "-q", "ours"]);
  const result = git(["merge", "-q", "theirs"], "2026-12-03T10:00:00Z");
  assert.notEqual(result.status, 0);
  const source = await readFile(join(root, "product/story-map.yaml"), "utf8");
  // The reason only one side added is taken, outside the markers.
  assert.match(source, /\n {4}release: mvp\n<{7} ours\n {4}status: in-progress\n={7}\n {4}status: blocked\n>{7} theirs\n {4}statusReason: Waiting on a supplier\.\n/);
  assert.equal(source.match(/^<{7}/gm).length, 1);
});

test("ESM-231: resolve merges a map a merge left with conflict markers, from the versions Git keeps", async t => {
  const { root, ok, git, storyMap, storyMapOk, commit } = await repository(t);
  commit("Add the map", "2026-12-01T10:00:00Z");
  for (const id of ["B-106", "B-107"]) {
    ok(["checkout", "-q", "-b", id, "main"]);
    storyMapOk("add", "--id", id, "--title", `Story ${id}`, "--activity", "build", "--release", "mvp", "--write");
    commit(`${id}: add`, "2026-12-02T10:00:00Z");
  }
  assert.equal(storyMap("resolve", "product/story-map.yaml").status, 2);
  ok(["checkout", "-q", "B-106"]);
  assert.notEqual(git(["merge", "-q", "B-107"]).status, 0);
  assert.match(await readFile(join(root, "product/story-map.yaml"), "utf8"), /^<{7}/m);
  storyMapOk("resolve", "product/story-map.yaml");
  const source = await readFile(join(root, "product/story-map.yaml"), "utf8");
  assert.deepEqual(parseStoryMap(source).stories.map(entry => entry.id), ["B-101", "B-102", "B-103", "B-104", "B-105", "B-106", "B-107"]);
});

test("ESM-231: merge-driver --install writes the .gitattributes line once and sets the driver in Git config", async t => {
  const { root, ok, storyMapOk } = await repository(t);
  await writeFile(join(root, ".gitattributes"), "*.png binary");
  const first = storyMapOk("merge-driver", "--install");
  assert.match(first, /Added to \.gitattributes: product\/story-map\.yaml merge=story-map/);
  storyMapOk("merge-driver", "--install");
  assert.equal(await readFile(join(root, ".gitattributes"), "utf8"), "*.png binary\nproduct/story-map.yaml merge=story-map\n");
  assert.equal(ok(["config", "merge.story-map.driver"]).trim(), "npx --no-install story-map merge-driver %O %A %B %L %P");
});
