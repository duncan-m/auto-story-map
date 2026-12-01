import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { stringify } from "yaml";
import { filterStoryMapView, getStoryMapForViewer, getStoryMapPage, parseStoryMap, parseStoryMapHistory, readStoryMapFilters } from "auto-story-map";
import { StoryMapBoard } from "auto-story-map/react";
import { leadTimeBuckets, leadTimeStats, storyMapLeadTimes } from "../dist/lead-time.js";

const sample = parseStoryMap(await readFile(new URL("./fixtures/builder-estimates.yaml", import.meta.url), "utf8"));
const engineer = { roles: ["engineer"] };
const customer = { roles: ["member"] };
const now = new Date("2026-11-27T12:00:00Z");
const first = "aaaaaa1";
const hour = 60 * 60 * 1000;
const day = 24 * hour;

/**
 * A map with one story per entry, [id, status, fields], in the fixture's first activity and release
 * unless `fields` says otherwise, and a cut story, S-0, that is in the history's first version.
 */
function mapOf(stories) {
  const document = structuredClone(sample);
  const template = document.stories[0];
  document.stories = [["S-0", "cut"], ...stories].map(([id, status, fields = {}]) => ({
    id,
    title: `Story ${id}`,
    activity: template.activity,
    release: template.release,
    status,
    ...(status === "blocked" || status === "cut" ? { statusReason: "Waiting on a supplier." } : {}),
    customer: { title: "A public story" },
    ...fields,
  }));
  return parseStoryMap(stringify(document));
}

/**
 * A history whose first version of the map, on 1 November, has every story in `initial`, then
 * changes: [id, from, to, at, commit]. A change without `from` adds the story. S-0 is in every first version.
 */
function historyOf(initial, changes, { complete = true } = {}) {
  let next = 0;
  const commitFor = () => `b${(++next).toString(16).padStart(6, "0")}`;
  return parseStoryMapHistory({
    version: 1,
    generatedAt: "2026-11-27T10:00:00.000Z",
    complete,
    events: [
      ...[["S-0", "planned"], ...initial].map(([storyId, to]) => ({ storyId, type: "added", to, at: "2026-11-01T09:00:00.000Z", commit: first })),
      ...changes.map(([storyId, from, to, at, commit = commitFor()]) => from
        ? { storyId, type: "status", from, to, at, commit }
        : { storyId, type: "added", to, at, commit }),
    ],
  });
}

function leadTimes(map, history, options = {}) {
  return storyMapLeadTimes(getStoryMapForViewer(map, engineer, { history }), options);
}

const byId = (result, id) => result.stories.find(story => story.id === id);

test("ESM-135: measures from entering the map to the milestone, and merged to shipped on its own", () => {
  const map = mapOf([["S-1", "merged"], ["S-2", "shipped"], ["S-3", "in-progress"]]);
  const history = historyOf([], [
    ["S-1", undefined, "planned", "2026-11-20T08:00:00.000Z"],
    ["S-1", "planned", "merged", "2026-11-23T08:00:00.000Z"],
    ["S-2", undefined, "planned", "2026-11-21T00:00:00.000Z"],
    ["S-2", "planned", "merged", "2026-11-22T00:00:00.000Z"],
    ["S-2", "merged", "shipped", "2026-11-22T22:00:00.000Z"],
    ["S-3", undefined, "planned", "2026-11-21T00:00:00.000Z"],
  ]);
  const merged = leadTimes(map, history);
  assert.equal(merged.milestone, "merged");
  assert.deepEqual(merged.stories.map(story => story.id), ["S-1", "S-2"]);
  assert.equal(byId(merged, "S-1").leadMs, 3 * day);
  assert.equal(byId(merged, "S-1").enteredAt, "2026-11-20T08:00:00.000Z");
  assert.equal(byId(merged, "S-1").completedAt, "2026-11-23T08:00:00.000Z");
  assert.equal(byId(merged, "S-1").shipDelayMs, undefined);
  assert.equal(byId(merged, "S-1").shipDelayGap, undefined);
  // Merged view: S-2 counts from entering to merged, and its wait to ship is separate.
  assert.equal(byId(merged, "S-2").leadMs, day);
  assert.equal(byId(merged, "S-2").shipDelayMs, 22 * hour);
  assert.deepEqual(merged.shipDelay, { count: 1, medianMs: 22 * hour, p85Ms: 22 * hour, withinP85: 1 });
  assert.equal(merged.notComplete, 1);
  assert.equal(merged.knownFrom, "2026-11-01T09:00:00.000Z");

  // Shipped view: only shipped stories, measured to shipped.
  const shipped = leadTimes(map, history, { milestone: "shipped" });
  assert.deepEqual(shipped.stories.map(story => story.id), ["S-2"]);
  assert.equal(byId(shipped, "S-2").leadMs, day + 22 * hour);
  assert.equal(shipped.notComplete, 2);
});

