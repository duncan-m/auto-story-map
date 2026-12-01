import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { stringify } from "yaml";
import { getStoryMapForViewer, getStoryMapPage, parseStoryMap, parseStoryMapHistory, storyMapAnalytics } from "auto-story-map";
import { StoryMapBoard } from "auto-story-map/react";

const sample = parseStoryMap(await readFile(new URL("./fixtures/builder-estimates.yaml", import.meta.url), "utf8"));
const engineer = { roles: ["engineer"] };
// A Friday, in the week of Monday 23 November.
const now = new Date("2026-11-27T12:00:00Z");
const c = n => `c${String(n).padStart(6, "0")}`;
const at = (day, hour = 10) => `2026-11-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00.000Z`;
const base = (storyId, n, day) => ({ storyId, at: at(day), commit: c(n) });

/** A map with one story per entry, [id, status, fields], in the fixture's first activity and release. */
function mapOf(stories) {
  const document = structuredClone(sample);
  const template = document.stories[0];
  document.stories = stories.map(([id, status, fields = {}]) => ({
    id,
    title: `Story ${id}`,
    activity: template.activity,
    release: template.release,
    status,
    customer: { title: "A public story" },
    ...fields,
  }));
  return parseStoryMap(stringify(document));
}

/**
 * The history starts on Wednesday 4 November with V-1 (planned, 3 points), V-2 (planned, no
 * estimate), V-4 (planned, 1 point), V-5 (planned, 5 points) and V-6 (already merged). Then:
 * 10: V-1 is merged. 12: V-2 is merged. 17: V-3 is added and merged with 8 points in one commit.
 * 18: V-4 is merged, 19: reopened, 24: merged again. 20: V-1 is re-estimated to 5, after it was
 * merged. 21: V-2 gets its first estimate, 2, after it was merged.
 */
const map = mapOf([
  ["V-1", "merged", { estimate: 5 }],
  ["V-2", "merged", { estimate: 2 }],
  ["V-3", "merged", { estimate: 8 }],
  ["V-4", "merged", { estimate: 1 }],
  ["V-5", "planned", { estimate: 5 }],
  ["V-6", "merged"],
]);
const history = parseStoryMapHistory({
  version: 1,
  generatedAt: at(27),
  complete: true,
  firstVersion: { commit: c(1), at: at(4) },
  events: [
    ...["V-1", "V-2", "V-4", "V-5"].map(id => ({ ...base(id, 1, 4), type: "added", to: "planned" })),
    { ...base("V-6", 1, 4), type: "added", to: "merged" },
    { ...base("V-1", 2, 10), type: "status", from: "planned", to: "merged" },
    { ...base("V-2", 3, 12), type: "status", from: "planned", to: "merged" },
    { ...base("V-3", 4, 17), type: "added", to: "merged" },
    { ...base("V-4", 5, 18), type: "status", from: "planned", to: "merged" },
    { ...base("V-4", 6, 19), type: "status", from: "merged", to: "planned" },
    { ...base("V-4", 9, 24), type: "status", from: "planned", to: "merged" },
  ],
  scopeEvents: [
    { ...base("V-3", 4, 17), type: "estimate", to: 8 },
    { ...base("V-1", 7, 20), type: "estimate", from: 3, to: 5 },
    { ...base("V-2", 8, 21), type: "estimate", to: 2 },
  ],
});

const analytics = (options = {}) => storyMapAnalytics(getStoryMapForViewer(map, engineer, { history }), { period: "week", now, ...options });
const week = (result, date) => result.buckets.find(bucket => bucket.start.startsWith(date));
const render = params => renderToStaticMarkup(createElement(StoryMapBoard, {
  map: getStoryMapPage(map, engineer, { history, searchParams: new URLSearchParams(params), now }),
  now,
  timeZone: "UTC",
}));

