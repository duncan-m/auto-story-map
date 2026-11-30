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
import { getStoryMapForViewer, parseStoryMap, storyMapToJson } from "auto-story-map";
import { StoryMapBoard } from "auto-story-map/react";
import { makeStoryMapResponse } from "../example/host.mjs";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const sample = parseStoryMap(await readFile(new URL("./fixtures/builder-estimates.yaml", import.meta.url), "utf8"));
const engineer = { roles: ["engineer"] };
const regular = { roles: ["member"] };

/**
 * A map with the fixture's activities and releases (builder-mvp, then finance-follow-up, then
 * reconciliation-internal) and one story per entry: [id, release, status, dependsOn].
 */
function mapOf(stories) {
  const document = structuredClone(sample);
  const template = document.stories[0];
  document.stories = stories.map(([id, release, status, dependsOn]) => ({
    id,
    title: `Story ${id}`,
    activity: template.activity,
    release,
    status,
    ...(status === "blocked" || status === "cut" ? { statusReason: "Not going ahead for now." } : {}),
    ...(dependsOn?.length ? { dependsOn } : {}),
  }));
  return parseStoryMap(stringify(document));
}

const mvp = "builder-mvp";
const later = "finance-follow-up";
const last = "reconciliation-internal";

const orderOf = (map, release) => getStoryMapForViewer(map, engineer).releases.find(item => item.id === release).deliveryOrder;
const stepIds = order => order.steps.map(step => step.stories.map(story => story.id));

test("ESM-142: stories that can run together share a step, in map order, after every prerequisite", () => {
  const order = orderOf(mapOf([
    ["A-2", mvp, "planned"],
    ["A-1", mvp, "in-progress"],
    ["A-3", mvp, "planned", ["A-1", "A-2"]],
    ["A-4", mvp, "planned", ["A-3", "A-1"]],
    ["A-5", mvp, "planned", ["A-0"]],
    ["A-0", mvp, "shipped"],
    ["A-6", mvp, "merged"],
  ]), mvp);
  // Delivered prerequisites count as done, and delivered stories are not in the order.
  assert.deepEqual(stepIds(order), [["A-2", "A-1", "A-5"], ["A-3"], ["A-4"]]);
  assert.deepEqual(order.steps[0].stories[1], { id: "A-1", title: "Story A-1", status: "in-progress", release: mvp, inRelease: true });
  assert.deepEqual(order.risks, []);
  assert.deepEqual(order.outside, []);
  assert.equal(order.waitsForOtherReleases, undefined);
  assert.equal(order.noLinks, undefined);
});

test("ESM-142: prerequisites from other releases are in the order, labelled, and say when the release cannot start", () => {
  const map = mapOf([
    ["A-0", mvp, "planned"],
    ["A-1", mvp, "planned", ["A-0"]],
    ["A-9", mvp, "shipped"],
    ["B-1", later, "planned", ["A-1", "A-9"]],
    ["B-2", later, "planned", ["B-1"]],
  ]);
  const order = orderOf(map, later);
  assert.deepEqual(stepIds(order), [["A-0"], ["A-1"], ["B-1"], ["B-2"]]);
  assert.deepEqual(order.steps[0].stories[0], { id: "A-0", title: "Story A-0", status: "planned", release: mvp, inRelease: false });
  assert.deepEqual(order.outside, ["A-0", "A-1"]);
  assert.equal(order.waitsForOtherReleases, true);

  // A release story with no unfinished prerequisite can start, so the release is not waiting.
  const mixed = orderOf(mapOf([["A-1", mvp, "planned"], ["B-1", later, "planned", ["A-1"]], ["B-2", later, "planned"]]), later);
  assert.deepEqual(stepIds(mixed), [["A-1", "B-2"], ["B-1"]]);
  assert.equal(mixed.waitsForOtherReleases, undefined);

  // A release with nothing planned or in progress has no order.
  assert.equal(orderOf(mapOf([["A-1", mvp, "shipped"]]), mvp), undefined);
});

test("ESM-142: risks list cut, blocked and later-release prerequisites, including further up the chain", () => {
  const order = orderOf(mapOf([
    ["A-1", mvp, "planned", ["A-8"]],
    ["A-2", mvp, "planned", ["A-9"]],
    ["A-3", mvp, "planned", ["C-1"]],
    ["A-4", mvp, "planned", ["B-1"]],
    ["A-8", mvp, "cut"],
    ["A-9", mvp, "blocked"],
    ["B-1", later, "planned", ["B-0"]],
    ["B-0", later, "blocked"],
    ["C-1", last, "planned"],
  ]), mvp);
  // Cut and blocked prerequisites cannot be built, so they are risks, not steps. Later-release ones are both.
  assert.deepEqual(stepIds(order), [["A-1", "A-2", "B-1", "C-1"], ["A-3", "A-4"]]);
  assert.deepEqual(order.risks.map(risk => [risk.id, risk.prerequisite, risk.risk, risk.prerequisiteRelease]), [
    ["A-1", "A-8", "cut", mvp],
    ["A-2", "A-9", "blocked", mvp],
    ["B-1", "B-0", "blocked", later],
    ["A-3", "C-1", "later-release", last],
    ["A-4", "B-1", "later-release", later],
  ]);
  assert.deepEqual(order.outside, ["B-1", "C-1"]);
});

