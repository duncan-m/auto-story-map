import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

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
  for (const { name, text } of workflows) {
    const lines = text.split("\n");
    let inJobPermissions = false;
    for (const [index, line] of lines.entries()) {
      if (/^ {4}permissions:\s*$/.test(line)) {
        inJobPermissions = true;
        continue;
      }
      if (!inJobPermissions || /^\s*(#.*)?$/.test(line)) continue;
      if (!/^ {6}\S/.test(line)) {
        inJobPermissions = false;
        continue;
      }
      assert.match(line, /#\s*\S/, `${name}:${index + 1} grants a permission without a comment`);
    }
  }
});
