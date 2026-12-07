import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { proposeDraftConfirmation, proposeStoryMapEdit, StoryMapEditError } from "auto-story-map";
import { personConfirms } from "../dist/commands/confirm.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

// A small map of its own, so the tests do not depend on which drafts this repository's map still has.
const map = `version: 1
id: confirm-demo
title: Confirm Demo Story Map
visibility: internal
personas:
  - id: estimator
    title: Estimator
    context:
      success: Sends a priced estimate the same day.
      usesToday:
        - Spreadsheets
      draft: true
    jobs:
      # Drafted from the support inbox.
      - id: price-a-job
        situation: a builder asks for a price
        motivation: to price the job from current rates
        outcome: I can send the estimate the same day
        draft: true
        steps:
          - title: Pick the rates
            activity: estimate
      - id: check-margins
        situation: an estimate is ready to send
        motivation: to check its margin
        outcome: I do not send a loss-making price
      - id: chase-approvals
        situation: an estimate has had no reply for a week
        motivation: to remind the builder
        outcome: fewer estimates go stale
        draft: true
activities:
  - id: estimate
    title: Estimate
releases:
  - id: r1
    title: First release
    impact:
      - metric: Estimate turnaround time
        expected: Same day
      - metric: Estimates returned for corrections
        expected: Halved
        draft: true # agent draft
stories:
  - id: DEMO-1
    title: Price a job
    activity: estimate
    release: r1
    status: planned
    jobs:
      - price-a-job
`;

/** The map without the lines at these 1-based line numbers. */
const withoutLines = (...numbers) => map.split("\n").filter((_, index) => !numbers.includes(index + 1)).join("\n");

async function scratch(t, source = map) {
  const root = await mkdtemp(join(tmpdir(), "story-map-confirm-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "product"));
  await writeFile(join(root, "product/story-map.yaml"), source);
  // A pipe for standard input, as when an agent runs the command.
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8", input: "" });
  const read = () => readFile(join(root, "product/story-map.yaml"), "utf8");
  return { run, read };
}

test("ESM-110: the dry run shows a drafted job as the reader sees it and writes nothing", async t => {
  const { run, read } = await scratch(t);
  const result = run("confirm", "price-a-job");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Job price-a-job \(Estimator\): When a builder asks for a price, I want to price the job from current rates, so that I can send the estimate the same day\./);
  assert.match(result.stdout, /Step: Pick the rates/);
  assert.match(result.stdout, /^- {8}draft: true$/m);
  assert.match(result.stdout, /Confirmed drafted job `price-a-job` \(Estimator\)/);
  assert.match(result.stderr, /Dry run: nothing written/);
  assert.equal(await read(), map);
});

test("ESM-110: the dry run shows a persona's drafted context and a drafted impact item", async t => {
  const { run } = await scratch(t);
  const context = run("confirm", "estimator");
  assert.equal(context.status, 0, context.stderr);
  assert.match(context.stdout, /Context of persona estimator \(Estimator\):\n {2}Success:\n {4}Sends a priced estimate the same day\.\n {2}Uses today:\n {4}- Spreadsheets/);
  const impact = run("confirm", "r1", "--impact", "2");
  assert.equal(impact.status, 0, impact.stderr);
  assert.match(impact.stdout, /Impact 2 of r1 \(First release\): Estimates returned for corrections\n {2}Expected: Halved/);
});

test("ESM-110: confirming removes only the draft lines and keeps comments", async () => {
  const draftLines = map.split("\n").flatMap((line, index) => (line.trim().startsWith("draft: true") ? [index + 1] : []));
  const [contextLine, priceLine, chaseLine, impactLine] = draftLines;
  const cases = [
    [{ id: "price-a-job" }, [priceLine], "jobs"],
    [{ id: "estimator" }, [contextLine], "personaContexts"],
    [{ release: "r1", impact: 2 }, [impactLine], "releases"],
    [{ allJobsOf: "estimator" }, [priceLine, chaseLine], "jobs"],
  ];
  for (const [target, lines, section] of cases) {
    const result = await proposeDraftConfirmation(map, target);
    assert.equal(result.valid, true);
    assert.equal(result.source, withoutLines(...lines), JSON.stringify(target));
    assert.match(result.source, /# Drafted from the support inbox\./);
    if (section === "jobs") assert.deepEqual(result.diff.jobs.confirmed.map(ref => ref.id), "allJobsOf" in target ? ["price-a-job", "chase-approvals"] : ["price-a-job"]);
    if (section === "personaContexts") assert.deepEqual(result.diff.personaContexts.confirmed.map(ref => ref.id), ["estimator"]);
    if (section === "releases") assert.match(result.summary, /confirmed drafted impact “Estimates returned for corrections”/);
  }
});

test("ESM-110: --all-in lists every drafted job of the persona and skips confirmed ones", async () => {
  const result = await proposeDraftConfirmation(map, { allJobsOf: "estimator" });
  assert.deepEqual(result.drafts.map(draft => draft.job.id), ["price-a-job", "chase-approvals"]);
});

test("ESM-110: --write refuses without a terminal and writes nothing", async t => {
  const { run, read } = await scratch(t);
  const result = run("confirm", "price-a-job", "--write");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /needs a terminal/);
  assert.equal(await read(), map);
  // JSON is for agents, so it never goes with --write.
  assert.equal(run("confirm", "price-a-job", "--write", "--format", "json").status, 2);
});

const draftLineNumbers = () => map.split("\n").flatMap((line, index) => (line.trim().startsWith("draft: true") ? [index + 1] : []));
const withSetting = value => map.replace("visibility: internal\n", `visibility: internal\nsettings:\n  draftConfirmation: ${value}\n`);

test("ESM-227: --approved confirms without a terminal once a person approved in chat", async t => {
  const { run, read } = await scratch(t);
  const [, priceLine] = draftLineNumbers();
  const result = run("confirm", "price-a-job", "--write", "--approved", "price-a-job reads right, confirm it");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await read(), withoutLines(priceLine));
  assert.match(result.stderr, /Wrote product\/story-map\.yaml\./);
  assert.match(result.stderr, /Approved in chat: “price-a-job reads right, confirm it”/);
});

