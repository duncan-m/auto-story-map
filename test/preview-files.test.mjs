import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createPreviewFiles, previewFilePath, previewRepositoryRoot, textPage } from "../dist/preview-files.js";
import { markdownHeadings } from "../dist/references.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const sample = await readFile(new URL("./fixtures/builder-estimates.yaml", import.meta.url), "utf8");
const hasGit = spawnSync("git", ["--version"]).status === 0;

/** Starts story-map preview on a free port from `cwd` and resolves with its base URL once it is listening. */
async function startPreview(t, cwd, ...args) {
  const child = spawn(process.execPath, [cli, "preview", "--port", "0", ...args], { cwd, stdio: ["ignore", "pipe", "pipe"] });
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
}

/** A request whose path is sent exactly as written, with a chosen method and Host header. */
function send(base, path, { method = "GET", host } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(base);
    const req = request({ host: target.hostname, port: target.port, path, method, headers: host ? { Host: host } : {} }, response => {
      const chunks = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end();
  });
}

const git = (cwd, ...args) => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
};

const plan = `# Builder plan

Some text with <script>alert(1)</script> & more.

## Builder workflow

\`\`\`md
# Not a heading
\`\`\`

## Builder workflow
`;

/** A scratch repository with a map in `product/`, its plan, and files each check should refuse. */
async function scratchRepository(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "story-map-files-")));
  const outside = await realpath(await mkdtemp(join(tmpdir(), "story-map-outside-")));
  t.after(async () => {
    await chmod(join(directory, "repo", "docs", "locked.md"), 0o600).catch(() => {});
    await Promise.all([rm(directory, { recursive: true, force: true }), rm(outside, { recursive: true, force: true })]);
  });
  const root = join(directory, "repo");
  await mkdir(join(root, "product"), { recursive: true });
  await mkdir(join(root, "docs", "plans"), { recursive: true });
  git(root, "init", "-q");
  const map = sample
    .replace("      - docs/example-builder-estimate-plan.md#builder-workflow\n", "      - docs/example-builder-estimate-plan.md#builder-workflow\n      - docs/plans/mockup.html\n")
    // A blocked story with no reason gives the Actions tab a line in the map to link to.
    .replace("    release: builder-mvp\n    status: in-progress\n", "    release: builder-mvp\n    status: blocked\n");
  await writeFile(join(root, "product", "story-map.yaml"), map);
  await writeFile(join(root, "docs", "example-builder-estimate-plan.md"), plan);
  await writeFile(join(root, "docs", "plans", "mockup.html"), "<!doctype html><link rel=\"stylesheet\" href=\"../../styles.css\"><script>document.title = 'ran'</script>");
  await writeFile(join(root, "styles.css"), "body { color: red; }");
  await writeFile(join(root, "docs", "diagram.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>");
  await writeFile(join(root, "docs", "run.sh"), "echo not on the list");
  await writeFile(join(root, "docs", "large.txt"), "x".repeat(2 * 1024 * 1024 + 1));
  await writeFile(join(root, ".gitignore"), ".env\nsecret.md\n");
  await writeFile(join(root, ".env"), "TOKEN=hidden");
  await writeFile(join(root, "secret.md"), "# Ignored");
  await writeFile(join(root, ".notes.md"), "# A tracked dot file");
  await writeFile(join(outside, "elsewhere.md"), "# Outside the repository");
  await writeFile(join(directory, "beside.md"), "# Beside the repository");
  await symlink(join(outside, "elsewhere.md"), join(root, "docs", "out.md"));
  await symlink("../.env", join(root, "docs", "env.md"));
  await symlink("../secret.md", join(root, "docs", "secret-link.md"));
  await writeFile(join(root, "docs", "locked.md"), "# No read permission");
  // Untracked and not ignored, so Git lists it, but it cannot be read.
  await chmod(join(root, "docs", "locked.md"), 0o000);
  git(root, "add", "product", "docs/example-builder-estimate-plan.md", "docs/plans/mockup.html", "styles.css", "docs/diagram.svg", "docs/run.sh", "docs/large.txt", ".gitignore", "docs/out.md", "docs/env.md", "docs/secret-link.md");
  git(root, "add", "-f", ".notes.md");
  // Written after `git add`, so it is untracked but not ignored, like a plan an agent has just written.
  await writeFile(join(root, "docs", "plans", "new-plan.md"), "# New plan\n");
  return root;
}

