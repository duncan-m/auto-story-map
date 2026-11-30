import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parse as parseYaml, stringify } from "yaml";
import {
  diffStoryMaps,
  filterStoryMapView,
  formatStoryMapDiff,
  getStoryMapForViewer,
  getStoryMapPage,
  hasStoryMapChanges,
  parseStoryMap,
  proposeStoryMapEdit,
  readStoryMapFilters,
  StoryMapValidationError,
} from "auto-story-map";
import { StoryMapBoard } from "auto-story-map/react";

const fixtureSource = await readFile(new URL("./fixtures/builder-estimates.yaml", import.meta.url), "utf8");
const fixture = parseYaml(fixtureSource);
const jsonSchema = JSON.parse(await readFile(new URL("../story-map.schema.json", import.meta.url), "utf8"));

/**
 * The fixture with steps on two activities. Prepare estimate has three steps: BUILDER-101 is in
 * the first, BUILDER-102 in the second, and BUILDER-104, added here, has none. Submit for finance
 * review has two, and BUILDER-103 is in the first. The other activities have none.
 */
function stepsDocument(change = () => {}) {
  const document = structuredClone(fixture);
  const activity = id => document.activities.find(item => item.id === id);
  const story = id => document.stories.find(item => item.id === id);
  activity("prepare").steps = [
    { id: "choose-project", title: "Choose project" },
    { id: "add-materials", title: "Add materials", summary: "Quantities and units." },
    { id: "review-total", title: "Review total" },
  ];
  activity("submit").steps = [{ id: "send", title: "Send" }, { id: "track-review", title: "Track the review" }];
  story("BUILDER-101").step = "choose-project";
  story("BUILDER-102").step = "add-materials";
  story("BUILDER-103").step = "send";
  document.stories.splice(2, 0, { id: "BUILDER-104", title: "Copy last week's estimate", activity: "prepare", release: "builder-mvp", status: "planned" });
  change(document);
  return document;
}
const stepsMap = (change = () => {}) => parseStoryMap(stringify(stepsDocument(change)));
const issuesOf = document => {
  try {
    parseStoryMap(stringify(document));
    return [];
  } catch (error) {
    if (error instanceof StoryMapValidationError) return error.issues;
    throw error;
  }
};

const engineer = { roles: ["engineer"] };
const member = { roles: ["member"] };
const access = { canViewInternal: user => user.roles.includes("engineer") };
const page = (map, query, viewer = engineer) => getStoryMapPage(map, viewer, { ...access, searchParams: new URLSearchParams(query) });
const render = (view, props = {}) => renderToStaticMarkup(createElement(StoryMapBoard, { map: view, showVersion: false, ...props }));
const columns = html => Number(/--esm-columns:(\d+)/.exec(html)?.[1]);
const stepHeadings = html => [...html.matchAll(/<span class="esm-activity-step-title">([^<]+)<\/span>/g)].map(match => match[1]);
const decode = text => text.replaceAll("&amp;", "&");
const hrefOf = (html, pattern) => {
  const match = new RegExp(`<a[^>]*href="([^"]*)"[^>]*>${pattern}`).exec(html) ?? new RegExp(`<a class="[^"]*" href="([^"]*)"[^>]*aria-label="${pattern}`).exec(html);
  assert.ok(match, `no link ${pattern}`);
  return new URLSearchParams(decode(match[1]).slice(1));
};
/** The cells of the builder-mvp lane, each as its label and the IDs of its cards. */
function laneCells(html, laneId = "esm-release-builder-mvp") {
  const start = html.indexOf(`id="${laneId}"`);
  assert.ok(start >= 0, `no lane ${laneId}`);
  const end = html.indexOf('<div class="esm-row esm-lane', start + 1);
  const lane = html.slice(start, end === -1 ? undefined : end);
  return lane.split('<div class="esm-cell"').slice(1).map(cell => ({
    label: /<span class="esm-cell-label" aria-hidden="true">([^<]+)/.exec(cell)?.[1],
    cards: [...cell.matchAll(/id="esm-story-([^"]+)"/g)].map(match => match[1]),
    step: cell.includes("data-step=\"\""),
    noStep: cell.includes("data-no-step"),
  }));
}

