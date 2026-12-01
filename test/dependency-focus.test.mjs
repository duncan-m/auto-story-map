import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { stringify } from "yaml";
import { filterStoryMapView, getStoryMapForViewer, getStoryMapPage, parseStoryMap, readStoryMapFilters } from "auto-story-map";
import { StoryMapBoard } from "auto-story-map/react";
import { makeStoryMapResponse } from "../example/host.mjs";
// Internal module: the layout is not public, but the tab's focus and truncation depend on it.
import { dependencyGraph, dependencyGraphLimit } from "../dist/dependency-graph.js";

const sample = parseStoryMap(await readFile(new URL("./fixtures/builder-estimates.yaml", import.meta.url), "utf8"));
const engineer = { roles: ["engineer"] };
const regular = { roles: ["member"] };
const mvp = "builder-mvp";
const later = "finance-follow-up";
const internalOnly = "reconciliation-internal";

/** Stories for the layout alone: [id, release, status, dependsOn]. */
const storiesOf = rows => rows.map(([id, release, status, dependsOn = []]) => ({ id, title: `Story ${id}`, release, status, dependsOn: dependsOn.map(item => ({ id: item })) }));

/** A map with the fixture's activities and releases, one story per row, all shown to customers except the internal-only release's. */
function mapOf(rows) {
  const document = structuredClone(sample);
  const template = document.stories[0];
  document.stories = rows.map(([id, release, status, dependsOn]) => ({
    id,
    title: `Story ${id}`,
    activity: template.activity,
    release,
    status,
    ...(release === internalOnly ? {} : { customer: { title: `Customer ${id}` } }),
    ...(status === "blocked" || status === "cut" ? { statusReason: "Not going ahead for now." } : {}),
    ...(dependsOn?.length ? { dependsOn } : {}),
  }));
  return parseStoryMap(stringify(document));
}

const board = (document, query, viewer = engineer) =>
  renderToStaticMarkup(createElement(StoryMapBoard, { map: getStoryMapPage(document, viewer, { searchParams: new URLSearchParams(query) }), now: new Date("2026-12-01T00:00:00Z") }));

/** A chain across three releases: A ← B ← C ← D, and E waits for C. */
const chain = () => storiesOf([
  ["A", later, "shipped"],
  ["B", later, "planned", ["A"]],
  ["C", mvp, "planned", ["B"]],
  ["D", internalOnly, "planned", ["C"]],
  ["E", later, "in-progress", ["C"]],
  ["F", mvp, "planned"],
]);

test("ESM-141: a story focus shows its prerequisites and the stories waiting for it, one link away or the full chain", () => {
  const direct = dependencyGraph(chain(), mvp, { story: "C", depth: "direct" });
  assert.deepEqual(direct.nodes.map(node => node.id).sort(), ["B", "C", "D", "E"], "F shares the release but is not linked, and A is two links away");
  assert.deepEqual(direct.focus, { id: "C", prerequisites: 1, dependents: 2 });
  const full = dependencyGraph(chain(), mvp, { story: "C" });
  assert.deepEqual(full.nodes.map(node => node.id).sort(), ["A", "B", "C", "D", "E"]);
  assert.deepEqual(full.focus, { id: "C", prerequisites: 2, dependents: 2 });
  assert.deepEqual(full.nodes.filter(node => node.focus).map(node => node.id), ["C"]);
  // Other releases are relative to the focused story's own, whatever release is passed.
  const byId = new Map(dependencyGraph(chain(), later, { story: "C" }).nodes.map(node => [node.id, node]));
  assert.equal(byId.get("C").inRelease, true);
  assert.equal(byId.get("B").inRelease, false);
  assert.equal(byId.get("D").inRelease, false);
});

test("ESM-141: follows a deep chain in both directions without reaching the dependents' other prerequisites", () => {
  const rows = Array.from({ length: 12 }, (_, index) => [`S${index}`, index < 6 ? later : mvp, "planned", index ? [`S${index - 1}`] : []]);
  rows.push(["X", later, "planned"], ["Y", mvp, "planned", ["S11", "X"]]);
  const graph = dependencyGraph(storiesOf(rows), mvp, { story: "S6" });
  assert.deepEqual(graph.focus, { id: "S6", prerequisites: 6, dependents: 6 });
  assert.equal(graph.nodes.some(node => node.id === "X"), false, "X is a prerequisite of a dependent, not of S6");
  assert.deepEqual(graph.nodes.map(node => node.layer), graph.nodes.map((_, index) => index), "one column per link");
});

