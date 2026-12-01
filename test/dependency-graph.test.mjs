import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { stringify } from "yaml";
import { getStoryMapPage, parseStoryMap, readStoryMapFilters } from "auto-story-map";
import { StoryMapBoard } from "auto-story-map/react";
import { makeStoryMapResponse } from "../example/host.mjs";
// Internal module: the layout is not public, but the tab's geometry depends on it.
import { defaultDependencyRelease, dependencyGraph, dependencyGraphSizes } from "../dist/dependency-graph.js";

const sample = parseStoryMap(await readFile(new URL("./fixtures/builder-estimates.yaml", import.meta.url), "utf8"));
const engineer = { roles: ["engineer"] };
const regular = { roles: ["member"] };
const mvp = "builder-mvp";
const later = "finance-follow-up";
const internalOnly = "reconciliation-internal";

/** Stories for the layout alone: [id, release, status, dependsOn]. */
const storiesOf = rows => rows.map(([id, release, status, dependsOn = []]) => ({ id, title: `Story ${id}`, release, status, dependsOn: dependsOn.map(item => ({ id: item })) }));

/** A map with the fixture's activities and releases, one story per row, all shown to customers. */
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

test("ESM-140: lays out columns by longest path, with arrows from each prerequisite to the story waiting for it", () => {
  const graph = dependencyGraph(storiesOf([
    ["A", later, "shipped"],
    ["B", later, "planned", ["A"]],
    ["C", mvp, "planned", ["A", "B"]],
    ["D", mvp, "in-progress"],
    ["E", mvp, "cut", ["C"]],
  ]), mvp);
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  assert.deepEqual(graph.nodes.map(node => [node.id, node.layer]), [["A", 0], ["D", 0], ["B", 1], ["C", 2]], "C waits for B, which waits for A; the release's cut story is left out");
  assert.deepEqual(graph.edges.map(edge => [edge.from, edge.to, edge.met]), [["A", "B", true], ["A", "C", true], ["B", "C", false]]);
  assert.equal(graph.inRelease, 2);
  assert.equal(graph.outside, 2);
  assert.equal(byId.get("B").inRelease, false);
  const { nodeWidth, nodeHeight, gapX, padding } = dependencyGraphSizes;
  assert.equal(byId.get("C").x, padding + 2 * (nodeWidth + gapX));
  assert.equal(graph.width, padding * 2 + 3 * nodeWidth + 2 * gapX);
  assert.equal(graph.height, padding * 2 + 2 * nodeHeight + dependencyGraphSizes.gapY);
  // Each arrow leaves its prerequisite's right edge and ends at the dependent's left edge.
  const edge = graph.edges.find(item => item.from === "B");
  assert.match(edge.path, new RegExp(`^M${byId.get("B").x + nodeWidth} ${byId.get("B").y + nodeHeight / 2} C`));
  assert.match(edge.path, new RegExp(` ${byId.get("C").x} ${byId.get("C").y + nodeHeight / 2}$`));
  assert.match(edge.arrow, new RegExp(`^M${byId.get("C").x} `));
});

test("ESM-140: Direct keeps the release's stories and their direct prerequisites, and Full chain follows every link", () => {
  const stories = storiesOf([["A", later, "merged"], ["B", later, "planned", ["A"]], ["C", mvp, "planned", ["B"]]]);
  assert.deepEqual(dependencyGraph(stories, mvp).nodes.map(node => node.id), ["A", "B", "C"]);
  assert.deepEqual(dependencyGraph(stories, mvp, { depth: "direct" }).nodes.map(node => node.id), ["B", "C"]);
  assert.equal(dependencyGraph(stories, "none"), undefined, "a release with no stories has no graph");
});

test("ESM-140: orders each column to reduce crossings, and gives the same layout every time", () => {
  // In map order X sits above Y, but X's dependent is below Y's, so the arrows would cross.
  const stories = storiesOf([["X", later, "planned"], ["Y", later, "planned"], ["P", mvp, "planned", ["Y"]], ["Q", mvp, "planned", ["X"]]]);
  const graph = dependencyGraph(stories, mvp);
  const row = id => graph.nodes.find(node => node.id === id).row;
  assert.equal(row("Q") > row("P"), row("X") > row("Y"), "each prerequisite sits on its dependent's side, so the arrows do not cross");
  assert.deepEqual(dependencyGraph(stories, mvp), graph);
});

test("ESM-140: survives a cycle in an unvalidated map and ignores unknown and repeated links", () => {
  const graph = dependencyGraph(storiesOf([["A", mvp, "planned", ["B", "B", "nope", "A"]], ["B", mvp, "planned", ["A"]]]), mvp);
  assert.deepEqual(graph.nodes.map(node => node.id).sort(), ["A", "B"]);
  assert.equal(graph.edges.length, 2);
});

