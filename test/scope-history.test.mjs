import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { stringify } from "yaml";
import {
  parseStoryMap,
  parseStoryMapHistory,
  releaseScopeAt,
  releaseScopeSeries,
  releaseScopeSeriesMaxDays,
  storyStateAt,
  storyTimelines,
} from "auto-story-map";
import { buildStoryMapHistory } from "../dist/history-git.js";

const c = n => `c${String(n).padStart(6, "0")}`;
const at = (day, hour = 10) => `2026-11-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00.000Z`;
const base = (storyId, n, day, extra = {}) => ({ storyId, at: at(day), commit: c(n), ...extra });

// The map today. E was added after the history file was made.
const stories = [
  { id: "A", release: "mvp", status: "in-progress", estimate: 5 },
  { id: "B", release: "mvp", status: "merged", estimate: 2 },
  { id: "C", release: "mvp", status: "planned", estimate: 5 },
  { id: "D", release: "next", status: "merged", estimate: 2 },
  { id: "E", release: "mvp", status: "planned" },
];

/**
 * The first version, on 1 November, has A (planned, 3 points) and B (merged, no estimate) in the
 * MVP and C (planned, 5 points) in the next release. Then, one commit a day:
 * 2: A is re-estimated to 5 and started. 3: D is added already merged, and C moves into the MVP.
 * 4: A is merged, and B gets its first estimate after it was merged. 5: C is cut, and A reopened.
 * 6: C is reinstated, and D moves to the next release.
 */
const history = parseStoryMapHistory({
  version: 1,
  generatedAt: at(6, 12),
  complete: true,
  firstVersion: { commit: c(1), at: at(1) },
  events: [
    { ...base("A", 1, 1), type: "added", to: "planned" },
    { ...base("B", 1, 1), type: "added", to: "merged" },
    { ...base("C", 1, 1), type: "added", to: "planned" },
    { ...base("A", 2, 2, { pullRequest: 2 }), type: "status", from: "planned", to: "in-progress" },
    { ...base("D", 3, 3, { pullRequest: 3 }), type: "added", to: "merged" },
    { ...base("A", 4, 4), type: "status", from: "in-progress", to: "merged" },
    { ...base("A", 5, 5), type: "status", from: "merged", to: "in-progress" },
    { ...base("C", 5, 5), type: "status", from: "planned", to: "cut", reason: "Not needed now." },
    { ...base("C", 6, 6), type: "status", from: "cut", to: "planned" },
  ],
  scopeEvents: [
    { ...base("A", 2, 2, { pullRequest: 2 }), type: "estimate", from: 3, to: 5 },
    { ...base("C", 3, 3, { pullRequest: 3 }), type: "release", from: "next", to: "mvp" },
    { ...base("B", 4, 4), type: "estimate", to: 2 },
    { ...base("C", 5, 5), type: "cut", from: "planned", reason: "Not needed now." },
    { ...base("C", 6, 6), type: "reinstated", to: "planned" },
    { ...base("D", 6, 6), type: "release", from: "mvp", to: "next" },
  ],
});

const totals = ({ stories, points, estimated, storyIds }) => [stories, points, estimated, storyIds.join(",")];
const brief = change => [change.storyId, change.kind, ...(change.release ? [change.release] : []), ...(change.alreadyComplete ? ["already complete"] : []), ...(change.start ? ["start"] : [])];
const plus = (a, b) => ({ stories: a.stories + b.stories, points: a.points + b.points, estimated: a.estimated + b.estimated });
const counts = ({ stories, points, estimated }) => ({ stories, points, estimated });