test("ESM-135: stories with no observable wait are not measured, never zero", () => {
  const map = mapOf([["S-1", "merged"], ["S-2", "merged"], ["S-3", "merged"], ["S-4", "shipped"], ["S-5", "shipped"]]);
  const history = historyOf([["S-1", "planned"], ["S-5", "merged"]], [
    // In the first version, so it entered before the history starts.
    ["S-1", "planned", "merged", "2026-11-10T00:00:00.000Z"],
    // Added already merged.
    ["S-2", undefined, "merged", "2026-11-12T00:00:00.000Z"],
    // Added, but merged in a version the history could not read.
    ["S-3", undefined, "planned", "2026-11-12T00:00:00.000Z"],
    // Shipped straight from in progress, without a merged step.
    ["S-4", undefined, "planned", "2026-11-12T00:00:00.000Z"],
    ["S-4", "planned", "shipped", "2026-11-14T00:00:00.000Z"],
    // Already merged when the history starts, then shipped.
    ["S-5", "merged", "shipped", "2026-11-15T00:00:00.000Z"],
  ]);
  const result = leadTimes(map, history);
  assert.equal(byId(result, "S-1").leadGap, "before-history");
  assert.equal(byId(result, "S-1").enteredAt, undefined);
  assert.equal(byId(result, "S-1").completedAt, "2026-11-10T00:00:00.000Z");
  assert.equal(byId(result, "S-2").leadGap, "added-complete");
  assert.equal(byId(result, "S-3").leadGap, "not-in-history");
  assert.equal(byId(result, "S-4").leadMs, 2 * day);
  assert.equal(byId(result, "S-4").shipDelayGap, "no-merged-step");
  assert.equal(byId(result, "S-5").leadGap, "before-history");
  assert.equal(byId(result, "S-5").shipDelayGap, "before-history");
  for (const id of ["S-1", "S-2", "S-3", "S-5"]) assert.equal(byId(result, id).leadMs, undefined, id);
  assert.deepEqual(result.unmeasured, { "before-history": 2, "added-complete": 1, "not-in-history": 1 });
  assert.equal(result.lead.count, 1);
  assert.equal(result.shipDelay.count, 0);
  assert.equal(result.shipDelayUnmeasured, 2);
  // Measured stories come first, then the rest in map order.
  assert.deepEqual(result.stories.map(story => story.id), ["S-4", "S-1", "S-2", "S-3", "S-5"]);

  // A story added already shipped in the first version has no observable merge either.
  const old = leadTimes(mapOf([["S-6", "shipped"]]), historyOf([["S-6", "shipped"]], []));
  assert.equal(byId(old, "S-6").shipDelayGap, "before-history");
  // One that shipped after the history was made is not in it.
  const late = leadTimes(mapOf([["S-7", "shipped"]]), historyOf([], [["S-7", undefined, "planned", "2026-11-20T00:00:00.000Z"]]));
  assert.equal(byId(late, "S-7").leadGap, "not-in-history");
  assert.equal(byId(late, "S-7").shipDelayGap, "not-in-history");
});

