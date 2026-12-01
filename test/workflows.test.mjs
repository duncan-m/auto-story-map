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
});

test("ESM-199: Trivy scans only for secrets, and fails on one", () => {
  const { trivy } = security.jobs;
  assert.equal(trivy.name, "Trivy scans the repository", "the job name is a required check");
  const scan = trivy.steps.map(step => step.run ?? "").join("\n");
  assert.match(scan, /trivy" fs --scanners secret --exit-code 1 /);
  assert.doesNotMatch(scan, /--include-dev-deps|--ignore-unfixed/);
});

test("ESM-199: both OSV-Scanner workflows fail on a vulnerability", () => {
  for (const file of ["osv-scanner-pr.yml", "dependency-scan.yml"]) {
    const { workflow } = workflows.find(({ name }) => name === file);
    const [job] = Object.values(workflow.jobs);
    assert.match(job.uses, /^google\/osv-scanner-action\//, `${file} calls Google's reusable workflow`);
    assert.equal(job.with?.["fail-on-vuln"], true, `${file} sets fail-on-vuln`);
  }
  const pr = workflows.find(({ name }) => name === "osv-scanner-pr.yml").workflow;
  assert.ok("pull_request" in pr.on, "the PR scan runs on pull requests");
});

// Evaluates a step's `if:` for one matrix cell. It handles only what ci.yml's test steps use:
// matrix comparisons with string literals, !, &&, || and parentheses.
const evaluate = (expression, matrix) => {
  const tokens = expression.match(/\s*(matrix\.\w+|'[^']*'|==|!=|&&|\|\||!|\(|\))/g)?.map(token => token.trim()) ?? [];
  assert.equal(tokens.join(""), expression.replace(/\s+/g, ""), `can't evaluate: ${expression}`);
  let position = 0;
  const value = token => (token.startsWith("matrix.") ? String(matrix[token.slice(7)]) : token.slice(1, -1));
  const next = () => {
    assert.ok(position < tokens.length, `can't evaluate, it ends too soon: ${expression}`);
    return tokens[position++];
  };
  const primary = () => {
    const token = next();
    if (token === "!") return !primary();
    if (token === "(") {
      const result = or();
      assert.equal(next(), ")", `unbalanced parentheses: ${expression}`);
      return result;
    }
    const operator = tokens[position];
    if (operator !== "==" && operator !== "!=") return Boolean(value(token));
    position++;
    const equal = value(token) === value(next());
    return operator === "==" ? equal : !equal;
  };
  const and = () => {
    let result = primary();
    while (tokens[position] === "&&") {
      position++;
      result = primary() && result;
    }
    return result;
  };
  const or = () => {
    let result = and();
    while (tokens[position] === "||") {
      position++;
      result = and() || result;
    }
    return result;
  };
  const result = or();
  assert.equal(position, tokens.length, `can't evaluate: ${expression}`);
  return result;
};

test("ESM-198: each Node version runs the tests without coverage in one cell", () => {
  const { workflow } = workflows.find(({ name }) => name === "ci.yml");
  const job = workflow.jobs["library-and-package"];
  assert.match(job.name, /^Node \$\{\{ matrix\.node \}\} \/ React \$\{\{ matrix\.react \}\}$/, "the cell names are required checks");
  const { node: nodes, react: reacts } = job.strategy.matrix;
  const runs = command => job.steps.filter(step => step.run?.trim() === command);
  const [plain] = runs("npm test");
  const [coverage] = runs("npm run coverage");
  assert.ok(plain && coverage, "ci.yml runs npm test and npm run coverage");
  const cells = nodes.flatMap(node => reacts.map(react => ({ node, react })));
  const ran = (step, cell) => step.if === undefined || evaluate(step.if, cell);
  for (const node of nodes) {
    const plainCells = cells.filter(cell => cell.node === node && ran(plain, cell));
    assert.ok(plainCells.length > 0, `Node ${node} runs npm test in no cell`);
  }
  for (const cell of cells) {
    assert.ok(!(ran(plain, cell) && ran(coverage, cell)), `Node ${cell.node} / React ${cell.react} runs the tests twice`);
  }
  assert.deepEqual(
    cells.filter(cell => ran(coverage, cell)),
    [{ node: "26", react: "19" }],
  );
  assert.deepEqual(
    cells.filter(cell => !ran(plain, cell) && !ran(coverage, cell)),
    [{ node: "20", react: "18" }],
    "only Node 20 / React 18 skips the tests, as Node 20 / React 19 repeats them",
  );
  const smoke = job.steps.find(step => step.run?.includes("scripts/smoke-package.sh"));
  assert.ok(smoke && smoke.if === undefined, "every cell smoke-tests the package with its React");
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
