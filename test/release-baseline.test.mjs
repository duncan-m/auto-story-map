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

test("ESM-136: the release panel has one baseline line linking to the Scope view, or says how to set one", () => {
  const html = render(mapOf(today, { mvp: { baselineDate: "2026-11-03" } }), "");
  assert.match(html, /<p class="esm-release-baseline"><strong>Baseline 3 Nov 2026:<\/strong> 3 stories, 7 points, 1 without an estimate\. Since: 2 added, 1 moved in, 1 moved out, 1 cut; \+5 points with them, \+3 re-estimated, \+3 estimated later, −2 with estimates removed\. <a href="\?view=analytics&amp;show=scope&amp;release=mvp">Open the Scope view in Analytics<\/a><\/p>/);
  assert.match(html, /<p class="esm-release-baseline esm-release-baseline-none">No baseline\. When the team agrees this release&#x27;s scope, a person sets one in a pull request with <code>story-map release-baseline next<\/code>\.<\/p>/);

  const unknown = render(mapOf(today, { mvp: { baselineDate: "2026-10-20" } }), "");
  assert.match(unknown, /<strong>Baseline 20 Oct 2026:<\/strong> Scope on the baseline date is unknown: the history starts on 1 Nov 2026\./);
  // Customers never see it.
  const outside = renderToStaticMarkup(createElement(StoryMapBoard, { map: getStoryMapPage(mapOf(today, { mvp: { baselineDate: "2026-11-03" } }), customer, { history, now }), now }));
  assert.doesNotMatch(outside, /baseline|Baseline/);
});

test("ESM-136: the Scope view shows four tiles, the points line, a chart against the baseline and each change with its pull request", () => {
  const map = mapOf(today, { mvp: { baselineDate: "2026-11-03" } });
  const html = render(map, "view=analytics&show=scope&release=mvp");
  assert.match(html, /<a class="esm-analytics-view" href="[^"]*show=scope[^"]*" aria-current="page">Scope<\/a>/);
  // The Scope view has a release menu with no "All releases", and no other menus.
  assert.match(html, /<select class="esm-select" name="release" aria-label="Release"[^>]*><option value="mvp" selected="">0.1.0: First release<\/option><option value="next">0.2.0: Later work<\/option><\/select><button/);
  assert.match(html, /<h3>Scope since baseline<\/h3><p class="esm-analytics-intro">The dashed line is the scope the team agreed on the baseline date\. Anything above it arrived later, so the release grew rather than slowed\.<\/p>/);
  assert.match(html, /<p class="esm-analytics-finding"><strong>In 0.1.0:<\/strong> it grew from 3 stories to 4, with 2 added, 1 moved in and 2 moved out or cut\.<\/p>/);
  assert.match(html, /<dt>Baseline, 3 Nov<\/dt><dd>3<small>stories, 7 points<\/small><\/dd>/);
  assert.match(html, /<dt>Grew by<\/dt><dd>\+3<small>stories: 2 added, 1 moved in<\/small><\/dd>/);
  assert.match(html, /<dt>Shrank by<\/dt><dd>2<small>stories: 1 moved out, 1 cut<\/small><\/dd>/);
  assert.match(html, /<dt>Today<\/dt><dd>4<small>stories, 16 points<\/small><\/dd>/);
  assert.match(html, /Points: 7 at the baseline, \+5 with stories that came or went, \+3 re-estimated, \+3 estimated later, −2 with estimates removed, so 16 today\. 1 story has no estimate, so it counts in stories only\./);
  assert.match(html, /<svg class="esm-scope-chart" viewBox="0 0 1000 200" role="img" aria-label="Scope by day since the baseline: 3 stories on 3 Nov, 4 by 8 Nov\.">/);
  assert.match(html, /<line class="esm-scope-base"/);
  assert.match(html, /<caption class="esm-visually-hidden" id="[^"]+-scope-caption">Changes to the scope of 0.1.0 since its baseline on 3 Nov 2026, newest first<\/caption>/);
  assert.match(html, /<tr><td>4 Nov<\/td><th scope="row" class="esm-analytics-story"><a href="\?view=internal&amp;story=C#esm-story-C"><span class="esm-card-id">C<\/span>Story C<\/a><\/th><td class="esm-analytics-note"><span class="esm-scope-kind" data-kind="moved-in">Moved in<\/span><span class="esm-analytics-cov">from 0.2.0<\/span><\/td><td>\+1<\/td><td>\+5<\/td><td><a href="https:\/\/github\.com\/example\/product\/pull\/4">#4<\/a><\/td><\/tr>/);
  assert.match(html, /<span class="esm-scope-kind" data-kind="added">Added, reinstated<\/span>/);
  assert.match(html, /<span class="esm-scope-kind" data-kind="added">Added<\/span><span class="esm-analytics-cov">already merged<\/span>/);
  // A change with no pull request links to its commit.
  assert.match(html, /<a href="https:\/\/github\.com\/example\/product\/commit\/c000009">c000009<\/a>/);
  // 8 changes fit without Show more.
  assert.doesNotMatch(html, /Show \d+ more change/);
  assert.match(html, /History known from 1 Nov 2026, up to 8 Nov 2026, 12:00 UTC\. The baseline is the scope at the end of 3 Nov 2026, UTC\..*1 story in 0.1.0 is not in the history yet, so it is in no count: E\./);
  // Links go to pull requests and commits, never to people.
  const view = html.slice(html.indexOf("<h3>Scope since baseline</h3>"), html.indexOf("esm-analytics-coverage"));
  assert.doesNotMatch(view, /Alex|Morgan|esm-history-by/);
});

test("ESM-136: the Scope view lists 8 changes and the rest behind Show more, and explains a missing or unknown baseline", () => {
  const extra = Array.from({ length: 4 }, (_, index) => `G${index}`);
  const map = mapOf([...today, ...extra.map(id => [id, "mvp", "planned", 1])], { mvp: { baselineDate: "2026-11-03" } });
  const more = parseStoryMapHistory({ ...history, events: [...history.events, ...extra.map((id, index) => ({ ...base(id, 20 + index, 5), type: "added", to: "planned" }))] });
  const html = renderToStaticMarkup(createElement(StoryMapBoard, {
    map: getStoryMapPage(map, engineer, { history: more, searchParams: new URLSearchParams("view=analytics&show=scope"), now }),
    now,
    timeZone: "UTC",
    preservedParams: { view: "internal" },
  }));
  // With no release chosen, the view opens the first release with a baseline.
  assert.match(html, /<option value="mvp" selected="">/);
  assert.match(html, /<summary>Show 4 more changes<\/summary>/);
  assert.match(html, /Changes 9 to 12 to the scope of 0.1.0, continued/);
  // Without a repository URL, the pull request is plain text.
  assert.match(html, /<td>#4<\/td>/);

  assert.match(render(map, "view=analytics&show=scope&release=next"), /<p class="esm-analytics-finding"><strong>0.2.0 has no baseline\.<\/strong> When the team agrees its scope, a person sets one in a pull request with <code>story-map release-baseline next<\/code>\.<\/p>/);
  const future = render(mapOf(today, { mvp: { baselineDate: "2026-12-01" } }), "view=analytics&show=scope&release=mvp");
  assert.match(future, /<strong>Baseline 1 Dec 2026:<\/strong> The baseline is after today, so there is nothing to compare yet\./);
  assert.doesNotMatch(future, /esm-analytics-totals/);
});

test("ESM-136: the JSON export carries each release's baseline with a note, and only when the history was made", () => {
  const view = getStoryMapForViewer(mapOf(today, { mvp: { baselineDate: "2026-11-03" } }), engineer, { history, now });
  const exported = JSON.parse(storyMapToJson(view, { exportedAt: now }));
  // The export is not a copy of the history file, so its scope events stay out of the provenance.
  assert.deepEqual(exported.provenance.history, { generatedAt: history.generatedAt, complete: true });
  assert.equal(exported.releases.find(release => release.id === "mvp").baseline.scope.points, 7);
  assert.ok(exported.completeness.notes.some(note => /baseline is its scope at the end of its baselineDate/.test(note)));
});
