import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { stringify } from "yaml";
import { filterStoryMapView, getStoryMapForViewer, getStoryMapPage, parseStoryMap, parseStoryMapHistory, readStoryMapFilters } from "auto-story-map";
import { StoryMapBoard } from "auto-story-map/react";

// The Analytics tab's one filter bar (ESM-224): view tabs, then Release, Measure and Time, then Shipped only.

const engineer = { roles: ["engineer"] };
const now = new Date("2026-11-08T12:00:00Z");
const at = day => `2026-11-${String(day).padStart(2, "0")}T10:00:00.000Z`;
const commit = n => `c${String(n).padStart(6, "0")}`;

const map = parseStoryMap(stringify({
  version: 1,
  id: "filters-demo",
  title: "Filters demo",
  visibility: "all-users",
  customer: { title: "Roadmap" },
  activities: [{ id: "build", title: "Build", customer: { title: "Build" } }],
  releases: [
    { id: "mvp", title: "0.1.0: First release", customer: { title: "First" } },
    { id: "next", title: "0.2.0: Later work", customer: { title: "Later" } },
  ],
  stories: [
    { id: "A", title: "Story A", activity: "build", release: "mvp", status: "shipped", estimate: 3, customer: { title: "A" } },
    { id: "B", title: "Story B", activity: "build", release: "mvp", status: "in-progress", customer: { title: "B" } },
    { id: "C", title: "Story C", activity: "build", release: "next", status: "planned", customer: { title: "C" } },
  ],
}));
const history = parseStoryMapHistory({
  version: 1,
  generatedAt: at(7),
  complete: true,
  firstVersion: { commit: commit(1), at: at(3) },
  events: [
    { storyId: "A", at: at(3), commit: commit(1), type: "added", to: "planned" },
    { storyId: "B", at: at(3), commit: commit(1), type: "added", to: "planned" },
    { storyId: "C", at: at(3), commit: commit(1), type: "added", to: "planned" },
    { storyId: "A", at: at(4), commit: commit(2), type: "status", from: "planned", to: "merged" },
    { storyId: "B", at: at(5), commit: commit(3), type: "status", from: "planned", to: "in-progress" },
    { storyId: "A", at: at(6), commit: commit(4), type: "status", from: "merged", to: "shipped" },
  ],
});

/** The same map with a baseline on Later work, which has one story with no estimate. */
const baselined = parseStoryMap(stringify({
  version: 1, id: "scope-demo", title: "Scope demo", visibility: "all-users", customer: { title: "Roadmap" },
  activities: [{ id: "build", title: "Build", customer: { title: "Build" } }],
  releases: [
    { id: "mvp", title: "0.1.0: First release", customer: { title: "First" } },
    { id: "next", title: "0.2.0: Later work", baselineDate: "2026-11-04", customer: { title: "Later" } },
  ],
  stories: [
    { id: "A", title: "Story A", activity: "build", release: "mvp", status: "in-progress", customer: { title: "A" } },
    { id: "C", title: "Story C", activity: "build", release: "next", status: "planned", customer: { title: "C" } },
  ],
}));

