import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { diffStoryMaps, parseStoryMap } from "auto-story-map";
import { historyAsOf, listStoryMapVersions, readStoryMapAt, summarizeStoryMapDiff } from "../dist/versions.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** A small map of its own. `owner` is a field the format no longer has, as in an older version. */
function mapText({ demo1 = "planned", demo2, secondRelease = false, owner = false } = {}) {
  return `version: 1
id: versions-demo
title: Versions Demo
visibility: internal
${owner ? "owner: Platform team\n" : ""}activities:
  - id: estimate
    title: Estimate
releases:
  - id: r1
    title: First release
${secondRelease ? "  - id: r2\n    title: Second release\n" : ""}stories:
  - id: DEMO-1
    title: Price a job
    activity: estimate
    release: r1
    status: ${demo1}
${demo2 ? `  - id: DEMO-2\n    title: Send the estimate\n    activity: estimate\n    release: ${demo2}\n    status: planned\n` : ""}`;
}

/**
 * A repository with five commits on main, each dated so dates and order are fixed:
 * no map yet (tag `before`), the first map in an older format (annotated tag v1.0.0),
 * a squash merge of #7 that ships DEMO-1 and adds DEMO-2, a broken map, and a fix that
 * adds release r2 and moves DEMO-2 to it (tag v1.1.0).
 */
async function versionsRepo(t) {
  const root = await mkdtemp(join(tmpdir(), "story-map-versions-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (args, { date, author = "Duncan Malcolm" } = {}) => {
    const result = spawnSync("git", args, {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: author, GIT_AUTHOR_EMAIL: "a@example.test",
        GIT_COMMITTER_NAME: author, GIT_COMMITTER_EMAIL: "a@example.test",
        ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
      },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git(["init", "-q", "-b", "main"]);
  await mkdir(join(root, "product"));
  const commits = {};
  const commit = async (name, text, message, date, author) => {
    if (text === undefined) await writeFile(join(root, "README.md"), "Demo\n");
    else await writeFile(join(root, "product/story-map.yaml"), text);
    git(["add", "-A"]);
    git(["commit", "-q", "-m", message], { date, author });
    commits[name] = git(["rev-parse", "HEAD"]);
  };
  await commit("before", undefined, "Start", "2026-10-01T10:00:00Z");
  git(["tag", "before"]);
  await commit("first", mapText({ owner: true }), "Add the map", "2026-10-10T10:00:00Z");
  git(["tag", "-a", "v1.0.0", "-m", "First release"], { date: "2026-10-10T11:00:00Z" });
  await commit("shipped", mapText({ demo1: "shipped", demo2: "r1" }), "DEMO-1: Ship pricing (#7)", "2026-10-20T10:00:00Z", "Sam Patel");
  await commit("broken", "stories: [\n", "Break the map", "2026-10-25T10:00:00Z");
  await commit("moved", mapText({ demo1: "shipped", demo2: "r2", secondRelease: true }), "DEMO-2: Move to the second release", "2026-11-01T10:00:00Z");
  git(["tag", "v1.1.0"]);
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" });
  return { root, commits, run };
}

test("ESM-113: stories, story and releases read the map as it was at a tag, commit or date", async t => {
  const { commits, run } = await versionsRepo(t);
  const atTag = run("stories", "--at", "v1.0.0", "--status", "all");
  assert.equal(atTag.status, 0, atTag.stderr);
  assert.equal(atTag.stderr.split("\n")[0], `Map as of v1.0.0 (${commits.first.slice(0, 7)}, 10 Oct 2026)`);
  assert.match(atTag.stdout, /^DEMO-1 {2}planned {2}r1 {2}Price a job\n$/);

  const atCommit = run("story", "DEMO-1", "--at", commits.shipped);
  assert.equal(atCommit.status, 0, atCommit.stderr);
  assert.equal(atCommit.stderr.split("\n")[0], `Map as of ${commits.shipped.slice(0, 7)} (20 Oct 2026)`);
  assert.equal(run("stories", "--at", "HEAD~2").stderr.split("\n")[0], `Map as of HEAD~2 (${commits.shipped.slice(0, 7)}, 20 Oct 2026)`);
  assert.match(atCommit.stdout, /Status: {4}shipped/);

  // A date picks the last version on or before that day, named by its short commit.
  const atDate = run("stories", "--at", "2026-10-21", "--format", "json");
  assert.equal(atDate.status, 0, atDate.stderr);
  assert.equal(atDate.stderr.split("\n")[0], `Map as of ${commits.shipped.slice(0, 7)} (20 Oct 2026)`);
  const body = JSON.parse(atDate.stdout);
  assert.deepEqual(body.at, { ref: "2026-10-21", commit: commits.shipped, committedAt: "2026-10-20T10:00:00.000Z", tags: [] });
  assert.deepEqual(body.stories.map(story => story.id), ["DEMO-1", "DEMO-2"]);

  const releases = run("releases", "--at", "v1.1.0", "--format", "json");
  assert.equal(releases.status, 0, releases.stderr);
  assert.deepEqual(JSON.parse(releases.stdout).releases.map(release => release.id), ["r1", "r2"]);

  // Without --at, the commands read the working copy as before, and print no version line.
  const current = run("stories");
  assert.equal(current.status, 0, current.stderr);
  assert.doesNotMatch(current.stderr, /Map as of/);
});

test("ESM-113: an older format is read leniently, and the command says what it left out", async t => {
  const { run } = await versionsRepo(t);
  const result = run("story", "DEMO-1", "--at", "v1.0.0");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /^note: The map at v1\.0\.0 uses an older format, so this leaves out 1 field the format no longer has from it\.$/m);
});

test("ESM-113: a version where the map is missing or invalid names the nearest readable one before it", async t => {
  const { commits, run } = await versionsRepo(t);
  const broken = run("stories", "--at", commits.broken);
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /The map was not valid \([^)]*\) at [0-9a-f]{7} \(25 Oct 2026\)\. The nearest readable version before it is [0-9a-f]{7}, from 20 Oct 2026: run again with --at [0-9a-f]{7}\./);
  assert.match(broken.stderr, new RegExp(`--at ${commits.shipped.slice(0, 7)}\\.`));
  assert.equal(broken.stdout, "");

  const missing = run("stories", "--at", "before");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /The map did not exist at before \([0-9a-f]{7}, 1 Oct 2026\), and there is no readable version of it before then\./);

  const early = run("stories", "--at", "2026-09-30");
  assert.equal(early.status, 1);
  assert.match(early.stderr, /The map has no version on or before 2026-09-30\. Its first version is [0-9a-f]{7}, from 10 Oct 2026\./);
});