test("ESM-141: a status filter leaves stories out but keeps the focused story, and counts what it hid", () => {
  const keep = story => story.status !== "shipped" && story.status !== "in-progress";
  const graph = dependencyGraph(chain(), mvp, { story: "C", keep: story => story.id !== "C" && keep(story) });
  assert.deepEqual(graph.nodes.map(node => node.id).sort(), ["B", "C", "D"]);
  assert.equal(graph.filtered, 2);
  // The chain still runs through the stories it hides, so B's prerequisite is found and then left out.
  const release = dependencyGraph(chain(), mvp, { keep: story => story.status === "planned" });
  assert.deepEqual(release.nodes.map(node => node.id).sort(), ["B", "C", "F"]);
  assert.equal(release.filtered, 1);
  assert.equal(dependencyGraph(chain(), mvp, { keep: () => false }), undefined, "nothing left to show");
});

test("ESM-141: a large graph leaves out merged and shipped prerequisites, never an unfinished one", () => {
  // One release story waits for 25 merged stories and 3 unfinished ones, one behind a merged story.
  const rows = [
    ...Array.from({ length: 25 }, (_, index) => [`M${index}`, later, "merged"]),
    ["U1", later, "planned"],
    ["U2", later, "blocked"],
    ["U3", later, "planned"],
    ["M-mid", later, "merged", ["U3"]],
    ["R", mvp, "planned", [...Array.from({ length: 25 }, (_, index) => `M${index}`), "U1", "U2", "M-mid"]],
  ];
  const stories = storiesOf(rows);
  const full = dependencyGraph(stories, mvp);
  assert.equal(full.nodes.length, 30);
  assert.equal(full.truncated, 0);
  const truncated = dependencyGraph(stories, mvp, { limit: dependencyGraphLimit });
  assert.deepEqual(truncated.nodes.map(node => node.id).sort(), ["R", "U1", "U2"], "U3 is reached only through a merged story");
  assert.equal(truncated.truncated, 27);
  assert.deepEqual(truncated.edges.map(edge => [edge.from, edge.met]).sort(), [["U1", false], ["U2", false]], "every blocking link stays");
  // A merged story in the release itself is never left out.
  const merged = dependencyGraph(storiesOf(rows.map(row => row[0] === "R" ? [...row.slice(0, 2), "merged", row[3]] : row)), mvp, { limit: dependencyGraphLimit });
  assert.ok(merged.nodes.some(node => node.id === "R"));
  assert.equal(dependencyGraph(stories, mvp, { limit: 30 }).truncated, 0, "a graph within its limit is shown whole");
});

test("ESM-141: reads a story focus, statuses and nodes=all on the Dependencies tab", () => {
  assert.deepEqual(
    readStoryMapFilters(new URLSearchParams("view=dependencies&story=BUILDER-102&status=planned&nodes=all")),
    { query: undefined, status: ["planned"], view: "dependencies", nodes: "all", story: "BUILDER-102" },
  );
  assert.equal(readStoryMapFilters(new URLSearchParams("nodes=some")).nodes, undefined);
  const view = getStoryMapForViewer(linked(), engineer);
  const state = query => filterStoryMapView(view, readStoryMapFilters(new URLSearchParams(query))).filter;
  assert.deepEqual(state("view=dependencies&story=BUILDER-102&nodes=all").dependencies, { depth: "chain", show: "graph", nodes: "all", story: "BUILDER-102" });
  assert.equal(state("view=dependencies&story=BUILDER-102").story, undefined, "the story focuses the graph instead of opening its panel");
  // The tab shows every status by default, so choosing the board's default statuses still narrows it, and every status does not.
  assert.deepEqual(state("view=dependencies&status=planned&status=in-progress&status=merged&status=shipped").dependencies.status, ["planned", "in-progress", "merged", "shipped"]);
  assert.equal(state("view=dependencies&status=all").dependencies.status, undefined);
  assert.deepEqual(state("view=dependencies&story=GONE-1&release=gone").dependencies.stale, { story: "GONE-1", release: "gone" });
  assert.equal(state("view=dependencies&release=builder-mvp").dependencies.stale, undefined);
  // Another page's filter state has none of it.
  assert.equal(state("view=analytics&story=GONE-1").dependencies, undefined);
});

const linked = () => mapOf([
  ["BUILDER-101", mvp, "merged"],
  ["BUILDER-102", mvp, "planned", ["BUILDER-101", "FINANCE-201"]],
  ["FINANCE-201", later, "planned"],
  ["FINANCE-202", internalOnly, "planned", ["BUILDER-102"]],
  ["FINANCE-203", later, "shipped"],
]);