test("ESM-227: JSON with --write and --approved writes and reports the approval", async t => {
  const { run, read } = await scratch(t);
  const impactLine = draftLineNumbers()[3];
  const result = run("confirm", "r1", "--impact", "2", "--write", "--approved", "impact 2 is fine", "--format", "json");
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.written, true);
  assert.equal(output.approved, "impact 2 is fine");
  assert.equal(await read(), withoutLines(impactLine));
});

test("ESM-227: settings.draftConfirmation: terminal refuses --approved and writes nothing", async t => {
  const source = withSetting("terminal");
  const { run, read } = await scratch(t, source);
  const result = run("confirm", "price-a-job", "--write", "--approved", "fine");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /draftConfirmation: terminal/);
  assert.equal(await read(), source);
  // chat, like leaving it out, lets the approval through.
  const chat = await scratch(t, withSetting("chat"));
  assert.equal(chat.run("confirm", "price-a-job", "--write", "--approved", "fine").status, 0);
});

test("ESM-227: --approved needs words and --write", async t => {
  const { run, read } = await scratch(t);
  assert.equal(run("confirm", "price-a-job", "--approved", "fine").status, 2);
  assert.equal(run("confirm", "price-a-job", "--write", "--approved", "  ").status, 2);
  assert.equal(await read(), map);
});

test("ESM-110: only the exact ID typed back confirms", async () => {
  const answer = text => async () => text;
  assert.equal(await personConfirms("price-a-job", answer("price-a-job\n")), true);
  assert.equal(await personConfirms("price-a-job", answer("price-a-jo")), false);
  assert.equal(await personConfirms("price-a-job", answer("")), false);
  assert.equal(await personConfirms("price-a-job", answer("y")), false);
  let asked;
  await personConfirms("estimator", async question => (asked = question));
  assert.equal(asked, "Type estimator to confirm: ");
});

test("ESM-110: the JSON dry run describes the drafts for agents", async t => {
  const { run } = await scratch(t);
  const result = run("confirm", "chase-approvals", "--format", "json");
  assert.equal(result.status, 0, result.stderr);
  const body = JSON.parse(result.stdout);
  assert.equal(body.format, "auto-story-map.confirm");
  assert.equal(body.written, false);
  assert.equal(body.drafts[0].kind, "job");
  assert.equal(body.drafts[0].job.id, "chase-approvals");
});