test("ESM-135: re-openings count once, to the latest completion, and blocked time stays in the lead time", () => {
  const map = mapOf([["S-1", "merged"], ["S-2", "merged"]]);
  const history = historyOf([], [
    ["S-1", undefined, "planned", "2026-11-01T12:00:00.000Z"],
    ["S-1", "planned", "merged", "2026-11-03T12:00:00.000Z"],
    ["S-1", "merged", "in-progress", "2026-11-04T12:00:00.000Z"],
    ["S-1", "in-progress", "merged", "2026-11-06T12:00:00.000Z"],
    ["S-2", undefined, "planned", "2026-11-01T12:00:00.000Z"],
    ["S-2", "planned", "blocked", "2026-11-02T12:00:00.000Z"],
    ["S-2", "blocked", "in-progress", "2026-11-04T00:00:00.000Z"],
    ["S-2", "in-progress", "merged", "2026-11-05T12:00:00.000Z"],
  ]);
  const result = leadTimes(map, history);
  assert.equal(byId(result, "S-1").leadMs, 5 * day);
  assert.equal(byId(result, "S-1").reopened, true);
  assert.equal(byId(result, "S-1").completedAt, "2026-11-06T12:00:00.000Z");
  assert.equal(byId(result, "S-2").leadMs, 4 * day);
  assert.equal(byId(result, "S-2").blockedMs, day + 12 * hour);
  assert.equal(byId(result, "S-2").reopened, undefined);
  assert.equal(result.lead.count, 2);
});

test("ESM-135: the median, nearest-rank 85th percentile and an open-ended last bar handle long-tail outliers", () => {
  assert.deepEqual(leadTimeStats([]), { count: 0, withinP85: 0 });
  assert.deepEqual(leadTimeStats([4, 1, 3, 2]), { count: 4, medianMs: 2.5, p85Ms: 4, withinP85: 4 });
  const days = [0.5, 1.5, 2.5, 3.2, 3.2, 3.3, 3.4, 3.5, 3.6, 3.9, 40].map(value => value * day);
  const stats = leadTimeStats(days);
  assert.equal(stats.medianMs, 3.3 * day);
  // ceil(0.85 × 11) = 10th value, so one outlier lies beyond it.
  assert.equal(stats.p85Ms, 3.9 * day);
  assert.equal(stats.withinP85, 10);
  const buckets = leadTimeBuckets(days, stats.p85Ms);
  assert.deepEqual(buckets.map(bucket => bucket.count), [1, 1, 1, 7, 1]);
  assert.deepEqual(buckets.map(bucket => [bucket.fromMs / day, bucket.toMs === undefined ? undefined : bucket.toMs / day]), [[0, 1], [1, 2], [2, 3], [3, 4], [4, undefined]]);
  // Short lead times get hour-wide bars, and very long ones the widest bar there is.
  assert.equal(leadTimeBuckets([2 * hour], 2 * hour)[1].fromMs, hour);
  assert.equal(leadTimeBuckets([1000 * day], 1000 * day)[1].fromMs, 91 * day);
  assert.deepEqual(leadTimeBuckets([], undefined), []);
});

test("ESM-135: narrows to a release and keeps the first version of the whole map", () => {
  const map = mapOf([["S-1", "merged"], ["S-2", "merged", { release: "finance-follow-up" }]]);
  const history = historyOf([["S-1", "planned"]], [
    ["S-1", "planned", "merged", "2026-11-03T00:00:00.000Z"],
    ["S-2", undefined, "planned", "2026-11-02T00:00:00.000Z"],
    ["S-2", "planned", "merged", "2026-11-04T00:00:00.000Z"],
  ]);
  const result = leadTimes(map, history, { release: "finance-follow-up" });
  assert.equal(result.release, "finance-follow-up");
  assert.deepEqual(result.stories.map(story => story.id), ["S-2"]);
  // S-2 entered after the map's first version, so it is measured even though its release had no stories then.
  assert.equal(byId(result, "S-2").leadMs, 2 * day);
  assert.equal(result.knownFrom, "2026-11-01T09:00:00.000Z");
});

