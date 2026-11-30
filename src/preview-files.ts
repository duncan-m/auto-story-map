import { execFile } from "node:child_process";
import { open, realpath, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, sep } from "node:path";
import { promisify } from "node:util";
import { readTextFileWithin } from "./read-text.js";
import { markdownHeadings, resolveRootedPath } from "./references.js";

const run = promisify(execFile);

/** The route under which the preview serves the checkout's own files (ESM-195). */
export const previewFilesPath = "/files/";

/** Largest file the preview serves, so a large file cannot stall it. */
export const maxPreviewFileBytes = 2 * 1024 * 1024;

/** How long the list of files Git would show is kept before it is read again. */
const fileListMaxAgeMs = 3000;

/** Files shown as an escaped page of numbered lines. Markdown headings also get their anchors. */
const textTypes = new Set([".md", ".markdown", ".txt", ".yaml", ".yml", ".json", ".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx"]);
const markdownTypes = new Set([".md", ".markdown"]);

/** Files served as they are. HTML and SVG can carry scripts, so they are sandboxed. */
const rawTypes: ReadonlyMap<string, { type: string; sandboxed?: true }> = new Map([
  [".html", { type: "text/html; charset=utf-8", sandboxed: true }],
  [".css", { type: "text/css; charset=utf-8" }],
  [".png", { type: "image/png" }],
  [".jpg", { type: "image/jpeg" }],
  [".jpeg", { type: "image/jpeg" }],
  [".gif", { type: "image/gif" }],
  [".webp", { type: "image/webp" }],
  [".svg", { type: "image/svg+xml", sandboxed: true }],
]);

/** Scripts in a served page or SVG run, but in an opaque origin, so they cannot read the preview, its edit token or its storage. */
export const sandboxedPolicy = "sandbox allow-scripts";
/** The policy for the text pages the preview renders: no scripts, no requests, only their own inline styles. */
export const textPagePolicy = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/** A response for a request under `/files/`. */
export interface PreviewFileResponse {
  status: number;
  headers: Record<string, string>;
  body: string | Buffer;
}

