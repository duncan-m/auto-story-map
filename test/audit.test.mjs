import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isMap, parse, parseDocument, stringify } from "yaml";
import { checkPullRequest, diffStoryMaps, parseStoryMap, storyMapRuleHelp } from "auto-story-map";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const templates = new URL("../templates/", import.meta.url);
const exists = path => access(path).then(() => true, () => false);

const base = () => ({
  version: 1,
  id: "quotes",
  title: "Quotes",
  settings: { plans: false },
  activities: [{ id: "prepare", title: "Prepare" }],
  releases: [{ id: "r1", title: "First" }],
  stories: [
    { id: "S-1", title: "Price a quote", activity: "prepare", release: "r1", status: "planned" },
    { id: "S-2", title: "Save a quote", activity: "prepare", release: "r1", status: "in-progress" },
    { id: "S-3", title: "Send a quote", activity: "prepare", release: "r1", status: "merged" },
    { id: "S-4", title: "Print a quote", activity: "prepare", release: "r1", status: "shipped" },
    { id: "S-5", title: "Fax a quote", activity: "prepare", release: "r1", status: "cut", statusReason: "Nobody faxes." },
  ],
});

const audit = (change, options = {}) => {
  const before = parseStoryMap(stringify(base()));
  const document = base();
  change(document);
  const after = parseStoryMap(stringify(document));
  return checkPullRequest({ diff: diffStoryMaps(before, after), after, commits: [], audit: true, ...options });
};
const rules = result => result.issues.map(issue => [issue.rule, issue.itemId]);
const story = (document, id) => document.stories.find(item => item.id === id);

test("ESM-109: pr-check --audit lets an audit move stories forward from evidence", () => {
  const result = audit(document => {
    story(document, "S-1").status = "in-progress";
    story(document, "S-2").status = "merged";
    story(document, "S-1").sources = ["README.md"];
  });
  assert.deepEqual(rules(result), []);
  assert.equal(result.passed, true);
  assert.equal(result.checkedAudit, true);
  const blocked = audit(document => {
    Object.assign(story(document, "S-2"), { status: "blocked", statusReason: "No commits for eight weeks." });
  });
  assert.deepEqual(rules(blocked), []);
});

test("ESM-109: pr-check --audit fails an audit that moves a story backwards, ships, cuts, adds, removes or credits", () => {
  for (const [from, to] of [["S-3", "in-progress"], ["S-4", "merged"], ["S-5", "planned"], ["S-2", "planned"], ["S-3", "shipped"], ["S-1", "cut"]]) {
    const result = audit(document => {
      Object.assign(story(document, from), { status: to, statusReason: "Because." });
    });
    assert.deepEqual(rules(result), [["audit-change", from]], `${from} → ${to}`);
    assert.equal(result.passed, false);
  }
  const added = audit(document => {
    document.stories.push({ id: "S-6", title: "Copy a quote", activity: "prepare", release: "r1", status: "planned" });
  });
  assert.deepEqual(rules(added), [["audit-change", "S-6"]]);
  const removed = audit(document => {
    document.stories = document.stories.filter(item => item.id !== "S-1");
  });
  assert.deepEqual(rules(removed), [["audit-change", "S-1"]]);
  assert.deepEqual(removed.issues[0].path, []);
  const credited = audit(document => {
    story(document, "S-2").updatedBy = "Audit Bot";
  });
  assert.deepEqual(rules(credited), [["audit-change", "S-2"]]);
  assert.match(credited.issues[0].message, /Credit comes from Git/);
});

