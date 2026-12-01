import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getStoryMapPage, historySnapshotsMaxItems, parseStoryMap, parseStoryMapHistory } from "auto-story-map";
import { StoryMapBoard } from "auto-story-map/react";
import { buildStoryMapHistory } from "../dist/history-git.js";
import { historyAsOf } from "../dist/versions.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** A small map visible to customers, so the customer view can be checked too. */
function mapText({ demo1 = "planned", demo2 = "planned", demo3, estimate } = {}) {
  const story = (id, title, release, status, extra = "") =>
    `  - id: ${id}\n    title: ${title}\n    activity: estimate\n    release: ${release}\n    status: ${status}\n${extra}    customer:\n      title: ${title}\n`;
  return `version: 1
id: board-versions
title: Board Versions Demo
visibility: all-users
customer:
  title: Roadmap
activities:
  - id: estimate
    title: Estimate
    customer:
      title: Estimate
releases:
  - id: r1
    title: "1.0: First release"
    customer:
      title: First release
  - id: r2
    title: "1.1: Second release"
    customer:
      title: Second release
stories:
${story("DEMO-1", "Price a job", "r1", demo1)}${story("DEMO-2", "Send the estimate", "r1", demo2, demo2 === "cut" ? "    statusReason: Not needed\n" : "")}${demo3 ? story("DEMO-3", "Follow up a quote", "r2", demo3, estimate ? `    estimate: ${estimate}\n` : "") : ""}`;
}