/** Checks the invariants on every known day: remaining is scope minus completed, and each day's changes explain the difference from the day before. */
function assertInvariants(series) {
  let before;
  for (const day of series.days) {
    if (!day.snapshot) {
      assert.deepEqual(day.changes, [], `${day.date} is not known, so it lists no changes`);
      before = undefined;
      continue;
    }
    const { scope, completed, remaining } = day.snapshot;
    for (const unit of ["stories", "points", "estimated"]) {
      assert.equal(remaining[unit], scope[unit] - completed[unit], `${day.date}: remaining ${unit}`);
    }
    if (before) {
      const change = day.changes.reduce((sum, item) => ({ scope: plus(sum.scope, item.scope), completed: plus(sum.completed, item.completed) }),
        { scope: { stories: 0, points: 0, estimated: 0 }, completed: { stories: 0, points: 0, estimated: 0 } });
      assert.deepEqual(plus(counts(before.scope), change.scope), counts(scope), `${day.date}: scope changes add up`);
      assert.deepEqual(plus(counts(before.completed), change.completed), counts(completed), `${day.date}: completion changes add up`);
    }
    for (const item of day.changes) {
      // Only completion changes, and stories that arrive or leave already complete, change completed stories.
      if (item.completed.stories !== 0 && !["completed", "reopened"].includes(item.kind)) {
        assert.ok(item.alreadyComplete || item.kind === "moved-out" || item.kind === "cut", `${day.date}: ${item.kind} is not delivery`);
      }
    }
    before = day.snapshot;
  }
}

test("ESM-131: a release's daily scope, completed and remaining work use each story's values at the time", () => {
  const series = releaseScopeSeries(stories, history, { release: "mvp", from: "2026-10-31", now: new Date(at(8)) });
  assert.equal(series.milestone, "merged");
  assert.deepEqual(series.days.map(day => [day.date, day.unknown ?? "known"]), [
    ["2026-10-31", "before-history"],
    ["2026-11-01", "known"], ["2026-11-02", "known"], ["2026-11-03", "known"],
    ["2026-11-04", "known"], ["2026-11-05", "known"], ["2026-11-06", "known"],
    ["2026-11-07", "after-history"], ["2026-11-08", "after-history"],
  ]);
  const known = series.days.filter(day => day.snapshot);
  assert.deepEqual(known.map(day => [day.date, totals(day.snapshot.scope), totals(day.snapshot.completed), totals(day.snapshot.remaining)]), [
    ["2026-11-01", [2, 3, 1, "A,B"], [1, 0, 0, "B"], [1, 3, 1, "A"]],
    ["2026-11-02", [2, 5, 1, "A,B"], [1, 0, 0, "B"], [1, 5, 1, "A"]],
    ["2026-11-03", [4, 12, 3, "A,B,C,D"], [2, 2, 1, "B,D"], [2, 10, 2, "A,C"]],
    // B's estimate, added after it was merged, joins scope and completed alike, so remaining is unchanged by it.
    ["2026-11-04", [4, 14, 4, "A,B,C,D"], [3, 9, 3, "A,B,D"], [1, 5, 1, "C"]],
    ["2026-11-05", [3, 9, 3, "A,B,D"], [2, 4, 2, "B,D"], [1, 5, 1, "A"]],
    ["2026-11-06", [3, 12, 3, "A,B,C"], [1, 2, 1, "B"], [2, 10, 2, "A,C"]],
  ]);
  assert.deepEqual(known.map(day => [day.date, day.changes.map(brief)]), [
    ["2026-11-01", [["A", "added", "start"], ["B", "added", "already complete", "start"]]],
    ["2026-11-02", [["A", "re-estimated"]]],
    ["2026-11-03", [["C", "moved-in", "next"], ["D", "added", "already complete"]]],
    ["2026-11-04", [["A", "completed"], ["B", "estimated"]]],
    ["2026-11-05", [["A", "reopened"], ["C", "cut"]]],
    ["2026-11-06", [["C", "reinstated"], ["D", "moved-out", "next"]]],
  ]);
  const estimated = known[3].changes.find(change => change.kind === "estimated");
  assert.deepEqual([estimated.scope, estimated.completed], [{ stories: 0, points: 2, estimated: 1 }, { stories: 0, points: 2, estimated: 1 }]);
  assert.equal(known[1].changes[0].pullRequest, 2);
  assert.equal(known[1].changes[0].commit, c(2));
  assert.deepEqual(series.undated, ["E"]);
  assert.equal(series.firstStoryAt, at(1));
  assert.equal(series.knownFrom, at(1));
  assert.equal(series.complete, true);
  assert.equal(series.valuesAtTheTime, true);
  assert.equal(series.skippedVersions, 0);
  assertInvariants(series);
});