test("ESM-195: previewFilePath refuses traversal, encoded separators, absolute paths, NULs and dot segments", () => {
  for (const raw of ["../package.json", "docs/../../x.md", "%2e%2e/x.md", "docs/%2E%2E/x.md", "docs%2fx.md", "docs%2Fx.md", "docs%5cx.md", "docs\\x.md", "/etc/passwd", "%2fetc/passwd", "C:/x.md", "docs/x.md%00", ".git/config", "docs/.hidden.md", "./x.md", "docs//x.md", "", "%E0%A4%A.md"]) {
    assert.equal(previewFilePath(raw), undefined, raw);
  }
  assert.equal(previewFilePath("docs/plans/a%20plan.md"), "docs/plans/a plan.md");
  assert.equal(previewFilePath("docs/x.md"), "docs/x.md");
});

test("ESM-195: a text page escapes the file and gives each line and Markdown heading its anchor", () => {
  const page = textPage("docs/plan.md", plan, true);
  assert.doesNotMatch(page, /<script/i, "text that looks like HTML is shown as text");
  assert.match(page, /&#60;script&#62;alert\(1\)&#60;\/script&#62; &#38; more/);
  for (const heading of markdownHeadings(plan)) assert.match(page, new RegExp(`id="${heading.anchor}"><a class="num" id="L${heading.line}"`), heading.anchor);
  assert.deepEqual(markdownHeadings(plan).map(heading => heading.anchor), ["builder-plan", "builder-workflow", "builder-workflow-1"]);
  assert.doesNotMatch(page, /id="not-a-heading"/, "a heading inside a code fence gets no anchor");
  const lines = plan.split("\n").length - 1;
  assert.match(page, new RegExp(`id="L${lines}"`));
  assert.doesNotMatch(page, new RegExp(`id="L${lines + 1}"`), "the final newline adds no empty line");
  assert.doesNotMatch(textPage("notes.txt", "## Not Markdown", false), /id="not-markdown"/);
});

test("ESM-195: preview links repository-relative sources to the checkout's files, opening in a new tab at their heading", { skip: !hasGit }, async t => {
  const root = await scratchRepository(t);
  const base = await startPreview(t, root, "product/story-map.yaml");
  const board = await send(base, "/story-map?story=BUILDER-102");
  assert.equal(board.status, 200);
  const overview = new RegExp(`<a class="esm-overview-link" href="${base}/files/docs/example-builder-estimate-plan.md#builder-workflow"[^>]*target="_blank" rel="noopener noreferrer"`);
  assert.match(board.body, overview, "the overview opens its plan at the heading");
  assert.match(board.body, new RegExp(`href="${base}/files/docs/plans/mockup.html" target="_blank" rel="noopener noreferrer"><code>docs/plans/mockup.html</code><svg class="esm-icon esm-external"`), "each source is a link with the new-tab icon");

  // Opened at localhost, links use that host, so they work from either address.
  const port = new URL(base).port;
  assert.match((await send(base, "/story-map?story=BUILDER-102", { host: `localhost:${port}` })).body, new RegExp(`href="http://localhost:${port}/files/docs/plans/mockup.html"`));

  const file = await send(base, "/files/docs/example-builder-estimate-plan.md");
  assert.equal(file.status, 200);
  assert.match(file.headers["content-type"], /^text\/html/);
  assert.equal(file.headers["content-security-policy"], "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  assert.match(file.body, /id="builder-workflow"><a class="num" id="L5" href="#L5">5<\/a><span>## Builder workflow<\/span>/);
  assert.match(file.body, /<code>docs\/example-builder-estimate-plan\.md<\/code>, served from this checkout/);
  assert.doesNotMatch(file.body, /<script/i);

  const untracked = await send(base, "/files/docs/plans/new-plan.md");
  assert.equal(untracked.status, 200, "a plan written but not committed opens too");
});

test("ESM-195: preview sandboxes served HTML and SVG, and serves their stylesheet", { skip: !hasGit }, async t => {
  const base = await startPreview(t, await scratchRepository(t), "product/story-map.yaml");
  for (const [path, type] of [["/files/docs/plans/mockup.html", /^text\/html/], ["/files/docs/diagram.svg", /^image\/svg\+xml/]]) {
    const response = await send(base, path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers["content-type"], type);
    assert.equal(response.headers["content-security-policy"], "sandbox allow-scripts", "scripts run in an opaque origin, away from the edit token");
    assert.equal(response.headers["access-control-allow-origin"], undefined, "no CORS");
  }
  const styles = await send(base, "/files/styles.css");
  assert.equal(styles.status, 200);
  assert.match(styles.headers["content-type"], /^text\/css/);
  assert.equal((await send(base, "/files/styles.css", { method: "HEAD" })).status, 200);
});

test("ESM-195: preview refuses every file outside the allow-list with the same 404, and the shared headers", { skip: !hasGit }, async t => {
  const base = await startPreview(t, await scratchRepository(t), "product/story-map.yaml");
  const refused = {
    "/files/../beside.md": "a .. segment",
    "/files/docs/../../beside.md": "a .. segment inside the path",
    "/files/%2e%2e/beside.md": "an encoded ..",
    "/files/docs%2fexample-builder-estimate-plan.md": "an encoded slash",
    "/files/docs%5cexample-builder-estimate-plan.md": "an encoded backslash",
    "/files/docs\\example-builder-estimate-plan.md": "a backslash",
    "/files//etc/passwd": "an absolute path",
    "/files/docs/example-builder-estimate-plan.md%00": "a NUL",
    "/files/docs/out.md": "a tracked symbolic link out of the repository",
    "/files/docs/env.md": "a tracked symbolic link to an ignored dot file",
    "/files/docs/secret-link.md": "a tracked symbolic link to an ignored file",
    "/files/docs/locked.md": "a listed file that cannot be read",
    "/files/.git/config": "the .git folder",
    "/files/.notes.md": "a tracked dot file",
    "/files/.env": "an ignored dot file",
    "/files/secret.md": "an ignored file",
    "/files/docs/run.sh": "a type not on the list",
    "/files/docs/missing.md": "a file that does not exist",
    "/files/docs": "a folder",
  };
  for (const [path, why] of Object.entries(refused)) {
    const response = await send(base, path);
    assert.equal(response.status, 404, why);
    assert.equal(response.body, "File not found.", `${why} says nothing about the file`);
    assert.equal(response.headers["cache-control"], "private, no-store", why);
    assert.equal(response.headers["x-content-type-options"], "nosniff", why);
  }
  const large = await send(base, "/files/docs/large.txt");
  assert.equal(large.status, 404, "a file over 2 MB");
  assert.match(large.body, /larger than 2 MB, too large to show/);

  const served = await send(base, "/files/docs/example-builder-estimate-plan.md");
  assert.equal(served.headers["cache-control"], "private, no-store");
  assert.equal(served.headers["x-content-type-options"], "nosniff");
  assert.equal((await send(base, "/files/docs/example-builder-estimate-plan.md", { method: "POST" })).status, 405, "GET and HEAD only");
  assert.equal((await send(base, "/files/docs/example-builder-estimate-plan.md", { method: "DELETE" })).status, 405);
});

test("ESM-195: preview answers 421 on /files/ to a foreign Host", { skip: !hasGit }, async t => {
  const base = await startPreview(t, await scratchRepository(t), "product/story-map.yaml");
  const port = new URL(base).port;
  const rebound = await send(base, "/files/docs/example-builder-estimate-plan.md", { host: `attacker.example:${port}` });
  assert.equal(rebound.status, 421);
  assert.doesNotMatch(rebound.body, /Builder/);
});

test("ESM-195: a preview started from a subfolder links the Actions tab's map lines from the repository root", { skip: !hasGit }, async t => {
  const root = await scratchRepository(t);
  const base = await startPreview(t, join(root, "docs"), "../product/story-map.yaml");
  const actions = await send(base, "/story-map?view=actions&action-kind=missing-status-reason");
  assert.match(actions.body, new RegExp(`<td class="esm-action-line"><a href="${base}/files/product/story-map\\.yaml#L\\d+"`));
  const line = /files\/product\/story-map\.yaml#L(\d+)/.exec(actions.body)[1];
  assert.match((await send(base, "/files/product/story-map.yaml")).body, new RegExp(`id="L${line}"`), "the line it links to exists");
});

test("ESM-195: --source-base-url keeps its links and turns the route off", { skip: !hasGit }, async t => {
  const base = await startPreview(t, await scratchRepository(t), "--source-base-url", "https://example.com/blob/main/", "product/story-map.yaml");
  const board = await send(base, "/story-map?story=BUILDER-102");
  assert.match(board.body, /href="https:\/\/example\.com\/blob\/main\/docs\/plans\/mockup\.html"/);
  assert.doesNotMatch(board.body, /\/files\//);
  assert.equal((await send(base, "/files/docs/example-builder-estimate-plan.md")).status, 404);
});

test("ESM-195: --read-only keeps the route, because it only reads", { skip: !hasGit }, async t => {
  const base = await startPreview(t, await scratchRepository(t), "--read-only", "product/story-map.yaml");
  assert.equal((await send(base, "/files/docs/example-builder-estimate-plan.md")).status, 200);
});

test("ESM-195: a map outside a Git repository keeps sources as plain text", async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "story-map-no-git-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "map.yaml"), sample);
  // GIT_CEILING_DIRECTORIES stops Git looking above the scratch folder, in case the temporary folder is inside a repository.
  const child = spawn(process.execPath, [cli, "preview", "--port", "0", "map.yaml"], { cwd: directory, env: { ...process.env, GIT_CEILING_DIRECTORIES: directory }, stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => child.kill());
  const base = await new Promise(resolve => {
    let output = "";
    child.stdout.on("data", chunk => {
      output += chunk;
      const found = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(output);
      if (found) resolve(`http://127.0.0.1:${found[1]}`);
    });
  });
  const board = await send(base, "/story-map?story=BUILDER-102");
  assert.match(board.body, /<code>docs\/example-builder-estimate-plan\.md#builder-workflow<\/code>/);
  assert.doesNotMatch(board.body, /\/files\//);
  assert.equal((await send(base, "/files/map.yaml")).status, 404);
});

test("ESM-195: createPreviewFiles serves listed files in process and refuses the rest", { skip: !hasGit }, async t => {
  const root = await scratchRepository(t);
  assert.equal(await previewRepositoryRoot(join(root, "product", "story-map.yaml")), root);
  const files = createPreviewFiles(root);

  const plan = await files.respond("docs/example-builder-estimate-plan.md");
  assert.equal(plan.status, 200);
  assert.equal(plan.headers["Content-Security-Policy"], "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  assert.match(plan.body, /id="builder-workflow"/);

  const svg = await files.respond("docs/diagram.svg");
  assert.equal(svg.status, 200);
  assert.equal(svg.headers["Content-Type"], "image/svg+xml");
  assert.equal(svg.headers["Content-Security-Policy"], "sandbox allow-scripts");
  assert.ok(Buffer.isBuffer(svg.body));
  assert.equal((await files.respond("styles.css")).headers["Content-Security-Policy"], undefined, "a stylesheet is not sandboxed");

  for (const path of ["../beside.md", "docs/out.md", "docs/env.md", "docs/secret-link.md", "secret.md", "docs/run.sh", "docs/locked.md", "docs/missing.md"]) {
    assert.deepEqual(await files.respond(path), { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" }, body: "File not found." }, path);
  }
  const large = await files.respond("docs/large.txt");
  assert.equal(large.status, 404);
  assert.match(large.body, /larger than 2 MB/);
  await writeFile(join(root, "docs", "large.png"), Buffer.alloc(2 * 1024 * 1024 + 1));
  await new Promise(resolve => setTimeout(resolve, 3100));
  assert.match((await files.respond("docs/large.png")).body, /larger than 2 MB/, "the list is read again after a few seconds, and an image has the same cap");
});

test("ESM-195: previewRepositoryRoot is undefined outside a repository, and a failed listing is read again", { skip: !hasGit }, async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "story-map-no-git-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "map.yaml"), sample);
  const ceiling = process.env.GIT_CEILING_DIRECTORIES;
  process.env.GIT_CEILING_DIRECTORIES = directory;
  t.after(() => {
    if (ceiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
    else process.env.GIT_CEILING_DIRECTORIES = ceiling;
  });
  assert.equal(await previewRepositoryRoot(join(directory, "map.yaml")), undefined);
  assert.equal(await previewRepositoryRoot(join(directory, "missing.yaml")), undefined);

  // Not a repository, so git ls-files fails: the request fails, and the next one runs git again rather than reusing the failure.
  const files = createPreviewFiles(directory);
  await assert.rejects(files.respond("map.yaml"));
  git(directory, "init", "-q");
  assert.equal((await files.respond("map.yaml")).status, 200);
});