test("ESM-141: the tab focuses on a story, with its release's stories to choose from and the other releases labelled", () => {
  const html = board(linked(), "view=dependencies&story=BUILDER-102");
  assert.match(html, /<ul class="esm-segments" aria-label="Focus on"><li><a class="esm-segment" href="\?view=dependencies&amp;release=builder-mvp">Release<\/a><\/li><li><a class="esm-segment" href="\?view=dependencies&amp;story=BUILDER-102" aria-current="true">Story<\/a>/);
  assert.match(html, /<select class="esm-select esm-dep-story-select" name="story" aria-label="Story"[^>]*><optgroup label="[^"]+"><option value="BUILDER-101">BUILDER-101 Story BUILDER-101<\/option><option value="BUILDER-102" selected="">/);
  assert.doesNotMatch(html, /aria-label="Release"/, "the story menu replaces the release menu");
  assert.match(html, /2 prerequisites · 1 story waiting for BUILDER-102 · 2 stories from other releases/);
  const nodes = [...html.matchAll(/<button type="button" class="esm-dep-node"( data-in-release="")?( data-focus="")?[^>]*aria-label="([^",]+)/g)].map(([, inRelease, focus, id]) => [id, !!inRelease, !!focus]);
  assert.deepEqual(nodes.sort(), [["BUILDER-101", true, false], ["BUILDER-102", true, true], ["FINANCE-201", false, false], ["FINANCE-202", false, false]]);
  assert.match(html, /aria-label="BUILDER-102, Story BUILDER-102\. Planned, At risk\. The focused story\. In this release\./);
  assert.match(html, /<i data-key="focus" aria-hidden="true"><\/i>BUILDER-102, the focused story/);
  // Links keep the focus, and the release view's Story choice starts on its first story.
  assert.match(html, /href="\?view=dependencies&amp;story=BUILDER-102&amp;depth=direct"/);
  assert.match(html, /href="\?view=dependencies&amp;story=BUILDER-102&amp;show=list"/);
  assert.match(board(linked(), "view=dependencies&release=builder-mvp"), /href="\?view=dependencies&amp;story=BUILDER-101">Story<\/a>/);
  // The list view marks the focused row.
  assert.match(board(linked(), "view=dependencies&story=BUILDER-102&show=list"), /<tr data-in-release="" data-focus=""><th scope="row">[\s\S]*?BUILDER-102/);
});

test("ESM-141: a story with no links says so, and so does a release with no planned work for its Story choice", () => {
  const html = board(linked(), "view=dependencies&story=FINANCE-203");
  assert.match(html, /FINANCE-203 records no dependency, and no story waits for it, so the graph has no arrows\./);
  assert.match(html, /0 prerequisites · 0 stories waiting for FINANCE-203 · 0 stories from other releases/);
  // A map with releases but no stories has no story to focus on, so the Story choice is text.
  const view = getStoryMapPage(sample, engineer, { searchParams: new URLSearchParams("view=dependencies") });
  const empty = renderToStaticMarkup(createElement(StoryMapBoard, { map: { ...view, stories: [] } }));
  assert.match(empty, /<span class="esm-segment" aria-disabled="true">Story<\/span>/);
});

test("ESM-141: a stale story or release link says so and shows the same view as no link", () => {
  const strip = html => html.replace(/<p class="esm-dep-note esm-dep-stale" role="note">[^<]*<\/p>/, "");
  const fresh = board(linked(), "view=dependencies");
  const staleStory = board(linked(), "view=dependencies&story=GONE-9");
  assert.match(staleStory, /This link names story GONE-9, which this map does not have, so it shows Builder workflow instead\. The link may be out of date\./);
  assert.equal(strip(staleStory), fresh);
  const staleRelease = board(linked(), "view=dependencies&release=old-release");
  assert.match(staleRelease, /This link names release old-release, which this map does not have/);
  assert.equal(strip(staleRelease), fresh);
  // A stale story with a good release falls back to the release.
  assert.match(board(linked(), "view=dependencies&story=GONE-9&release=finance-follow-up"), /names story GONE-9, which this map does not have, so it shows Finance follow-up instead/);
  assert.doesNotMatch(fresh, /esm-dep-stale/);
  assert.doesNotMatch(board(linked(), "view=dependencies&story=BUILDER-102&release=gone"), /esm-dep-stale/, "a focused story ignores the release");
});

