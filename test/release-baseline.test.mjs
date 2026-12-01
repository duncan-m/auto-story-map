import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { stringify } from "yaml";
import {
  baselineChangeKinds,
  checkStoryMap,
  diffStoryMaps,
  storyMapToJson,
  formatStoryMapDiff,
  getStoryMapForViewer,
  getStoryMapPage,
  parseStoryMap,
  parseStoryMapHistory,
  releaseBaseline,
} from "auto-story-map";
import { StoryMapBoard } from "auto-story-map/react";
import { baselineSinceText } from "../dist/release-baseline.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const engineer = { roles: ["engineer"] };
const customer = { roles: ["member"] };
const now = new Date("2026-11-09T12:00:00Z");
const c = n => `c${String(n).padStart(6, "0")}`;
const at = (day, hour = 10) => `2026-11-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00.000Z`;
const base = (storyId, n, day, extra = {}) => ({ storyId, at: at(day, extra.hour ?? 10), commit: c(n), ...(extra.pullRequest ? { pullRequest: extra.pullRequest } : {}) });

/** A map with the MVP and Next releases, and one story for each [id, release, status, estimate]. */
function mapOf(stories, releaseFields = {}) {
  const story = ([id, release, status, estimate]) => ({
    id,
    title: `Story ${id}`,
    activity: "build",
    release,
    status,
    ...(status === "cut" || status === "blocked" ? { statusReason: "Not needed now." } : {}),
    ...(estimate !== undefined ? { estimate } : {}),
    customer: { title: `Public ${id}` },
  });
  return parseStoryMap(stringify({
    version: 1,
    id: "baseline-demo",
    title: "Baseline demo",
    visibility: "all-users",
    customer: { title: "Roadmap" },
    activities: [{ id: "build", title: "Build", customer: { title: "Build" } }],
    releases: [
      { id: "mvp", title: "0.1.0: First release", customer: { title: "First" }, ...releaseFields.mvp },
      { id: "next", title: "0.2.0: Later work", customer: { title: "Later" }, ...releaseFields.next },
    ],
    stories: stories.map(story),
  }));
}

// The map today. E was added after the history file was made.
const today = [
  ["A", "mvp", "in-progress", 5],
  ["B", "mvp", "planned", 3],
  ["C", "mvp", "planned", 8],
  ["D", "mvp", "merged"],
  ["F", "next", "merged", 2],
  ["E", "mvp", "planned"],
];

/**
 * The first version, on 1 November, has A (3 points), B (no estimate) and F (merged, 2 points) in
 * the MVP, and C (5 points) in Next. On the baseline day, 3 November, A is re-estimated to 5, so the
 * MVP's baseline is A, B and F: 3 stories and 7 points. Then, one commit a day:
 * 4: C moves into the MVP. 5: B gets its first estimate, and D is added already merged with 2 points.
 * 6: A is cut, and F moves to Next. 7: A is reinstated, C is re-estimated to 8, and A starts.
 * 8: D loses its estimate.
 */
const history = parseStoryMapHistory({
  version: 1,
  generatedAt: at(8, 12),
  complete: true,
  firstVersion: { commit: c(1), at: at(1) },
  events: [
    { ...base("A", 1, 1), type: "added", to: "planned" },
    { ...base("B", 1, 1), type: "added", to: "planned" },
    { ...base("C", 1, 1), type: "added", to: "planned" },
    { ...base("F", 1, 1), type: "added", to: "merged" },
    { ...base("D", 5, 5, { pullRequest: 5 }), type: "added", to: "merged" },
    { ...base("A", 6, 6, { pullRequest: 6 }), type: "status", from: "planned", to: "cut", reason: "Not needed now." },
    { ...base("A", 7, 7, { pullRequest: 7 }), type: "status", from: "cut", to: "planned" },
    { ...base("A", 8, 7, { hour: 11 }), type: "status", from: "planned", to: "in-progress" },
  ],
  scopeEvents: [
    { ...base("A", 2, 3), type: "estimate", from: 3, to: 5 },
    { ...base("C", 4, 4, { pullRequest: 4 }), type: "release", from: "next", to: "mvp" },
    { ...base("B", 5, 5, { pullRequest: 5 }), type: "estimate", to: 3 },
    { ...base("A", 6, 6, { pullRequest: 6 }), type: "cut", from: "planned", reason: "Not needed now." },
    { ...base("F", 6, 6, { pullRequest: 6 }), type: "release", from: "mvp", to: "next" },
    { ...base("A", 7, 7, { pullRequest: 7 }), type: "reinstated", to: "planned" },
    { ...base("C", 7, 7, { pullRequest: 7 }), type: "estimate", from: 5, to: 8 },
    { ...base("D", 9, 8), type: "estimate", from: 2 },
  ],
});

