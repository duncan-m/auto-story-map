import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { stringify } from "yaml";
import {
  flowDefaultDays,
  flowMaxDays,
  getStoryMapForViewer,
  getStoryMapPage,
  parseStoryMap,
  parseStoryMapHistory,
  readStoryMapFilters,
  storyMapFlow,
  storyStatuses,
} from "auto-story-map";
import { StoryMapBoard } from "auto-story-map/react";

const engineer = { roles: ["engineer"] };
const now = new Date("2026-11-08T12:00:00Z");
const c = n => `c${String(n).padStart(6, "0")}`;
const at = (day, hour = 10) => `2026-11-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00.000Z`;
const event = (storyId, n, day, extra = {}) => ({ storyId, at: at(day, extra.hour ?? 10), commit: c(n), ...(extra.pullRequest ? { pullRequest: extra.pullRequest } : {}) });

function mapOf(stories) {
  return parseStoryMap(stringify({
    version: 1,
    id: "flow-demo",
    title: "Flow demo",
    visibility: "all-users",
    customer: { title: "Roadmap" },
    activities: [{ id: "build", title: "Build", customer: { title: "Build" } }],
    releases: [
      { id: "mvp", title: "0.1.0: First release", customer: { title: "First" } },
      { id: "next", title: "0.2.0: Later work", customer: { title: "Later" } },
    ],
    stories: stories.map(([id, release, status]) => ({
      id,
      title: `Story ${id}`,
      activity: "build",
      release,
      status,
      ...(status === "cut" || status === "blocked" ? { statusReason: "Waiting on a supplier." } : {}),
      customer: { title: `Public ${id}` },
    })),
  }));
}

// The map today. E was added after the history file was made.
const today = [
  ["A", "mvp", "shipped"],
  ["B", "mvp", "merged"],
  ["C", "mvp", "in-progress"],
  ["D", "mvp", "blocked"],
  ["F", "next", "merged"],
  ["E", "mvp", "planned"],
];

/**
 * The first version, on 3 November, has A, B, C and D planned in the MVP and F already merged in
 * the MVP. 4: A starts. 5: A and B merge, C starts. 6: D is blocked, and F moves to Next.
 * 7: A ships.
 */
const history = parseStoryMapHistory({
  version: 1,
  generatedAt: at(7, 18),
  complete: true,
  firstVersion: { commit: c(1), at: at(3) },
  events: [
    { ...event("A", 1, 3), type: "added", to: "planned" },
    { ...event("B", 1, 3), type: "added", to: "planned" },
    { ...event("C", 1, 3), type: "added", to: "planned" },
    { ...event("D", 1, 3), type: "added", to: "planned" },
    { ...event("F", 1, 3), type: "added", to: "merged" },
    { ...event("A", 2, 4), type: "status", from: "planned", to: "in-progress" },
    { ...event("A", 3, 5, { pullRequest: 3 }), type: "status", from: "in-progress", to: "merged" },
    { ...event("B", 3, 5, { pullRequest: 3 }), type: "status", from: "planned", to: "merged" },
    { ...event("C", 4, 5, { hour: 14 }), type: "status", from: "planned", to: "in-progress" },
    { ...event("D", 5, 6, { pullRequest: 5 }), type: "status", from: "planned", to: "blocked", reason: "Waiting on a supplier." },
    { ...event("A", 6, 7, { pullRequest: 6 }), type: "status", from: "merged", to: "shipped" },
  ],
  scopeEvents: [
    { ...event("F", 5, 6, { pullRequest: 5 }), type: "release", from: "mvp", to: "next" },
  ],
});

const map = mapOf(today);
const view = getStoryMapForViewer(map, engineer, { history });
const counts = day => day.counts && Object.fromEntries(Object.entries(day.counts).filter(([, n]) => n));