test("ESM-135: reads show=lead and a release on the Analytics tab only", () => {
  assert.deepEqual(
    readStoryMapFilters(new URLSearchParams("view=analytics&show=lead&release=builder-mvp")),
    { query: undefined, status: undefined, view: "analytics", show: "lead", release: "builder-mvp" },
  );
  assert.equal(readStoryMapFilters(new URLSearchParams("show=release")).show, undefined);
  const internal = getStoryMapForViewer(mapOf([["S-1", "merged"]]), engineer);
  const page = filterStoryMapView(internal, { view: "analytics", show: "lead", release: "builder-mvp" });
  assert.deepEqual(page.filter.analytics, { period: "day", completed: "merged", chart: "stories", show: "lead", burn: "up", units: "stories", weeks: 8, release: "builder-mvp" });
  // On the Analytics tab the release narrows the view, not a panel.
  assert.equal(page.filter.release, undefined);
  // An unknown release or view is ignored.
  assert.deepEqual(filterStoryMapView(internal, { view: "analytics", show: "charts", release: "nope" }).filter.analytics, { period: "day", completed: "merged", chart: "stories", show: "periods", burn: "up", units: "stories", weeks: 8 });
  // The map keeps a release permalink as before.
  assert.equal(filterStoryMapView(internal, { release: "builder-mvp" }).filter.release, "builder-mvp");
});