test("ESM-131: a story that moved keeps its earlier work in its old release, and the other release sees the move", () => {
  const series = releaseScopeSeries(stories, history, { release: "next", to: "2026-11-06" });
  // From the day the release first had a story, which is the history's first day.
  assert.equal(series.days[0].date, "2026-11-01");
  assert.deepEqual(series.days.map(day => [day.date, totals(day.snapshot.scope), totals(day.snapshot.completed)]), [
    ["2026-11-01", [1, 5, 1, "C"], [0, 0, 0, ""]],
    ["2026-11-02", [1, 5, 1, "C"], [0, 0, 0, ""]],
    ["2026-11-03", [0, 0, 0, ""], [0, 0, 0, ""]],
    ["2026-11-04", [0, 0, 0, ""], [0, 0, 0, ""]],
    ["2026-11-05", [0, 0, 0, ""], [0, 0, 0, ""]],
    ["2026-11-06", [1, 2, 1, "D"], [1, 2, 1, "D"]],
  ]);
  assert.deepEqual(series.days[2].changes.map(brief), [["C", "moved-out", "mvp"]]);
  assert.deepEqual(series.days[5].changes.map(brief), [["D", "moved-in", "mvp", "already complete"]]);
  assert.deepEqual(series.undated, []);
  assertInvariants(series);
});

test("ESM-131: the shipped milestone counts only shipped stories as completed", () => {
  const series = releaseScopeSeries(stories, history, { release: "mvp", milestone: "shipped", from: "2026-11-01", to: "2026-11-06" });
  assert.equal(series.milestone, "shipped");
  for (const day of series.days) {
    assert.equal(day.snapshot.completed.stories, 0);
    assert.equal(day.snapshot.remaining.stories, day.snapshot.scope.stories);
    assert.ok(day.changes.every(change => !["completed", "reopened"].includes(change.kind) && !change.alreadyComplete));
  }
  assertInvariants(series);
});

test("ESM-131: story timelines rebuild each story's release, status and estimate, one entry per commit", () => {
  const timelines = storyTimelines(stories, history);
  assert.deepEqual(timelines.undated, ["E"]);
  assert.equal(timelines.knownFrom, at(1));
  const a = timelines.stories.find(story => story.storyId === "A");
  assert.deepEqual(a.entries.map(({ at: time, release, status, estimate, start }) => [time.slice(5, 10), release, status, estimate ?? null, start ?? false]), [
    ["11-01", "mvp", "planned", 3, true],
    // The estimate and status changes in one commit make one entry.
    ["11-02", "mvp", "in-progress", 5, false],
    ["11-04", "mvp", "merged", 5, false],
    ["11-05", "mvp", "in-progress", 5, false],
  ]);
  assert.equal(a.entries[1].pullRequest, 2);
  assert.equal(a.entries[2].pullRequest, undefined);
  const b = timelines.stories.find(story => story.storyId === "B");
  assert.deepEqual(b.entries.map(entry => entry.estimate ?? null), [null, 2]);

  // A change at exactly the given time is not yet in the state.
  assert.equal(storyStateAt(a, at(1)), undefined);
  assert.equal(storyStateAt(a, at(2)).status, "planned");
  assert.equal(storyStateAt(a, new Date(Date.parse(at(2)) + 1)).status, "in-progress");
  assert.equal(storyStateAt(a, Date.parse(at(9))).status, "in-progress");

  const snapshot = releaseScopeAt(timelines, "mvp", "2026-11-04T00:00:00.000Z");
  assert.deepEqual(totals(snapshot.scope), [4, 12, 3, "A,B,C,D"]);
  assert.deepEqual(totals(releaseScopeAt(timelines, "mvp", "2026-11-04T00:00:00.000Z", "shipped").completed), [0, 0, 0, ""]);
});

test("ESM-131: an estimate removed from a story in scope takes its points out, and the coverage says so", () => {
  const removed = parseStoryMapHistory({
    ...history,
    events: history.events.slice(0, 3),
    scopeEvents: [{ ...base("A", 2, 2), type: "estimate", from: 3 }],
  });
  const today = [{ id: "A", release: "mvp", status: "planned" }];
  const series = releaseScopeSeries(today, removed, { release: "mvp", from: "2026-11-01", to: "2026-11-02" });
  assert.deepEqual(series.days.map(day => totals(day.snapshot.scope)), [[1, 3, 1, "A"], [1, 0, 0, "A"]]);
  assert.deepEqual(series.days[1].changes.map(brief), [["A", "unestimated"]]);
  assertInvariants(series);
});