test("ESM-113: --at refuses unknown refs and refs that start with a hyphen", async t => {
  const { run } = await versionsRepo(t);
  const unknown = run("stories", "--at", "v9.9.9");
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /v9\.9\.9 is not a tag, branch or commit in this repository\./);
  const option = run("stories", "--at=--output=x");
  assert.equal(option.status, 2);
  assert.match(option.stderr, /'--output=x' is not a Git reference\./);
  await assert.rejects(readStoryMapAt("--upload-pack=x", "product/story-map.yaml"), /not a Git reference/);
});

test("ESM-113: the JSON export at a version records it and leaves out later history", async t => {
  const { root, commits, run } = await versionsRepo(t);
  const event = (storyId, at, to) => ({ storyId, type: "status", from: "planned", to, at, commit: commits.shipped });
  const history = {
    version: 1,
    generatedAt: "2026-11-02T00:00:00.000Z",
    complete: true,
    events: [event("DEMO-1", "2026-10-20T10:00:00.000Z", "shipped"), event("DEMO-2", "2026-11-01T10:00:00.000Z", "in-progress")],
    lastEdits: [{ storyId: "DEMO-1", at: "2026-11-01T10:00:00.000Z", commit: commits.moved }, { storyId: "DEMO-2", at: "2026-11-01T10:00:00.000Z", commit: commits.moved }],
    changes: [],
  };
  await writeFile(join(root, "history.json"), JSON.stringify(history));
  const result = run("export", "--format", "json", "--at", "2026-10-21", "--history", "history.json", "--output", "-");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /^Map as of [0-9a-f]{7} \(20 Oct 2026\)/);
  const file = JSON.parse(result.stdout);
  assert.deepEqual(file.provenance.mapVersion, { ref: "2026-10-21", commit: commits.shipped, committedAt: "2026-10-20T10:00:00.000Z", tags: [] });
  assert.match(file.provenance.notes[0], /^The map as it was at 2026-10-21, commit [0-9a-f]{40} from 2026-10-20T10:00:00\.000Z, not the current map\./);
  assert.equal(file.provenance.history.generatedAt, "2026-10-20T10:00:00.000Z");
  assert.equal(file.provenance.history.events, undefined);

  const scopeEvents = [
    { storyId: "DEMO-2", type: "release", from: "r1", to: "r2", at: "2026-11-01T10:00:00.000Z", commit: commits.moved },
    { storyId: "DEMO-1", type: "estimate", to: 3, at: "2026-10-20T10:00:00.000Z", commit: commits.shipped },
  ];
  const cut = historyAsOf({ ...history, scopeEvents }, { committedAt: "2026-10-20T10:00:00.000Z" });
  // Scope changes after the version are left out too.
  assert.deepEqual(cut.scopeEvents.map(item => item.type), ["estimate"]);
  assert.deepEqual(cut.events.map(item => item.storyId), ["DEMO-1"]);
  // DEMO-1 was edited again after the version, so it keeps its last edit before it. DEMO-2 had none then.
  assert.deepEqual(cut.lastEdits, [{ storyId: "DEMO-1", at: "2026-10-20T10:00:00.000Z", commit: commits.shipped }]);
  assert.equal(cut.generatedAt, "2026-10-20T10:00:00.000Z");
});

