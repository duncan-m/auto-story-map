import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { stringify } from "yaml";
import { getStoryMapForViewer, getStoryMapPage, parseStoryMap, parseStoryMapHistory } from "auto-story-map";
import { StoryMapBoard } from "auto-story-map/react";
import { releaseLaneProgress } from "../dist/release-progress.js";

const sample = parseStoryMap(await readFile(new URL("./fixtures/builder-estimates.yaml", import.meta.url), "utf8"));
const engineer = { roles: ["engineer"] };
const customer = { roles: ["member"] };
const now = new Date("2026-11-27T12:00:00Z");

/** The fixture's first activity, with stories given as [id, release, status, fields], and customer copy where the release has it. */
function mapOf(stories) {
  const document = structuredClone(sample);
  const activity = document.stories[0].activity;
  document.stories = stories.map(([id, release, status, fields = {}]) => ({
    id,
    title: `Story ${id}`,
    activity,
    release,
    status,
    ...(status === "blocked" || status === "cut" ? { statusReason: "Not going ahead for now." } : {}),
    ...(release === "reconciliation-internal" ? {} : { customer: { title: `Public story ${id}` } }),
    ...fields,
  }));
  return parseStoryMap(stringify(document));
}

// builder-mvp is in progress, finance-follow-up shipped with one cut, reconciliation-internal blocked.
const map = mapOf([
  ["S-1", "builder-mvp", "shipped"],
  ["S-2", "builder-mvp", "merged"],
  ["S-3", "builder-mvp", "in-progress"],
  ["S-4", "builder-mvp", "blocked"],
  ["S-5", "finance-follow-up", "shipped"],
  ["S-6", "finance-follow-up", "cut"],
  ["S-7", "reconciliation-internal", "blocked"],
  ["S-8", "reconciliation-internal", "planned"],
]);