const stories = mapOf(today).stories;
const brief = change => [change.storyId, change.kind, change.scope.stories, change.scope.points, ...(change.release ? [change.release] : []), ...(change.reinstated ? ["reinstated"] : []), ...(change.alreadyComplete ? ["already complete"] : [])];

/** The baseline plus every change equals today, in stories, points and estimated stories. */
function assertAddsUp(result) {
  for (const unit of ["stories", "points", "estimated"]) {
    const sum = result.changes.reduce((total, change) => total + change.scope[unit], result.scope[unit]);
    assert.equal(sum, result.today[unit], `the baseline plus the changes is today's ${unit}`);
    const byKind = baselineChangeKinds.reduce((total, kind) => total + result.totals[kind][unit], result.scope[unit]);
    assert.equal(byKind, result.today[unit], `the totals by kind add up in ${unit}`);
  }
}

test("ESM-136: the baseline is the scope at the end of its UTC day, and each change since adds up to today", () => {
  const result = releaseBaseline(stories, history, "mvp", "2026-11-03", { now });
  assert.equal(result.gap, undefined);
  assert.equal(result.end, "2026-11-04T00:00:00.000Z");
  // A's re-estimate on the baseline day is part of the baseline, not a change.
  assert.deepEqual(result.scope, { stories: 3, points: 7, estimated: 2, storyIds: ["A", "B", "F"] });
  assert.deepEqual(result.today, { stories: 4, points: 16, estimated: 3, storyIds: ["A", "B", "C", "D"] });
  assert.deepEqual(result.changes.map(brief), [
    ["D", "estimate-removed", 0, -2],
    ["A", "added", 1, 5, "reinstated"],
    ["C", "re-estimated", 0, 3],
    ["A", "cut", -1, -5],
    ["F", "moved-out", -1, -2, "next"],
    ["B", "estimated-later", 0, 3],
    ["D", "added", 1, 2, "already complete"],
    ["C", "moved-in", 1, 5, "next"],
  ]);
  // A starting is a status change on the way to delivery, not a scope change.
  assert.ok(!result.changes.some(change => change.commit === c(8)));
  assert.equal(result.changes.find(change => change.storyId === "C" && change.kind === "moved-in").pullRequest, 4);
  assertAddsUp(result);
  assert.deepEqual(result.totals["estimated-later"], { count: 1, stories: 0, points: 3, estimated: 1 });
  // E is in the map but not in the history, so it is in no count.
  assert.deepEqual(result.undated, ["E"]);
  assert.equal(baselineSinceText(result.totals), "2 added, 1 moved in, 1 moved out, 1 cut; +5 points with them, +3 re-estimated, +3 estimated later, −2 with estimates removed");
});