test("ESM-138: each known day counts every story once, in its status at the end of the day", () => {
  const flow = storyMapFlow(view, { now });
  // The window starts on the history's first day, not four weeks back.
  assert.deepEqual(flow.days.map(day => day.date), ["2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-07", "2026-11-08"]);
  assert.deepEqual(flow.days.slice(0, 5).map(counts), [
    { planned: 4, merged: 1 },
    { planned: 3, "in-progress": 1, merged: 1 },
    { "in-progress": 1, merged: 3, planned: 1 },
    { "in-progress": 1, merged: 3, blocked: 1 },
    { "in-progress": 1, merged: 2, blocked: 1, shipped: 1 },
  ]);
  for (const day of flow.days.filter(day => day.counts)) {
    assert.equal(Object.keys(day.counts).length, storyStatuses.length, "every status has a count");
    assert.equal(day.total, 5, "each story counts once a day");
    assert.equal(day.end, new Date(Date.parse(`${day.date}T00:00:00Z`) + 86_400_000).toISOString());
  }
  // The 8th starts after the file was made, so it is unknown rather than zero.
  assert.deepEqual(flow.days.at(-1), { date: "2026-11-08", end: "2026-11-09T00:00:00.000Z", unknown: "after-history" });
  assert.deepEqual(flow.undated, ["E"]);
  assert.equal(flow.knownFrom, at(3));
  assert.equal(flow.complete, true);
  assert.equal(flow.valuesAtTheTime, true);
  // The same map and history always give the same result.
  assert.deepEqual(storyMapFlow(view, { now }), flow);
});

test("ESM-138: a shorter window ends today, days before the history are unknown, and the size is bounded", () => {
  assert.deepEqual(storyMapFlow(view, { now, days: 2 }).days.map(day => day.date), ["2026-11-07", "2026-11-08"]);
  assert.equal(storyMapFlow(view, { now, days: 0 }).days.length, 1);
  assert.equal(storyMapFlow(view, { now: new Date("2027-12-31T00:00:00Z"), days: 10_000 }).days.length, flowMaxDays);
  assert.equal(flowDefaultDays, 28);

  // A history with no changes knows no day.
  const empty = getStoryMapForViewer(map, engineer, { history: parseStoryMapHistory({ version: 1, generatedAt: at(7), complete: true, events: [] }) });
  const flow = storyMapFlow(empty, { now, days: 3 });
  assert.deepEqual(flow.days.map(day => day.unknown), ["before-history", "before-history", "before-history"]);
  assert.equal(flow.knownFrom, undefined);
});

test("ESM-138: narrowed to a release, a story counts in the release it was in that day", () => {
  const mvp = storyMapFlow(view, { now, release: "mvp" });
  assert.equal(mvp.release, "mvp");
  // F was in the MVP until it moved to Next on the 6th.
  assert.deepEqual(mvp.days.slice(2, 4).map(day => [day.date, day.counts?.merged, day.total]), [["2026-11-05", 3, 5], ["2026-11-06", 2, 4]]);
  const next = storyMapFlow(view, { now, release: "next" });
  assert.deepEqual(next.days.slice(0, 5).map(day => day.total), [0, 0, 0, 1, 1]);
  assert.deepEqual(next.undated, [], "E is in the MVP, so it is not listed for Next");
  assert.deepEqual(next.waiting.map(story => story.id), ["F"]);
});

test("ESM-138: waiting stories are listed longest first, with waits the history does not know last", () => {
  const flow = storyMapFlow(view, { now });
  assert.deepEqual(flow.waiting.map(story => [story.id, story.status, story.since]), [
    ["B", "merged", at(5)],
    ["C", "in-progress", at(5, 14)],
    ["D", "blocked", at(6)],
    // F was already merged in the history's first version, so its wait may be much longer.
    ["F", "merged", undefined],
  ]);
  assert.equal(flow.waiting[0].waitedMs, Date.parse(now) - Date.parse(at(5)));
  assert.equal(flow.waiting[3].waitedMs, undefined);
  // Shipped and planned stories are not waiting.
  assert.equal(flow.waiting.some(story => ["A", "E"].includes(story.id)), false);
});

function render(params, options = {}) {
  return renderToStaticMarkup(createElement(StoryMapBoard, {
    map: getStoryMapPage(map, engineer, { history, searchParams: new URLSearchParams(params), now }),
    now,
    timeZone: "UTC",
    preservedParams: { view: "internal" },
    ...options,
  }));
}

