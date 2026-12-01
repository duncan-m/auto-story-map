import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { stringify } from "yaml";
import { filterStoryMapView, getStoryMapForViewer, getStoryMapPage, parseStoryMap, parseStoryMapHistory, readStoryMapFilters } from "auto-story-map";
import { StoryMapBoard } from "auto-story-map/react";
import { defaultBurnRelease, releaseBurn } from "../dist/burn.js";

const sample = parseStoryMap(await readFile(new URL("./fixtures/builder-estimates.yaml", import.meta.url), "utf8"));
const engineer = { roles: ["engineer"] };
const customer = { roles: ["member"] };
// A Friday. The history file was made the day before, so today is not known.
const now = new Date("2026-11-27T12:00:00Z");
const mvp = "builder-mvp";
const other = "finance-follow-up";
const c = n => `c${String(n).padStart(6, "0")}`;
const at = (day, hour = 10) => `2026-11-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00.000Z`;
const base = (storyId, n, day, extra = {}) => ({ storyId, at: at(day), commit: c(n), ...extra });

/** A map with one story per entry, [id, release, status, fields], in the fixture's first activity. */
function mapOf(stories) {
  const document = structuredClone(sample);
  const template = document.stories[0];
  document.stories = stories.map(([id, release, status, fields = {}]) => ({
    id,
    title: `Story ${id}`,
    activity: template.activity,
    release,
    status,
    ...(status === "blocked" || status === "cut" ? { statusReason: "Not going ahead for now." } : {}),
    customer: { title: "A public story" },
    ...fields,
  }));
  return parseStoryMap(stringify(document));
}

/**
 * The map today, and its history. The first version, on 1 November, has S-0 (cut), S-1 and S-4
 * (planned, 3 and 8 points) in the MVP, and S-3 (planned, 2 points) in the other release. Then:
 * 20: S-1 and S-4 are merged. 21: S-2 is added already merged, with no estimate. 22: S-3 moves into
 * the MVP. 23: S-4, merged, moves out. 24: S-2 gets its first estimate, 5, after it was merged.
 * 25: S-5 is added, with no estimate. The file was made on 26 November.
 */
const map = mapOf([
  ["S-0", mvp, "cut"],
  ["S-1", mvp, "merged", { estimate: 3 }],
  ["S-2", mvp, "merged", { estimate: 5 }],
  ["S-3", mvp, "planned", { estimate: 2 }],
  ["S-4", other, "merged", { estimate: 8 }],
  ["S-5", mvp, "planned"],
]);
const history = parseStoryMapHistory({
  version: 1,
  generatedAt: at(26),
  complete: true,
  firstVersion: { commit: c(1), at: at(1, 9) },
  events: [
    { ...base("S-0", 1, 1), at: at(1, 9), type: "added", to: "cut", by: "Alex Morgan" },
    { ...base("S-1", 1, 1), at: at(1, 9), type: "added", to: "planned" },
    { ...base("S-3", 1, 1), at: at(1, 9), type: "added", to: "planned" },
    { ...base("S-4", 1, 1), at: at(1, 9), type: "added", to: "planned" },
    { ...base("S-1", 2, 20), type: "status", from: "planned", to: "merged" },
    { ...base("S-4", 2, 20), type: "status", from: "planned", to: "merged" },
    { ...base("S-2", 3, 21), type: "added", to: "merged" },
    { ...base("S-5", 6, 25), type: "added", to: "planned" },
  ],
  scopeEvents: [
    { ...base("S-3", 4, 22), type: "release", from: other, to: mvp, by: "Alex Morgan", mergedBy: "Bob Builder" },
    { ...base("S-4", 5, 23), type: "release", from: mvp, to: other },
    { ...base("S-2", 7, 24), type: "estimate", to: 5 },
  ],
});

const internal = (options = {}) => getStoryMapForViewer(map, engineer, { history, ...options });
const burnOf = (options = {}) => releaseBurn(internal(), { release: mvp, now, ...options });
const day = (burn, date) => burn.days.find(item => item.date === date);
const snap = (burn, date, units = "stories") => {
  const { scope, completed, remaining } = day(burn, date).snapshot;
  return [scope[units], completed[units], remaining[units]];
};
const render = (params, viewer = engineer, at = now) => renderToStaticMarkup(createElement(StoryMapBoard, {
  map: getStoryMapPage(map, viewer, { history, searchParams: new URLSearchParams(params), now: at }),
  now: at,
  timeZone: "UTC",
}));
const row = (html, label) => html.match(new RegExp(`<tr[^>]*><th scope="row">${label}</th>(.*?)</tr>`))?.[1];