test("ESM-108: steps on activities and a step on stories validate, and the JSON Schema has them", () => {
  const map = stepsMap();
  assert.deepEqual(map.activities[0].steps.map(step => step.id), ["choose-project", "add-materials", "review-total"]);
  assert.equal(map.stories.find(story => story.id === "BUILDER-102").step, "add-materials");
  // Maps without steps behave as before.
  assert.equal(parseStoryMap(fixtureSource).activities.some(activity => "steps" in activity), false);

  const activity = jsonSchema.properties.activities.items;
  assert.equal(activity.properties.steps.type, "array");
  assert.deepEqual(activity.properties.steps.items.required, ["id", "title"]);
  assert.equal(activity.properties.steps.items.additionalProperties, false);
  assert.equal(jsonSchema.properties.stories.items.properties.step.type, "string");
});

test("ESM-108: an unknown step, a step of another activity and a duplicate step ID are errors", () => {
  const unknown = issuesOf(stepsDocument(document => { document.stories[0].step = "measure"; }));
  assert.equal(unknown.length, 1);
  assert.equal(unknown[0].rule, "unknown-reference");
  assert.deepEqual(unknown[0].path, ["stories", 0, "step"]);
  assert.match(unknown[0].message, /Unknown step 'measure'.*choose-project, add-materials, review-total/);

  const elsewhere = issuesOf(stepsDocument(document => { document.stories[0].step = "send"; }));
  assert.equal(elsewhere.length, 1);
  assert.equal(elsewhere[0].rule, "unknown-reference");
  assert.match(elsewhere[0].message, /Step 'send' belongs to activity 'submit', not 'prepare'/);

  const noSteps = issuesOf(stepsDocument(document => {
    const story = document.stories.find(item => item.id === "FINANCE-201");
    story.step = "approve";
  }));
  assert.match(noSteps[0].message, /Activity 'purchase' has no steps/);

  const duplicate = issuesOf(stepsDocument(document => { document.activities[0].steps[2].id = "choose-project"; }));
  assert.equal(duplicate.length, 1);
  assert.equal(duplicate[0].rule, "duplicate-id");
  assert.deepEqual(duplicate[0].path, ["activities", 0, "steps", 2, "id"]);

  // Step IDs are unique within their activity only.
  assert.deepEqual(issuesOf(stepsDocument(document => { document.activities[1].steps[0].id = "choose-project"; document.stories[3].step = "choose-project"; })), []);
  // A step needs an ID and a title, and a step list is not empty.
  assert.ok(issuesOf(stepsDocument(document => { document.activities[0].steps[0] = { id: "x" }; })).length > 0);
  assert.ok(issuesOf(stepsDocument(document => { document.activities[2].steps = []; })).length > 0);
});

test("ESM-108: internal views carry steps, and the customer view never does", () => {
  const map = stepsMap();
  const internal = getStoryMapForViewer(map, engineer, access);
  assert.deepEqual(internal.activities[0].steps, [
    { id: "choose-project", title: "Choose project", summary: undefined },
    { id: "add-materials", title: "Add materials", summary: "Quantities and units." },
    { id: "review-total", title: "Review total", summary: undefined },
  ]);
  assert.equal("steps" in internal.activities[2], false);
  assert.equal(internal.stories.find(story => story.id === "BUILDER-102").step, "add-materials");
  assert.equal("step" in internal.stories.find(story => story.id === "BUILDER-104"), false);

  const customer = getStoryMapForViewer(map, member, access);
  assert.equal(customer.audience, "all-users");
  const text = JSON.stringify(customer);
  for (const leaked of ["steps", "\"step\"", "choose-project", "Choose project", "add-materials"]) assert.ok(!text.includes(leaked), leaked);
  // Even with expand, customers get no step layout.
  const customerPage = page(map, "expand=all", member);
  assert.equal(customerPage.filter.expand, undefined);
  const html = render(customerPage);
  assert.ok(!html.includes("esm-activity-expand"));
  assert.ok(!html.includes("Expand all"));
  assert.ok(!html.includes("Choose project"));
});

