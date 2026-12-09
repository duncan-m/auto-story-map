import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import type { ReactNode } from "react";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { renderToStaticMarkup } from "react-dom/server";
import { checkStoryMap, type StoryMapCheckIssue } from "./check.js";
import { createStoryMapEditServer, storyMapEditPath } from "./edit-server.js";
import { storyMapExportResponse } from "./export-response.js";
import { parseStoryMapHistory, type StoryMapHistory } from "./history.js";
import { createPreviewFiles, previewFilesPath, previewRepositoryRoot } from "./preview-files.js";
import { StoryMapBoard } from "./react.js";
import { loadStoryMap } from "./schema.js";
import { readStoryMapSource } from "./split-map.js";
import { parseStoryMapTests } from "./tests-index.js";
import { getStoryMapForViewer, getStoryMapPage, storyMapResponseHeaders } from "./view.js";
import { historyAsOf, versionDate, versionName, type StoryMapVersion } from "./versions.js";
import { storyMapAtVersion } from "./view-versions.js";
import type { StoryMapDocument } from "./schema.js";

/** Options for `createStoryMapPreviewServer`. Files are read again on every request, so edits show on reload. */
export interface StoryMapPreviewOptions {
  /** Path to the map. */
  map: string;
  /** History from `story-map history`. */
  history?: string;
  /** Tests index from `story-map tests`. */
  tests?: string;
  /**
   * Base URL that repository-relative sources link to, such as a GitHub `blob/main/` URL.
   * Without one, the preview serves the checkout's own files under `/files/` and links
   * sources there, when the map is in a Git repository. Passing one turns that route off.
   */
  sourceBaseUrl?: string;
  /**
   * Lets the Personas tab and the story panels' **Actions** menu save edits to the map
   * file, through `POST /api/story-map/edit`.
   * On by default, because the preview only runs on this machine. Pass `false` for a
   * read-only preview. Saves are checked as `createStoryMapEditServer` describes.
   */
  writable?: boolean;
  /**
   * Shows the map as it was at an earlier version, from `story-map preview --at`, with a banner
   * that names it. The preview is then read-only, history after the version is left out, and
   * `?version=current` shows the current map.
   */
  at?: { version: StoryMapVersion; map: StoryMapDocument };
}

export { storyMapEditTokenHeader as previewTokenHeader, storyMapRevision } from "./edit-server.js";

/** The route the writable preview saves edits to. */
export const previewEditPath = storyMapEditPath;

/** The only addresses the preview answers to. It refuses other `Host` headers, so a web page cannot reach it through DNS rebinding. */
export const previewHost = "127.0.0.1";

const views = [["internal", "Internal"], ["customer", "Signed-in customer"]] as const;
type PreviewView = (typeof views)[number][0];

const pageStyles = `
body { margin: 0; font: 1rem system-ui, -apple-system, "Segoe UI", sans-serif; background: #f5f7fb; color: #19223a; }
.preview-bar { display: flex; flex-wrap: wrap; gap: .5rem 1rem; align-items: center; justify-content: space-between; padding: .6rem clamp(1rem, 4vw, 3rem); background: #fff; border-bottom: 1px solid #dfe4ed; font-size: .875rem; }
.preview-bar strong { font-weight: 700; }
.preview-bar nav { display: flex; gap: .35rem; }
.preview-bar a { padding: .35rem .65rem; border: 1px solid transparent; border-radius: 8px; color: #52617a; font-weight: 600; text-decoration: none; }
.preview-bar a[aria-current="page"] { border-color: #dfe4ed; color: #4b43a8; }
.preview-bar a:focus-visible { outline: 2px solid #5046d5; outline-offset: 2px; }
main { max-width: 1700px; margin: 0 auto; padding: 28px clamp(1rem, 4vw, 3rem) 40px; }
.preview-issues { margin: 0 0 1.5rem; padding: .9rem 1.1rem; border: 1px solid #e39a9a; border-radius: 10px; background: #fdeeee; }
.preview-issues h2 { margin: 0 0 .5rem; font-size: 1rem; }
.preview-issues ul { margin: 0; padding-left: 1.2rem; }
.preview-issues code { font-size: .85em; }
.preview-version { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem .6rem; margin: 0 0 1.25rem; padding: .6rem .9rem; border: 1px solid #e5c866; border-radius: 10px; background: #fff8dc; color: #4a3b00; font-size: .875rem; }
.preview-version p { margin: 0; }
.preview-version a { color: #4b43a8; font-weight: 600; }
@media (prefers-color-scheme: dark) {
  body { background: #11151f; color: #e4e8f1; }
  .preview-bar { background: #181d2a; border-color: #2b3243; }
  .preview-bar a { color: #aab4c8; }
  .preview-bar a[aria-current="page"] { border-color: #2b3243; color: #b9b3ff; }
  .preview-issues { background: #2c1616; border-color: #7a3434; }
  .preview-version { background: #2b2410; border-color: #6b5a1a; color: #f2e2a6; }
  .preview-version a { color: #b9b3ff; }
}`;

