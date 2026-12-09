import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createStoryMapEditServer, parseStoryMap, storyMapEditPath } from "auto-story-map";
import { buildStoryMapHistory } from "../dist/history-git.js";
import {
  assembleStoryMap,
  readStoryMapSource,
  splitStoryMap,
  storyFileLayout,
  withStoryFileLayout,
  writeStoryMapSource,
} from "../dist/split-map.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const ownMap = await readFile(new URL("../product/story-map.yaml", import.meta.url), "utf8");

/** Splits single-file text into `layout` and assembles it again, as a reader would. */
function roundTrip(source, layout) {
  const split = splitStoryMap(withStoryFileLayout(source, layout), layout);
  const files = [...split.files].map(([name, text]) => ({ name, text }));
  return { split, assembled: assembleStoryMap(split.root, files, layout) };
}

/** The stories of each board cell, activity by release, in order: what the board shows. */
function cells(map) {
  const byCell = new Map();
  for (const story of map.stories) {
    const key = `${story.activity}/${story.release}/${story.step ?? ""}`;
    byCell.set(key, [...(byCell.get(key) ?? []), story.id]);
  }
  return byCell;
}

test("ESM-229: a split map loads as the same map as one file, in both layouts", () => {
  const before = parseStoryMap(ownMap);
  for (const layout of ["activity", "story"]) {
    const { split, assembled } = roundTrip(ownMap, layout);
    const after = parseStoryMap(assembled.source);
    assert.equal(after.settings.storyFiles, layout);
    assert.deepEqual({ ...after, settings: { ...after.settings, storyFiles: undefined }, stories: [] }, { ...before, settings: { ...before.settings, storyFiles: undefined }, stories: [] });
    assert.deepEqual(new Map(after.stories.map(story => [story.id, story])), new Map(before.stories.map(story => [story.id, story])));
    assert.equal(split.files.size, layout === "activity" ? before.activities.length : before.stories.length);
    // Splitting what was assembled gives the same files again, byte for byte.
    const again = splitStoryMap(assembled.source, layout);
    assert.equal(again.root, split.root);
    assert.deepEqual(again.files, split.files);
  }
});

test("ESM-229: one file per activity keeps every cell's order, and one per story orders each cell by ID", () => {
  const before = cells(parseStoryMap(ownMap));
  assert.deepEqual(cells(parseStoryMap(roundTrip(ownMap, "activity").assembled.source)), before);
  const byStory = cells(parseStoryMap(roundTrip(ownMap, "story").assembled.source));
  for (const [cell, ids] of before) {
    assert.deepEqual(byStory.get(cell), [...ids].sort((a, b) => Number(a.slice(4)) - Number(b.slice(4))), cell);
  }
});

test("ESM-229: a story file keeps its lines and comments, without the list's indent", () => {
  const source = [
    "version: 1", "id: demo", "title: Demo", "settings:", "  storyFiles: story",
    "activities:", "  - id: build", "    title: Build", "releases:", "  - id: mvp", "    title: MVP",
    "stories:", "  # The first story", "  - id: B-101", "    title: First", "    activity: build", "    release: mvp", "    status: planned",
    "    summary: |-", "      Two lines,", "", "      with a gap.",
    "  - id: B-102", "    title: Second", "    activity: build", "    release: mvp", "    status: planned", "",
  ].join("\n");
  const { root, files } = splitStoryMap(source, "story");
  assert.equal(files.get("B-101.yaml"), "# The first story\nid: B-101\ntitle: First\nactivity: build\nrelease: mvp\nstatus: planned\nsummary: |-\n  Two lines,\n\n  with a gap.\n");
  assert.doesNotMatch(root, /stories|B-10/);
  const assembled = assembleStoryMap(root, [...files].map(([name, text]) => ({ name, text })), "story");
  // The assembly indents a heading comment to the keys, which YAML ignores, so compare what it splits back to.
  assert.deepEqual(splitStoryMap(assembled.source, "story"), { root, files });
  assert.deepEqual(parseStoryMap(assembled.source), parseStoryMap(source));
  // Problems point at the story file and its own line.
  const line = assembled.source.split("\n").lastIndexOf("    status: planned") + 1;
  assert.deepEqual(assembled.origin(line), { file: "B-102.yaml", line: 5, indent: 4 });
});

test("ESM-229: a split root that still lists stories is refused", () => {
  const root = "version: 1\nid: demo\ntitle: Demo\nsettings:\n  storyFiles: activity\nactivities: []\nreleases: []\nstories: []\n";
  assert.equal(storyFileLayout(root), "activity");
  assert.throws(() => assembleStoryMap(root, [], "activity"), /still lists stories/);
});