test("ESM-136: a move shows on both releases, and a story that moves in and out again nets to zero", () => {
  const next = releaseBaseline(stories, history, "next", "2026-11-03", { now });
  assert.deepEqual(next.scope.storyIds, ["C"]);
  assert.deepEqual(next.changes.map(brief), [["F", "moved-in", 1, 2, "mvp", "already complete"], ["C", "moved-out", -1, -5, "mvp"]]);
  assertAddsUp(next);

  // C moves into the MVP on the 4th and back out on the 6th.
  const bounced = parseStoryMapHistory({ ...history, scopeEvents: [...history.scopeEvents, { ...base("C", 10, 6), type: "release", from: "mvp", to: "next" }] });
  const result = releaseBaseline(mapOf(today.map(story => story[0] === "C" ? ["C", "next", "planned", 8] : story)).stories, bounced, "mvp", "2026-11-03", { now });
  const moves = result.changes.filter(change => change.storyId === "C" && change.kind.startsWith("moved"));
  assert.deepEqual(moves.map(brief), [["C", "moved-out", -1, -5, "next"], ["C", "moved-in", 1, 5, "next"]]);
  assert.equal(moves.reduce((sum, change) => sum + change.scope.stories, 0), 0);
  assertAddsUp(result);
});

test("ESM-136: with no history, a baseline before or after the history, or one after today, there are no counts", () => {
  const counts = result => [result.gap, result.scope, result.today, result.totals, result.changes.length];
  assert.deepEqual(counts(releaseBaseline(stories, null, "mvp", "2026-11-03", { now })), ["no-history", undefined, undefined, undefined, 0]);
  assert.equal(releaseBaseline(stories, undefined, "mvp", "2026-11-20", { now }).gap, "future");
  assert.deepEqual(counts(releaseBaseline(stories, history, "mvp", "2026-10-31", { now })), ["before-history", undefined, undefined, undefined, 0]);
  assert.equal(releaseBaseline(stories, history, "mvp", "2026-10-31", { now }).knownFrom, at(1));
  // The history starts during 1 November, so the end of that day is known.
  assert.deepEqual(releaseBaseline(stories, history, "mvp", "2026-11-01", { now }).scope.storyIds, ["A", "B", "F"]);
  // The history file was made on the 8th, so the 9th is not in it yet.
  assert.equal(releaseBaseline(stories, history, "mvp", "2026-11-09", { now }).gap, "after-history");
  assert.equal(releaseBaseline(stories, history, "mvp", "2026-11-10", { now }).gap, "future");
  // A baseline dated today counts changes until midnight UTC.
  const fresh = parseStoryMapHistory({ ...history, generatedAt: at(9, 11) });
  const dated = releaseBaseline(stories, fresh, "mvp", "2026-11-09", { now });
  assert.equal(dated.gap, undefined);
  assert.deepEqual(dated.changes, []);
  assert.deepEqual(dated.scope, dated.today);
  assert.throws(() => releaseBaseline(stories, history, "mvp", "3 November"), /not a calendar date/);
});

test("ESM-136: baselineDate is an optional UTC calendar date, and customers never receive it", async () => {
  const map = mapOf(today, { mvp: { baselineDate: "2026-11-03" } });
  assert.equal(map.releases[0].baselineDate, "2026-11-03");
  // YAML reads an unquoted date as text, as the guide's example writes it.
  const yaml = stringify(map).replace("baselineDate: \"2026-11-03\"", "baselineDate: 2026-11-03");
  assert.equal(parseStoryMap(yaml).releases[0].baselineDate, "2026-11-03");
  for (const date of ["2026-02-30", "2026-11-3", "3 Nov 2026"]) {
    const invalid = await checkStoryMap(stringify({ ...map, releases: [{ ...map.releases[0], baselineDate: date }, map.releases[1]] }));
    assert.ok(invalid.issues.some(issue => issue.severity === "error" && issue.path.join(".") === "releases.0.baselineDate"), `${date} is refused`);
  }

  const internal = getStoryMapForViewer(map, engineer, { history, now });
  assert.deepEqual(internal.releases[0].baseline.scope.storyIds, ["A", "B", "F"]);
  assert.equal(internal.releases[1].baseline, undefined);
  const outside = getStoryMapForViewer(map, customer, { history, now });
  assert.equal(outside.audience, "all-users");
  assert.doesNotMatch(JSON.stringify(outside), /baseline|2026-11-03/);
});