test("ESM-133: velocity counts each story's estimate when it was completed, once, and names stories estimated later", () => {
  const result = analytics();
  assert.equal(result.valuesAtTheTime, true);
  // V-1 was 3 points when merged, though it is 5 today. V-2 had no estimate then.
  const nine = week(result, "2026-11-09");
  assert.deepEqual([nine.storyIds, nine.pointsAtTheTime, nine.estimatedAtTheTime, nine.estimatedLater, nine.points], [["V-1", "V-2"], 3, 1, 1, 7]);
  // An estimate in the commit that completed the story counts.
  const sixteen = week(result, "2026-11-16");
  assert.deepEqual([sixteen.storyIds, sixteen.pointsAtTheTime], [["V-3"], 8]);
  // V-4 was reopened and completed again: it counts once, in the week of its latest completion.
  const latest = week(result, "2026-11-23");
  assert.deepEqual([latest.storyIds, latest.pointsAtTheTime], [["V-4"], 1]);
  assert.deepEqual(result.totals.storyIds, ["V-1", "V-2", "V-3", "V-4"]);
  assert.deepEqual([result.totals.pointsAtTheTime, result.totals.estimatedAtTheTime, result.totals.estimatedLater], [12, 3, 1]);
  // V-6 was merged before the history starts, so when is unknown.
  assert.equal(result.undated, 1);
});

test("ESM-133: velocity is a rate over the share of each week the history covers, in an 8 or 12 week window", () => {
  const result = analytics();
  assert.equal(result.buckets.length, 8);
  // Weeks that end before the history starts are not known; the week it starts in, and this week, are not whole.
  assert.deepEqual(result.buckets.map(bucket => bucket.coverage ?? "whole"), [
    "before-history", "before-history", "before-history", "before-history", "partial", "whole", "whole", "so-far",
  ]);
  // The partial weeks count as the share the history covers: Wed 4 Nov 10:00 to Mon 9 Nov is 110
  // of 168 hours, and Mon 23 Nov to when the file was made, Fri 27 Nov 10:00, is 106.
  const weeks = 110 / 168 + 2 + 106 / 168;
  assert.ok(Math.abs(result.rate.periods - weeks) < 1e-9);
  assert.ok(Math.abs(result.rate.points - 12 / weeks) < 1e-9);
  assert.deepEqual([result.rate.stories, result.rate.estimated], [4, 3]);
  assert.equal(result.knownFrom, at(4));

  const twelve = analytics({ weeks: 12 });
  assert.equal(twelve.buckets.length, 12);
  assert.equal(twelve.buckets[0].start, "2026-09-07T00:00:00.000Z");
  assert.equal(twelve.buckets.filter(bucket => bucket.coverage === "before-history").length, 8);
  // Days and months keep their windows.
  assert.equal(analytics({ period: "day", weeks: 12 }).buckets.length, 8);
  // A partial month counts as its share too: 4 to 27 November is 23 of 30 days.
  const month = analytics({ period: "month" }).rate;
  assert.ok(Math.abs(month.periods - 23 / 30) < 1e-9);
  // With no history in the window, there is no rate rather than a rate of zero.
  const empty = parseStoryMapHistory({ version: 1, generatedAt: at(27), complete: true, firstVersion: { commit: c(1), at: at(27, 11) }, events: [] });
  assert.equal(storyMapAnalytics(getStoryMapForViewer(map, engineer, { history: empty }), { period: "week", now: new Date(at(27, 10)) }).rate, undefined);
});