function gitIn(root) {
  return (args, date) => {
    const result = spawnSync("git", args, {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Duncan Malcolm", GIT_AUTHOR_EMAIL: "a@example.test",
        GIT_COMMITTER_NAME: "Duncan Malcolm", GIT_COMMITTER_EMAIL: "a@example.test",
        ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
      },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
}

/**
 * Four versions: v1.0.0, then one that ships DEMO-1 and cuts DEMO-2, so every story in r1 that
 * is not cut is shipped, with no tag, then v1.1.0, which adds DEMO-3, then an untagged estimate.
 */
async function boardRepo(t) {
  const root = await mkdtemp(join(tmpdir(), "story-map-board-versions-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = gitIn(root);
  git(["init", "-q", "-b", "main"]);
  await mkdir(join(root, "product"));
  const commits = {};
  const commit = async (name, text, date) => {
    await writeFile(join(root, "product/story-map.yaml"), text);
    git(["add", "-A"]);
    git(["commit", "-q", "-m", `Map: ${name}`], date);
    commits[name] = git(["rev-parse", "HEAD"]);
  };
  await commit("first", mapText(), "2026-10-10T10:00:00Z");
  git(["tag", "v1.0.0"]);
  await commit("shipped", mapText({ demo1: "shipped", demo2: "cut" }), "2026-10-20T10:00:00Z");
  await commit("added", mapText({ demo1: "shipped", demo2: "cut", demo3: "planned" }), "2026-11-01T10:00:00Z");
  git(["tag", "v1.1.0"]);
  await commit("estimated", mapText({ demo1: "shipped", demo2: "cut", demo3: "planned", estimate: 3 }), "2026-11-05T10:00:00Z");
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" });
  return { root, commits, run, current: parseStoryMap(await readFile(join(root, "product/story-map.yaml"), "utf8")) };
}

const internal = { roles: ["engineer"] };
const customer = { roles: [] };
const params = query => new URLSearchParams(query);
const render = (view, props = {}) => renderToStaticMarkup(createElement(StoryMapBoard, { map: view, showVersion: false, now: new Date("2026-11-06T10:00:00Z"), ...props }));

test("ESM-115: history --snapshots named keeps tagged and release-shipped versions' maps, newest first", async t => {
  const { root, commits, run } = await boardRepo(t);
  const plain = run("history");
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(JSON.parse(plain.stdout).snapshots, undefined, "--snapshots none is the default");

  const result = run("history", "--snapshots", "named", "--out", "history.json");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Snapshots: 3 named versions kept for the board's Version picker\./);
  const history = parseStoryMapHistory(await readFile(join(root, "history.json"), "utf8"));
  assert.deepEqual(history.snapshots.map(({ commit, tags, shippedReleases, storyIds }) => ({ commit, tags, shippedReleases, storyIds })), [
    { commit: commits.added, tags: ["v1.1.0"], shippedReleases: undefined, storyIds: ["DEMO-3"] },
    { commit: commits.shipped, tags: undefined, shippedReleases: [{ id: "r1", title: "1.0: First release" }], storyIds: ["DEMO-1", "DEMO-2"] },
    { commit: commits.first, tags: ["v1.0.0"], shippedReleases: undefined, storyIds: ["DEMO-1", "DEMO-2"] },
  ]);
  assert.equal(history.snapshots[2].map.stories.length, 2);
  assert.equal(history.snapshots[0].at, "2026-11-01T10:00:00.000Z");
  assert.equal(history.snapshotsSkipped, undefined);

  const wrong = run("history", "--snapshots", "every");
  assert.equal(wrong.status, 2);
  assert.match(wrong.stderr, /--snapshots must be none or named, not every/);
});

test("ESM-115: history keeps at most the newest 30 snapshots and warns that it skipped older ones", async t => {
  const root = await mkdtemp(join(tmpdir(), "story-map-many-versions-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = gitIn(root);
  git(["init", "-q", "-b", "main"]);
  await mkdir(join(root, "product"));
  const total = historySnapshotsMaxItems + 2;
  for (let index = 0; index < total; index++) {
    await writeFile(join(root, "product/story-map.yaml"), mapText().replace("Board Versions Demo", `Board Versions Demo ${index}`));
    git(["add", "-A"]);
    git(["commit", "-q", "-m", `Version ${index}`], `2026-10-${String(index % 28 + 1).padStart(2, "0")}T${String(Math.floor(index / 28) + 10)}:00:00Z`);
    git(["tag", `v0.${index}.0`]);
  }
  const history = await buildStoryMapHistory({ cwd: root, snapshots: "named" });
  assert.equal(history.snapshots.length, 30);
  assert.equal(history.snapshotsSkipped, 2);
  assert.deepEqual(history.snapshots[0].tags, [`v0.${total - 1}.0`]);
  assert.deepEqual(history.snapshots.at(-1).tags, ["v0.2.0"]);
  parseStoryMapHistory(JSON.parse(JSON.stringify(history)));

  const result = spawnSync(process.execPath, [cli, "history", "--snapshots", "named", "--out", "history.json"], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /warning: kept the newest 30 named versions' maps and skipped 2 older named versions, so the board's Version picker leaves them out\./);
});

test("ESM-115: getStoryMapPage shows a named version for ?version= with history as it was, and what changed since", async t => {
  const { commits, current, root } = await boardRepo(t);
  const history = await buildStoryMapHistory({ cwd: root, snapshots: "named" });

  const view = getStoryMapPage(current, internal, { history, searchParams: params("version=v1.0.0&q=price") });
  assert.equal(view.audience, "internal");
  assert.equal(view.filter.version, "v1.0.0");
  assert.equal(view.filter.total, 2, "the map at v1.0.0 has two stories");
  assert.deepEqual(view.stories.map(story => [story.id, story.status]), [["DEMO-1", "planned"]], "the search still applies");
  assert.equal(view.history.generatedAt, "2026-10-10T10:00:00.000Z", "history is cut at the version");
  assert.deepEqual(view.versions.named.map(version => version.id), ["v1.1.0", commits.shipped.slice(0, 7), "v1.0.0"]);
  assert.deepEqual(view.versions.named[1].shippedReleases, ["1.0: First release"]);
  assert.equal(view.versions.shown.id, "v1.0.0");
  assert.deepEqual(view.versions.shown.changes.stories.added.map(story => story.id), ["DEMO-3"]);
  assert.deepEqual(view.versions.shown.changes.stories.updated.map(story => [story.id, story.status?.to]), [["DEMO-1", "shipped"], ["DEMO-2", "cut"]]);

  // A release-shipped version is named by its short commit, and a longer prefix finds it too.
  assert.equal(getStoryMapPage(current, internal, { history, searchParams: params(`version=${commits.shipped.slice(0, 7)}`) }).versions.shown.commit, commits.shipped);
  assert.equal(getStoryMapPage(current, internal, { history, searchParams: params(`version=${commits.shipped.slice(0, 12)}`) }).versions.shown.commit, commits.shipped);

  // An unknown version, `current` and a short prefix show the current board, still with the picker.
  for (const version of ["v9.9.9", "current", commits.first.slice(0, 4), ""]) {
    const shown = getStoryMapPage(current, internal, { history, searchParams: params(`version=${version}`) });
    assert.equal(shown.filter.version, undefined, version);
    assert.equal(shown.versions.shown, undefined, version);
    assert.equal(shown.filter.total, 3, version);
  }
  // A snapshot whose map no longer reads shows the current board.
  const broken = { ...history, snapshots: history.snapshots.map(snapshot => snapshot.tags?.includes("v1.0.0") ? { ...snapshot, map: { stories: "none" } } : snapshot) };
  assert.equal(getStoryMapPage(current, internal, { history: broken, searchParams: params("version=v1.0.0") }).filter.total, 3);
  // Without snapshots, there is nothing to choose from.
  const { snapshots: _snapshots, ...without } = history;
  assert.equal(getStoryMapPage(current, internal, { history: without, searchParams: params("version=v1.0.0") }).versions, undefined);
});

test("ESM-115: the customer view ignores ?version and never sees the versions", async t => {
  const { current, root } = await boardRepo(t);
  const history = await buildStoryMapHistory({ cwd: root, snapshots: "named" });
  const plain = getStoryMapPage(current, customer, { history, searchParams: params("") });
  const versioned = getStoryMapPage(current, customer, { history, searchParams: params("version=v1.0.0&versionsOf=DEMO-1") });
  assert.equal(versioned.audience, "all-users");
  assert.deepEqual(versioned, plain);
  assert.doesNotMatch(JSON.stringify(versioned), /v1\.0\.0|snapshot|versions/);
  assert.doesNotMatch(render(versioned), /esm-version-/);
});

test("ESM-115: ?versionsOf= lists the named versions that changed a story, with what changed", async t => {
  const { current, root } = await boardRepo(t);
  const history = await buildStoryMapHistory({ cwd: root, snapshots: "named" });
  const versionsOf = id => getStoryMapPage(current, internal, { history, searchParams: params(`versionsOf=${id}`) }).versions.story;
  assert.deepEqual(versionsOf("DEMO-2").versions.map(({ summary }) => summary), ["Status Planned → Cut", "In the map at its first named version"]);
  assert.deepEqual(versionsOf("DEMO-3").versions.map(({ id, summary }) => [id, summary]), [["v1.1.0", "Added"]]);
  assert.deepEqual(versionsOf("DEMO-9").versions, []);
  assert.equal(getStoryMapPage(current, internal, { history, searchParams: params("versionsOf=<script>") }).versions.story, undefined);
  // When older named versions were left out, the oldest kept one cannot say what changed.
  const skipped = { ...history, snapshotsSkipped: 4 };
  assert.equal(getStoryMapPage(current, internal, { history: skipped, searchParams: params("versionsOf=DEMO-1") }).versions.story.versions.at(-1).summary, "Changed since the named version before it");
});

test("ESM-115: the board's Version picker, banner, What changed since panel and story link keep the filters", async t => {
  const { current, root } = await boardRepo(t);
  const history = await buildStoryMapHistory({ cwd: root, snapshots: "named" });
  const preservedParams = { view: "internal" };
  const view = getStoryMapPage(current, internal, { history, searchParams: params("version=v1.0.0&q=price") });
  const html = render(view, { preservedParams, timeZone: "UTC" });

  assert.match(html, /<details class="esm-menu esm-version-menu" id="esm-versions"><summary class="esm-select esm-menu-button esm-version-button">.*?<span class="esm-visually-hidden">Version: <\/span>v1\.0\.0<\/summary>/);
  assert.match(html, /<a class="esm-version-option" href="\?view=internal&amp;q=price"><span class="esm-version-name">Current<\/span>/);
  assert.match(html, /<a class="esm-version-option" href="\?view=internal&amp;q=price&amp;version=v1\.0\.0" aria-current="true">/);
  assert.match(html, /<span class="esm-version-meta">20 Oct 2026 · 1\.0 shipped<\/span>/);
  assert.match(html, /<input type="hidden" name="version" value="v1\.0\.0"\/>/, "the filter form keeps the version");
  assert.match(html, /You’re viewing the map as of <strong>v1\.0\.0<\/strong>, 10 October 2026\. <button type="button" class="esm-version-changes" aria-haspopup="dialog" popoverTarget="[^"]+">What changed since v1\.0\.0<\/button> · <a href="\?view=internal&amp;q=price">Back to the current map<\/a>/);
  assert.match(html, /<h3 id="[^"]+">What changed since v1\.0\.0<\/h3>/);
  assert.match(html, /<li><strong>1<\/strong> story added<\/li><li><strong>2<\/strong> changed status<\/li>/);
  assert.match(html, /<a class="esm-card-id" href="\?view=internal&amp;q=price&amp;story=DEMO-3#esm-story-DEMO-3">DEMO-3<\/a> Follow up a quote/, "a story in the panel opens on the current map");
  assert.match(html, /Status: Planned → Shipped/);
  assert.match(html, /<a class="esm-version-story-link" href="\?view=internal&amp;q=price&amp;version=v1\.0\.0&amp;versionsOf=DEMO-1#esm-versions">See this story in earlier versions<\/a>/);
  assert.match(html, /href="\?view=internal&amp;version=v1\.0\.0&amp;story=DEMO-1#esm-story-DEMO-1" data-esm-copy-link=""/, "a permalink keeps the version");

  const filtered = render(getStoryMapPage(current, internal, { history, searchParams: params("versionsOf=DEMO-2") }), { preservedParams });
  assert.match(filtered, /<details class="esm-menu esm-version-menu" id="esm-versions" open="">/);
  assert.match(filtered, /Versions that changed <strong>DEMO-2<\/strong> · <a href="\?view=internal">Show all<\/a>/);
  assert.match(filtered, /href="\?view=internal&amp;version=v1\.0\.0&amp;story=DEMO-2"><span class="esm-version-name">v1\.0\.0<\/span><span class="esm-version-meta">10 Oct 2026 · In the map at its first named version<\/span>/);
  assert.doesNotMatch(filtered, /v1\.1\.0<\/span>/, "v1.1.0 did not change DEMO-2");

  const plain = render(getStoryMapPage(current, internal, { history: historyAsOf(history, { committedAt: "2026-12-01T00:00:00Z" }), searchParams: params("") }), { preservedParams });
  assert.doesNotMatch(plain, /esm-version-menu|esm-version-story-link|esm-version-banner/, "no snapshots, no picker");
});

test("ESM-115: the preview shows ?version= from a history with snapshots, exports that version, and has no picker with --at", async t => {
  const { root, run } = await boardRepo(t);
  assert.equal(run("history", "--snapshots", "named", "--out", "history.json").status, 0);
  const preview = async (...args) => {
    const child = spawn(process.execPath, [cli, "preview", "--port", "0", "--read-only", "--history", "history.json", ...args], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    t.after(() => child.kill());
    let output = "";
    return new Promise((resolve, reject) => {
      child.stdout.on("data", chunk => {
        output += chunk;
        const found = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(output);
        if (found) resolve(`http://127.0.0.1:${found[1]}`);
      });
      child.stderr.on("data", chunk => { output += chunk; });
      child.on("exit", code => reject(new Error(`preview exited with ${code}: ${output}`)));
    });
  };
  const base = await preview();
  const page = await (await fetch(`${base}/story-map?view=internal&version=v1.0.0`)).text();
  assert.match(page, /You’re viewing the map as of <strong>v1\.0\.0<\/strong>/);
  assert.doesNotMatch(page, /id="esm-story-DEMO-3"/, "DEMO-3 was not in the map at v1.0.0");
  assert.match(page, /id="esm-story-DEMO-2"/);
  assert.match(page, /href="\/story-map\/export\?view=internal&amp;version=v1\.0\.0&amp;format=json"/);
  const exported = await (await fetch(`${base}/story-map/export?view=internal&version=v1.0.0&format=json`)).json();
  assert.deepEqual(exported.stories.map(story => story.id), ["DEMO-1", "DEMO-2"]);
  const customerPage = await (await fetch(`${base}/story-map?view=customer&version=v1.0.0`)).text();
  assert.doesNotMatch(customerPage, /esm-version-/);
  assert.match(customerPage, /Follow up a quote/, "the customer view shows the current map");

  const at = await preview("--at", "v1.0.0");
  for (const query of ["", "?version=current"]) {
    assert.doesNotMatch(await (await fetch(`${at}/story-map${query}`)).text(), /esm-version-menu/, query);
  }
});
