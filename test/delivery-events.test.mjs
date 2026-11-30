import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { parseStoryMap, parseStoryMapHistory } from "auto-story-map";
import { buildStoryMapHistory } from "../dist/history-git.js";

const sample = parseStoryMap(await readFile(new URL("./fixtures/builder-estimates.yaml", import.meta.url), "utf8"));
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** A temporary repository with a `git` helper that dates each commit and names its author. */
async function repository(t) {
  const root = await mkdtemp(join(tmpdir(), "story-map-scope-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (args, person = {}) => {
    const author = person.author ?? "Test";
    const result = spawnSync("git", args, {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: author, GIT_AUTHOR_EMAIL: "a@example.test",
        GIT_COMMITTER_NAME: person.committer ?? author, GIT_COMMITTER_EMAIL: "c@example.test",
        ...(person.date ? { GIT_AUTHOR_DATE: person.date, GIT_COMMITTER_DATE: person.date } : {}),
      },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const document = structuredClone(sample);
  const story = id => document.stories.find(item => item.id === id);
  const write = async (path = "product/story-map.yaml") => {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), stringify(document));
  };
  const build = async (options = {}) => {
    const history = await buildStoryMapHistory({ cwd: root, now: new Date("2026-11-30T12:00:00Z"), ...options });
    // The reader accepts everything the writer produces.
    assert.deepEqual(parseStoryMapHistory(JSON.stringify(history)), history);
    return history;
  };
  git(["init", "-q", "-b", "main"]);
  return { root, git, document, story, write, build };
}

const brief = events => events.map(({ storyId, type, from, to, reason, at }) =>
  [storyId, type, ...(from !== undefined ? [from] : [null]), ...(to !== undefined ? [to] : [null]), ...(reason ? [reason] : []), at.slice(0, 16)]);

test("ESM-130: history records estimate changes, release moves, cuts and reinstatements in a stable order", async t => {
  const { git, document, story, write, build } = await repository(t);
  await write();
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "Add the map"], { author: "Alice", date: "2026-11-01T10:00:00Z" });

  // A merge estimates BUILDER-102, moves FINANCE-201 into the MVP, renames BUILDER-103 and merges BUILDER-101.
  git(["checkout", "-q", "-b", "plan"]);
  story("BUILDER-102").estimate = 3;
  story("FINANCE-201").release = "builder-mvp";
  story("BUILDER-103").title = "A new name keeps the same ID";
  story("BUILDER-101").status = "merged";
  await write();
  git(["commit", "-q", "-am", "Plan the MVP"], { author: "Bob", date: "2026-11-09T09:00:00Z" });
  git(["checkout", "-q", "main"]);
  git(["merge", "-q", "--no-ff", "-m", "Merge pull request #12 from owner/plan", "plan"], { author: "Carol", date: "2026-11-10T09:00:00Z" });

  // Two commits at the same second. The first re-estimates, cuts BUILDER-103, reinstates FINANCE-202
  // and moves FINANCE-201 back mid-release. The second removes the estimate and reopens BUILDER-103.
  story("BUILDER-102").estimate = 5;
  Object.assign(story("BUILDER-103"), { status: "cut", statusReason: "Not needed for the MVP" });
  Object.assign(story("FINANCE-202"), { status: "planned" });
  delete story("FINANCE-202").statusReason;
  story("FINANCE-201").release = "finance-follow-up";
  await write();
  git(["commit", "-q", "-am", "Rescope (#13)"], { author: "Dan", committer: "GitHub", date: "2026-11-12T09:00:00Z" });
  delete story("BUILDER-102").estimate;
  Object.assign(story("BUILDER-103"), { status: "planned" });
  delete story("BUILDER-103").statusReason;
  await write();
  git(["commit", "-q", "-am", "Reopen"], { author: "Erin", date: "2026-11-12T09:00:00Z" });

  // The map is deleted, then restored with a new story that already has an estimate.
  git(["rm", "-q", "product/story-map.yaml"]);
  git(["commit", "-q", "-m", "Remove the map"], { author: "Erin", date: "2026-11-13T09:00:00Z" });
  story("BUILDER-101").estimate = 2;
  document.stories.push({ id: "BUILDER-104", title: "Check the estimate total", activity: "prepare", release: "builder-mvp", status: "planned", estimate: 8 });
  await write();
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "Restore the map"], { author: "Erin", date: "2026-11-14T09:00:00Z" });

  const history = await build();
  const first = git(["rev-list", "--max-parents=0", "HEAD"]);
  assert.deepEqual(history.firstVersion, { commit: first, at: "2026-11-01T10:00:00.000Z" });
  assert.deepEqual(brief(history.scopeEvents), [
    ["BUILDER-102", "estimate", null, 3, "2026-11-10T09:00"],
    ["FINANCE-201", "release", "finance-follow-up", "builder-mvp", "2026-11-10T09:00"],
    // Same commit: map order, then estimate, release, cut, reinstated.
    ["BUILDER-102", "estimate", 3, 5, "2026-11-12T09:00"],
    ["BUILDER-103", "cut", "planned", null, "Not needed for the MVP", "2026-11-12T09:00"],
    ["FINANCE-201", "release", "builder-mvp", "finance-follow-up", "2026-11-12T09:00"],
    ["FINANCE-202", "reinstated", null, "planned", "2026-11-12T09:00"],
    // Same time, next commit: still after the one before it.
    ["BUILDER-102", "estimate", 5, null, "2026-11-12T09:00"],
    ["BUILDER-103", "reinstated", null, "planned", "2026-11-12T09:00"],
    // The deleted version is skipped, so the restore is compared with the last readable one.
    ["BUILDER-101", "estimate", null, 2, "2026-11-14T09:00"],
  ]);
  assert.equal(history.skippedCount, 1);
  // A rename and a status change alone are not scope changes, and a new story's first estimate is not a change.
  assert.ok(!history.scopeEvents.some(event => event.storyId === "BUILDER-104"));
  // Each change says who made it, who merged it and where it came from.
  const [estimated, moved] = history.scopeEvents;
  assert.equal(estimated.by, "Bob");
  assert.equal(estimated.mergedBy, "Carol");
  assert.equal(estimated.pullRequest, 12);
  assert.equal(moved.commit, estimated.commit);
  assert.equal(history.scopeEvents[2].pullRequest, 13);
  assert.equal(history.scopeEvents[2].mergedBy, undefined);
  // The status changes stay in events, which keep only the types older boards read.
  assert.ok(history.events.every(event => event.type === "added" || event.type === "status"));
  assert.ok(history.events.some(event => event.storyId === "BUILDER-103" && event.to === "cut"));

  // The same history gives the same file.
  assert.deepEqual(await build(), history);
});