test("ESM-136: a baseline set, moved or removed is a change that needs a person", () => {
  const before = mapOf(today);
  const set = mapOf(today, { mvp: { baselineDate: "2026-11-03" } });
  const moved = mapOf(today, { mvp: { baselineDate: "2026-11-05" } });
  const rows = diff => diff.needsPerson.map(change => [change.rule, change.itemType, change.itemId, change.change]);
  assert.deepEqual(rows(diffStoryMaps(before, set)), [["baseline-changed", "release", "mvp", "none → 2026-11-03"]]);
  assert.deepEqual(rows(diffStoryMaps(set, moved)), [["baseline-changed", "release", "mvp", "2026-11-03 → 2026-11-05"]]);
  assert.deepEqual(rows(diffStoryMaps(moved, before)), [["baseline-changed", "release", "mvp", "2026-11-05 → none"]]);
  const markdown = formatStoryMapDiff(diffStoryMaps(before, set));
  assert.match(markdown, /- \*\*Baseline:\*\* release `mvp` 0.1.0: First release: none → 2026-11-03 \(`baseline-changed`\)/);
  assert.match(markdown, /- `mvp` 0.1.0: First release: baseline none → 2026-11-03/);
  assert.deepEqual(diffStoryMaps(set, set).needsPerson, []);
});

/** A scratch repository holding the map and the history file. */
async function scratch(t, map) {
  const root = await mkdtemp(join(tmpdir(), "story-map-baseline-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "product"));
  await writeFile(join(root, "product/story-map.yaml"), map);
  await writeFile(join(root, "history.json"), JSON.stringify(history));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" });
  return { run, read: () => readFile(join(root, "product/story-map.yaml"), "utf8") };
}

test("ESM-136: story-map release-baseline sets the date as a dry run first, and says so when the date is today", async t => {
  const source = stringify(mapOf(today));
  const { run, read } = await scratch(t, source);
  const dry = run("release-baseline", "mvp", "--date", "2026-11-03");
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /\+ {4}baselineDate: 2026-11-03/);
  assert.match(dry.stdout, /\*\*Baseline:\*\* release `mvp`/);
  assert.equal(await read(), source, "a dry run writes nothing");

  const written = run("release-baseline", "mvp", "--date", "2026-11-03", "--write");
  assert.equal(written.status, 0, written.stderr);
  // It goes after the release's notes and impact, before its customer copy.
  assert.match(await read(), /title: "0\.1\.0: First release"\n {4}baselineDate: 2026-11-03\n {4}customer:/);
  assert.equal(parseStoryMap(await read()).releases[0].baselineDate, "2026-11-03");
  // Setting the same date again changes nothing.
  const same = run("release-baseline", "mvp", "--date", "2026-11-03");
  assert.equal(same.status, 0, same.stderr);
  assert.match(same.stderr, /^Nothing to change: the map already says this\./);

  const todayUtc = new Date().toISOString().slice(0, 10);
  const plain = run("release-baseline", "next");
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, new RegExp(`baselineDate: ${todayUtc}`));
  assert.match(plain.stderr, new RegExp(`note: the baseline is the scope at the end of ${todayUtc} UTC, so changes later today still join it\\. If the scope was agreed earlier, use --date \\d{4}-\\d{2}-\\d{2}\\.`));

  assert.equal(run("release-baseline", "nope", "--date", "2026-11-03").status, 1);
  assert.match(run("release-baseline", "mvp", "--date", "2026-02-30").stderr, /calendar date/);
  assert.equal(run("release-baseline").status, 2);
  assert.match(run("help", "release-baseline").stdout, /Only a person sets it/);
});