test("ESM-138: the Flow view shows the bands, a day table and the stories waiting now, each linking to its panel", () => {
  const html = render("view=analytics&show=flow");
  assert.match(html, /<a class="esm-analytics-view" href="[^"]*show=flow[^"]*" aria-current="page">Flow<\/a>/);
  assert.match(html, /<h3>Cumulative flow<\/h3><p class="esm-analytics-intro">Each band counts the stories in one status at the end of each day\. A band that widens is work piling up there\.<\/p>/);
  assert.match(html, /<p class="esm-analytics-finding"><strong>Across the map:<\/strong> 1 blocked, 1 in progress, 2 merged but not shipped on 7 Nov; merged work waiting to ship peaked at 3 on 5 Nov\.<\/p>/);
  assert.match(html, /<svg class="esm-flow-chart" viewBox="0 0 1000 240" aria-hidden="true">/);
  for (const status of ["shipped", "merged", "in-progress", "blocked", "planned", "cut"]) {
    assert.match(html, new RegExp(`<path class="esm-flow-band" data-status="${status}"`));
  }
  assert.match(html, /<caption class="esm-visually-hidden" id="[^"]+-flow-caption">Stories by status at the end of each day in all releases, newest first<\/caption>/);
  assert.match(html, /<tr class="esm-empty"><th scope="row">8 Nov<\/th><td colSpan="\d+" class="esm-analytics-note">After the history file was made<\/td><\/tr>/);
  assert.match(html, /<h3>Waiting now<\/h3>/);
  assert.match(html, /<span class="esm-status" data-status="merged">Merged<\/span><\/td><th scope="row" class="esm-analytics-story"><a href="\?view=internal&amp;story=B#esm-story-B"><span class="esm-card-id">B<\/span>Story B<\/a><\/th><td class="esm-analytics-note">0.1.0<\/td><td>5 Nov<\/td>/);
  assert.match(html, /<td><span class="esm-analytics-none">before the history<\/span><\/td><td><span class="esm-analytics-none">not known<\/span><\/td>/);
  assert.match(html, /1 story is not in the history yet, so it is in no day\./);
  assert.match(html, /because the history does not record when a story leaves the map/);
  // Nothing in the view names a person.
  const part = html.slice(html.indexOf("<h3>Cumulative flow</h3>"));
  assert.doesNotMatch(part, /esm-history-by/);
});

test("ESM-138: narrowed to a release, the Flow view says so, and long tables put the rest behind Show more", () => {
  const html = render("view=analytics&show=flow&release=next");
  assert.match(html, /<strong>In 0.2.0:<\/strong> 1 merged but not shipped on 7 Nov\./);
  assert.match(html, /A story counts in the release it was in that day\./);

  // Twelve days of history: the table shows 8 and the rest behind Show more.
  const long = parseStoryMapHistory({ ...history, firstVersion: { commit: c(1), at: "2026-10-27T10:00:00.000Z" }, events: [{ ...history.events[0], at: "2026-10-27T10:00:00.000Z" }, ...history.events.slice(1)] });
  const more = renderToStaticMarkup(createElement(StoryMapBoard, {
    map: getStoryMapPage(map, engineer, { history: long, searchParams: new URLSearchParams("view=analytics&show=flow"), now }),
    now,
    timeZone: "UTC",
  }));
  assert.match(more, /<summary>Show 5 more days<\/summary>/);
  assert.match(more, /Days 9 to 13 of the flow in all releases, continued/);
});

test("ESM-138: only the Analytics tab reads show=flow and show=scope", () => {
  const show = params => readStoryMapFilters(new URLSearchParams(params)).show;
  assert.equal(show("view=analytics&show=flow"), "flow");
  // ESM-224: the Scope view joined Release progress, and filterStoryMapView opens that.
  assert.equal(show("view=analytics&show=scope"), "scope");
  assert.equal(show("view=dependencies&show=flow"), undefined);
  assert.equal(show("view=internal&show=scope"), undefined);
});