test("ESM-132: added scope shows apart from completed work, with values at the time", () => {
  const burn = burnOf();
  assert.equal(burn.gap, undefined);
  assert.equal(burn.days[0].date, "2026-11-01");
  assert.equal(burn.clipped, false);
  assert.equal(burn.valuesAtTheTime, true);
  // Scope, completed and remaining, in stories, at the end of each day.
  assert.deepEqual(snap(burn, "2026-11-01"), [2, 0, 2]);
  assert.deepEqual(snap(burn, "2026-11-20"), [2, 2, 0]);
  // Added already merged: added scope and completed work on the same day.
  assert.deepEqual(snap(burn, "2026-11-21"), [3, 3, 0]);
  assert.deepEqual(day(burn, "2026-11-21").added, { stories: 1, points: 0 });
  assert.equal(day(burn, "2026-11-21").addedUnestimated, 1);
  // A move in adds scope, never completed work.
  assert.deepEqual(snap(burn, "2026-11-22"), [4, 3, 1]);
  assert.deepEqual(day(burn, "2026-11-22").entered.map(change => [change.storyId, change.kind, change.release]), [["S-3", "moved-in", other]]);
  // A completed story moving out is a removal, not a reopening.
  assert.deepEqual(snap(burn, "2026-11-23"), [3, 2, 1]);
  assert.deepEqual(day(burn, "2026-11-23").removed, { stories: 1, points: 8 });
  assert.deepEqual(day(burn, "2026-11-23").completion, []);
  // Points use each estimate at the time: S-2's counts only from the day it was given.
  assert.deepEqual(snap(burn, "2026-11-23", "points"), [5, 3, 2]);
  assert.deepEqual(snap(burn, "2026-11-24", "points"), [10, 8, 2]);
  assert.deepEqual(day(burn, "2026-11-24").added, { stories: 0, points: 5 });
  assert.deepEqual(snap(burn, "2026-11-25"), [4, 2, 2]);
  // A cut story is never in scope.
  assert.ok(burn.days.every(item => !item.snapshot?.scope.storyIds.includes("S-0")));
});

test("ESM-132: missing history is never drawn as zero", () => {
  const burn = burnOf();
  // The file was made on 26 November, so 27 November is not known.
  assert.equal(day(burn, "2026-11-26").unknown, undefined);
  assert.equal(day(burn, "2026-11-27").unknown, "after-history");
  assert.equal(day(burn, "2026-11-27").snapshot, undefined);

  // A release whose stories were done before the history starts has nothing to chart.
  const done = mapOf([["S-1", mvp, "planned"], ["S-9", other, "shipped"]]);
  const start = parseStoryMapHistory({
    version: 1,
    generatedAt: at(26),
    complete: true,
    firstVersion: { commit: c(1), at: at(1) },
    events: [{ ...base("S-1", 1, 1), type: "added", to: "planned" }, { ...base("S-9", 1, 1), type: "added", to: "shipped" }],
    scopeEvents: [],
  });
  const view = getStoryMapForViewer(done, engineer, { history: start });
  const label = view.releases.find(release => release.id === other);
  assert.equal(label.noHistory, true);
  const gap = releaseBurn(view, { release: other, now, noHistory: label.noHistory });
  assert.equal(gap.gap, "no-history");
  assert.deepEqual(gap.days, []);
  // A release the history never records a story in has none either.
  assert.equal(releaseBurn(view, { release: "reconciliation-internal", now }).gap, "no-stories");

  const html = renderToStaticMarkup(createElement(StoryMapBoard, {
    map: getStoryMapPage(done, engineer, { history: start, searchParams: new URLSearchParams(`view=analytics&show=release&release=${other}`), now }),
    now,
    timeZone: "UTC",
  }));
  assert.match(html, /<div class="esm-analytics-state" role="status"><h4>Not enough history to chart [^<]+<\/h4><p>Its stories were already merged, shipped or cut when the history starts on 1 Nov, so there is nothing to chart\. Missing days are never shown as zero\.<\/p><\/div>/);
  assert.doesNotMatch(html, /esm-burn|esm-analytics-table/);
});