test("ESM-135: the board's Lead time view shows the tiles, distribution and each story, with Show more after 8", () => {
  const ids = Array.from({ length: 10 }, (_, index) => `S-${index + 1}`);
  const map = mapOf([...ids.map(id => [id, "shipped"]), ["S-11", "merged"], ["S-12", "planned"]]);
  const history = historyOf([["S-11", "planned"]], [
    ...ids.flatMap((id, index) => [
      [id, undefined, "planned", "2026-11-10T08:00:00.000Z"],
      [id, "planned", "merged", new Date(Date.parse("2026-11-10T08:00:00.000Z") + (index + 1) * 0.4 * day).toISOString()],
      [id, "merged", "shipped", new Date(Date.parse("2026-11-10T08:00:00.000Z") + (index + 1) * 0.4 * day + 22 * hour).toISOString()],
    ]),
    ["S-11", "planned", "merged", "2026-11-12T00:00:00.000Z"],
  ]);
  const render = params => renderToStaticMarkup(createElement(StoryMapBoard, {
    map: getStoryMapPage(map, engineer, { history, searchParams: new URLSearchParams(params), now }),
    now,
    timeZone: "UTC",
    preservedParams: { view: "internal" },
  }));

  const html = render("view=analytics&show=lead&release=builder-mvp&period=week");
  assert.match(html, /<nav class="esm-analytics-views" aria-label="Analytics views"><a class="esm-analytics-view" href="\?view=analytics&amp;period=week&amp;completed=merged&amp;chart=stories&amp;release=builder-mvp">Delivered<\/a><a class="esm-analytics-view" href="\?view=analytics&amp;show=release&amp;period=week&amp;completed=merged&amp;chart=stories&amp;release=builder-mvp">Release progress<\/a><a class="esm-analytics-view" href="\?view=analytics&amp;show=scope&amp;period=week&amp;completed=merged&amp;chart=stories&amp;release=builder-mvp">Scope<\/a><a class="esm-analytics-view" href="\?view=analytics&amp;show=lead&amp;period=week&amp;completed=merged&amp;chart=stories&amp;release=builder-mvp" aria-current="page">Lead time<\/a><a class="esm-analytics-view" href="\?view=analytics&amp;show=flow&amp;period=week&amp;completed=merged&amp;chart=stories&amp;release=builder-mvp">Flow<\/a><\/nav>/);
  // The view tabs and the menus share one row, with no heading repeating the menus' values.
  assert.match(html, /<div class="esm-toolbar esm-analytics-toolbar"><nav class="esm-analytics-views" aria-label="Analytics views">.*?<\/nav><form class="esm-filters" aria-label="Analytics options"/);
  assert.doesNotMatch(html, /esm-toolbar-label|merged view/);
  // The form sends the view and keeps the Delivered view's choices.
  assert.match(html, /<input type="hidden" name="view" value="analytics"\/><input type="hidden" name="show" value="lead"\/><input type="hidden" name="period" value="week"\/><input type="hidden" name="chart" value="stories"\/>/);
  assert.match(html, /<select class="esm-select" name="release" aria-label="Release"[^>]*><option value="">All releases<\/option><option value="builder-mvp" selected="">Builder workflow<\/option>/);
  assert.match(html, /<h3>Lead time<\/h3>/);
  assert.match(html, /<p class="esm-analytics-finding"><strong>In Builder workflow:<\/strong> half the stories merged within 2\.2 days of entering the map, and half shipped within 22 hours of merging\.<\/p>/);
  assert.match(html, /<dt>Median lead time<\/dt><dd>2\.2 days<small>entered the map to merged, 10 stories<\/small><\/dd>/);
  assert.match(html, /<dt>85th percentile<\/dt><dd>3\.6 days<small>9 of 10 stories within it<\/small><\/dd>/);
  assert.match(html, /<dt>Merged to shipped<\/dt><dd>22 hours<small>median, 10 stories<\/small><\/dd>/);
  assert.match(html, /<dt>Not measured<\/dt><dd>1<small>entered before the history<\/small><\/dd>/);
  assert.match(html, /<div class="esm-analytics-axis" aria-hidden="true"[^>]*><span>Under 1 day<\/span><span>1 to 2 days<\/span><span>2 to 3 days<\/span><span>3 to 4 days<\/span><span>4 days or more<\/span><\/div>/);
  assert.match(html, /<caption class="esm-visually-hidden" id="[^"]+-lead-caption">Lead time for each story merged in Builder workflow, longest first<\/caption>/);
  assert.match(html, /<th scope="row" class="esm-analytics-story"><a href="\?view=internal&amp;story=S-10#esm-story-S-10"><span class="esm-card-id">S-10<\/span>Story S-10<\/a><\/th><td>10 Nov, 08:00<\/td><td>14 Nov, 08:00<\/td><td>4\.0 days<\/td><td>22 hours<\/td>/);
  assert.match(html, /<summary>Show 3 more stories<\/summary>/);
  assert.match(html, /<thead class="esm-visually-hidden">/);
  assert.match(html, /Lead time for stories 9 to 11 in Builder workflow, continued/);
  assert.match(html, /<td>Before the history starts<\/td><td>12 Nov, 00:00<\/td><td><span class="esm-analytics-none">not measured<\/span><\/td><td><span class="esm-analytics-none">not shipped yet<\/span><\/td>/);
  assert.match(html, /1 story in Builder workflow is not merged yet, so it is not listed\./);
  assert.match(html, /History known from 1 Nov 2026, up to 27 Nov 2026, 10:00 UTC\./);

  // The Delivered view gets the tabs too, and its form keeps the release for Lead time.
  const delivered = render("view=analytics&release=builder-mvp");
  assert.match(delivered, /<div class="esm-toolbar esm-analytics-toolbar"><nav class="esm-analytics-views" aria-label="Analytics views"><a class="esm-analytics-view" href="[^"]+" aria-current="page">Delivered<\/a>.*?<\/nav><form class="esm-filters"/);
  assert.doesNotMatch(delivered, /esm-toolbar-label/);
  assert.match(delivered, /The last 8 days, in UTC\. History known from/);
  assert.match(delivered, /<input type="hidden" name="release" value="builder-mvp"\/>/);
  assert.doesNotMatch(delivered, /<h3>Lead time<\/h3>/);
});