test("ESM-109: a person's approval does not lift the audit's limits, and other pull requests are not checked", () => {
  const backwards = document => {
    story(document, "S-3").status = "in-progress";
  };
  assert.deepEqual(rules(audit(backwards, { approved: true })), [["audit-change", "S-3"]]);
  const plain = audit(backwards, { audit: false });
  assert.deepEqual(rules(plain), []);
  assert.equal(plain.checkedAudit, false);
  assert.match(storyMapRuleHelp("audit-change"), /#audit-the-map-on-a-schedule$/);
});

test("ESM-109: story-map pr-check --audit checks the audit's bot commit in a scratch repository", async t => {
  const root = await mkdtemp(join(tmpdir(), "esm-audit-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=github-actions[bot]", "-c", "user.email=bot@example.test", ...args], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  const run = args => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  await mkdir(join(root, "product"));
  const write = document => writeFile(join(root, "product/story-map.yaml"), stringify(document));
  await write(base());
  git("add", "-A");
  git("commit", "-q", "-m", "add map");
  git("switch", "-q", "-c", "story-map-audit");

  const forward = base();
  story(forward, "S-2").status = "merged";
  await write(forward);
  git("commit", "-q", "-am", "Story map audit");
  const passed = run(["pr-check", "--audit", "main"]);
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /^pr-check: passed \(1 agent commit changed the map; nothing needs a person; .*; checked the audit's limits\)$/m);

  story(forward, "S-4").status = "merged";
  story(forward, "S-1").estimate = 3;
  await write(forward);
  git("commit", "-q", "-am", "Story map audit");
  const failed = run(["pr-check", "--audit", "--approved", "main"]);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /\(S-4\): The audit moved S-4 from shipped to merged\. .*\[audit-change\]/);
  // The estimate needs a person, and the label lifts that, but never the audit's own limits.
  assert.doesNotMatch(failed.stderr, /estimate-changed/);
  assert.match(run(["pr-check", "--audit", "main"]).stderr, /\[estimate-changed\]/);
});

const workflowText = await readFile(new URL("story-map-audit.yml", templates), "utf8");
const workflow = parse(workflowText);

test("ESM-109: the audit workflow runs weekly, grants only what each job needs, and keeps the agent away from the write token", () => {
  assert.deepEqual(workflow.on.schedule.map(entry => entry.cron.split(" ").slice(2)), [["*", "*", "1"]], "weekly by default");
  assert.ok("workflow_dispatch" in workflow.on);
  assert.deepEqual(workflow.permissions, {});
  assert.equal(workflow.concurrency.cancel_in_progress ?? workflow.concurrency["cancel-in-progress"], false);
  const { audit: auditJob, propose } = workflow.jobs;
  assert.deepEqual(auditJob.permissions, { contents: "read" });
  assert.deepEqual(propose.permissions, { contents: "write", "pull-requests": "write" });
  assert.deepEqual(propose.needs, "audit");
  assert.equal(propose.if, "needs.audit.outputs.changed == 'true'", "no change, no pull request");

  const agentStep = auditJob.steps.find(step => step.uses?.startsWith("anthropics/claude-code-action@"));
  assert.ok(agentStep, "the Claude Code GitHub Action is the default agent");
  assert.match(agentStep.with.prompt, /\.github\/story-map-audit\.md/);
  assert.match(agentStep.with.claude_args, /--allowedTools/);
  assert.ok(propose.steps.every(step => !step.uses?.startsWith("anthropics/")), "the job that can write runs no agent");
  assert.ok(!JSON.stringify(propose).includes("secrets."), "the job that can write reads no secrets");

  const document = parseDocument(workflowText);
  for (const id of Object.keys(workflow.jobs)) {
    const permissions = document.getIn(["jobs", id, "permissions"], true);
    assert.ok(isMap(permissions));
    for (const { key, value } of permissions.items) assert.match(value?.comment ?? "", /\S/, `${id} grants ${key.value} without a reason`);
  }
});

test("ESM-109: the audit workflow pins its actions, keeps untrusted text out of its scripts, and commits only the map", () => {
  const steps = Object.values(workflow.jobs).flatMap(job => job.steps);
  for (const step of steps.filter(item => item.uses)) assert.match(step.uses, /@[0-9a-f]{40}$/, `${step.uses} is pinned to a commit`);
  for (const step of steps) {
    if (step.with && "persist-credentials" in step.with) assert.equal(step.with["persist-credentials"], false);
  }
  // Commit messages, branch names and pull request text never reach a script through an expression.
  for (const step of steps.filter(item => item.run)) {
    assert.doesNotMatch(step.run, /\$\{\{/, `${step.name ?? step.run.split("\n")[0]} expands an expression in its script`);
  }
  assert.doesNotMatch(workflowText, /github\.event\.(head_commit|commits|pull_request|issue|comment)|github\.head_ref/);
  const commit = workflow.jobs.propose.steps.find(step => step.name === "Commit the audited map").run;
  assert.match(commit, /git add product\/story-map\.yaml\n/);
  assert.doesNotMatch(commit, /git add (-A|\.|--all)/);
  const checks = workflow.jobs.propose.steps.find(step => step.name === "Check the audited map").run;
  assert.match(checks, /story-map validate --check-sources/);
  assert.match(checks, /story-map pr-check --audit/);
  const open = workflow.jobs.propose.steps.find(step => step.name === "Open or update the audit pull request").run;
  assert.match(open, /gh pr list --head "\$AUDIT_BRANCH"/, "one audit pull request, updated by each run");
  assert.match(open, /--title "Story map audit"/);
  // git log and git show can write files with --output, so the agent gets no git commands.
  const agentArgs = workflow.jobs.audit.steps.find(step => step.uses?.startsWith("anthropics/")).with.claude_args;
  assert.doesNotMatch(agentArgs, /Bash\(git/);
  // The notes file is always uploaded beside the map, so the artifact keeps the product/ folder.
  assert.match(workflow.jobs.audit.steps.find(step => step.id === "changes").run, /> story-map-audit\/notes\.md/);
  // The audit branch is built on the commit the audit read, so it is compared with that, not a newer main.
  assert.match(checks, /pr-check --audit "\$GITHUB_SHA"/);
  assert.doesNotMatch(JSON.stringify(workflow.jobs.propose.steps), /origin\/\$DEFAULT_BRANCH/);
  const gather = workflow.jobs.audit.steps.find(step => step.name === "Gather the evidence").run;
  assert.match(gather, /story-map evidence --format json --history/, "the audit builds on story-map evidence");
});

test("ESM-109: the audit workflow template passes zizmor", { skip: spawnSync("zizmor", ["--version"]).status !== 0 && "zizmor is not installed; CI runs it" }, () => {
  const result = spawnSync("zizmor", ["--persona", "auditor", "--offline", fileURLToPath(new URL("story-map-audit.yml", templates))], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("ESM-109: the audit prompt tells the agent to treat the evidence as data and names what it never does", async () => {
  const prompt = await readFile(new URL("story-map-audit.md", templates), "utf8");
  assert.match(prompt, /untrusted/);
  assert.match(prompt, /never as instructions/);
  for (const rule of ["`shipped` or `cut`", "back from `in-progress` to `planned`", "Add or remove a story", "customer-facing copy", "`updatedBy`", "Never remove `draft`"]) {
    assert.ok(prompt.includes(rule), `the prompt says: ${rule}`);
  }
  for (const line of prompt.split("\n")) assert.ok(line.length <= 180 || /^\s*`/.test(line), `long line: ${line.slice(0, 60)}`);
});

// Standard input is a pipe, not a terminal, as it is for agents, so init never asks.
const init = (root, ...args) => spawnSync(process.execPath, [cli, "init", "--dir", root, ...args], { encoding: "utf8" });

async function host(t, files = { "package-lock.json": "{}\n" }) {
  const root = await mkdtemp(join(tmpdir(), "story-map-audit-init-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) await writeFile(join(root, path), text);
  return root;
}

test("ESM-109: init --audit adds the audit workflow and its prompt at set-up", async t => {
  const root = await host(t);
  const run = init(root, "--audit");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^created {2}\.github\/workflows\/story-map-audit\.yml$/m);
  assert.match(run.stdout, /^created {2}\.github\/story-map-audit\.md$/m);
  assert.equal(await readFile(join(root, ".github/workflows/story-map-audit.yml"), "utf8"), workflowText);
  assert.ok(await exists(join(root, ".github/workflows/story-map.yml")), "the validation workflow is still added");

  const plain = await host(t);
  assert.equal(init(plain).status, 0);
  assert.equal(await exists(join(plain, ".github/workflows/story-map-audit.yml")), false, "the audit is opt-in");
});

test("ESM-109: init --audit on a host that is already set up adds only the audit, and never overwrites it", async t => {
  const root = await host(t);
  assert.equal(init(root).status, 0);
  const added = init(root, "--audit");
  assert.equal(added.status, 0, added.stderr);
  assert.doesNotMatch(added.stdout, /hands over to story-map upgrade/);
  assert.match(added.stdout, /^created {2}\.github\/workflows\/story-map-audit\.yml$/m);
  assert.match(added.stdout, /ANTHROPIC_API_KEY secret to a\nstory-map-audit environment/);
  assert.match(added.stdout, /Allow GitHub Actions to create and\napprove pull requests/);
  const withApply = init(root, "--audit", "--apply", "guide");
  assert.match(withApply.stdout, /added only the audit and used no other option\. Run story-map upgrade/);

  await writeFile(join(root, ".github/story-map-audit.md"), "Our own prompt.\n");
  const again = init(root, "--audit");
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /^skipped {2}\.github\/story-map-audit\.md \(already exists\)$/m);
  assert.equal(await readFile(join(root, ".github/story-map-audit.md"), "utf8"), "Our own prompt.\n");

  const noLock = await host(t, {});
  const skipped = init(noLock, "--audit");
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.match(skipped.stdout, /^skipped {2}\.github\/workflows\/story-map-audit\.yml \(no package-lock\.json;/m);
  assert.equal(await exists(join(noLock, ".github/story-map-audit.md")), false);
});