test("ESM-141: the status filter narrows the graph, says what it left out, and links back to every status", () => {
  const html = board(linked(), "view=dependencies&story=BUILDER-102&status=planned");
  const ids = [...html.matchAll(/class="esm-dep-node"[^>]*aria-label="([^",]+)/g)].map(([, id]) => id).sort();
  assert.deepEqual(ids, ["BUILDER-102", "FINANCE-201", "FINANCE-202"]);
  assert.match(html, /The status filter leaves out 1 story linked here, so some arrows between the stories shown may be missing\. <a href="\?view=dependencies&amp;story=BUILDER-102">Show every status<\/a>/);
  // The menu shows the tab's own choice, every status by default.
  assert.match(html, /<span class="esm-visually-hidden">Status: <\/span>Planned/);
  assert.match(board(linked(), "view=dependencies"), /<span class="esm-visually-hidden">Status: <\/span>All statuses/);
  // The hidden fields leave the statuses to the menu, so a choice replaces them.
  assert.doesNotMatch(html, /type="hidden" name="status"/);
  assert.match(html, /href="\?view=dependencies&amp;story=BUILDER-102&amp;depth=direct&amp;status=planned"/);
  // Nothing in or behind the release matches.
  const none = board(linked(), "view=dependencies&release=builder-mvp&status=blocked");
  assert.match(none, /No stories in or behind Builder workflow match the status filter</);
  assert.match(none, /No story in or behind Builder workflow has a status the filter chooses\. <a href="\?view=dependencies&amp;release=builder-mvp">Show every status<\/a>/);
});

test("ESM-141: a large release graph is truncated with a link to show it all, and back", () => {
  // Three release stories wait for eight merged stories each, and one also for an unfinished story.
  const merged = index => `FINANCE-${300 + index}`;
  const rows = [
    ...Array.from({ length: 24 }, (_, index) => [merged(index), later, "merged"]),
    ["FINANCE-399", later, "planned"],
    ...[0, 1, 2].map(group => [`BUILDER-11${group}`, mvp, "planned", [...Array.from({ length: 8 }, (_, index) => merged(group * 8 + index)), ...(group ? [] : ["FINANCE-399"])]]),
  ];
  const html = board(mapOf(rows), "view=dependencies&release=builder-mvp");
  assert.equal(html.match(/class="esm-dep-node"/g).length, 4);
  assert.match(html, /24 merged or shipped stories are left out to keep the graph readable\. Every unfinished prerequisite is still shown\. <a href="\?view=dependencies&amp;release=builder-mvp&amp;nodes=all">Show all 28 stories<\/a>/);
  const all = board(mapOf(rows), "view=dependencies&release=builder-mvp&nodes=all");
  assert.equal(all.match(/class="esm-dep-node"/g).length, 28);
  assert.match(all, /Showing all 28 stories\. <a href="\?view=dependencies&amp;release=builder-mvp">Leave out merged and shipped prerequisites<\/a>/);
  assert.match(all, /href="\?view=dependencies&amp;release=builder-mvp&amp;show=list&amp;nodes=all"/, "the other choices keep the full graph");
  assert.doesNotMatch(all, /type="hidden" name="nodes"/, "a new release or story starts truncated");
});

test("ESM-141: the story panel links to the story's focused graph, keeping the version and leaving out the board's statuses", () => {
  const html = board(linked(), "status=planned");
  assert.match(html, /<p class="esm-dependencies-graph"><a href="\?view=dependencies&amp;story=BUILDER-102">Show in Dependencies<\/a><\/p>/);
  assert.doesNotMatch(html, /story=FINANCE-203">Show in Dependencies/, "a story with no links has no Dependencies section");
  const view = getStoryMapPage(linked(), engineer, { searchParams: new URLSearchParams("view=dependencies&story=BUILDER-102") });
  const versioned = renderToStaticMarkup(createElement(StoryMapBoard, { map: { ...view, filter: { ...view.filter, version: "v1.0.0" } } }));
  assert.match(versioned, /href="\?version=v1\.0\.0&amp;view=dependencies&amp;story=BUILDER-101">Show in Dependencies/);
  assert.match(versioned, /href="\?version=v1\.0\.0&amp;view=dependencies&amp;story=BUILDER-102&amp;depth=direct"/);
  assert.match(versioned, /<input type="hidden" name="version" value="v1.0.0"\/>/);
});

test("ESM-141: customers get no focus, no stale note and no dependency data, in the page or its JSON", async () => {
  const document = linked();
  for (const query of ["view=dependencies&story=BUILDER-102", "view=dependencies&story=FINANCE-202", "view=dependencies&story=GONE-9&release=gone"]) {
    const html = board(document, query, regular);
    assert.doesNotMatch(html, /esm-dep|Dependencies|does not have|Show in Dependencies/, query);
    for (const path of [`/story-map?${query}`, `/api/story-map?${query}`]) {
      const payload = await makeStoryMapResponse(path, document, regular).text();
      assert.doesNotMatch(payload, /esm-dep|dependsOn|dependents|readiness|GONE-9|"stale"/, path);
    }
  }
  // An internal-only story is unknown to a customer, as a story that does not exist is.
  const customerView = getStoryMapForViewer(document, regular);
  const state = query => filterStoryMapView(customerView, readStoryMapFilters(new URLSearchParams(query))).filter;
  assert.deepEqual(state("view=dependencies&story=FINANCE-202"), state("view=dependencies&story=GONE-9"));
});