test("ESM-135: the board labels blocked, reopened, added-complete and unshipped stories, and handles nothing measured", () => {
  const map = mapOf([["S-1", "merged"], ["S-2", "merged"], ["S-3", "shipped"]]);
  const history = historyOf([], [
    ["S-1", undefined, "planned", "2026-11-20T00:00:00.000Z"],
    ["S-1", "planned", "blocked", "2026-11-20T00:10:00.000Z"],
    ["S-1", "blocked", "merged", "2026-11-20T00:40:00.000Z"],
    ["S-1", "merged", "in-progress", "2026-11-20T00:50:00.000Z"],
    ["S-1", "in-progress", "merged", "2026-11-20T00:50:20.000Z"],
    ["S-2", undefined, "merged", "2026-11-21T09:44:00.000Z"],
    ["S-3", undefined, "planned", "2026-11-20T00:00:00.000Z"],
    ["S-3", "planned", "shipped", "2026-11-20T03:00:00.000Z"],
  ]);
  const render = (params, renderHistory = history) => renderToStaticMarkup(createElement(StoryMapBoard, {
    map: getStoryMapPage(map, engineer, { history: renderHistory, searchParams: new URLSearchParams(params), now }),
    now,
    timeZone: "UTC",
  }));
  const html = render("view=analytics&show=lead");
  assert.match(html, /<select class="esm-select" name="release" aria-label="Release"[^>]*><option value="" selected="">All releases<\/option>/);
  assert.match(html, /<td>3 hours<\/td><td><span class="esm-analytics-none">shipped without a merged step<\/span><\/td>/);
  assert.match(html, /<td>50 minutes<span class="esm-analytics-cov">includes 30 minutes blocked<\/span><span class="esm-analytics-cov">reopened, to its latest completion<\/span><\/td>/);
  assert.match(html, /<td colSpan="2" class="esm-analytics-note">Added to the map already merged, on 21 Nov, 09:44<\/td>/i);
  assert.match(html, /<dt>Not measured<\/dt><dd>1<small>added already complete<\/small><\/dd>/);
  assert.doesNotMatch(html, /Show \d+ more/);

  // The shipped view, where one story is measured, and nothing waited to ship.
  const shipped = render("view=analytics&show=lead&completed=shipped");
  assert.match(shipped, /<strong>In all releases:<\/strong> its one measured story shipped 3 hours after entering the map\.<\/p>/);
  assert.match(shipped, /<dt>Merged to shipped<\/dt><dd>–<small>no shipped story measured<\/small><\/dd>/);
  assert.match(shipped, /<dt>Not measured<\/dt><dd>0<small>every shipped story measured<\/small><\/dd>/);

  // Nothing measurable: no chart, and the finding says so.
  const none = render("view=analytics&show=lead", historyOf([["S-1", "planned"], ["S-2", "planned"], ["S-3", "planned"]], []));
  assert.match(none, /<strong>In all releases:<\/strong> no story’s lead time can be measured yet\.<\/p>/);
  assert.match(none, /<dt>85th percentile<\/dt><dd>–<small>no story measured<\/small><\/dd>/);
  assert.match(none, /<dt>Not measured<\/dt><dd>3<small>entered before the history<\/small><\/dd>/);
  assert.match(none, /<td>Before the history starts<\/td><td>Not in the history<\/td>/);
  assert.doesNotMatch(none, /esm-analytics-chart/);

  // No story complete at all: no table.
  const empty = renderToStaticMarkup(createElement(StoryMapBoard, {
    map: getStoryMapPage(mapOf([["S-1", "planned"]]), engineer, { history: parseStoryMapHistory({ version: 1, generatedAt: "2026-11-27T10:00:00.000Z", complete: false, events: [] }), searchParams: new URLSearchParams("view=analytics&show=lead"), now }),
    now,
    timeZone: "UTC",
  }));
  assert.match(empty, /The history has no changes yet\./);
  assert.doesNotMatch(empty, /esm-analytics-table/);

  // Without a history file, the view explains how to add one.
  const setup = renderToStaticMarkup(createElement(StoryMapBoard, {
    map: getStoryMapPage(map, engineer, { searchParams: new URLSearchParams("view=analytics&show=lead"), now }),
    now,
  }));
  assert.match(setup, /No history yet/);
  assert.match(setup, /aria-current="page">Lead time<\/a>/);
});