const render = params => renderToStaticMarkup(createElement(StoryMapBoard, {
  map: getStoryMapPage(map, engineer, { history, searchParams: new URLSearchParams(params), now }),
  now,
  timeZone: "UTC",
}));
const bar = html => html.slice(html.indexOf('<div class="esm-toolbar esm-analytics-toolbar">'), html.indexOf("</form></div>") + 13);
/** The bar's controls in order, by name, such as ["release", "measure", "time", "completed"]. */
const controls = html => [...bar(html).matchAll(/<(?:select|input type="checkbox")[^>]* name="([a-z]+)"|<input type="checkbox" role="switch"[^>]*name="([a-z]+)"/g)].map(match => match[1] ?? match[2]);
const viewLinks = html => Object.fromEntries([...bar(html).matchAll(/<a class="esm-analytics-view" href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map(match => [match[2], match[1].replaceAll("&amp;", "&")]));
const hidden = html => [...bar(html).matchAll(/<input type="hidden" name="([a-z]+)" value="([^"]*)"\/>/g)].map(match => `${match[1]}=${match[2]}`);

test("ESM-224: reads measure and time, and still reads the older chart, units, period and window", () => {
  const read = params => {
    const { query, status, view, ...rest } = readStoryMapFilters(new URLSearchParams(`view=analytics&${params}`));
    return rest;
  };
  assert.deepEqual(read("measure=points&time=12w"), { period: "week", chart: "points", units: "points", weeks: 12 });
  // Release progress can't count tokens, so it stays on stories while Delivered keeps tokens.
  assert.deepEqual(read("measure=tokens&time=6m"), { period: "month", chart: "tokens", weeks: 8 });
  assert.deepEqual(read("time=8d"), { period: "day", weeks: 8 });
  assert.deepEqual(read("time=8w"), { period: "week", weeks: 8 });
  // 0.8.3 links keep working, and the new names win when a link has both.
  assert.deepEqual(read("period=week&window=12&chart=spend&units=points&completed=shipped"), { period: "week", completed: "shipped", chart: "spend", units: "points", weeks: 12 });
  assert.deepEqual(read("chart=spend&units=points&measure=stories&period=month&time=12w"), { period: "week", chart: "stories", units: "stories", weeks: 12 });
  // Unknown values are ignored, as before, and Scope links open Release progress.
  assert.deepEqual(read("measure=hours&time=3y&time=forever"), {});
  assert.equal(filterStoryMapView(getStoryMapForViewer(map, engineer, { history }), { view: "analytics", show: "scope" }).filter.analytics.show, "release");
});

test("ESM-224: each view shows only the controls it uses, in the same order, with one Shipped only switch", () => {
  assert.deepEqual(controls(render("view=analytics")), ["measure", "time", "completed"]);
  assert.deepEqual(controls(render("view=analytics&show=release")), ["release", "measure", "time", "completed"]);
  assert.deepEqual(controls(render("view=analytics&show=lead")), ["release", "completed"]);
  assert.deepEqual(controls(render("view=analytics&show=flow")), ["release", "time"]);
  // Four view tabs, and no Chart, Units, Period, Window or Completed when menus.
  const html = render("view=analytics&show=release");
  assert.deepEqual(Object.keys(viewLinks(html)), ["Delivered", "Release progress", "Lead time", "Flow"]);
  assert.doesNotMatch(bar(html), /aria-label="(Chart|Units|Period|Window|Completed when)"/);
  // The bar stays a form with its Apply button, so it works without JavaScript.
  assert.match(bar(html), /<form class="esm-filters" aria-label="Analytics options" method="get">.*<button type="submit" class="esm-button esm-apply">Apply<\/button><\/form>/);
  // Shipped only is a switch, off by default, so stories count when they merge.
  assert.match(bar(render("view=analytics")), /<label class="esm-released-switch">Shipped only<input type="checkbox" role="switch" aria-describedby="[^"]+" name="completed" value="shipped"\/><\/label>/);
  assert.match(bar(render("view=analytics&completed=shipped")), /name="completed" checked="" value="shipped"\/>/);
  assert.match(render("view=analytics&completed=shipped"), /1 story was shipped/);
});

test("ESM-224: switching views keeps every choice, and a view falls back quietly on one it can't use", () => {
  const delivered = render("view=analytics&measure=tokens&time=6m&completed=shipped");
  assert.match(bar(delivered), /<option value="tokens" selected="">Tokens<\/option>/);
  assert.match(bar(delivered), /<option value="6m" selected="">Last 6 months, by month<\/option>/);
  const progressHref = viewLinks(delivered)["Release progress"];
  assert.equal(progressHref, "?view=analytics&show=release&measure=tokens&time=6m&completed=shipped");

  // Release progress can't use Tokens or 6 months, so it shows Stories and 8 weeks, without a warning.
  const progress = render(progressHref.slice(1));
  // Those options send the choices they stand in for, so changing another control keeps them.
  assert.match(bar(progress), /name="measure"[^>]*><option value="tokens" selected="">Stories<\/option><option value="points">Points<\/option><\/select>/);
  assert.match(bar(progress), /name="time"[^>]*><option value="6m" selected="">Last 8 weeks<\/option><option value="12w">Last 12 weeks<\/option><\/select>/);
  assert.match(bar(render("view=analytics&show=flow&time=8w")), /name="time"[^>]*><option value="8w" selected="">Last 8 weeks<\/option>/);
  assert.match(bar(render("view=analytics&show=release")), /name="measure"[^>]*><option value="stories" selected="">Stories<\/option>.*name="time"[^>]*><option value="" selected="">Last 8 weeks<\/option>/);
  assert.match(bar(progress), /name="completed" checked=""/);
  assert.doesNotMatch(progress, /esm-filter-warning|can&#x27;t|not available/);
  // Its links keep them, so going back to Delivered restores them.
  assert.equal(viewLinks(progress).Delivered, "?view=analytics&measure=tokens&time=6m&completed=shipped");
  assert.match(progress, /<a class="esm-analytics-view" href="\?view=analytics&amp;show=release&amp;measure=tokens&amp;time=6m&amp;completed=shipped&amp;burn=down">Burn-down<\/a>/);

  // A view without a control keeps its choice as a hidden field, so Apply doesn't drop it.
  assert.deepEqual(hidden(render("view=analytics&show=flow&measure=points&completed=shipped&release=mvp")), ["view=analytics", "show=flow", "measure=points", "completed=shipped"]);
  assert.deepEqual(hidden(render("view=analytics&show=lead&time=12w&burn=down")), ["view=analytics", "show=lead", "time=12w", "burn=down"]);
  // Release progress offers one release, the others All releases too.
  assert.doesNotMatch(bar(progress), /All releases/);
  assert.match(bar(render("view=analytics&show=flow")), /<option value="" selected="">All releases<\/option>/);
});

test("ESM-224: links from 0.8.3 and 0.8.4 open the same view with the same choices", () => {
  const cases = [
    ["view=analytics&period=week&window=12&chart=points", "Delivered", ["measure:points", "time:12w"]],
    ["view=analytics&period=month&completed=shipped", "Delivered", ["measure:stories", "time:6m", "completed:on"]],
    ["view=analytics&show=release&release=mvp&units=points&window=12&burn=down&completed=shipped", "Release progress", ["release:mvp", "measure:points", "time:12w", "completed:on"]],
    ["view=analytics&show=scope&release=next", "Release progress", ["release:next", "measure:stories", "time:", "completed:off"]],
    ["view=analytics&show=lead&release=mvp&completed=shipped", "Lead time", ["release:mvp", "completed:on"]],
    ["view=analytics&show=flow&release=mvp", "Flow", ["release:mvp", "time:"]],
  ];
  for (const [params, view, expected] of cases) {
    const html = bar(render(params));
    assert.match(html, new RegExp(`aria-current="page">${view}</a>`), params);
    const chosen = expected.map(choice => {
      const [name] = choice.split(":");
      if (name === "completed") return `completed:${/name="completed" checked=""/.test(html) ? "on" : "off"}`;
      const select = new RegExp(`name="${name}"[^>]*>(.*?)</select>`).exec(html)?.[1] ?? "";
      return `${name}:${/<option value="([^"]*)" selected="">/.exec(select)?.[1]}`;
    });
    assert.deepEqual(chosen, expected, params);
  }
  // Burn-down still opens from an old link, now as the chart's second button.
  assert.match(render("view=analytics&show=release&release=mvp&burn=down"), /<a class="esm-analytics-view" href="[^"]+" aria-current="page">Burn-down<\/a>/);
});

test("ESM-224: board.js applies the Shipped only switch as soon as it flips", async () => {
  class FakeInput {
    constructor(name) { this.name = name; }
  }
  globalThis.HTMLInputElement = FakeInput;
  globalThis.HTMLSelectElement = class {};
  const listeners = {};
  let submitted = 0;
  const form = { dataset: {}, querySelector: () => null, addEventListener: (type, handler) => { listeners[type] = handler; }, requestSubmit: () => submitted++ };
  const { enhanceStoryMapFilters } = await import("auto-story-map/board.js");
  enhanceStoryMapFilters({ querySelectorAll: () => [form] });
  listeners.change({ target: new FakeInput("completed") });
  assert.equal(submitted, 1);
});

test("ESM-224: Flow shows the last 8 weeks, or 12 from its Time menu", () => {
  const old = "2026-08-01T10:00:00.000Z";
  const long = parseStoryMapHistory({ ...history, firstVersion: { commit: commit(1), at: old }, events: history.events.map(item => (item.type === "added" ? { ...item, at: old } : item)) });
  const flow = params => renderToStaticMarkup(createElement(StoryMapBoard, {
    map: getStoryMapPage(map, engineer, { history: long, searchParams: new URLSearchParams(params), now }),
    now,
    timeZone: "UTC",
  }));
  assert.match(flow("view=analytics&show=flow"), /Days 9 to 56 of the flow in all releases, continued/);
  assert.match(flow("view=analytics&show=flow&time=12w"), /Days 9 to 84 of the flow in all releases, continued/);
});

test("ESM-224: an old Scope link without a release opens Release progress on the first release with a baseline", () => {
  const html = renderToStaticMarkup(createElement(StoryMapBoard, {
    map: getStoryMapPage(baselined, engineer, { history, searchParams: new URLSearchParams("view=analytics&show=scope"), now }),
    now,
    timeZone: "UTC",
  }));
  assert.match(bar(html), /aria-current="page">Release progress<\/a>/);
  assert.match(bar(html), /<option value="next" selected="">0.2.0: Later work<\/option>/);
  // Without show=scope, Release progress still opens on the release in progress.
  const plain = renderToStaticMarkup(createElement(StoryMapBoard, {
    map: getStoryMapPage(baselined, engineer, { history, searchParams: new URLSearchParams("view=analytics&show=release"), now }),
    now,
    timeZone: "UTC",
  }));
  assert.match(bar(plain), /<option value="mvp" selected="">0.1.0: First release<\/option>/);
});

test("ESM-224: in points, a baseline with no estimates shows a dash and draws no line or sentence", () => {
  const html = renderToStaticMarkup(createElement(StoryMapBoard, {
    map: getStoryMapPage(baselined, engineer, { history, searchParams: new URLSearchParams("view=analytics&show=release&release=next&measure=points"), now }),
    now,
    timeZone: "UTC",
  }));
  assert.match(html, /<dt>Baseline<\/dt><dd>—<small>points agreed on 4 Nov<\/small>/);
  assert.doesNotMatch(html, /esm-burn-base"|baseline of 0/);
  // In stories, the same baseline counts its one story.
  const stories = renderToStaticMarkup(createElement(StoryMapBoard, {
    map: getStoryMapPage(baselined, engineer, { history, searchParams: new URLSearchParams("view=analytics&show=release&release=next"), now }),
    now,
    timeZone: "UTC",
  }));
  assert.match(stories, /<dt>Baseline<\/dt><dd>1<small>agreed on 4 Nov<\/small>/);
  assert.match(stories, /<g class="esm-burn-base">/);
});