test("ESM-131: a shallow history starts from its oldest version, whose stories were already there", () => {
  const shallow = parseStoryMapHistory({
    version: 1,
    generatedAt: at(3, 12),
    complete: false,
    firstVersion: { commit: c(1), at: at(1) },
    // The oldest version adds no events. X was merged on the 2nd, and Y is unchanged.
    events: [{ ...base("X", 2, 2), type: "status", from: "in-progress", to: "merged" }],
    scopeEvents: [],
  });
  const today = [
    { id: "X", release: "mvp", status: "merged", estimate: 3 },
    { id: "Y", release: "mvp", status: "shipped" },
  ];
  const series = releaseScopeSeries(today, shallow, { release: "mvp", from: "2026-10-31", to: "2026-11-03" });
  assert.equal(series.complete, false);
  assert.deepEqual(series.undated, []);
  assert.deepEqual(series.days.map(day => [day.date, day.unknown ?? totals(day.snapshot.completed)]), [
    ["2026-10-31", "before-history"],
    ["2026-11-01", [1, 0, 0, "Y"]],
    ["2026-11-02", [2, 3, 1, "X,Y"]],
    ["2026-11-03", [2, 3, 1, "X,Y"]],
  ]);
  assert.deepEqual(series.days[1].changes.map(brief), [["X", "added", "start"], ["Y", "added", "already complete", "start"]]);
  assertInvariants(series);
});

test("ESM-131: a history file from before 0.8.3 uses today's releases and estimates, and says so", () => {
  const old = parseStoryMapHistory({ version: 1, generatedAt: history.generatedAt, complete: true, events: history.events });
  const series = releaseScopeSeries(stories, old, { release: "next", to: "2026-11-06" });
  assert.equal(series.valuesAtTheTime, false);
  // The earliest event marks where the history starts.
  assert.equal(series.knownFrom, at(1));
  // D is in the next release today, so it counts there from the day it was added.
  assert.equal(series.days[0].date, "2026-11-03");
  assert.deepEqual(totals(series.days.at(-1).snapshot.scope), [1, 2, 1, "D"]);
  assertInvariants(series);
});

test("ESM-131: with no history recorded, every day is unknown, and a bad range is refused", () => {
  const empty = parseStoryMapHistory({ version: 1, generatedAt: at(6, 12), complete: true, events: [] });
  const none = releaseScopeSeries(stories, empty, { release: "mvp", now: new Date(at(6)) });
  assert.deepEqual(none.days, []);
  assert.deepEqual(none.undated, ["A", "B", "C", "E"]);
  assert.equal(none.knownFrom, undefined);
  assert.equal(none.firstStoryAt, undefined);
  const range = releaseScopeSeries(stories, empty, { release: "mvp", from: new Date(at(5)), to: "2026-11-06T23:00:00Z" });
  assert.deepEqual(range.days.map(day => [day.date, day.unknown]), [["2026-11-05", "before-history"], ["2026-11-06", "before-history"]]);

  assert.throws(() => releaseScopeSeries(stories, history, { release: "mvp", from: "not a date" }), /'not a date' is not a date for from/);
  assert.throws(() => releaseScopeSeries(stories, history, { release: "mvp", from: "2026-11-06", to: "2026-11-01" }), /from date is after its to date/);
  assert.throws(() => releaseScopeSeries(stories, history, { release: "mvp", from: "2000-01-01", to: "2026-11-06" }),
    new RegExp(`at most ${releaseScopeSeriesMaxDays} days`));
});