test("ESM-229: writing a split map rewrites only the files that changed", async t => {
  const folder = await mkdtemp(join(tmpdir(), "story-map-split-write-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "story-map.yaml");
  const source = withStoryFileLayout(ownMap, "activity");
  await writeStoryMapSource(path, source);
  assert.equal(await readStoryMapSource(path), roundTrip(ownMap, "activity").assembled.source);
  const story = parseStoryMap(source).stories.find(item => item.status === "planned");
  const edited = (await readStoryMapSource(path)).replace(`id: ${story.id}\n`, `id: ${story.id}\n    notes: Edited.\n`);
  const changed = await writeStoryMapSource(path, edited);
  assert.deepEqual(changed, [join(folder, "stories", `${story.activity}.yaml`)]);
});

// ---------------------------------------------------------------------------
// The scripted Git experiment: parallel branches edit or add different stories in the same activity.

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
  const root = await mkdtemp(join(tmpdir(), "story-map-split-git-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = date => ({
    ...process.env,
    GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "a@example.test",
    GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "c@example.test",
    GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date,
  });
  const git = (args, date = "2026-12-01T10:00:00Z") => spawnSync("git", args, { cwd: root, encoding: "utf8", env: env(date) });
  const ok = (args, date) => {
    const result = git(args, date);
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}${result.stdout}`);
    return result.stdout;
  };
  const storyMap = (...args) => {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, `story-map ${args.join(" ")}: ${result.stderr}${result.stdout}`);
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
  return { root, ok, storyMap, commit, merge };
}

/**
 * Builds history in one file, then converts to `layout`, then merges four pull requests made
 * from the same commit: two status edits and two new stories, all in the build activity.
 */
async function experiment(t, layout) {
  const repo = await repository(t);
  const { ok, storyMap, commit, merge } = repo;
  commit("Add the map", "2026-12-01T10:00:00Z");
  storyMap("edit", "B-101", "--status", "in-progress", "--write");
  commit("B-101: start", "2026-12-02T10:00:00Z");
  if (layout !== "single") {
    storyMap("split", "--layout", layout, "--write");
    commit("Keep the map in several files", "2026-12-03T10:00:00Z");
  }
  const branches = {
    "status-b101": ["edit", "B-101", "--status", "merged", "--write"],
    "status-b103": ["edit", "B-103", "--status", "in-progress", "--write"],
    "add-b106": ["add", "--id", "B-106", "--title", "Story B-106", "--activity", "build", "--release", "mvp", "--write"],
    "add-b107": ["add", "--id", "B-107", "--title", "Story B-107", "--activity", "build", "--release", "mvp", "--write"],
  };
  for (const [branch, args] of Object.entries(branches)) {
    ok(["checkout", "-q", "-b", branch, "main"]);
    storyMap(...args);
    commit(`${branch.toUpperCase()}: change one story`, "2026-12-04T10:00:00Z");
  }
  const merged = {};
  let day = 5;
  for (const branch of Object.keys(branches)) merged[branch] = merge(branch, `2026-12-${String(day++).padStart(2, "0")}T10:00:00Z`);
  ok(["checkout", "-q", "main"]);
  return { ...repo, merged };
}

const eventsFor = (history, id) => history.events.filter(event => event.storyId === id).map(event => `${event.at.slice(0, 10)} ${event.from ?? "new"}→${event.to}`);

test("ESM-229: in one file, two pull requests that add stories clash, though status edits merge", async t => {
  const { merged } = await experiment(t, "single");
  assert.deepEqual(merged, { "status-b101": true, "status-b103": true, "add-b106": true, "add-b107": false });
});

test("ESM-229: one file per activity merges status edits in one activity, but two new stories in it still clash", async t => {
  const { root, merged } = await experiment(t, "activity");
  assert.deepEqual(merged, { "status-b101": true, "status-b103": true, "add-b106": true, "add-b107": false });
  assert.deepEqual((await readdir(join(root, "product/stories"))).sort(), ["build.yaml", "pay.yaml"]);
});

test("ESM-229: one file per story merges every pull request, and history dates each status change across the split", async t => {
  const { root, merged } = await experiment(t, "story");
  assert.deepEqual(merged, { "status-b101": true, "status-b103": true, "add-b106": true, "add-b107": true });
  const loaded = parseStoryMap(await readStoryMapSource(join(root, "product/story-map.yaml")));
  assert.deepEqual(loaded.stories.map(story => `${story.id} ${story.status}`), [
    "B-101 merged", "B-102 planned", "B-103 in-progress", "B-104 planned", "B-105 planned", "B-106 planned", "B-107 planned",
  ]);

  const history = await buildStoryMapHistory({ cwd: root, map: "product/story-map.yaml" });
  assert.deepEqual(history.skipped ?? [], []);
  // B-101 started before the split and was merged after it: both changes keep their dates.
  assert.deepEqual(eventsFor(history, "B-101"), ["2026-12-01 new→planned", "2026-12-02 planned→in-progress", "2026-12-05 in-progress→merged"]);
  assert.deepEqual(eventsFor(history, "B-103"), ["2026-12-01 new→planned", "2026-12-06 planned→in-progress"]);
  assert.deepEqual(eventsFor(history, "B-107"), ["2026-12-08 new→planned"]);
  // The split itself changes no story.
  assert.equal(history.events.filter(event => event.at.startsWith("2026-12-03")).length, 0);
  assert.equal(history.lastEdits.find(edit => edit.storyId === "B-102").at.slice(0, 10), "2026-12-01");
});

test("ESM-229: history and diff read the same map whichever layout each version used", async t => {
  const { root, ok, storyMap, commit } = await repository(t);
  commit("Add the map", "2026-12-01T10:00:00Z");
  storyMap("split", "--layout", "activity", "--write");
  commit("Split by activity", "2026-12-02T10:00:00Z");
  storyMap("edit", "B-102", "--status", "in-progress", "--write");
  commit("B-102: start", "2026-12-03T10:00:00Z");
  storyMap("split", "--layout", "story", "--write");
  commit("Split by story", "2026-12-04T10:00:00Z");
  storyMap("split", "--layout", "single", "--write");
  commit("Back to one file", "2026-12-05T10:00:00Z");
  assert.deepEqual(await readdir(join(root, "product/stories")).catch(() => []), []);
  const history = await buildStoryMapHistory({ cwd: root, map: "product/story-map.yaml" });
  assert.deepEqual(eventsFor(history, "B-102"), ["2026-12-01 new→planned", "2026-12-03 planned→in-progress"]);
  assert.equal(history.events.length, 6);
  const diff = spawnSync(process.execPath, [cli, "diff", "--format", "json", "HEAD~3"], { cwd: root, encoding: "utf8" });
  assert.equal(diff.status, 0, diff.stderr);
  assert.deepEqual(JSON.parse(diff.stdout).stories.updated.map(story => story.id), ["B-102"]);
  ok(["status", "--short"]);
});

test("ESM-229: validate points a problem in a split map at the story file and line", async t => {
  const { root, storyMap } = await repository(t);
  storyMap("split", "--layout", "story", "--write");
  const file = join(root, "product/stories/B-103.yaml");
  await writeFile(file, (await readFile(file, "utf8")).replace("status: planned", "status: unknown"));
  const result = spawnSync(process.execPath, [cli, "validate", "product/story-map.yaml"], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /product\/stories\/B-103\.yaml:5:9: .*status/);
});

test("ESM-229: the board's story panel saves a status into the story's own file", async t => {
  const { root, storyMap } = await repository(t);
  storyMap("split", "--layout", "story", "--write");
  const editor = createStoryMapEditServer({ map: join(root, "product/story-map.yaml"), authorize: () => true, enabled: true });
  const base = "http://localhost:3000";
  const page = await editor.read(new Request(`${base}/story-map`, { headers: { Host: "localhost:3000" } }));
  assert.equal(page.document.stories.length, 5);
  const before = await readFile(join(root, "product/story-map.yaml"), "utf8");
  const reply = await editor.handleRequest(new Request(`${base}${storyMapEditPath}`, {
    method: "POST",
    headers: { Host: "localhost:3000", Origin: base, "Content-Type": "application/json", "X-Story-Map-Token": page.editing.token },
    body: JSON.stringify({ revision: page.editing.revision, operations: [{ op: "status", id: "B-104", status: "in-progress" }] }),
  }));
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  assert.match(await readFile(join(root, "product/stories/B-104.yaml"), "utf8"), /^status: in-progress$/m);
  assert.equal(await readFile(join(root, "product/story-map.yaml"), "utf8"), before, "the root file is untouched");
});

test("ESM-229: a single-file map ignores an unrelated stories folder beside it", async t => {
  const { root, commit } = await repository(t);
  commit("Add the map", "2026-12-01T10:00:00Z");
  await mkdir(join(root, "product/stories"), { recursive: true });
  await writeFile(join(root, "product/stories/Button.stories.tsx"), "export default {};\n");
  commit("Add a Storybook story", "2026-12-02T10:00:00Z");
  const result = spawnSync(process.execPath, [cli, "versions", "--format", "json"], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).versions.map(version => version.subject), ["Add the map"]);
});

test("ESM-229: history skips a split version whose root still lists stories, and says why", async t => {
  const { root, commit } = await repository(t);
  commit("Add the map", "2026-12-01T10:00:00Z");
  const path = join(root, "product/story-map.yaml");
  await writeFile(path, (await readFile(path, "utf8")).replace("settings:\n", "settings:\n  storyFiles: story\n"));
  commit("Half-done split", "2026-12-02T10:00:00Z");
  await writeFile(path, fixture);
  commit("Undo it", "2026-12-03T10:00:00Z");
  const history = await buildStoryMapHistory({ cwd: root, map: "product/story-map.yaml" });
  assert.equal(history.skipped.length, 1);
  assert.match(history.skipped[0].reason, /still lists stories/);
  const at = spawnSync(process.execPath, [cli, "stories", "--at", "2026-12-02"], { cwd: root, encoding: "utf8" });
  assert.match(at.stderr, /not valid|still lists stories|nearest/i);
  assert.doesNotMatch(at.stderr, /is not a tag, branch or commit/);
});