test("ESM-132: the chart starts with the release's first story or the 8 or 12 week window, whichever is later", () => {
  const later = new Date("2027-01-20T12:00:00Z");
  const eight = burnOf({ now: later });
  assert.equal(eight.clipped, true);
  assert.equal(eight.days[0].date, "2026-11-26");
  assert.equal(eight.days.at(-1).date, "2027-01-20");
  const twelve = burnOf({ now: later, weeks: 12 });
  assert.equal(twelve.clipped, false);
  assert.equal(twelve.days[0].date, "2026-11-01");

  // Days after the file was made are one table row, not 55 rows of zero.
  const html = render(`view=analytics&show=release&release=${mvp}`, engineer, later);
  assert.match(html, /<tr class="esm-unknown"><th scope="row">27 Nov to 20 Jan, 55 days<\/th><td colSpan="5">Not known: after the history file was made<\/td><\/tr>/i);
  assert.match(html, /The chart starts with the last 8 weeks, on 26 Nov\. The release got its first story on 1 Nov\./);
});

test("ESM-132: reads burn, units and window on the Analytics tab, and opens on the release in progress", () => {
  assert.deepEqual(
    readStoryMapFilters(new URLSearchParams("view=analytics&show=release&burn=down&units=points&window=12&release=builder-mvp")),
    { query: undefined, status: undefined, view: "analytics", burn: "down", units: "points", weeks: 12, show: "release", release: "builder-mvp" },
  );
  assert.deepEqual(readStoryMapFilters(new URLSearchParams("view=analytics&burn=sideways&units=hours&window=10")), { query: undefined, status: undefined, view: "analytics" });
  const page = filterStoryMapView(internal(), { view: "analytics", show: "release", burn: "down", units: "points", weeks: 12 });
  assert.deepEqual(page.filter.analytics, { period: "day", completed: "merged", chart: "stories", show: "release", burn: "down", units: "points", weeks: 12 });

  const counts = (inProgress, planned) => ({ "in-progress": inProgress, planned });
  assert.equal(defaultBurnRelease([{ id: "a", storyCounts: counts(0, 2) }, { id: "b", storyCounts: counts(1, 0) }]), "b");
  assert.equal(defaultBurnRelease([{ id: "a", storyCounts: counts(0, 0) }, { id: "b", storyCounts: counts(0, 3) }]), "b");
  assert.equal(defaultBurnRelease([{ id: "a", storyCounts: counts(0, 0) }, { id: "b", storyCounts: counts(0, 0) }]), "b");
  assert.equal(defaultBurnRelease([]), undefined);
});

test("ESM-132: the board's Release progress view has tabs and menus on one row, then the heading, tiles, chart and table", () => {
  const html = render("view=analytics&show=release");
  // The release with planned work opens by default, and Release progress offers no All releases.
  assert.match(html, /<a class="esm-analytics-view" href="\?view=analytics&amp;show=release" aria-current="page">Release progress<\/a>/);
  assert.match(html, /<select class="esm-select" name="release" aria-label="Release"[^>]*><option value="builder-mvp" selected="">/);
  assert.doesNotMatch(html, /All releases/);
  // ESM-224: Measure and Time replace Units and Window, and Burn-up or Burn-down sits on the chart.
  assert.match(html, /name="measure" aria-label="Measure"[^>]*><option value="stories" selected="">Stories<\/option><option value="points">Points<\/option><\/select>/);
  assert.match(html, /name="time" aria-label="Time"[^>]*><option value="" selected="">Last 8 weeks<\/option><option value="12w">Last 12 weeks<\/option><\/select>/);
  assert.doesNotMatch(html, /name="burn"|name="units"|name="window"/);
  assert.match(html, /<nav class="esm-burn-switch" aria-label="Chart"><a class="esm-analytics-view" href="\?view=analytics&amp;show=release" aria-current="page">Burn-up<\/a><a class="esm-analytics-view" href="\?view=analytics&amp;show=release&amp;burn=down">Burn-down<\/a><\/nav><figure class="esm-burn"/);
  // The heading sits below the filters.
  assert.match(html, /<\/form><\/div><div class="esm-analytics esm-analytics-part"><h3>Release progress<\/h3><p class="esm-analytics-intro">/);
  assert.match(html, /<strong>In Builder workflow:<\/strong> it grew from 2 stories to 4 stories, and 2 are merged\./);
  assert.match(html, /<dt>Scope<\/dt><dd>4<small>3 added, 1 moved out, none cut<\/small><\/dd>/);
  assert.match(html, /<dt>Remaining<\/dt><dd>2<small>stories<\/small><\/dd>/);
  assert.match(html, /<p class="esm-analytics-points">Points: 10 in scope and 8 merged, from the 3 stories with an estimate\. The other story counts in stories only\.<\/p>/);
  // The chart is hidden from screen readers, because the table holds the same numbers.
  assert.match(html, /<figure class="esm-burn" aria-hidden="true"><svg viewBox="0 0 720 250" role="presentation" focusable="false">/);
  assert.match(html, /<caption class="esm-visually-hidden" id="[^"]+-burn-caption">Scope, completed and remaining stories in Builder workflow at the end of each UTC day, merged or shipped<\/caption>/);
  // 26 known days and one unknown: 8 rows, then the rest behind Show more, headers repeated for screen readers.
  assert.match(html, /<summary>Show 19 more days<\/summary>/);
  assert.match(html, /<thead class="esm-visually-hidden"><tr><th scope="col">Day \(UTC\)<\/th>/);
  assert.match(row(html, "Sat 21 Nov"), /<td class="esm-added">\+1<span class="esm-analytics-cov">1 new, 1 already merged<\/span><\/td>/);
  assert.match(row(html, "Sun 22 Nov"), /<td class="esm-added">\+1<span class="esm-analytics-cov">1 from [^<]+<\/span><\/td>/);
  assert.match(row(html, "Mon 23 Nov"), /<td class="esm-removed">−1<span class="esm-analytics-cov">S-4 to [^<]+<\/span><\/td><td>3<\/td><td>2<span class="esm-analytics-cov">1 moved or cut, not reopened<\/span><\/td><td>1<\/td>/);
  assert.match(html, /<tr class="esm-unknown"><th scope="row">Fri 27 Nov<\/th><td colSpan="5">Not known: after the history file was made<\/td><\/tr>/i);
  assert.match(html, /History known from 1 Nov 2026, up to 26 Nov 2026, 10:00 UTC\. Each day shows the release as it stood at the end of that UTC day/);
  assert.match(html, /The chart starts on 1 Nov, when the release got its first story\./);
});