test("ESM-110: a confirmed item, an unknown ID and a missing impact item are reported", async t => {
  const { run } = await scratch(t);
  const confirmed = run("confirm", "check-margins");
  assert.equal(confirmed.status, 0);
  assert.match(confirmed.stderr, /Nothing to confirm: check-margins is not a draft\./);
  assert.match(run("confirm", "r1", "--impact", "1").stderr, /Nothing to confirm: impact 1 of r1 is not a draft\./);

  const unknown = run("confirm", "price-a-jb");
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /There is no job or persona price-a-jb\. Did you mean price-a-job\?/);
  assert.match(run("confirm", "r1", "--impact", "3").stderr, /r1 has 2 impact items, so give a number from 1 to 2\./);
  assert.match(run("confirm", "r2", "--impact", "1").stderr, /There is no release r2\. Did you mean r1\?/);
  assert.match(run("confirm", "--all-in", "estimatr").stderr, /There is no persona estimatr\. Did you mean estimator\?/);
  assert.equal(run("confirm", "r1", "--impact", "two").status, 2);
});

test("ESM-110: an ID that is both a job and a persona is refused", async () => {
  const shared = map.replace("id: check-margins", "id: estimator");
  await assert.rejects(proposeDraftConfirmation(shared, { id: "estimator" }), error => error instanceof StoryMapEditError && /both a job and a persona/.test(error.message));
});

test("ESM-110: edits from a file still cannot remove draft", async () => {
  for (const op of ["confirm", "confirm-draft", "remove-draft"]) {
    await assert.rejects(proposeStoryMapEdit(map, [{ op, job: "price-a-job" }]), StoryMapEditError);
  }
  const reworded = await proposeStoryMapEdit(map, [{ op: "set-job", job: "price-a-job", outcome: "I can send it within the hour" }]);
  assert.match(reworded.source, /outcome: I can send it within the hour\n {8}draft: true/);
});

// A second release with two drafted impact items, one confirmed one, a summary, notes and a comment.
const releaseMap = map.replace("stories:\n", `  - id: r2
    title: Second release
    summary: Builders get estimates back faster.
    notes: |-
      Split from r1.
      Agreed with sales.
    impact:
      - metric: Estimates sent the same day
        expected: Nine in ten
        solves: Builders waiting overnight for a price
        draft: true
      - metric: Builder complaints about prices
        expected: Down by a third
      # Drafted from the sales call.
      - metric: Estimates reopened after sending
        expected: Fewer than one in twenty
        draft: true
stories:
`);
const releaseDraftLines = releaseMap.split("\n").flatMap((line, index) => (index > releaseMap.split("\n").indexOf("  - id: r2") && line.trim() === "draft: true" ? [index + 1] : []));

test("ESM-196: --impact all shows the release's summary, notes and every drafted impact item, and writes nothing", async t => {
  const { run, read } = await scratch(t, releaseMap);
  const result = run("confirm", "r2", "--impact", "all");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^Release r2 \(Second release\)\n {2}Summary: Builders get estimates back faster\.\n {2}Notes \(not drafts, and not changed\):\n {4}Split from r1\.\n {4}Agreed with sales\.\n\nConfirms these 2 drafts:/);
  assert.match(result.stdout, /Impact 1 of r2 \(Second release\): Estimates sent the same day\n {2}Expected: Nine in ten\n {2}Solves: Builders waiting overnight for a price/);
  assert.match(result.stdout, /Impact 3 of r2 \(Second release\): Estimates reopened after sending/);
  assert.doesNotMatch(result.stdout, /Impact 2 of r2/);
  assert.match(result.stderr, /Dry run: nothing written/);
  assert.equal(await read(), releaseMap);
});