test("ESM-108: readStoryMapFilters reads expand as IDs separated by commas, repeated, or all", () => {
  assert.deepEqual(readStoryMapFilters(new URLSearchParams("expand=prepare")).expand, ["prepare"]);
  assert.deepEqual(readStoryMapFilters(new URLSearchParams("expand=prepare,submit&expand=purchase")).expand, ["prepare", "submit", "purchase"]);
  assert.deepEqual(readStoryMapFilters(new URLSearchParams("expand=prepare,,prepare,%20submit")).expand, ["prepare", "submit"]);
  assert.equal(readStoryMapFilters(new URLSearchParams("expand=all")).expand, "all");
  assert.equal(readStoryMapFilters(new URLSearchParams("expand=prepare,all")).expand, "all");
  for (const query of ["", "expand=", "expand=-bad", "expand=a%20b"]) assert.equal("expand" in readStoryMapFilters(new URLSearchParams(query)), false, query);
});

test("ESM-108: filterStoryMapView keeps only activities with steps, in map order, and keeps every story", () => {
  const view = getStoryMapForViewer(stepsMap(), engineer, access);
  assert.deepEqual(filterStoryMapView(view, { expand: ["submit", "purchase", "nope", "prepare"] }).filter.expand, ["prepare", "submit"]);
  assert.deepEqual(filterStoryMapView(view, { expand: "all" }).filter.expand, ["prepare", "submit"]);
  assert.deepEqual(filterStoryMapView(view, { expand: "prepare" }).filter.expand, ["prepare"]);
  assert.equal("expand" in filterStoryMapView(view, { expand: ["purchase"] }).filter, false);
  assert.equal("expand" in filterStoryMapView(view, {}).filter, false);
  assert.equal(filterStoryMapView(view, { expand: "all" }).stories.length, filterStoryMapView(view, {}).stories.length);
  // Internal search matches a story's step title.
  assert.deepEqual(filterStoryMapView(view, { query: "add materials" }).stories.map(story => story.id), ["BUILDER-102"]);
  // A map without steps has nothing to expand.
  const plain = getStoryMapForViewer(parseStoryMap(fixtureSource), engineer, access);
  assert.equal("expand" in filterStoryMapView(plain, { expand: "all" }).filter, false);
});

test("ESM-108: collapsed, a tile with steps shows how many and an Expand link that keeps the filters", () => {
  const html = render(page(stepsMap(), "status=planned&status=in-progress&q=estimate"));
  assert.equal(columns(html), 4);
  assert.ok(!html.includes("esm-activity-steps\""), "no step row");
  assert.equal((html.match(/class="esm-activity-expand"/g) ?? []).length, 2);
  assert.match(html, /aria-label="Expand Prepare estimate into its 3 steps">3 steps/);
  assert.match(html, /aria-label="Expand Submit for finance review into its 2 steps">2 steps/);
  const expand = hrefOf(html, "Expand Prepare estimate");
  assert.equal(expand.get("expand"), "prepare");
  assert.deepEqual(expand.getAll("status"), ["planned", "in-progress"]);
  assert.equal(expand.get("q"), "estimate");
  // Expand all and Collapse all, in the toolbar.
  assert.equal(hrefOf(html, "Expand all").get("expand"), "all");
  assert.equal(hrefOf(html, "Collapse all").has("expand"), false);
  assert.deepEqual(hrefOf(html, "Collapse all").getAll("status"), ["planned", "in-progress"]);
  // Phones get the steps as sub-headings in the collapsed cell, in step order, then No step.
  const prepare = laneCells(html)[0];
  assert.equal(prepare.label, "Prepare estimate");
  assert.deepEqual(prepare.cards, ["BUILDER-101", "BUILDER-102", "BUILDER-104"]);
  const cell = html.slice(html.indexOf('id="esm-release-builder-mvp"'));
  assert.match(cell, /<span class="esm-cell-step">Choose project<\/span><button[^>]*id="esm-story-BUILDER-101"[\s\S]*?<span class="esm-cell-step">Add materials<\/span><button[^>]*id="esm-story-BUILDER-102"[\s\S]*?<span class="esm-cell-step">No step<\/span><button[^>]*id="esm-story-BUILDER-104"/);
});