test("ESM-131: the series agrees with a history built from Git, through moves, re-estimates and reopening", async t => {
  const root = await mkdtemp(join(tmpdir(), "story-map-scope-series-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (args, date) => {
    const result = spawnSync("git", args, {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "a@example.test",
        GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "c@example.test",
        ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
      },
    });
    assert.equal(result.status, 0, result.stderr);
  };
  const document = parseStoryMap(await readFile(new URL("./fixtures/builder-estimates.yaml", import.meta.url), "utf8"));
  const story = id => document.stories.find(item => item.id === id);
  const commit = async (message, date) => {
    await mkdir(join(root, "product"), { recursive: true });
    await writeFile(join(root, "product/story-map.yaml"), stringify(document));
    git(["add", "-A"]);
    git(["commit", "-q", "-m", message], date);
  };
  git(["init", "-q", "-b", "main"]);
  story("BUILDER-101").estimate = 3;
  await commit("Add the map", "2026-11-01T10:00:00Z");
  story("BUILDER-102").estimate = 5;
  story("FINANCE-201").release = "builder-mvp";
  await commit("Plan the MVP (#2)", "2026-11-02T10:00:00Z");
  story("BUILDER-101").status = "merged";
  story("BUILDER-101").estimate = 8;
  await commit("Merge BUILDER-101 (#3)", "2026-11-03T10:00:00Z");
  story("BUILDER-101").status = "in-progress";
  story("FINANCE-201").release = "finance-follow-up";
  await commit("Reopen BUILDER-101 (#4)", "2026-11-04T10:00:00Z");

  const built = await buildStoryMapHistory({ cwd: root, now: new Date("2026-11-04T12:00:00Z") });
  const series = releaseScopeSeries(document.stories, parseStoryMapHistory(JSON.stringify(built)), { release: "builder-mvp", to: "2026-11-04" });
  assert.deepEqual(series.days.map(day => [day.date, totals(day.snapshot.scope), totals(day.snapshot.completed)]), [
    ["2026-11-01", [3, 3, 1, "BUILDER-101,BUILDER-102,BUILDER-103"], [0, 0, 0, ""]],
    ["2026-11-02", [4, 8, 2, "BUILDER-101,BUILDER-102,BUILDER-103,FINANCE-201"], [0, 0, 0, ""]],
    ["2026-11-03", [4, 13, 2, "BUILDER-101,BUILDER-102,BUILDER-103,FINANCE-201"], [1, 8, 1, "BUILDER-101"]],
    ["2026-11-04", [3, 13, 2, "BUILDER-101,BUILDER-102,BUILDER-103"], [0, 0, 0, ""]],
  ]);
  assert.deepEqual(series.days[2].changes.map(brief), [["BUILDER-101", "re-estimated"], ["BUILDER-101", "completed"]]);
  assert.deepEqual(series.days[3].changes.map(brief), [["BUILDER-101", "reopened"], ["FINANCE-201", "moved-out", "finance-follow-up"]]);
  assert.equal(series.days[3].changes[0].pullRequest, 4);
  assertInvariants(series);
});

test("ESM-131: a story added back after it was deleted takes the status it came back with", () => {
  const readded = parseStoryMapHistory({
    version: 1,
    generatedAt: at(5, 12),
    complete: true,
    firstVersion: { commit: c(1), at: at(1) },
    events: [
      { ...base("A", 1, 1), type: "added", to: "planned" },
      { ...base("A", 3, 3), type: "added", to: "merged" },
    ],
    scopeEvents: [],
  });
  const series = releaseScopeSeries([{ id: "A", release: "mvp", status: "merged" }], readded, { release: "mvp", from: "2026-11-01", to: "2026-11-03" });
  assert.deepEqual(series.days.map(day => totals(day.snapshot.completed)), [[0, 0, 0, ""], [0, 0, 0, ""], [1, 0, 0, "A"]]);
  assert.deepEqual(series.days[2].changes.map(brief), [["A", "completed"]]);
  assertInvariants(series);
});

test("ESM-131: changes from two commits in the same second keep each commit's changes together", () => {
  const sameSecond = parseStoryMapHistory({
    version: 1,
    generatedAt: at(5, 12),
    complete: true,
    firstVersion: { commit: c(1), at: at(1) },
    events: [
      { ...base("A", 1, 1), type: "added", to: "planned" },
      { ...base("A", 2, 2), type: "status", from: "planned", to: "in-progress" },
      { ...base("A", 3, 2), type: "status", from: "in-progress", to: "merged" },
    ],
    scopeEvents: [
      { ...base("A", 2, 2), type: "estimate", to: 3 },
      { ...base("A", 3, 2), type: "estimate", from: 3, to: 5 },
    ],
  });
  const timelines = storyTimelines([{ id: "A", release: "mvp", status: "merged", estimate: 5 }], sameSecond);
  assert.deepEqual(timelines.stories[0].entries.map(({ commit, status, estimate }) => [commit, status, estimate ?? null]), [
    [c(1), "planned", null],
    [c(2), "in-progress", 3],
    [c(3), "merged", 5],
  ]);
});