/** Starts story-map preview in `cwd` on a free port and resolves with its base URL once it is listening. */
async function startPreview(t, cwd, ...args) {
  const child = spawn(process.execPath, [cli, "preview", "--port", "0", ...args], { cwd, stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => child.kill());
  let output = "";
  const base = await new Promise((resolve, reject) => {
    child.stdout.on("data", chunk => {
      output += chunk;
      const found = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(output);
      if (found) resolve(`http://127.0.0.1:${found[1]}`);
    });
    child.stderr.on("data", chunk => { output += chunk; });
    child.on("exit", code => reject(new Error(`preview exited with ${code}: ${output}`)));
  });
  return { base, output: () => output };
}

test("ESM-113: the preview at a version shows a banner, is read-only and links to the current map", async t => {
  const { root } = await versionsRepo(t);
  const { base, output } = await startPreview(t, root, "--at", "v1.0.0");
  const page = await (await fetch(`${base}/story-map`)).text();
  assert.match(output(), /Map as of v1\.0\.0/);
  assert.match(output(), /Read-only: this is an earlier version of the map\./);
  assert.match(page, /You&#x27;re viewing the map as of v1\.0\.0, 10 October 2026\. <a href="\/story-map\?view=internal&amp;version=current">Back to the current map<\/a>/);
  assert.match(page, /Price a job/);
  assert.doesNotMatch(page, /Send the estimate/, "DEMO-2 did not exist at v1.0.0");

  const current = await (await fetch(`${base}/story-map?version=current`)).text();
  assert.match(current, /Send the estimate/);
  assert.match(current, /You&#x27;re viewing the current map\. <a href="\/story-map\?view=internal">Back to the map as of v1\.0\.0<\/a>/);

  // ESM-195's /files/ route still serves the checkout's files, and is the sources' default base, at a version too.
  const readme = await fetch(`${base}/files/README.md`);
  assert.equal(readme.status, 200);
  assert.match(await readme.text(), /<title>README\.md \(preview\)<\/title>[\s\S]*Demo/);

  const save = await fetch(`${base}/api/story-map/edit`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(save.status, 403);
  assert.match(await save.text(), /earlier version of the map, so it is read-only/);
  assert.equal(await readFile(join(root, "product/story-map.yaml"), "utf8"), mapText({ demo1: "shipped", demo2: "r2", secondRelease: true }));
});

test("ESM-114: versions lists each version newest first with tags, date, credit, pull request and a count", async t => {
  const { commits, run } = await versionsRepo(t);
  const result = run("versions");
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.trimEnd().split("\n");
  const short = name => commits[name].slice(0, 7);
  assert.deepEqual(lines.map(line => line.replace(/ +/g, " ").trim()), [
    `v1.1.0 ${short("moved")} 1 Nov 2026 Duncan Malcolm 1 moved to Second release, release Second release added`,
    `${short("broken")} 25 Oct 2026 Duncan Malcolm could not be read`,
    `${short("shipped")} 20 Oct 2026 Sam Patel #7 +1 story, 1 shipped`,
    `v1.0.0 ${short("first")} 10 Oct 2026 Duncan Malcolm map created, +1 story`,
  ]);
  assert.equal(result.stderr.trim(), "4 versions");
});

test("ESM-114: versions filters by --limit, --since, --named and --story, and prints JSON", async t => {
  const { commits, run } = await versionsRepo(t);
  const ids = result => JSON.parse(result.stdout).versions.map(version => version.commit);
  assert.deepEqual(ids(run("versions", "--format", "json", "--limit", "2")), [commits.moved, commits.broken]);
  assert.match(run("versions", "--limit", "2").stderr, /2 versions; more with --limit, which is 2/);
  assert.deepEqual(ids(run("versions", "--format", "json", "--since", "2026-10-20")), [commits.moved, commits.broken, commits.shipped]);
  assert.deepEqual(ids(run("versions", "--format", "json", "--named")), [commits.moved, commits.first]);
  assert.deepEqual(ids(run("versions", "--format", "json", "--story", "DEMO-2")), [commits.moved, commits.shipped]);
  // The limit is reached with no other match left, so there are no more to list.
  assert.equal(JSON.parse(run("versions", "--format", "json", "--story", "DEMO-2", "--limit", "2").stdout).more, false);
  assert.equal(JSON.parse(run("versions", "--format", "json", "--story", "DEMO-2", "--limit", "1").stdout).more, true);

  const body = JSON.parse(run("versions", "--format", "json").stdout);
  assert.equal(body.format, "auto-story-map.versions");
  assert.equal(body.complete, true);
  assert.deepEqual(body.versions[2], {
    commit: commits.shipped,
    committedAt: "2026-10-20T10:00:00.000Z",
    tags: [],
    by: "Sam Patel",
    pullRequest: 7,
    subject: "DEMO-1: Ship pricing (#7)",
    summary: "+1 story, 1 shipped",
    storyIds: ["DEMO-2", "DEMO-1"],
  });
  assert.equal(body.versions[1].unreadable, true);

  assert.equal(run("versions", "--limit", "0").status, 2);
  assert.equal(run("versions", "--since", "last week").status, 2);
  assert.equal(run("versions", "--story", "DEMO-9").stderr.trim(), "No versions of the map match.");
});

test("ESM-114: diff compares two versions with each other, reading both leniently", async t => {
  const { commits, run } = await versionsRepo(t);
  const between = run("diff", "v1.0.0", commits.shipped);
  assert.equal(between.status, 0, between.stderr);
  assert.match(between.stdout, /^## Story map changes\n\n> \[!NOTE\]\n> The map at `v1\.0\.0` uses an older format, so this comparison leaves out 1 field the format no longer has from it\.\n\n/);
  assert.match(between.stdout, /`DEMO-1`[^\n]*Planned → \*\*Shipped\*\*/);
  assert.match(between.stdout, /`DEMO-2` Send the estimate/);
  assert.doesNotMatch(between.stdout, /Second release/, "v1.1.0 is not part of this comparison");

  const json = JSON.parse(run("diff", "--format", "json", commits.shipped, "v1.0.0").stdout);
  assert.deepEqual(json.headDropped, { stories: 0, storyIds: [], fields: 1 });
  assert.equal(json.baseDropped, undefined);
  assert.deepEqual(json.stories.removed.map(story => story.id), ["DEMO-2"]);

  assert.equal(run("diff", "v1.0.0", "before").status, 1);
  assert.match(run("diff", "v1.0.0", "before").stderr, /The map did not exist at before/);
  assert.equal(run("diff", "v1.0.0", commits.broken).status, 1);
  assert.equal(run("diff", "v1.0.0", "v9.9.9").status, 2);
  assert.equal(run("diff", "a", "b", "c").status, 2);
});

test("ESM-114: listStoryMapVersions and summarizeStoryMapDiff count what changed", async t => {
  const { root, commits } = await versionsRepo(t);
  const { versions, complete, more } = await listStoryMapVersions({ cwd: root, named: true, limit: 1 });
  assert.equal(complete, true);
  assert.equal(more, true);
  assert.deepEqual(versions.map(version => [version.commit, version.tags]), [[commits.moved, ["v1.1.0"]]]);

  const before = parseStoryMap(mapText({ demo2: "r1" }));
  const after = parseStoryMap(mapText({ demo1: "cut", secondRelease: true }).replace("status: cut", "status: cut\n    statusReason: Dropped"));
  assert.equal(summarizeStoryMapDiff(diffStoryMaps(before, after)), "1 story removed, 1 cut, release Second release added");
  assert.equal(summarizeStoryMapDiff(diffStoryMaps(before, before)), "other changes");
});

test("ESM-114: versions reads the map at --map and credits whoever merged a bot's work", async t => {
  const { root, run } = await versionsRepo(t);
  await writeFile(join(root, "product/story-map.yaml"), mapText({ demo1: "merged", demo2: "r2", secondRelease: true }));
  const commit = spawnSync("git", ["commit", "-q", "-am", "DEMO-1: Merge back"], {
    cwd: root,
    env: { ...process.env, GIT_AUTHOR_NAME: "story-agent", GIT_AUTHOR_EMAIL: "b@example.test", GIT_COMMITTER_NAME: "Duncan Malcolm", GIT_COMMITTER_EMAIL: "a@example.test", GIT_AUTHOR_DATE: "2026-11-02T10:00:00Z", GIT_COMMITTER_DATE: "2026-11-02T10:00:00Z" },
  });
  assert.equal(commit.status, 0, commit.stderr);
  const latest = (...args) => JSON.parse(run("versions", "--format", "json", "--limit", "1", "--map=product/story-map.yaml", ...args).stdout).versions[0];
  assert.equal(latest().by, "story-agent");
  assert.equal(latest("--bot-names", "story-agent").by, "Duncan Malcolm");
  assert.equal(latest().summary, "1 merged");
});