test("ESM-130: a shallow clone starts its history at the oldest version it fetched", async t => {
  const { root, git, story, write, build } = await repository(t);
  await write();
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "Add the map"], { date: "2026-11-01T10:00:00Z" });
  story("BUILDER-102").estimate = 3;
  await write();
  git(["commit", "-q", "-am", "Estimate"], { date: "2026-11-02T10:00:00Z" });
  story("BUILDER-102").release = "finance-follow-up";
  await write();
  git(["commit", "-q", "-am", "Move"], { date: "2026-11-03T10:00:00Z" });

  const shallow = join(root, "shallow");
  git(["clone", "-q", "--depth", "2", `file://${root}`, shallow]);
  const partial = await build({ cwd: shallow, allowShallow: true });
  assert.equal(partial.complete, false);
  // The oldest fetched version is where the history starts, and nothing before it is invented.
  assert.deepEqual(partial.firstVersion, { commit: git(["rev-parse", "HEAD~1"]), at: "2026-11-02T10:00:00.000Z" });
  assert.deepEqual(brief(partial.scopeEvents), [["BUILDER-102", "release", "builder-mvp", "finance-follow-up", "2026-11-03T10:00"]]);
  assert.deepEqual(partial.events, []);
});

test("ESM-130: a map that moved path starts its history where it arrived, with no earlier changes", async t => {
  const { root, git, story, write, build } = await repository(t);
  await write("docs/map.yaml");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "Add the map elsewhere"], { date: "2026-11-01T10:00:00Z" });
  story("BUILDER-102").estimate = 3;
  await write("docs/map.yaml");
  git(["commit", "-q", "-am", "Estimate"], { date: "2026-11-02T10:00:00Z" });
  await mkdir(join(root, "product"));
  git(["mv", "docs/map.yaml", "product/story-map.yaml"]);
  git(["commit", "-q", "-m", "Move the map"], { date: "2026-11-03T10:00:00Z" });
  story("BUILDER-102").estimate = 5;
  await write();
  git(["commit", "-q", "-am", "Re-estimate"], { date: "2026-11-04T10:00:00Z" });

  const history = await build();
  assert.equal(history.firstVersion.at, "2026-11-03T10:00:00.000Z");
  assert.deepEqual(brief(history.scopeEvents), [["BUILDER-102", "estimate", 3, 5, "2026-11-04T10:00"]]);
});

test("ESM-130: the history file stays readable without the new fields, and checks them when present", () => {
  const older = { version: 1, generatedAt: "2026-11-01T00:00:00Z", complete: true, events: [] };
  assert.deepEqual(parseStoryMapHistory(older), older);
  const base = { storyId: "BUILDER-101", at: "2026-11-01T00:00:00Z", commit: "abcdef1" };
  const newer = {
    ...older,
    firstVersion: { commit: "abcdef1", at: "2026-11-01T00:00:00Z" },
    scopeEvents: [
      { ...base, type: "estimate", to: 3 },
      { ...base, type: "release", from: "a", to: "b" },
      { ...base, type: "cut", from: "planned", reason: "Dropped" },
      { ...base, type: "reinstated", to: "planned" },
    ],
  };
  assert.deepEqual(parseStoryMapHistory(newer), newer);
  assert.throws(() => parseStoryMapHistory({ ...older, scopeEvents: [{ ...base, type: "moved" }] }), /Invalid story map history/);
  assert.throws(() => parseStoryMapHistory({ ...older, scopeEvents: [{ ...base, type: "release", to: "b" }] }), /Invalid story map history/);
  assert.throws(() => parseStoryMapHistory({ ...older, firstVersion: { commit: "not a commit", at: "2026-11-01T00:00:00Z" } }), /Invalid story map history/);
});

test("ESM-130: story-map history prints how many scope changes it found and where the history starts", async t => {
  const { root, git, story, write } = await repository(t);
  await write();
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "Add the map"], { date: "2026-11-20T10:12:00Z" });
  story("BUILDER-102").estimate = 3;
  story("FINANCE-201").release = "builder-mvp";
  Object.assign(story("BUILDER-103"), { status: "cut", statusReason: "Not needed" });
  await write();
  git(["commit", "-q", "-am", "Rescope"], { date: "2026-11-21T10:00:00Z" });

  const out = join(root, "history.json");
  const result = spawnSync(process.execPath, [cli, "history", "--out", out], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /^Scope changes: 1 estimate change, 1 release move and 1 cut, to 3 stories\. Known from 20 Nov 2026 10:12 UTC\.$/m);
  assert.equal(parseStoryMapHistory(await readFile(out, "utf8")).scopeEvents.length, 3);
});