test("ESM-108: an expanded activity has a column per step and a No step column, and Collapse removes only it", () => {
  const html = render(page(stepsMap(), "expand=prepare,submit&status=planned&status=in-progress"));
  assert.equal(columns(html), 9);
  assert.match(html, /<div class="esm-activity esm-activity-expanded" role="columnheader" aria-colspan="4" style="grid-column:span 4">/);
  assert.deepEqual(stepHeadings(html), ["Choose project", "Add materials", "Review total", "No step", "Send", "Track the review", "No step"]);
  assert.match(html, /<div class="esm-activity-step esm-activity-step-first" role="columnheader"><span class="esm-activity-step-title">Choose project<\/span><\/div>/);
  assert.match(html, /<span class="esm-activity-step-title">Add materials<\/span><span class="esm-activity-step-summary">Quantities and units.<\/span>/);
  assert.match(html, /<span class="esm-visually-hidden">Create purchase order has no steps<\/span>/);

  const cells = laneCells(html);
  assert.deepEqual(cells.map(cell => cell.label), [
    "Prepare estimate: Choose project", "Prepare estimate: Add materials", "Prepare estimate: Review total", "Prepare estimate: No step",
    "Submit for finance review: Send", "Submit for finance review: Track the review", "Submit for finance review: No step",
    "Create purchase order", "Finance exception handling",
  ]);
  assert.deepEqual(cells.map(cell => cell.cards), [["BUILDER-101"], ["BUILDER-102"], [], ["BUILDER-104"], ["BUILDER-103"], [], [], [], []]);
  assert.deepEqual(cells.map(cell => cell.noStep), [false, false, false, true, false, false, true, false, false]);
  assert.ok(!html.includes('class="esm-cell-step"'), "expanded cells need no sub-headings");

  const collapse = hrefOf(html, "Collapse Prepare estimate");
  assert.equal(collapse.get("expand"), "submit");
  assert.deepEqual(collapse.getAll("status"), ["planned", "in-progress"]);
  assert.match(html, /aria-label="Collapse Prepare estimate">3 steps<svg[^>]*>.*?<\/svg><span>Collapse<\/span><\/a>/);
  // The filter form keeps the expanded activities, and so do the other links.
  assert.match(html, /<input type="hidden" name="expand" value="prepare,submit"\/>/);
  assert.equal(hrefOf(html, "Personas").get("expand"), "prepare,submit");
});

test("ESM-108: partly expanded, the other activities keep one column, and expand=all expands every activity with steps", () => {
  const partly = render(page(stepsMap(), "expand=submit"));
  assert.equal(columns(partly), 6);
  assert.deepEqual(stepHeadings(partly), ["Send", "Track the review", "No step"]);
  assert.match(partly, /<span class="esm-visually-hidden">Prepare estimate is collapsed<\/span>/);
  assert.equal(hrefOf(partly, "Expand Prepare estimate").get("expand"), "prepare,submit");
  assert.equal(laneCells(partly)[0].label, "Prepare estimate");

  const all = render(page(stepsMap(), "expand=all"));
  assert.equal(columns(all), 9);
  assert.match(all, /<input type="hidden" name="expand" value="prepare,submit"\/>/);
});

test("ESM-108: the story panel names the step, linked to the board with its activity expanded, or says No step", () => {
  const html = render(page(stepsMap(), "expand=submit&q=e"));
  const panel = id => {
    const start = html.indexOf(`<h3 id="`, html.indexOf(`<p class="esm-card-id">${id}</p>`));
    return html.slice(start, html.indexOf("</dl>", start));
  };
  const step = /<dt>Step<\/dt><dd><a class="esm-detail-step" href="([^"]+)">Add materials<\/a><\/dd>/.exec(panel("BUILDER-102"));
  assert.ok(step, "BUILDER-102 links its step");
  const params = new URLSearchParams(decode(step[1]).slice(1));
  assert.equal(params.get("expand"), "prepare,submit");
  assert.equal(params.get("story"), "BUILDER-102");
  assert.equal(params.get("q"), "e");
  assert.match(panel("BUILDER-104"), /<dt>Step<\/dt><dd class="esm-detail-no-step">No step<\/dd>/);
  // Stories in activities without steps have no Step row.
  assert.ok(!panel("FINANCE-201").includes("<dt>Step</dt>"));
});