const notFound = (message = "File not found."): PreviewFileResponse => ({ status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" }, body: message });

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

/**
 * Turns the raw path after `/files/` into a repository-relative path, or
 * undefined when it could leave the repository or name a dot file. It is
 * decoded once, and refused before the file system is touched.
 */
export function previewFilePath(raw: string): string | undefined {
  if (/%2f|%5c|\\/i.test(raw)) return undefined;
  let path: string;
  try {
    path = decodeURIComponent(raw);
  } catch {
    return undefined;
  }
  if (!path || path.includes("\0") || path.includes("\\") || path.startsWith("/") || isAbsolute(path) || /^[a-z]:/i.test(path)) return undefined;
  // `.` and `..` segments start with a dot too, so this one check also refuses traversal and empty segments.
  if (path.split("/").some(segment => !segment || segment.startsWith("."))) return undefined;
  return path;
}

/** The repository the map is in, from `git rev-parse --show-toplevel`, or undefined without Git or a repository. */
export async function previewRepositoryRoot(map: string): Promise<string | undefined> {
  try {
    const { stdout } = await run("git", ["rev-parse", "--show-toplevel"], { cwd: dirname(await realpath(map)) });
    const root = stdout.trim();
    return root ? await realpath(root) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Serves the checkout's own files to the preview: only files Git would list,
 * tracked or untracked but not ignored, with no dot segment, of a type on the
 * list and at most 2 MB. Everything else is the same 404, so a refusal says
 * nothing about whether the file exists.
 */
export function createPreviewFiles(root: string) {
  let listed: { at: number; files: Promise<Set<string>> } | undefined;

  function files() {
    if (!listed || Date.now() - listed.at > fileListMaxAgeMs) {
      const read = run("git", ["-c", "core.quotePath=false", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, maxBuffer: 64 * 1024 * 1024 })
        .then(({ stdout }) => new Set(stdout.split("\0").filter(Boolean)));
      listed = { at: Date.now(), files: read };
      // A failed listing is read again on the next request.
      read.catch(() => {
        if (listed?.files === read) listed = undefined;
      });
    }
    return listed.files;
  }

  /** True when a repository-relative path is one the route may serve. */
  async function allowed(path: string) {
    const type = extname(path).toLowerCase();
    if (!textTypes.has(type) && !rawTypes.has(type)) return false;
    if (path.split("/").some(segment => segment.startsWith("."))) return false;
    return (await files()).has(path);
  }

  /**
   * The file a raw path names, when every check passes, or undefined. Each check
   * runs before the next touches the file system, so a refused path is never read.
   */
  async function find(rawPath: string) {
    const path = previewFilePath(rawPath);
    if (!path || !(await allowed(path))) return undefined;
    const resolved = await resolveRootedPath(root, root, path);
    if (resolved.kind !== "inside") return undefined;
    // A tracked link inside the repository must lead to a file the route would serve too, so it cannot reach `.env`.
    const target = resolved.path.slice(root.length + 1).split(sep).join("/");
    if (target !== path && (extname(target).toLowerCase() !== extname(path).toLowerCase() || !(await allowed(target)))) return undefined;
    const info = await stat(resolved.path).catch(() => null);
    return info?.isFile() ? { path, file: resolved.path } : undefined;
  }

  async function respond(rawPath: string): Promise<PreviewFileResponse> {
    const found = await find(rawPath);
    if (!found) return notFound();
    // A listed file that cannot be read, such as one with no read permission, is the same 404, with no path in it.
    return read(found).catch(() => notFound());
  }

  async function read(found: { path: string; file: string }): Promise<PreviewFileResponse> {
    const tooLarge = notFound(`${found.path} is larger than 2 MB, too large to show in the preview. Open it in an editor.`);
    const type = extname(found.path).toLowerCase();
    const raw = rawTypes.get(type);
    if (raw) {
      const body = await readBytesWithin(found.file, maxPreviewFileBytes);
      if (!body) return tooLarge;
      return { status: 200, headers: { "Content-Type": raw.type, ...(raw.sandboxed ? { "Content-Security-Policy": sandboxedPolicy } : {}) }, body };
    }
    const text = await readTextFileWithin(found.file, maxPreviewFileBytes);
    if (text === undefined) return tooLarge;
    return { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": textPagePolicy }, body: textPage(found.path, text, markdownTypes.has(type)) };
  }

  return { respond };
}

/** Reads a file as bytes, or returns undefined when it is larger than `maxBytes`. The size is checked on the open file. */
async function readBytesWithin(path: string, maxBytes: number): Promise<Buffer | undefined> {
  const handle = await open(path, "r");
  try {
    if ((await handle.stat()).size > maxBytes) return undefined;
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

const textPageStyles = `
body { margin: 0; font: 1rem system-ui, -apple-system, "Segoe UI", sans-serif; background: #fff; color: #19223a; }
.file-bar { position: sticky; top: 0; display: flex; flex-wrap: wrap; gap: .4rem 1rem; align-items: baseline; justify-content: space-between; padding: .6rem 1rem; border-bottom: 1px solid #dfe4ed; background: #fff; font-size: .875rem; color: #52617a; }
.file-bar code { color: #19223a; font-weight: 700; }
.file-bar a { color: #4b43a8; font-weight: 600; text-decoration: none; }
.file-lines { margin: 0; padding: 10px 0; font: .8125rem/1.6 ui-monospace, SFMono-Regular, Menlo, monospace; }
.line { display: grid; grid-template-columns: 4.5rem 1fr; scroll-margin-top: 3rem; }
.line > span { padding-right: 1rem; white-space: pre-wrap; overflow-wrap: anywhere; }
.num { padding-right: 1rem; color: #8a94a8; text-align: right; text-decoration: none; user-select: none; scroll-margin-top: 3rem; }
.heading > span { font-weight: 700; }
.line:target, .line:has(> .num:target) { background: #fff6d6; }
@media (prefers-color-scheme: dark) {
  body, .file-bar { background: #11151f; color: #e4e8f1; border-color: #2b3243; }
  .file-bar, .num { color: #aab4c8; }
  .file-bar code { color: #e4e8f1; }
  .file-bar a { color: #b9b3ff; }
  .line:target, .line:has(> .num:target) { background: #3a3317; }
}`;

/**
 * A text file as an escaped page of numbered lines. Each line has the id
 * `L<n>`, and each Markdown heading line also has its anchor, the slug
 * `--check-sources` checks. Slugs are lower case, so they never clash with `L<n>`.
 */
export function textPage(path: string, text: string, markdown: boolean) {
  const anchors = new Map<number, string>();
  if (markdown) for (const heading of markdownHeadings(text)) if (!anchors.has(heading.line)) anchors.set(heading.line, heading.anchor);
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const rows = lines.map((line, index) => {
    const number = index + 1;
    const anchor = anchors.get(number);
    const attributes = anchor === undefined ? ` class="line"` : ` class="line heading" id="${escapeHtml(anchor)}"`;
    return `<div${attributes}><a class="num" id="L${number}" href="#L${number}">${number}</a><span>${line ? escapeHtml(line) : " "}</span></div>`;
  });
  const name = escapeHtml(path);
  return `<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${name} (preview)</title><style>${textPageStyles}</style></head><body><header class="file-bar"><span><code>${name}</code>, served from this checkout, including changes not yet committed.</span><a href="/story-map">Open the board</a></header><main class="file-lines">${rows.join("\n")}</main></body></html>`;
}