/** The errors that stop an invalid map from showing. Warnings are on the board's Actions tab. */
function Issues({ issues }: { issues: StoryMapCheckIssue[] }) {
  const errors = issues.filter(issue => issue.severity === "error");
  if (!errors.length) return null;
  return (
    <section className="preview-issues" aria-label="Validation errors">
      <h2>{`The map is not valid, so it cannot be shown. Fix ${errors.length === 1 ? "this error" : `these ${errors.length} errors`} and reload.`}</h2>
      <ul>
        {errors.map((issue, index) => (
          <li key={index}>
            {issue.line ? <code>{`line ${issue.line}${issue.column ? `:${issue.column}` : ""}`}</code> : null}
            {issue.line ? " " : null}
            {issue.target ? <code>{issue.target}</code> : null}
            {issue.target ? ": " : null}
            {issue.message}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The banner across a board at an earlier version, with a link back to the current map. */
function VersionBanner({ version, view, current }: { version: StoryMapVersion; view: PreviewView; current: boolean }) {
  const name = versionName(version);
  if (current) {
    return (
      <aside className="preview-version" aria-label="Version">
        <p>{"You're viewing the current map. "}<a href={`/story-map?view=${view}`}>{`Back to the map as of ${name}`}</a>.</p>
      </aside>
    );
  }
  return (
    <aside className="preview-version" aria-label="Version">
      <p>{`You're viewing the map as of ${name}, ${versionDate(version.committedAt, "long")}. `}<a href={`/story-map?view=${view}&version=current`}>Back to the current map</a>.</p>
    </aside>
  );
}

function page(title: string, view: PreviewView, mapPath: string, body: ReactNode, writable = false, version?: string) {
  const html = renderToStaticMarkup(
    <html lang="en">
      <head>
        <meta charSet="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{`${title} (preview)`}</title>
        <link rel="stylesheet" href="/story-map.css" />
        <style>{pageStyles}</style>
        <script type="module" src="/story-map-board.js" />
      </head>
      <body>
        <header className="preview-bar">
          <span><strong>Story map preview</strong> of <code>{mapPath}</code>. {writable ? "Local only. Edits on the Personas tab and in story panels save to this file." : "Local only, for checking the map."}</span>
          <nav aria-label="View">
            {views.map(([id, label]) => (
              <a key={id} href={`/story-map?view=${id}${version ? `&version=${version}` : ""}`} aria-current={view === id ? "page" : undefined}>{label}</a>
            ))}
          </nav>
        </header>
        <main>{body}</main>
      </body>
    </html>,
  );
  return `<!doctype html>${html}`;
}

function withoutSnapshots({ snapshots: _snapshots, snapshotsSkipped: _skipped, ...history }: StoryMapHistory): StoryMapHistory {
  return history;
}

async function readOptional<T>(path: string | undefined, parse: (source: string) => T): Promise<T | undefined> {
  return path ? parse(await readFile(path, "utf8")) : undefined;
}

/** The map's path from the repository root, with `/` separators, or undefined when it is outside the repository. */
async function repositoryPath(root: string, map: string) {
  const path = relative(root, await realpath(map));
  return path && !path.startsWith("..") && !isAbsolute(path) ? path.split(sep).join("/") : undefined;
}

/** True when the `Host` header names the loopback address or localhost on the port the server is listening on. */
function allowedHost(request: IncomingMessage, port: number) {
  const host = request.headers.host?.toLowerCase();
  return host === `${previewHost}:${port}` || host === `localhost:${port}`;
}

/**
 * Builds the local preview server behind `story-map preview`: the board for the
 * map at `options.map`, with internal and customer views, the JSON view at
 * `/api/story-map` and the export route. It answers only GET requests whose
 * `Host` is the loopback address or localhost. Listen on `previewHost` only.
 * Without `sourceBaseUrl`, it also serves the checkout's own files under
 * `/files/`, as `createPreviewFiles` limits them, and links sources there.
 * It is for one person checking a map, never for deploying.
 */
export function createStoryMapPreviewServer(options: StoryMapPreviewOptions): Server {
  const assets = new Map<string, Promise<[string, string]>>([
    ["/story-map.css", readFile(new URL("../styles.css", import.meta.url), "utf8").then(text => ["text/css; charset=utf-8", text])],
    ["/story-map-board.js", readFile(new URL("./board.js", import.meta.url), "utf8").then(text => ["text/javascript; charset=utf-8", text])],
  ]);
  // Catch here so a missing asset fails its request, not the process.
  for (const asset of assets.values()) asset.catch(() => {});
  const headers = { ...storyMapResponseHeaders };
  // An earlier version is not the file on disk, so there is nothing to save edits to.
  const writable = options.writable !== false && !options.at;
  // Only this machine can reach the preview, and its Host check runs first, so whoever opens it may edit.
  const editor = writable ? createStoryMapEditServer({ map: options.map, authorize: () => true, enabled: true }) : undefined;
  // Sources link to the checkout's own files unless a base URL is given (ESM-195). With no Git repository, they stay plain text.
  const repository = options.sourceBaseUrl ? Promise.resolve(undefined) : previewRepositoryRoot(options.map).then(root => root ? { root, files: createPreviewFiles(root) } : undefined);

  async function serveFile(rawPath: string) {
    const files = (await repository)?.files;
    return files ? files.respond(rawPath) : { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" }, body: "File not found." };
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    if (!allowedHost(request, port)) {
      response.writeHead(421, { ...headers, "Content-Type": "text/plain; charset=utf-8" }).end("The preview only answers requests to 127.0.0.1 or localhost.");
      return;
    }
    const url = new URL(request.url ?? "/", `http://${previewHost}`);
    if (url.pathname === previewEditPath) {
      if (editor) {
        await editor.handle(request, response);
      } else {
        response.writeHead(403, { ...headers, "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify({ error: options.at ? "This preview shows an earlier version of the map, so it is read-only." : "This preview is read-only. Start it without --read-only to save edits." }));
      }
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { ...headers, Allow: "GET, HEAD" }).end();
      return;
    }
    const rawPath = (request.url ?? "/").split(/[?#]/, 1)[0];
    if (rawPath.startsWith(previewFilesPath)) {
      // The raw path, not the parsed URL, so `..` and `%2e%2e` are refused rather than resolved away.
      const file = await serveFile(rawPath.slice(previewFilesPath.length));
      response.writeHead(file.status, { ...file.headers, ...headers }).end(file.body);
      return;
    }
    if (url.pathname === "/") {
      response.writeHead(302, { ...headers, Location: "/story-map" }).end();
      return;
    }
    const asset = assets.get(url.pathname);
    if (asset) {
      const [type, text] = await asset;
      response.writeHead(200, { ...headers, "Content-Type": type }).end(text);
      return;
    }
    const isApi = url.pathname === "/api/story-map";
    const isExport = url.pathname === "/story-map/export";
    if (!isApi && !isExport && url.pathname !== "/story-map") {
      response.writeHead(404, { ...headers, "Content-Type": "text/plain; charset=utf-8" }).end("Page not found.");
      return;
    }

    const view: PreviewView = url.searchParams.get("view") === "customer" ? "customer" : "internal";
    // At an earlier version, ?version=current shows the map on disk; anything else shows the version.
    const at = options.at && url.searchParams.get("version") !== "current" ? options.at : undefined;
    const currentParam = options.at && !at ? "current" : undefined;
    const source = at ? undefined : await readStoryMapSource(options.map);
    const checked = source === undefined ? undefined : await checkStoryMap(source);
    if (checked && !checked.valid) {
      if (isApi || isExport) {
        response.writeHead(422, { ...headers, "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify({ error: "The map is not valid.", issues: checked.issues }));
        return;
      }
      const html = page("Story map", view, options.map, <Issues issues={checked.issues} />, false, currentParam);
      response.writeHead(200, { ...headers, "Content-Type": "text/html; charset=utf-8" }).end(html);
      return;
    }

    const document = at ? at.map : loadStoryMap(source ?? "").map;
    const fullHistory = await readOptional(options.history, parseStoryMapHistory);
    // At a version, events after it are left out and times are measured from it, so the board reads as it did then.
    // With --at, the banner picks the version, so the board has no Version picker of its own, even on the current map.
    const history = at && fullHistory ? historyAsOf(fullHistory, at.version) : options.at && fullHistory ? withoutSnapshots(fullHistory) : fullHistory;
    const tests = await readOptional(options.tests, parseStoryMapTests);
    const internal = view === "internal";
    const served = await repository;
    // While the route is on, the map's path is from the repository root, so its line links open the right file from a subfolder.
    const mapPath = (served && await repositoryPath(served.root, options.map)) || relative(process.cwd(), options.map).split(sep).join("/") || options.map;
    const sourceBaseUrl = options.sourceBaseUrl ?? (served ? `http://${request.headers.host?.toLowerCase()}${previewFilesPath}` : undefined);
    // The source gives each action on the Actions tab its line in the map.
    const access = { canViewInternal: () => internal, history, tests, ...(source === undefined ? {} : { mapFile: { path: mapPath, source } }), ...(at ? { now: new Date(at.version.committedAt) } : {}) };
    // The customer view is a signed-in customer with no internal role.
    const viewer = { roles: [] as string[] };

    // The Version picker's ?version= exports the version shown, as the board shows it.
    const chosen = options.at ? undefined : storyMapAtVersion(history, url.searchParams.get("version"));
    const versionQuery = chosen ? `&version=${encodeURIComponent(url.searchParams.get("version") ?? "")}` : "";
    if (isExport) {
      const full = getStoryMapForViewer(chosen?.map ?? document, viewer, chosen ? { ...access, history: chosen.history, now: chosen.now, mapFile: undefined } : access);
      if (full?.audience !== "internal") {
        response.writeHead(403, { ...headers, "Content-Type": "text/plain; charset=utf-8" }).end("Customers cannot export the map.");
        return;
      }
      try {
        const file = storyMapExportResponse(full, { format: url.searchParams.get("format"), collapsed: url.searchParams.get("collapsed") });
        response.writeHead(200, { ...headers, ...file.headers }).end(typeof file.body === "string" ? file.body : Buffer.from(file.body));
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        response.writeHead(400, { ...headers, "Content-Type": "text/plain; charset=utf-8" }).end("Choose format=vsdx, format=csv or format=json.");
      }
      return;
    }

    // The page writes an agent brief for each open story and release panel, naming the map as it is in the repository.
    const brief = isApi ? undefined : { mapPath };
    const map = getStoryMapPage(document, viewer, { ...access, searchParams: url.searchParams, ...(brief ? { brief } : {}) });
    const message = "This map has visibility: internal, so signed-in customers see nothing. Set visibility: all-users and add customer copy to show it to them.";
    if (isApi) {
      response.writeHead(map ? 200 : 403, { ...headers, "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(map ?? { error: message }));
      return;
    }
    const body = (
      <>
        {options.at ? <VersionBanner version={options.at.version} view={view} current={!at} /> : null}
        {map
          ? <StoryMapBoard map={map} sourceBaseUrl={sourceBaseUrl} preservedParams={currentParam ? { view, version: currentParam } : { view }} exportHref={internal ? `/story-map/export?view=internal${currentParam ? "&version=current" : versionQuery}` : undefined} personaEditing={internal ? (source !== undefined && editor?.editing(source)) || false : undefined} storyEditing={internal ? (source !== undefined && editor?.editing(source)) || false : undefined} />
          : <p>{message}</p>}
      </>
    );
    response.writeHead(200, { ...headers, "Content-Type": "text/html; charset=utf-8" }).end(page(document.title, view, options.map, body, writable, currentParam));
  }

  const server = createServer((request, response) => {
    handle(request, response).catch(error => {
      // A file that cannot be read, such as a history file mid-write, fails the request and the server keeps running.
      const message = error instanceof Error ? error.message : String(error);
      if (!response.headersSent) {
        response.writeHead(500, { ...headers, "Content-Type": "text/plain; charset=utf-8" }).end(`The preview could not load the map: ${message}`);
      } else {
        response.end();
      }
    });
  });
  return server;
}