test("ESM-196: --impact all removes only the draft lines of the release's impact and keeps comments", async () => {
  const result = await proposeDraftConfirmation(releaseMap, { allImpactOf: "r2" });
  assert.equal(result.valid, true);
  const lines = releaseMap.split("\n");
  assert.equal(result.source, lines.filter((_, index) => !releaseDraftLines.includes(index + 1)).join("\n"));
  assert.match(result.source, /# Drafted from the sales call\./);
  assert.deepEqual(result.drafts.map(draft => [draft.kind, draft.release.id, draft.position, draft.item.metric]), [
    ["impact", "r2", 1, "Estimates sent the same day"],
    ["impact", "r2", 3, "Estimates reopened after sending"],
  ]);
});

test("ESM-196: --impact all leaves confirmed items, other releases and the notes unchanged", async () => {
  const result = await proposeDraftConfirmation(releaseMap, { allImpactOf: "r2" });
  // r1's drafted item, the personas' drafts and r2's notes and summary are untouched.
  assert.match(result.source, /expected: Halved\n {8}draft: true # agent draft/);
  assert.equal((result.source.match(/draft: true/g) ?? []).length, (releaseMap.match(/draft: true/g) ?? []).length - 2);
  assert.match(result.source, /summary: Builders get estimates back faster\.\n {4}notes: \|-\n {6}Split from r1\.\n {6}Agreed with sales\./);
  assert.match(result.source, /expected: Down by a third\n/);
});

test("ESM-196: --impact all with --write refuses without a terminal and writes nothing", async t => {
  const { run, read } = await scratch(t, releaseMap);
  const result = run("confirm", "r2", "--impact", "all", "--write");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /needs a terminal/);
  assert.equal(result.stdout, "");
  assert.equal(await read(), releaseMap);
  assert.equal(run("confirm", "r2", "--impact", "all", "--write", "--format", "json").status, 2);
});

test("ESM-196: --impact all confirms only after the exact release ID is typed back once", async () => {
  let asked = 0;
  const answer = text => async question => {
    asked++;
    assert.equal(question, "Type r2 to confirm: ");
    return text;
  };
  assert.equal(await personConfirms("r2", answer("r2")), true);
  assert.equal(await personConfirms("r2", answer("r1")), false);
  assert.equal(await personConfirms("r2", answer("all")), false);
  assert.equal(asked, 3);
});

test("ESM-196: a release with no drafted impact has nothing to confirm and exits 0", async t => {
  // r1 and r2 have impact items, none drafted, and r3 has none at all.
  const confirmed = releaseMap.replace(/\n {8}draft: true(?: # agent draft)?/g, "").replace("stories:\n", "  - id: r3\n    title: Third release\nstories:\n");
  const { run, read } = await scratch(t, confirmed);
  for (const release of ["r1", "r2", "r3"]) {
    const result = run("confirm", release, "--impact", "all");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr.trim(), `Nothing to confirm: ${release} has no drafted impact.`);
    assert.equal(result.stdout, "");
  }
  assert.equal(await read(), confirmed);
});

test("ESM-196: an unknown release and an --impact that is neither a number nor all are refused", async t => {
  const { run } = await scratch(t, releaseMap);
  const unknown = run("confirm", "r3", "--impact", "all");
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /There is no release r3\. Did you mean r1, r2\?|There is no release r3\. Did you mean r2, r1\?/);
  for (const value of ["ALL", "x"]) {
    const result = run("confirm", "r2", "--impact", value);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--impact must be the item's number in the release's impact list, from 1, or all/);
  }
  assert.equal(run("confirm", "r2", "--impact", "0").status, 1);
});

test("ESM-196: the JSON dry run lists every drafted item with the release's summary and notes", async t => {
  const { run } = await scratch(t, releaseMap);
  const result = run("confirm", "r2", "--impact", "all", "--format", "json");
  assert.equal(result.status, 0, result.stderr);
  const body = JSON.parse(result.stdout);
  assert.equal(body.written, false);
  assert.equal(body.changed, true);
  assert.deepEqual(body.drafts.map(draft => [draft.kind, draft.release.id, draft.position, draft.item.metric]), [
    ["impact", "r2", 1, "Estimates sent the same day"],
    ["impact", "r2", 3, "Estimates reopened after sending"],
  ]);
  assert.deepEqual(body.release, { id: "r2", title: "Second release", summary: "Builders get estimates back faster.", notes: "Split from r1.\nAgreed with sales." });
  assert.match(body.summary, /## Story map changes/);
  for (const key of ["valid", "lineDiff", "diff", "check", "newIssues"]) assert.ok(key in body, key);
});

test("ESM-196: story-map diff lists each item --impact all confirms under Needs a person", async () => {
  const result = await proposeDraftConfirmation(releaseMap, { allImpactOf: "r2" });
  assert.match(result.summary, /### Needs a person/);
  assert.match(result.summary, /- \*\*Draft confirmed:\*\* release `r2` [^\n]*confirmed drafted impact “Estimates sent the same day” \(`draft-confirmed`\)\n/);
  assert.match(result.summary, /- \*\*Draft confirmed:\*\* release `r2` [^\n]*confirmed drafted impact “Estimates reopened after sending” \(`draft-confirmed`\)\n/);
});