test("ESM-132: points leave out stories with no estimate, and burn-down shows the work left", () => {
  const html = render(`view=analytics&show=release&release=${mvp}&burn=down&units=points`);
  assert.match(html, /<strong>In Builder workflow:<\/strong> 2 points are left\. Scope went from 11 points to 10 points\./);
  // Burn-down's tiles are Remaining, then Completed, and its table has no Scope column.
  assert.match(html, /<dl class="esm-analytics-totals esm-burn-tiles-3"><div class="esm-analytics-total esm-burn-base-tile"><dt>Baseline<\/dt><dd>—<small>none set\. A person sets one with <code>story-map release-baseline [^<]+<\/code><\/small><\/dd><\/div><div class="esm-analytics-total"><dt>Remaining<\/dt><dd>2<small>2 stories, 1 estimated<\/small><\/dd><\/div><div class="esm-analytics-total"><dt>Completed<\/dt>/);
  assert.match(html, /<thead><tr><th scope="col">Day \(UTC\)<\/th><th scope="col">Added<\/th><th scope="col">Removed<\/th><th scope="col">Completed<\/th><th scope="col">Remaining<\/th><\/tr><\/thead>/);
  assert.match(html, /<polyline class="esm-burn-left"/);
  assert.doesNotMatch(html, /esm-burn-scope/);
  // A story added with no estimate is named in the table, never counted as zero points.
  assert.match(row(html, "Sat 21 Nov"), /<td><span aria-hidden="true">—<\/span><span class="esm-visually-hidden">No points<\/span><span class="esm-analytics-cov">1 story added, not estimated<\/span><\/td>/);
  assert.match(html, /1 of 4 stories in Builder workflow had no estimate, so it is left out of points, not counted as zero\. Choose Stories to see it\./);
  assert.doesNotMatch(html, /esm-analytics-points/);
});

test("ESM-132: the view keeps no names from the history, and customers get no Release progress", () => {
  const view = internal();
  assert.deepEqual(view.history.firstVersion, { commit: c(1), at: at(1, 9) });
  assert.equal(view.history.scopeEvents.length, 3);
  assert.doesNotMatch(JSON.stringify(view.history), /Alex Morgan|Bob Builder/);

  const params = `view=analytics&show=release&release=${mvp}&burn=down&units=points&window=12`;
  const shown = getStoryMapPage(map, customer, { history, searchParams: new URLSearchParams(params), now });
  assert.equal(shown.audience, "all-users");
  assert.equal(shown.filter.analytics, undefined);
  assert.equal(shown.history, undefined);
  const json = JSON.stringify(shown);
  for (const leak of ["scopeEvents", "firstVersion", "burn", "units", "\"weeks\""]) assert.ok(!json.includes(leak), leak);
  assert.doesNotMatch(render(params, customer), /Release progress|esm-burn|esm-analytics/);
});