test("ESM-140: opens on the first release with planned or in-progress stories", () => {
  const releases = [{ id: "one" }, { id: "two" }];
  assert.equal(defaultDependencyRelease(releases, storiesOf([["A", "one", "shipped"], ["B", "two", "planned"]])), "two");
  assert.equal(defaultDependencyRelease(releases, storiesOf([["A", "one", "shipped"]])), "one");
  assert.equal(defaultDependencyRelease([], []), undefined);
});

test("ESM-140: the layout stays fast on a generated map ten times the size of this one", async () => {
  const current = parseStoryMap(await readFile(new URL("../product/story-map.yaml", import.meta.url), "utf8"));
  const size = current.stories.length * 10;
  // Each story depends on up to two of the 30 stories before it, more densely than this map does.
  const stories = Array.from({ length: size }, (_, index) => ({
    id: `S-${index}`,
    title: `Story ${index}`,
    release: `r${Math.floor(index / 7)}`,
    status: index % 3 ? "planned" : "merged",
    dependsOn: [index - 1 - (index * 7) % 30, index - 1 - (index * 13) % 30].filter(item => item >= 0).map(item => ({ id: `S-${item}` })),
  }));
  const start = performance.now();
  const graph = dependencyGraph(stories, `r${Math.floor(size / 7) - 1}`);
  const elapsed = performance.now() - start;
  assert.ok(graph.nodes.length > 200, `a long chain: ${graph.nodes.length} nodes`);
  assert.ok(elapsed < 2000, `laid out in ${elapsed.toFixed(0)} ms`);
});

test("ESM-140: reads the Dependencies tab's parameters, ignoring unknown values", () => {
  assert.deepEqual(
    readStoryMapFilters(new URLSearchParams("view=dependencies&release=builder-mvp&depth=direct&show=list")),
    { query: undefined, status: undefined, view: "dependencies", depth: "direct", show: "list", release: "builder-mvp" },
  );
  assert.deepEqual(readStoryMapFilters(new URLSearchParams("view=dependencies&depth=far&show=tree")), { query: undefined, status: undefined, view: "dependencies" });
});

const linked = () => mapOf([
  ["BUILDER-101", mvp, "merged"],
  ["BUILDER-102", mvp, "planned", ["BUILDER-101", "FINANCE-201"]],
  ["FINANCE-201", later, "planned"],
  ["FINANCE-202", internalOnly, "planned"],
]);

test("ESM-140: the Dependencies tab draws the release's graph on the server, with a button per story that opens its panel", () => {
  const html = board(linked(), "view=dependencies&release=builder-mvp");
  assert.match(html, /<a class="esm-tab" href="\?view=dependencies" aria-current="page">Dependencies<\/a>/);
  assert.match(html, /<svg class="esm-dep-edges"[^>]*aria-hidden="true"/);
  assert.equal(html.match(/<g class="esm-dep-edge"/g).length, 2);
  assert.match(html, /<g class="esm-dep-edge" data-met="">/, "the merged prerequisite's arrow is marked as met");
  assert.match(html, /2 stories in Builder workflow · 1 prerequisite from other releases/);
  // Nodes are buttons, in column order, each naming its story and opening a panel the page has.
  const nodes = [...html.matchAll(/<button type="button" class="esm-dep-node"[^>]*aria-label="([^"]*)"[^>]*popover[tT]arget="([^"]+)"/g)];
  assert.deepEqual(nodes.map(([, label]) => label.split(",")[0]), ["BUILDER-101", "FINANCE-201", "BUILDER-102"]);
  assert.match(nodes[2][1], /^BUILDER-102, Story BUILDER-102\. Planned, At risk\. In this release\. Depends on BUILDER-101 and FINANCE-201\.$/);
  assert.match(nodes[1][1], /From Finance follow-up\./);
  for (const [, , panel] of nodes) assert.match(html, new RegExp(`<div [^>]*id="${panel}"`), `panel ${panel} is on the page`);
  assert.match(html, /At risk · 1/, "FINANCE-201 is unfinished in a later release");
  // The suggested order and risks sit beside it, and the story map's own toolbar does not.
  assert.match(html, /<aside class="esm-dep-side" aria-label="Delivery order">[\s\S]*Suggested order/);
  assert.doesNotMatch(html, /class="esm-grid"/);
  // The toolbar works without JavaScript: a form for the release, and links for depth and view.
  assert.match(html, /<input type="hidden" name="view" value="dependencies"\/>/);
  assert.match(html, /<option value="builder-mvp" selected="">/);
  assert.match(html, /href="\?view=dependencies&amp;release=builder-mvp&amp;depth=direct"/);
  assert.match(html, /href="\?view=dependencies&amp;release=builder-mvp&amp;show=list"/);
});