test("ESM-142: the order is the same every time, and a release with no links says so", () => {
  const map = mapOf([["A-3", mvp, "planned", ["A-1"]], ["A-1", mvp, "planned"], ["A-2", mvp, "planned", ["A-1"]]]);
  assert.deepEqual(orderOf(map, mvp), orderOf(structuredClone(map), mvp));
  assert.deepEqual(stepIds(orderOf(map, mvp)), [["A-1"], ["A-3", "A-2"]]);

  const unlinked = orderOf(mapOf([["A-2", mvp, "planned"], ["A-1", mvp, "in-progress"]]), mvp);
  assert.deepEqual(stepIds(unlinked), [["A-2", "A-1"]]);
  assert.equal(unlinked.noLinks, true);
});

const panelMap = () => mapOf([
  ["A-1", mvp, "planned"],
  ["A-2", mvp, "planned", ["A-1", "A-8"]],
  ["A-8", mvp, "cut"],
  ["B-1", later, "planned", ["A-2"]],
]);

test("ESM-142: the release panel shows the steps, the risks and that the order is not a priority", () => {
  const html = renderToStaticMarkup(createElement(StoryMapBoard, { map: getStoryMapForViewer(panelMap(), engineer) }));
  const panel = html.match(/<div class="esm-detail esm-release-detail"[\s\S]*?(?=<div class="esm-detail[" ])/g)
    .find(item => item.includes("Story B-1") && item.includes("Suggested order"));
  assert.ok(panel, "the later release's panel has a suggested order");
  assert.match(panel, /<h4 id="[^"]+-order">Suggested order<\/h4><ol class="esm-delivery-steps">/);
  assert.match(panel, /Step 1: Ready now<\/p>[\s\S]*?<span class="esm-card-id">A-1<\/span>[\s\S]*?<span class="esm-dependency-release">[^<]+<\/span>/);
  // Each story opens its panel.
  assert.match(panel, /<button type="button" class="esm-release-story" aria-haspopup="dialog" popoverTarget="[^"]+-story-\d+"[^>]*><span class="esm-card-id">B-1<\/span>/);
  assert.match(panel, /This release/);
  assert.match(panel, /<li data-risk="cut">A-2 depends on A-8, which is cut\.<\/li>/);
  assert.match(panel, /<li data-risk="outside">2 unfinished prerequisites are outside [^<]+: A-1, A-2\. Nothing in this release can start until work in other releases lands\.<\/li>/);
  assert.match(panel, /It is not priority, a claim or approval to build/);

  // A release with links and no risks says so, and one with no links shows no order.
  const clear = renderToStaticMarkup(createElement(StoryMapBoard, { map: getStoryMapForViewer(mapOf([["A-1", mvp, "planned"], ["A-2", mvp, "planned", ["A-1"]], ["B-1", later, "planned"]]), engineer) }));
  assert.match(clear, /<p class="esm-delivery-ok">No prerequisites are cut, blocked or in a later release\.<\/p>/);
  assert.equal(clear.match(/Suggested order<\/h4>/g).length, 1, "only the release with links has an order");
});

test("ESM-142: releases prints the order and risks, and its JSON and the JSON export carry them", async t => {
  const root = await mkdtemp(join(tmpdir(), "story-map-order-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "product"));
  await writeFile(join(root, "product/story-map.yaml"), stringify(panelMap()));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" });

  const shown = run("releases", later);
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /\n  Suggested order:\n    1\. Ready now\n       A-1 \(planned, builder-mvp\)  Story A-1\n    2\. After step 1\n       A-2 \(planned, builder-mvp\)  Story A-2\n    3\. After step 2\n       B-1 \(planned\)  Story B-1\n/);
  assert.match(shown.stdout, /\n  Risks:\n    A-2 depends on A-8, which is cut\.\n    2 unfinished prerequisites are outside finance-follow-up: A-1, A-2\. Nothing in this release can start until work in other releases lands\.\n/);
  assert.match(shown.stdout, /Order follows recorded dependsOn links only\. It is not priority/);
  const own = run("releases", mvp).stdout;
  assert.match(own, /\n  Risks:\n    A-2 depends on A-8, which is cut\.\n  Order follows/);
  assert.doesNotMatch(own, /outside/);

  const json = JSON.parse(run("releases", later, "--format", "json").stdout);
  assert.deepEqual(json.releases[0].deliveryOrder.outside, ["A-1", "A-2"]);
  assert.equal(json.releases[0].deliveryOrder.steps.length, 3);
  assert.doesNotMatch(JSON.stringify(json), /critical|startDate|dueDate/);

  const exported = JSON.parse(storyMapToJson(getStoryMapForViewer(panelMap(), engineer), { now: new Date("2026-01-01T00:00:00Z") }));
  assert.deepEqual(exported.releases.find(release => release.id === later).deliveryOrder.risks.map(risk => risk.risk), ["cut"]);
  assert.ok(exported.completeness.notes.some(note => /deliveryOrder/.test(note) && /not a priority/.test(note)));

  await writeFile(join(root, "product/story-map.yaml"), stringify(mapOf([["A-1", mvp, "planned"], ["A-2", mvp, "planned", ["A-1"]]])));
  assert.match(run("releases", mvp).stdout, /\n  Risks:    No prerequisites are cut, blocked or in a later release\.\n/);
});

test("ESM-142: customers never get the order or its risks", async () => {
  const document = panelMap();
  document.visibility = "all-users";
  document.stories.forEach(story => { story.customer = { title: `Customer ${story.id}` }; });
  const view = getStoryMapForViewer(document, regular);
  assert.ok(view.releases.length > 0);
  assert.ok(view.releases.every(release => !("deliveryOrder" in release)));
  for (const path of ["/story-map", "/api/story-map"]) {
    const payload = await makeStoryMapResponse(path, document, regular).text();
    assert.doesNotMatch(payload, /deliveryOrder|Suggested order|esm-delivery/);
  }
});