const render = (view, props = {}) => renderToStaticMarkup(createElement(StoryMapBoard, { map: view, now, ...props }));
const lanes = html => [...html.matchAll(/<(a|span) class="esm-lane-progress"( href="([^"]*)")?>(.*?)<\/\1>/g)]
  .map(([, , , href, inner]) => ({ href: href?.replaceAll("&amp;", "&"), text: inner.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|") }));

test("ESM-134: works out done, left, blocked and cut from the release's story counts, naming the milestone", () => {
  const counts = (fields) => ({ planned: 0, "in-progress": 0, blocked: 0, merged: 0, shipped: 0, cut: 0, ...fields });
  assert.deepEqual(releaseLaneProgress(counts({ shipped: 1, merged: 1, "in-progress": 1, blocked: 1 })),
    { milestone: "merged", total: 4, done: 2, shipped: 1, merged: 1, left: 2, blocked: 1, cut: 0 });
  // Every done story shipped, so the summary says shipped. Cut stories are left out of the total.
  assert.deepEqual(releaseLaneProgress(counts({ shipped: 1, cut: 1 })),
    { milestone: "shipped", total: 1, done: 1, shipped: 1, merged: 0, left: 0, blocked: 0, cut: 1 });
  // Nothing done yet: merged, the default milestone.
  assert.equal(releaseLaneProgress(counts({ planned: 2 })).milestone, "merged");
  assert.equal(releaseLaneProgress(counts({})), undefined);
});

test("ESM-134: each internal lane summarises its delivery and links to the release in Analytics", () => {
  const view = getStoryMapPage(map, engineer, { searchParams: new URLSearchParams(), now });
  const html = render(view);
  assert.deepEqual(lanes(html).map(lane => lane.href), [
    "?view=analytics&show=release&release=builder-mvp&completed=merged",
    "?view=analytics&show=release&release=finance-follow-up&completed=shipped",
    "?view=analytics&show=release&release=reconciliation-internal&completed=merged",
  ]);
  const [mvp, follow, reconciliation] = lanes(html).map(lane => lane.text);
  assert.match(mvp, /^\|2 of 4\| merged\|2 left\| · \|1 blocked\|/);
  assert.match(mvp, /Release progress for Builder workflow: 2 of 4 stories merged, 2 left, 1 blocked\. Opens Analytics/);
  assert.match(follow, /^\|1 of 1\| shipped\|1 cut\|/);
  assert.match(follow, /1 of 1 story shipped, 1 cut and not counted\./);
  assert.doesNotMatch(follow, /left/);
  assert.match(reconciliation, /0 of 2 stories merged, 2 left, 1 blocked\./);
  // Shipped stories are the solid part of the bar, and merged ones the lighter part.
  assert.match(html, /esm-lane-bar-shipped" style="width:25%"><\/span><span class="esm-lane-bar-merged" style="width:25%"/);
  assert.doesNotMatch(html, /esm-release-count/);
});

test("ESM-134: the counts are the whole map's, whatever the filters show, and the link keeps the filters", () => {
  const view = getStoryMapPage(map, engineer, { searchParams: new URLSearchParams("q=S-1"), now });
  const html = render(view);
  const [mvp] = lanes(html);
  assert.equal(mvp.href, "?q=S-1&view=analytics&show=release&release=builder-mvp&completed=merged");
  assert.match(mvp.text, /2 of 4 stories merged/);
});

test("ESM-134: without the board's parameters the summary has no link, and customers keep the story count", () => {
  const html = render(getStoryMapForViewer(map, engineer, { now }));
  assert.equal(lanes(html).length, 3);
  assert.ok(lanes(html).every(lane => lane.href === undefined));
  assert.doesNotMatch(html, /Opens Analytics/);

  for (const view of [getStoryMapForViewer(map, customer), getStoryMapPage(map, customer, { searchParams: new URLSearchParams("view=analytics&show=release&release=builder-mvp"), now })]) {
    const page = render(view);
    assert.doesNotMatch(page, /esm-lane-progress|Release progress|Analytics|view=analytics/);
    assert.match(page, /esm-release-count/);
  }
});

test("ESM-134: a release whose stories were all added already done says there is no history to chart", () => {
  const history = parseStoryMapHistory({
    version: 1,
    generatedAt: "2026-11-27T10:00:00.000Z",
    complete: true,
    firstVersion: { commit: "aaaaaa1", at: "2026-11-01T09:00:00.000Z" },
    events: [
      ...["S-1", "S-2", "S-3", "S-4"].map(storyId => ({ storyId, type: "added", to: "planned", at: "2026-11-01T09:00:00.000Z", commit: "aaaaaa1" })),
      // finance-follow-up's stories arrived already shipped and cut, and never changed.
      { storyId: "S-5", type: "added", to: "shipped", at: "2026-11-02T09:00:00.000Z", commit: "bbbbbb2" },
      { storyId: "S-6", type: "added", to: "cut", at: "2026-11-02T09:00:00.000Z", commit: "bbbbbb2" },
      // S-8 arrived already merged, but S-7 was later moved into its release, which is history to chart.
      { storyId: "S-7", type: "added", to: "blocked", at: "2026-11-02T09:00:00.000Z", commit: "bbbbbb2" },
      { storyId: "S-8", type: "added", to: "merged", at: "2026-11-02T09:00:00.000Z", commit: "bbbbbb2" },
    ],
    scopeEvents: [{ storyId: "S-8", type: "release", from: "builder-mvp", to: "reconciliation-internal", at: "2026-11-03T09:00:00.000Z", commit: "cccccc3" }],
  });
  const view = getStoryMapPage(map, engineer, { history, searchParams: new URLSearchParams(), now });
  assert.deepEqual(view.releases.map(release => [release.id, release.noHistory]), [
    ["builder-mvp", undefined],
    ["finance-follow-up", true],
    ["reconciliation-internal", undefined],
  ]);
  const [, follow] = lanes(render(view));
  assert.match(follow.text, /No history to chart\|/);
  assert.match(follow.text, /1 cut and not counted\. No history to chart\. Opens Analytics/);
  // Without history, nothing says there is none to chart: the Analytics tab explains how to add it.
  assert.ok(getStoryMapForViewer(map, engineer).releases.every(release => release.noHistory === undefined));
  assert.equal(getStoryMapForViewer(map, customer, { history }).releases.some(release => "noHistory" in release), false);
});

test("ESM-134: an unfiltered board's lane counts its hidden cut story apart, and an all-cut release says so", () => {
  const html = render(getStoryMapForViewer(sample, engineer));
  // The board hides the cut card with CSS, and the summary needs no active and all story counts.
  assert.match(html, /data-hide-inactive=""/);
  const reconciliation = html.slice(html.indexOf("Reconciliation discovery</button>"));
  assert.match(reconciliation, /<span class="esm-lane-progress-count" aria-hidden="true"><strong>All<\/strong> 1 cut<\/span>/);
  assert.match(reconciliation, /Release progress for Reconciliation discovery: all 1 story cut\./);
  assert.doesNotMatch(reconciliation.slice(0, reconciliation.indexOf('class="esm-cell"')), /0 of 0|not counted|esm-lane-cut/);
});
