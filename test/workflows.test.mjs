import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isMap, parse, parseDocument } from "yaml";

const dir = fileURLToPath(new URL("../.github/workflows/", import.meta.url));
const names = (await readdir(dir)).filter(name => name.endsWith(".yml")).sort();
const workflows = await Promise.all(
  names.map(async name => {
    const text = await readFile(join(dir, name), "utf8");
    return { name, text, workflow: parse(text) };
  }),
);

const steps = workflow => Object.values(workflow.jobs).flatMap(job => job.steps ?? []);

test("ESM-193: no release job restores a dependency cache", () => {
  const { workflow } = workflows.find(({ name }) => name === "release.yml");
  const setups = steps(workflow).filter(step => step.uses?.startsWith("actions/setup-node@"));
  assert.equal(setups.length, Object.keys(workflow.jobs).length, "each release job sets up Node");
  for (const step of setups) {
    assert.equal(step.with?.["package-manager-cache"], false);
    assert.equal(step.with?.cache, undefined);
  }
});

test("ESM-193: each workflow that runs its own jobs has a concurrency group", () => {
  for (const { name, workflow } of workflows) {
    const ownJobs = Object.values(workflow.jobs).some(job => job["runs-on"]);
    if (ownJobs) assert.ok(workflow.concurrency?.group, `${name} has no concurrency group`);
  }
});

test("ESM-193: each job that runs its own steps has a name", () => {
  for (const { name, workflow } of workflows) {
    for (const [id, job] of Object.entries(workflow.jobs)) {
      if (job["runs-on"]) assert.ok(job.name, `${name}: job ${id} has no name`);
    }
  }
});

test("ESM-193: each permission a job is granted says what it is for", () => {
  for (const { name, text, workflow } of workflows) {
    const document = parseDocument(text);
    for (const id of Object.keys(workflow.jobs)) {
      const permissions = document.getIn(["jobs", id, "permissions"], true);
      if (!isMap(permissions)) continue;
      for (const { key, value } of permissions.items) {
        assert.match(value?.comment ?? "", /\S/, `${name}: job ${id} grants ${key.value} without a comment on its line`);
      }
    }
  }
});

const security = workflows.find(({ name }) => name === "security-scans.yml").workflow;

test("ESM-194: zizmor and Trivy run on every pull request and push to main", () => {
  assert.ok("pull_request" in security.on);
  assert.deepEqual(security.on.push.branches, ["main"]);
  const zizmor = security.jobs.zizmor.steps.find(step => step.uses?.startsWith("zizmorcore/zizmor-action@"));
  assert.equal(zizmor.with.persona, "auditor");
  assert.equal(zizmor.with["advanced-security"], false);
  assert.match(String(zizmor.with.version), /^\d+\.\d+\.\d+$/, "zizmor is pinned to an exact version");
  const scan = security.jobs.trivy.steps.map(step => step.run ?? "").join("\n");
  assert.match(scan, /trivy" fs --scanners vuln,secret,misconfig .*--exit-code 1/s);
});

test("ESM-194: Trivy is a release binary checked against its SHA-256", () => {
  const { env, steps: trivySteps } = security.jobs.trivy;
  assert.match(String(env.TRIVY_VERSION), /^\d+\.\d+\.\d+$/);
  assert.match(env.TRIVY_SHA256, /^[0-9a-f]{64}$/);
  const install = trivySteps.find(step => step.name === "Install Trivy").run;
  assert.match(install, /sha256sum --check --strict/);
  assert.match(install, /curl [^\n]*--proto '=https'/);
  assert.match(install, /"https:\/\/github\.com\/aquasecurity\/trivy\/releases\/download\/v\$\{TRIVY_VERSION\}\/\$\{archive\}"/);
  for (const { name, workflow } of workflows) {
    for (const step of steps(workflow)) {
      assert.doesNotMatch(step.uses ?? "", /^aquasecurity\/(trivy-action|setup-trivy)@/, `${name} uses a Trivy action`);
    }
  }
});

test("ESM-194: every action and reusable workflow is pinned to a commit SHA", () => {
  for (const { name, workflow } of workflows) {
    const uses = [...steps(workflow), ...Object.values(workflow.jobs)].map(item => item.uses).filter(Boolean);
    for (const ref of uses) {
      if (ref.startsWith("./")) continue;
      assert.match(ref, /@[0-9a-f]{40}$/, `${name} uses ${ref} without a commit SHA`);
    }
  }
});