test("ESM-108: without the host reading the board's parameters, a tile shows its step count without a link", () => {
  const html = render(getStoryMapForViewer(stepsMap(), engineer, access));
  assert.match(html, /<span class="esm-activity-expand" data-static="">3 steps<\/span>/);
  assert.ok(!html.includes("Expand all"));
  assert.ok(!html.includes("expand="), "no expand links");
});

test("ESM-108: a map without steps renders as before", () => {
  const html = render(page(parseStoryMap(fixtureSource), "expand=all"));
  assert.equal(columns(html), 4);
  for (const absent of ["esm-activity-expand", "esm-activity-step", "esm-cell-step", "Expand all", "name=\"expand\"", "data-step", "<dt>Step</dt>"]) {
    assert.ok(!html.includes(absent), absent);
  }
});

test("ESM-108: the diff lists a step change as a move under stories, and steps added to an activity", () => {
  const before = stepsMap();
  const moved = stepsMap(document => {
    document.stories.find(story => story.id === "BUILDER-102").step = "review-total";
    delete document.stories.find(story => story.id === "BUILDER-101").step;
    document.stories.find(story => story.id === "BUILDER-104").step = "choose-project";
  });
  const diff = diffStoryMaps(before, moved);
  const updates = Object.fromEntries(diff.stories.updated.map(update => [update.id, update]));
  assert.deepEqual(updates["BUILDER-102"].step, { from: "Add materials", to: "Review total" });
  assert.deepEqual(updates["BUILDER-101"].step, { from: "Choose project" });
  assert.deepEqual(updates["BUILDER-104"].step, { to: "Choose project" });
  assert.deepEqual(updates["BUILDER-102"].details, []);
  assert.deepEqual(diff.activitySteps, []);
  // Steps are internal, so customers see no change.
  assert.deepEqual(diff.customer, []);
  const summary = formatStoryMapDiff(diff);
  assert.match(summary, /`BUILDER-102` Look up prices in the material catalogue \| Step: Add materials → Review total \|/);
  assert.match(summary, /Step: Choose project → none/);
  assert.match(summary, /Step: none → Choose project/);

  // A move to another activity that leaves both stories without steps is only an activity change.
  const plainMove = diffStoryMaps(before, stepsMap(document => { document.stories.find(story => story.id === "BUILDER-104").activity = "purchase"; }));
  assert.equal("step" in plainMove.stories.updated[0], false);
  assert.ok(plainMove.stories.updated[0].activity);

  const plain = parseStoryMap(fixtureSource);
  const added = diffStoryMaps(plain, before);
  assert.deepEqual(added.activitySteps, [
    { id: "prepare", title: "Prepare estimate", steps: [{ id: "choose-project", title: "Choose project" }, { id: "add-materials", title: "Add materials" }, { id: "review-total", title: "Review total" }] },
    { id: "submit", title: "Submit for finance review", steps: [{ id: "send", title: "Send" }, { id: "track-review", title: "Track the review" }] },
  ]);
  assert.match(formatStoryMapDiff(added), /- Steps of activity `prepare` Prepare estimate: Choose project → Add materials → Review total/);

  const removed = diffStoryMaps(before, stepsMap(document => {
    delete document.activities[1].steps;
    delete document.stories.find(story => story.id === "BUILDER-103").step;
  }));
  assert.deepEqual(removed.activitySteps, [{ id: "submit", title: "Submit for finance review", steps: [] }]);
  assert.match(formatStoryMapDiff(removed), /- Removed the steps of activity `submit` Submit for finance review/);

  const renamed = diffStoryMaps(before, stepsMap(document => { document.activities[0].steps[2].title = "Check the total"; }));
  assert.equal(renamed.activitySteps.length, 1);
  assert.ok(hasStoryMapChanges(renamed));
  assert.ok(!hasStoryMapChanges(diffStoryMaps(before, stepsMap())));
});