test("ESM-136: story-map releases --history prints the baseline, the net change and each change, in text and JSON", async t => {
  const { run } = await scratch(t, stringify(mapOf(today, { mvp: { baselineDate: "2026-11-03" }, next: { baselineDate: "2026-10-20" } })));
  const text = run("releases", "mvp", "next", "--history", "history.json");
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /  Baseline: 2026-11-03: 3 stories, 7 points, 1 without an estimate\n {4}Since: {2}2 added, 1 moved in, 1 moved out, 1 cut; \+5 points with them, \+3 re-estimated, \+3 estimated later, −2 with estimates removed\n {4}Today: {2}4 stories, 16 points, 1 without an estimate\n {4}Changes, newest first:\n/);
  assert.match(text.stdout, / {6}2026-11-04 {2}C {2}Moved in from next \(0.2.0: Later work\) {2}\+5 {2}#4\n/);
  assert.match(text.stdout, / {6}2026-11-07 {2}A {2}Added \(reinstated\) {2}\+5 {2}#7\n/);
  assert.match(text.stdout, / {6}2026-11-08 {2}D {2}Estimate removed {2}−2 {2}c000009\n/);
  assert.match(text.stdout, /Not in the history: E\./);
  assert.match(text.stdout, /  Baseline: 2026-10-20\. Scope on the baseline date is unknown: the history starts on 2026-11-01\./);

  const json = JSON.parse(run("releases", "mvp", "--history", "history.json", "--format", "json").stdout);
  const [release] = json.releases;
  assert.equal(release.baseline.date, "2026-11-03");
  assert.deepEqual([release.baseline.scope.stories, release.baseline.today.points, release.baseline.changes.length], [3, 16, 8]);
  // Without a history file, the date shows and the scope is unknown.
  assert.match(run("releases", "mvp").stdout, /Baseline: 2026-11-03\. Pass --history <file> to compare its scope with today\./);
});

function render(map, params, options = {}) {
  return renderToStaticMarkup(createElement(StoryMapBoard, {
    map: getStoryMapPage(map, engineer, { history, searchParams: new URLSearchParams(params), now }),
    now,
    timeZone: "UTC",
    preservedParams: { view: "internal" },
    repositoryUrl: "https://github.com/example/product",
    ...options,
  }));
}

test("ESM-224: the release panel has one baseline line linking to Release progress, or says how to set one", () => {
  const html = render(mapOf(today, { mvp: { baselineDate: "2026-11-03" } }), "");
  assert.match(html, /<p class="esm-release-baseline"><strong>Baseline 3 Nov 2026:<\/strong> 3 stories, 7 points, 1 without an estimate\. Since: 2 added, 1 moved in, 1 moved out, 1 cut; \+5 points with them, \+3 re-estimated, \+3 estimated later, −2 with estimates removed\. <a href="\?view=analytics&amp;show=release&amp;release=mvp">Open Release progress in Analytics<\/a><\/p>/);
  assert.match(html, /<p class="esm-release-baseline esm-release-baseline-none">No baseline\. When the team agrees this release&#x27;s scope, a person sets one in a pull request with <code>story-map release-baseline next<\/code>\.<\/p>/);

  const unknown = render(mapOf(today, { mvp: { baselineDate: "2026-10-20" } }), "");
  assert.match(unknown, /<strong>Baseline 20 Oct 2026:<\/strong> Scope on the baseline date is unknown: the history starts on 1 Nov 2026\./);
  // Customers never see it.
  const outside = renderToStaticMarkup(createElement(StoryMapBoard, { map: getStoryMapPage(mapOf(today, { mvp: { baselineDate: "2026-11-03" } }), customer, { history, now }), now }));
  assert.doesNotMatch(outside, /baseline|Baseline/);
});

test("ESM-224: Release progress draws the baseline as a tile, a dashed line and a sentence, and old Scope links open it", () => {
  const map = mapOf(today, { mvp: { baselineDate: "2026-11-03" } });
  const html = render(map, "view=analytics&show=scope&release=mvp");
  // Four view tabs, with no Scope tab, and Release progress open.
  assert.match(html, /<nav class="esm-analytics-views" aria-label="Analytics views"><a class="esm-analytics-view" href="\?view=analytics&amp;release=mvp">Delivered<\/a><a class="esm-analytics-view" href="\?view=analytics&amp;show=release&amp;release=mvp" aria-current="page">Release progress<\/a><a class="esm-analytics-view" href="\?view=analytics&amp;show=lead&amp;release=mvp">Lead time<\/a><a class="esm-analytics-view" href="\?view=analytics&amp;show=flow&amp;release=mvp">Flow<\/a><\/nav>/);
  assert.doesNotMatch(html, /Scope since baseline|show=scope/);
  assert.match(html, /<h3>Release progress<\/h3><p class="esm-analytics-intro">[^<]* The dashed line is the scope the team agreed, so anything above it arrived later\.<\/p>/);
  assert.match(html, /<strong>In 0.1.0:<\/strong> it grew from 3 stories to 4 stories, and 1 is merged\. That is 1 story above its baseline of 3 stories on 3 Nov\.<\/p>/);
  assert.match(html, /<dl class="esm-analytics-totals esm-burn-tiles-4"><div class="esm-analytics-total esm-burn-base-tile"><dt>Baseline<\/dt><dd>3<small>agreed on 3 Nov<\/small><\/dd><\/div><div class="esm-analytics-total"><dt>Scope<\/dt>/);
  // The line starts on the baseline day, the chart's third, at 3 stories, and the key names it.
  assert.match(html, /<g class="esm-burn-base"><line x1="208" x2="700" y1="125" y2="125"><\/line><text x="696" y="141">Baseline, 3 Nov<\/text><\/g>/);
  assert.match(html, /<span class="esm-burn-key-base"><i><\/i>Baseline<\/span>/);
  // In points, the tile and sentence count the baseline's 7 points.
  const points = render(map, "view=analytics&show=release&release=mvp&measure=points");
  assert.match(points, /<dt>Baseline<\/dt><dd>7<small>points agreed on 3 Nov<\/small>/);
  assert.match(points, /That is 9 points above its baseline of 7 points on 3 Nov\./);
  // Burn-down shows the work left, so it keeps the tile but draws no baseline line.
  const down = render(map, "view=analytics&show=release&release=mvp&burn=down");
  assert.match(down, /<dl class="esm-analytics-totals esm-burn-tiles-3"><div class="esm-analytics-total esm-burn-base-tile"><dt>Baseline<\/dt><dd>3</);
  assert.doesNotMatch(down, /esm-burn-base"|esm-burn-key-base|dashed line/);
});

test("ESM-224: the Baseline tile says how to set one, or why the scope then is unknown", () => {
  const none = render(mapOf(today, { mvp: { baselineDate: "2026-11-03" } }), "view=analytics&show=release&release=next");
  assert.match(none, /<div class="esm-analytics-total esm-burn-base-tile"><dt>Baseline<\/dt><dd>—<small>none set\. A person sets one with <code>story-map release-baseline next<\/code><\/small><\/dd><\/div>/);
  assert.doesNotMatch(none, /esm-burn-base"|baseline of/);
  const future = render(mapOf(today, { mvp: { baselineDate: "2026-12-01" } }), "view=analytics&show=release&release=mvp");
  assert.match(future, /<dt>Baseline<\/dt><dd>—<small>set for 1 Dec, after today<\/small>/);
  const unknown = render(mapOf(today, { mvp: { baselineDate: "2026-10-20" } }), "view=analytics&show=release&release=mvp");
  assert.match(unknown, /<dt>Baseline<\/dt><dd>—<small>scope on 20 Oct is not in the history<\/small>/);
  assert.doesNotMatch(unknown, /esm-burn-base"|The dashed line/);
});

test("ESM-136: the JSON export carries each release's baseline with a note, and only when the history was made", () => {
  const view = getStoryMapForViewer(mapOf(today, { mvp: { baselineDate: "2026-11-03" } }), engineer, { history, now });
  const exported = JSON.parse(storyMapToJson(view, { exportedAt: now }));
  // The export is not a copy of the history file, so its scope events stay out of the provenance.
  assert.deepEqual(exported.provenance.history, { generatedAt: history.generatedAt, complete: true });
  assert.equal(exported.releases.find(release => release.id === "mvp").baseline.scope.points, 7);
  assert.ok(exported.completeness.notes.some(note => /baseline is its scope at the end of its baselineDate/.test(note)));
});