test("ESM-140: the list view holds the graph's stories and links as a table", () => {
  const html = board(linked(), "view=dependencies&release=builder-mvp&show=list");
  assert.doesNotMatch(html, /esm-dep-canvas/);
  assert.match(html, /<table class="esm-dep-list"><caption class="esm-visually-hidden">Dependencies of Builder workflow<\/caption>/);
  const rows = [...html.matchAll(/<tr( data-in-release="")?><th scope="row">[\s\S]*?<span class="esm-card-id">([^<]+)<\/span>/g)].map(([, inRelease, id]) => [id, !!inRelease]);
  assert.deepEqual(rows, [["BUILDER-101", true], ["FINANCE-201", false], ["BUILDER-102", true]]);
  assert.match(html, /<span class="esm-dep-link" data-met="">BUILDER-101<span class="esm-visually-hidden"> \(done\)<\/span><\/span>, <span class="esm-dep-link">FINANCE-201<span class="esm-visually-hidden"> \(not done\)<\/span>/);
  assert.match(html, /<button type="button" class="esm-dep-list-story" aria-haspopup="dialog" popover[tT]arget="[^"]+"><span class="esm-card-id">BUILDER-102/);
});

test("ESM-140: says when nothing records a dependency, or the map has no releases", () => {
  const unlinked = board(mapOf([["BUILDER-101", mvp, "planned"], ["BUILDER-102", mvp, "planned"]]), "view=dependencies");
  assert.match(unlinked, /No story in or behind Builder workflow records a dependency yet, so the graph has no arrows\. Missing links are unknown, not independence\./);
  assert.match(unlinked, /No order to suggest: no story in Builder workflow records a dependency\./);
  assert.match(unlinked, /class="esm-dep-node"/, "the release's stories still show");

  const done = board(mapOf([["BUILDER-101", mvp, "shipped"]]), "view=dependencies&release=builder-mvp");
  assert.match(done, /No order to suggest: Builder workflow has no planned or in-progress stories\./);
  const empty = board(mapOf([["BUILDER-101", mvp, "shipped"]]), "view=dependencies&release=finance-follow-up");
  assert.match(empty, /Finance follow-up has no stories yet, so there are no dependencies to show\./);

  // A valid map has releases, but a hand-built view may not.
  const view = getStoryMapPage(sample, engineer, { searchParams: new URLSearchParams("view=dependencies") });
  const none = renderToStaticMarkup(createElement(StoryMapBoard, { map: { ...view, releases: [], stories: [] } }));
  assert.match(none, /This map has no releases yet, so there are no dependencies to show\./);

  // A hand-built view's story whose activity the view lacks has no panel, so its node is not a button.
  const orphan = getStoryMapPage(linked(), engineer, { searchParams: new URLSearchParams("view=dependencies&release=builder-mvp") });
  const html = renderToStaticMarkup(createElement(StoryMapBoard, { map: { ...orphan, stories: orphan.stories.map(story => story.id === "FINANCE-201" ? { ...story, activity: "gone" } : story) } }));
  assert.match(html, /<div class="esm-dep-node"[^>]*role="img" aria-label="FINANCE-201, /);
});

test("ESM-140: an unknown release opens the default one, as no release does", () => {
  // ESM-141 adds a note that the link is stale, and nothing else.
  const stale = board(linked(), "view=dependencies&release=no-such-release").replace(/<p class="esm-dep-note esm-dep-stale" role="note">[^<]*<\/p>/, "");
  assert.equal(stale, board(linked(), "view=dependencies"));
});

test("ESM-140: customers get no Dependencies tab and no dependency data, in the page or its JSON", async () => {
  const document = linked();
  const html = board(document, "view=dependencies&release=builder-mvp", regular);
  assert.doesNotMatch(html, /esm-dep|Dependencies|Suggested order/);
  for (const path of ["/story-map?view=dependencies&release=builder-mvp", "/api/story-map?view=dependencies&release=builder-mvp"]) {
    const payload = await makeStoryMapResponse(path, document, regular).text();
    assert.doesNotMatch(payload, /esm-dep|dependsOn|dependents|readiness|Suggested order/, path);
  }
});

test("ESM-140: board.js zooms, fits and pans the graph", async t => {
  const { enhanceStoryMapDependencyGraphs, nextDependencyZoom, dependencyZoom } = await import("auto-story-map/board.js");
  const sizes = { viewWidth: 400, viewHeight: 300, width: 800, height: 300 };
  assert.equal(nextDependencyZoom(1, "fit", sizes), 0.5);
  assert.equal(nextDependencyZoom(1, "fit", { ...sizes, width: 100, height: 100 }), 1, "fit never enlarges");
  assert.equal(nextDependencyZoom(1, "fit", { ...sizes, width: 100_000 }), dependencyZoom.min);
  assert.equal(nextDependencyZoom(1, "in", sizes), dependencyZoom.step);
  assert.equal(nextDependencyZoom(dependencyZoom.max, "in", sizes), dependencyZoom.max);
  assert.equal(nextDependencyZoom(dependencyZoom.min, "out", sizes), dependencyZoom.min);

  class FakeElement {
    constructor(tag) { this.tag = tag; this.listeners = {}; this.children = []; this.attributes = {}; this.dataset = {}; this.style = {}; }
    addEventListener(type, handler) { this.listeners[type] = handler; }
    setAttribute(name, value) { this.attributes[name] = value; }
    append(...children) { this.children.push(...children); }
    closest() { return null; }
  }
  const saved = { Element: globalThis.Element, document: globalThis.document };
  const created = [];
  Object.defineProperty(globalThis, "Element", { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, "document", { value: { createElement: tag => { const element = new FakeElement(tag); created.push(element); return element; } }, configurable: true, writable: true });
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  });

  const graph = Object.assign(new FakeElement("div"), { style: { width: "800px", height: "300px" } });
  let controls;
  const canvas = Object.assign(new FakeElement("div"), {
    clientWidth: 400, clientHeight: 300, scrollLeft: 0, scrollTop: 0,
    querySelector: selector => (selector === ".esm-dep-graph" ? graph : null),
    before: element => { controls = element; },
  });
  const root = { querySelectorAll: () => [canvas] };
  enhanceStoryMapDependencyGraphs(root);
  enhanceStoryMapDependencyGraphs(root);
  assert.equal(created.filter(element => element.tag === "div").length, 1, "controls are added once");
  assert.equal(controls.attributes["aria-label"], "Zoom");
  const [zoomOut, zoomIn, fit] = controls.children;
  assert.deepEqual(controls.children.map(button => button.attributes["aria-label"]), ["Zoom out", "Zoom in", "Fit the graph in view"]);

  fit.listeners.click();
  assert.equal(graph.style.zoom, "0.5");
  zoomIn.listeners.click();
  assert.equal(graph.style.zoom, "0.625");
  zoomOut.listeners.click();
  assert.equal(graph.style.zoom, "0.5");
  let prevented = 0;
  canvas.listeners.keydown({ key: "+", target: canvas, preventDefault: () => prevented++ });
  assert.equal(graph.style.zoom, "0.625");
  canvas.listeners.keydown({ key: "0", target: new FakeElement("button"), preventDefault: () => prevented++ });
  canvas.listeners.keydown({ key: "x", target: canvas, preventDefault: () => prevented++ });
  assert.equal(prevented, 1, "only zoom keys on the graph itself are taken");

  // Dragging the background pans; pressing a story does not.
  canvas.scrollLeft = 0;
  canvas.scrollTop = 0;
  const scrollbar = new FakeElement("div");
  canvas.listeners.pointerdown({ button: 0, clientX: 100, clientY: 100, target: scrollbar, pointerId: 1 });
  assert.equal("esmPanning" in canvas.dataset, false, "a press outside the graph, such as on a scrollbar, does not pan");
  const background = Object.assign(new FakeElement("svg"), { closest: selector => (selector === ".esm-dep-graph" ? graph : null) });
  canvas.listeners.pointerdown({ button: 0, clientX: 100, clientY: 100, target: background, pointerId: 1 });
  assert.equal(canvas.dataset.esmPanning, "");
  canvas.listeners.pointermove({ clientX: 60, clientY: 80 });
  assert.deepEqual([canvas.scrollLeft, canvas.scrollTop], [40, 20]);
  canvas.listeners.pointerup();
  assert.equal("esmPanning" in canvas.dataset, false);
  canvas.listeners.pointermove({ clientX: 0, clientY: 0 });
  assert.deepEqual([canvas.scrollLeft, canvas.scrollTop], [40, 20], "moving after release does not pan");
  const node = Object.assign(new FakeElement("button"), { closest: () => graph });
  canvas.listeners.pointerdown({ button: 0, clientX: 0, clientY: 0, target: node, pointerId: 2 });
  assert.equal("esmPanning" in canvas.dataset, false);
});

test("ESM-140: at an earlier version, the Dependencies tab's links and form keep the version", () => {
  const view = getStoryMapPage(linked(), engineer, { searchParams: new URLSearchParams("view=dependencies&release=builder-mvp") });
  const html = renderToStaticMarkup(createElement(StoryMapBoard, { map: { ...view, filter: { ...view.filter, version: "v1.0.0" } } }));
  assert.match(html, /<input type="hidden" name="version" value="v1.0.0"\/>/);
  assert.match(html, /href="\?version=v1\.0\.0&amp;view=dependencies&amp;release=builder-mvp&amp;depth=direct"/);
  assert.match(html, /href="\?version=v1\.0\.0&amp;view=dependencies&amp;release=builder-mvp&amp;show=list"/);
});