test("ESM-108: edit sets and removes a story's step, and a move to another activity drops it", async () => {
  const source = stringify(stepsDocument());
  const set = await proposeStoryMapEdit(source, [{ op: "step", id: "BUILDER-104", step: "review-total" }]);
  assert.ok(set.valid);
  assert.match(set.source, /- id: BUILDER-104\n {4}title: Copy last week's estimate\n {4}activity: prepare\n {4}step: review-total\n/);
  assert.deepEqual(set.diff.stories.updated[0].step, { to: "Review total" });

  const removed = await proposeStoryMapEdit(source, [{ op: "step", id: "BUILDER-102", step: "none" }]);
  assert.ok(removed.valid);
  assert.equal(parseStoryMap(removed.source).stories.find(story => story.id === "BUILDER-102").step, undefined);

  const moved = await proposeStoryMapEdit(source, [{ op: "activity", id: "BUILDER-102", activity: "purchase" }]);
  assert.ok(moved.valid, "the move drops the step, so the map stays valid");
  assert.equal(parseStoryMap(moved.source).stories.find(story => story.id === "BUILDER-102").step, undefined);

  const movedWithStep = await proposeStoryMapEdit(source, [{ op: "activity", id: "BUILDER-102", activity: "submit" }, { op: "step", id: "BUILDER-102", step: "track-review" }]);
  assert.ok(movedWithStep.valid);
  assert.equal(parseStoryMap(movedWithStep.source).stories.find(story => story.id === "BUILDER-102").step, "track-review");

  const wrong = await proposeStoryMapEdit(source, [{ op: "step", id: "BUILDER-104", step: "send" }]);
  assert.equal(wrong.valid, false);
  assert.ok(wrong.newIssues.some(issue => issue.rule === "unknown-reference"));

  // In either order: a step the new activity has is kept.
  const stepFirst = await proposeStoryMapEdit(source, [{ op: "step", id: "BUILDER-102", step: "send" }, { op: "activity", id: "BUILDER-102", activity: "submit" }]);
  assert.ok(stepFirst.valid);
  assert.equal(parseStoryMap(stepFirst.source).stories.find(story => story.id === "BUILDER-102").step, "send");

  const added = await proposeStoryMapEdit(source, [{ op: "add", title: "Pick a supplier", activity: "prepare", step: "add-materials", release: "builder-mvp" }]);
  assert.ok(added.valid);
  assert.match(added.summary, /Added to Prepare estimate \(Add materials\) \/ Builder workflow as Planned/);
  assert.equal(parseStoryMap(added.source).stories.find(story => story.title === "Pick a supplier").step, "add-materials");
});

test("ESM-108: story-map edit --step and add --step write the step, and story-map story prints it", async t => {
  const root = await mkdtemp(join(tmpdir(), "story-map-steps-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "product"));
  await writeFile(join(root, "product/story-map.yaml"), stringify(stepsDocument()));
  const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" });

  const edited = run("edit", "BUILDER-104", "--step", "review-total", "--write");
  assert.equal(edited.status, 0, edited.stderr);
  assert.match(edited.stdout, /Step: none → Review total/);
  const shown = run("story", "BUILDER-104");
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /Activity: +prepare \(Prepare estimate\)\n +Step: +review-total \(Review total\)/);

  const cleared = run("edit", "BUILDER-104", "--step", "none", "--write");
  assert.equal(cleared.status, 0, cleared.stderr);
  assert.doesNotMatch(run("story", "BUILDER-104").stdout, /Step:/);

  const added = run("add", "--title", "Pick a supplier", "--activity", "submit", "--step", "track-review", "--release", "builder-mvp", "--write");
  assert.equal(added.status, 0, added.stderr);
  assert.match(await readFile(join(root, "product/story-map.yaml"), "utf8"), /title: Pick a supplier\n {4}activity: submit\n {4}step: track-review\n/);
});