test("ESM-135: six-hour bars are labelled in hours, even where they end on a whole day", () => {
  const map = mapOf([["S-1", "merged"], ["S-2", "merged"]]);
  const history = historyOf([], [
    ["S-1", undefined, "planned", "2026-11-20T00:00:00.000Z"],
    ["S-1", "planned", "merged", "2026-11-20T20:00:00.000Z"],
    ["S-2", undefined, "planned", "2026-11-20T00:00:00.000Z"],
    ["S-2", "planned", "merged", "2026-11-20T02:00:00.000Z"],
  ]);
  const html = renderToStaticMarkup(createElement(StoryMapBoard, {
    map: getStoryMapPage(map, engineer, { history, searchParams: new URLSearchParams("view=analytics&show=lead"), now }),
    now,
    timeZone: "UTC",
  }));
  assert.match(html, /<span>Under 6 hours<\/span><span>6 to 12 hours<\/span><span>12 to 18 hours<\/span><span>18 to 24 hours<\/span><span>24 hours or more<\/span>/);
});

test("ESM-135: the Analytics and Dependencies tabs each read only their own show values", () => {
  // Each page keeps its own values.
  assert.equal(readStoryMapFilters(new URLSearchParams("view=analytics&show=lead")).show, "lead");
  assert.equal(readStoryMapFilters(new URLSearchParams("view=dependencies&show=list")).show, "list");
  // A value meant for the other page is ignored, so each opens on its default.
  assert.equal(readStoryMapFilters(new URLSearchParams("view=analytics&show=list")).show, undefined);
  assert.equal(readStoryMapFilters(new URLSearchParams("view=dependencies&show=lead")).show, undefined);
  assert.equal(readStoryMapFilters(new URLSearchParams("show=lead")).show, undefined);
  const internal = getStoryMapForViewer(mapOf([["S-1", "merged"]]), engineer);
  assert.equal(filterStoryMapView(internal, { view: "analytics", show: "list" }).filter.analytics.show, "periods");
  assert.equal(filterStoryMapView(internal, { view: "dependencies", show: "lead" }).filter.dependencies.show, "graph");

  // Switching tabs never carries the open page's show across.
  const history = historyOf([], [["S-1", undefined, "planned", "2026-11-20T00:00:00.000Z"], ["S-1", "planned", "merged", "2026-11-22T00:00:00.000Z"]]);
  const render = params => renderToStaticMarkup(createElement(StoryMapBoard, {
    map: getStoryMapPage(mapOf([["S-1", "merged"]]), engineer, { history, searchParams: new URLSearchParams(params), now }),
    now,
    timeZone: "UTC",
  }));
  const lead = render("view=analytics&show=lead");
  assert.match(lead, /<h3>Lead time<\/h3>/);
  const tabs = [...lead.matchAll(/<a class="esm-tab" href="([^"]*)"/g)].map(match => match[1]);
  assert.ok(tabs.length >= 4, tabs.join(" "));
  for (const href of tabs) assert.doesNotMatch(href, /show=/, href);
  const list = render("view=dependencies&show=list");
  for (const [, href] of list.matchAll(/<a class="esm-tab" href="([^"]*)"/g)) assert.doesNotMatch(href, /show=/, href);
  // The other page's value opens each on its default view.
  assert.match(render("view=analytics&show=list"), /aria-current="page">Delivered<\/a>/);
  assert.doesNotMatch(render("view=dependencies&show=lead"), /Lead time/);
});

test("ESM-135: customers never get the Lead time view or its parameters", () => {
  const map = mapOf([["S-1", "merged"]]);
  const history = historyOf([], [["S-1", undefined, "planned", "2026-11-20T00:00:00.000Z"], ["S-1", "planned", "merged", "2026-11-22T00:00:00.000Z"]]);
  const view = getStoryMapPage(map, customer, { history, searchParams: new URLSearchParams("view=analytics&show=lead&release=builder-mvp"), now });
  assert.equal(view.filter.analytics, undefined);
  assert.equal(view.filter.view, undefined);
  const html = renderToStaticMarkup(createElement(StoryMapBoard, { map: view, now }));
  assert.doesNotMatch(html, /Lead time|esm-analytics/);
});