test("ESM-133: the Delivered view puts its heading below the filters and shows velocity as points a week", () => {
  const html = render("view=analytics&period=week&window=12&chart=points");
  // ESM-224: the old period, window and chart open the Time and Measure menus on the same choices.
  assert.match(html, /<select class="esm-select" name="time" aria-label="Time"[^>]*><option value="8d">Last 8 days, by day<\/option><option value="8w">Last 8 weeks, by week<\/option><option value="12w" selected="">Last 12 weeks, by week<\/option><option value="6m">Last 6 months, by month<\/option><\/select>/);
  assert.match(html, /<option value="points" selected="">Points<\/option>/);
  assert.match(html, /<\/form><\/div><div class="esm-analytics esm-analytics-part"><h3>Delivered<\/h3><p class="esm-analytics-intro">/);
  assert.match(html, /Hatched weeks are outside the history, so they are unknown, not zero\./);
  assert.match(html, /<strong>In the last 12 weeks:<\/strong> 4 stories were merged or shipped, 2 of them in the week of 9 Nov\./);
  assert.match(html, /<dt>Velocity<\/dt><dd>3\.7<small>points a week, over the 3\.3 weeks the history covers<\/small><\/dd>/);
  assert.doesNotMatch(html, /<dt>Points<\/dt>/);
  assert.match(html, /Velocity counts the 3 of 4 stories that had an estimate when they were merged\. 1 more was estimated later, so it is not in velocity\./);
  // Weeks before the history are hatched in the chart and grouped in one table row, never zero.
  assert.equal(html.match(/<div class="esm-analytics-bar esm-unknown"><span>not known<\/span><span><\/span><\/div>/g).length, 8);
  assert.match(html, /<tr class="esm-unknown"><th scope="row">Week of 7 Sept to Week of 26 Oct, 8 weeks<\/th><td colSpan="4">Not known: before the history starts<\/td><\/tr>/i);
  assert.match(html, /<th scope="row">Week of 2 Nov<\/th><td>0<span class="esm-analytics-cov">from Wed 4 Nov<\/span><\/td>/);
  assert.match(html, /<span>2 Nov<small>from Wed 4<\/small><\/span>/);
  assert.match(html, /<th scope="col">Points at the time<\/th>/);
  assert.match(html, /<th scope="row">Week of 9 Nov<\/th><td>2<\/td><td>3<span class="esm-analytics-cov">1 of 2 estimated<\/span><span class="esm-analytics-cov">1 more estimated later<\/span><\/td>/);
  assert.match(html, /<th scope="row">Week of 23 Nov<\/th><td>1<span class="esm-analytics-cov">so far<\/span><\/td>/);
  assert.match(html, /Points are each story’s agreed estimate when it was merged\. Tokens and spend are each story’s values today\./);
  assert.match(html, /The 8 weeks before the history starts are not known, and not shown as zero\./);

  // ESM-224: one Time choice holds the period and the weeks, so an old link by day opens by day.
  const days = render("view=analytics&period=day&window=12");
  assert.doesNotMatch(days, /name="window"/);
  assert.match(days, /<option value="8d" selected="">Last 8 days, by day<\/option>/);
});

test("ESM-133: periods after the history file was made are not known, and stay out of velocity", () => {
  // Three weeks after the file was made, those weeks are not zero: nothing says what happened in them.
  const later = new Date("2026-12-16T12:00:00Z");
  const result = analytics({ now: later });
  assert.deepEqual(result.buckets.map(bucket => bucket.coverage ?? "whole"), [
    "before-history", "partial", "whole", "whole", "partial", "after-history", "after-history", "after-history",
  ]);
  // Weeks after the file was made add nothing, so velocity is over the same 3.3 weeks.
  assert.deepEqual(result.rate, analytics().rate);
  const html = renderToStaticMarkup(createElement(StoryMapBoard, {
    map: getStoryMapPage(map, engineer, { history, searchParams: new URLSearchParams("view=analytics&period=week"), now: later }),
    now: later,
    timeZone: "UTC",
  }));
  assert.match(html, /<th scope="row">Week of 23 Nov<\/th><td>1<span class="esm-analytics-cov">to Fri 27 Nov<\/span><\/td>/);
  assert.match(html, /<tr class="esm-unknown"><th scope="row">Week of 30 Nov to Week of 14 Dec, 3 weeks<\/th><td colSpan="4">Not known: after the history file was made<\/td><\/tr>/i);
  assert.match(html, /The 3 weeks after the history file was made are not known either: make the file again to see them\./);
});
