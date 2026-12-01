# Plan: link story sources in the local preview

Status: shipped. Released in 0.8.4. The work is ESM-195 in the **0.8.1: Dependency planning and graph** release of the map. Its estimate of 3 points is agreed. Duncan Malcolm, the repository owner, agreed approach (b), decisions A to E as proposed and the 3 points in chat on 30 November 2026. The route is in `src/preview-files.ts`, and its tests are in `test/preview-files.test.mjs`.

`story-map preview` is often the first board a team sees, and the place an agent's new plan is checked before it is pushed. Its story panels show each source and the **Engineering overview** as plain `<code>`, because `resolveSources` in `src/react.tsx` only links `http:` and `https:` URLs, and a repository-relative path such as `docs/plans/released-lane.md#ui-mockup` needs a base URL. Unless the preview starts with `--source-base-url`, a reader can see that a story has a plan and a mockup, but can't open either.

Items are numbered in the order they should be built:

1. [Link story sources in the local preview](#1-link-story-sources-in-the-local-preview) (ESM-195)

## What it builds on

Merged or shipped:

- **ESM-746**, [Preview the map locally before adding the board](native-cli.md#7-preview-the-map-locally): the preview server, its `127.0.0.1` listener and its `Host` check, which the new route sits behind unchanged.
- **ESM-201**, [Link stories to their engineering overview](../ENGINEERING-OVERVIEW.md#engineering-links): `resolveSources`, the overview button, and links that open in a new tab with an icon and screen-reader text. The board's markup does not change.
- **ESM-181**, [Change a story from an Actions menu in its panel](../story-map.md#change-a-story-from-the-board), and **ESM-147**, [Edit personas on your machine](edit-personas.md#change): the preview's edit token and `Origin` check. Files the preview serves must never be able to read that token or post edits, which is why mockups are sandboxed.
- **ESM-801**, [Find tests tagged with story IDs](../ENGINEERING-OVERVIEW.md#finding-them), and the source checks behind `--check-sources`: `resolveRootedPath`, `slugify` and `markdownHeadings` in `src/references.ts`, which keep paths inside the repository and give headings the same anchors `--check-sources` checks. **ESM-610**, [Keep source checks fast on crafted headings](0.6.0-review-fixes.md#11-source-checks-that-stay-fast), keeps those heading helpers fast on crafted input.

Planned, and overlapping:

- **ESM-113**, [Read the map as it was at a version](map-versions.md#1-read-the-map-as-it-was-at-a-version), and **ESM-115**, [Switch the board to an earlier version](map-versions.md#3-switch-the-board-to-an-earlier-version): a board showing an earlier map would still link to today's files on disk. Whichever lands second decides whether the preview links to files at that version. Neither has to land first.

## 1. Link story sources in the local preview

ESM-195. For someone reading a map in `story-map preview`. Each repository-relative source, and the Engineering overview, becomes a link that opens in a new tab at its heading, with no flag. `--source-base-url` still wins when it is given. Host boards don't change: they pass a base URL already.

It is done when, in a preview started with no flags:

- every source in the map that names a file in the repository is a link, with the new-tab icon, and the overview button opens its plan at the heading;
- a plan written but not committed opens too;
- an HTML mockup opens styled, as it does from the file system, and its scripts cannot reach the preview's edit token;
- a path outside the repository, a file Git ignores, such as `.env`, and a file type not on the list, are all 404;
- `--source-base-url` links to that base, as today, and the new route is off.

### Two ways to get a link

The story's notes name two approaches. The table compares them on what readers of a preview hit.

| Case | (a) Link to the origin remote's web page at the current branch | (b) Serve the checkout's own files from the preview over loopback (recommended) |
| --- | --- | --- |
| **Private repositories** | Works for readers signed in to the host in that browser. Anyone else gets a sign-in page or a 404. | Works: the files come from disk. |
| **Non-GitHub remotes** | Each host has its own path form: GitHub `blob/<ref>/`, GitLab `-/blob/<ref>/`, Bitbucket `src/<ref>/`. Azure DevOps puts the path in a `?path=` query, which a base URL can't express. Self-hosted names, SSH aliases and `insteadOf` rewrites have to be guessed. | Works the same everywhere. No remote is needed. |
| **Unpushed work** | A branch that isn't pushed is a 404, and so is a commit that isn't pushed. A file not yet committed, such as the plan an agent has just written, never shows. This is the case the preview is most used for. | Shows what is on disk, committed or not. |
| **Markdown rendering** | The host renders it fully, with images and tables. | The preview has to render it. With no Markdown dependency, item B proposes readable text first. |
| **`#heading` anchors** | Work, by the host's own slugs. | Work when heading lines get `id`s from `slugify`, the slugs `--check-sources` already checks. |
| **Images** | Shown by the host. | Served with their content type. SVG is sandboxed like HTML, because it can carry scripts. |
| **Mockup HTML** | GitHub shows the HTML source, not the page, and its `styles.css` link doesn't resolve. | Opens as the page, styled, because `../../styles.css` resolves inside the checkout. |
| **Offline** | Fails. | Works. |
| **Security** | No new route. Links leave the machine, and name the branch to the host. | A new route that reads repository files, a change to a security boundary. See [Architecture decisions](#architecture-decisions). |
| **Size** | Small: read the remote and branch, map a few host forms, and fall back to plain text. | Larger: a route, path checks, a file list, a text renderer and sandbox headers. |

(b) is recommended. The preview is for one person checking a map on their own machine, usually before the work is pushed, and (a) fails in exactly that case and for every remote that isn't GitHub-shaped. (b) costs a new route, and the limits below keep it to files Git would show anyone with the checkout. The owner chooses in [decision A](#decisions-to-make).

### Change, if (b) is agreed

In `src/preview.tsx`:

- A new route, `GET /files/<path>`, behind the existing `Host` check. It finds the repository root with `git rev-parse --show-toplevel` from the map's folder. With no Git repository, the route is off and sources stay plain text, as today.
- The board gets `sourceBaseUrl` set to `http://<Host>/files/`, built from the request's own allowed `Host`, so links work whether the preview was opened at `127.0.0.1` or `localhost`. `options.sourceBaseUrl`, from `--source-base-url`, wins, and turns the route off.
- Markdown and other text files render as an escaped page of numbered lines. Each line has the id `L<n>`, and each Markdown heading line also has its `slugify` id, so `#ui-mockup` and `#L12` both land. Line ids start with an uppercase `L` and slugs are always lowercase, so the two never collide. Test links and the Actions tab's links to map lines, which already use `#L<line>` under `sourceBaseUrl`, work for the same reason. While the route is on, the preview passes the map's path relative to the repository root, not to the current folder as `mapPath` does today, so a preview started from a subfolder still links the right file.
- HTML, images and CSS are served as they are, with their content type.

`resolveSources`, `testHref` and the board's markup do not change. The CLI help and [Preview the map locally](../story-map.md#preview-the-map-locally) say that sources link to the checkout, and what `--source-base-url` now overrides.

### Tests

Name each `ESM-195: …`.

- A preview with no base URL links a repository-relative source to `/files/…`, keeps the new-tab icon and `rel="noopener noreferrer"`, and links the overview at its heading.
- `--source-base-url` keeps today's links, and `/files/` is 404.
- A Markdown file renders with heading and line ids that match `markdownAnchors`. Text that looks like HTML, such as `<script>`, renders as text.
- A preview started from a subfolder links the Actions tab's map lines to the map's path from the repository root.
- Path checks: `..`, an encoded `%2e%2e` or `%2f`, a backslash, an absolute path, a NUL, a symbolic link out of the repository, a dot folder such as `.git/config`, an ignored file and a type not on the list are all 404, and none is read.
- An untracked file that Git does not ignore is served.
- HTML and SVG responses carry `Content-Security-Policy: sandbox allow-scripts`, and every response carries `storyMapResponseHeaders`.
- A request with a foreign `Host` is still 421 on `/files/`.

Check by hand in Chrome, Firefox and Safari: a plan opens at its heading, a mockup opens styled, and a mockup's script cannot read the preview's token.

## UI mockup

![Mockup of the ESM-195 story panel in the preview today, with sources as plain text, and as proposed, with each source a link with the new-tab icon, above the plan it opens, shown at its UI mockup heading](preview-source-links-mockup.png)

The mockup is [preview-source-links-mockup.html](preview-source-links-mockup.html), built on the real `styles.css` with the ESM-195 panel that `story-map preview` renders for this repository's map. The left panel is the preview today. The right panel is the same map rendered with the proposed base URL, so its links are the board's real markup. The file page below them, and its styles at the top of the file, are proposed. To refresh the image, open it in a browser at 1360 px wide and take a full-page screenshot. ESM-195 links to this section from its `sources`.

What it shows:

1. **Sources are links.** Each one has the new-tab icon, as other engineering links do since ESM-201.
2. **The Engineering overview opens its plan.** The button opens `docs/plans/preview-source-links.md#1-link-story-sources-in-the-local-preview`, served by the preview.
3. **The file opens at its heading.** The file page names the file and says it is served from this checkout, with uncommitted changes, so a reader knows it may differ from the remote.

## Architecture decisions

- **Where it runs.** Inside the existing `story-map preview` server in `src/preview.tsx`, on the same `127.0.0.1` listener and port. No new service, process, package or dependency.
- **Data and contracts.** Upstream, it reads repository files and runs `git rev-parse` and `git ls-files`. Downstream, the preview's board gets a default `sourceBaseUrl`. No change to the map format, the history file, the JSON view, exports, the board's props or markup, or the package's exports. `StoryMapPreviewOptions` keeps its fields: `sourceBaseUrl` already exists, and the route needs no new option. The CLI's `--source-base-url` keeps its meaning and also turns the route off.
- **Boundaries.** It changes one: the preview now serves repository files, not only the map. The other [security boundaries to preserve](../ENGINEERING-OVERVIEW.md#security-boundaries-to-preserve) are untouched: customer views still drop sources, and only `http` and `https` sources become links.
- **Reversibility.** Easy. Removing the route and the default base URL brings back plain text. Nothing is saved, and no host or saved file depends on it.

Consequential decision, agreed by Duncan Malcolm, the repository owner, in chat on 30 November 2026: a preview route that reads repository files, with these limits:

- **Loopback only.** It is served by the preview's own server, which listens on `127.0.0.1` and answers 421 to any `Host` other than `127.0.0.1:<port>` or `localhost:<port>`, so a web page cannot reach it through DNS rebinding. Responses send no CORS headers, so another site's script cannot read them. `GET` and `HEAD` only. Another site could still embed a served image or stylesheet, whose `Host` is allowed, and learn from its load event whether that file exists, or an image's size. It cannot read the pixels or the text. Refusing cross-site requests by `Sec-Fetch-Site` would also refuse a sandboxed mockup's own stylesheet, because a sandboxed page has an opaque origin and its requests count as cross-site. So it accepts this residual risk for images and CSS, as today's preview already does for its own assets. The owner agreed this as decision E. Text, code and data files are rendered as HTML pages, so with `nosniff` they cannot be run as a script or read as a stylesheet by another site.
- **Path traversal.** The path is decoded once. A `..` or `.` segment, an encoded slash or backslash, a backslash, an absolute path or a NUL is refused before the file system is touched. The rest goes through `resolveRootedPath`, which refuses paths that leave the root directly or through a symbolic link. A tracked link must also lead to a file the route would serve, so a link to `.env` is refused. Text files are then read with `readTextFileWithin`, which checks the size before reading, and images get the same size check before they are read as bytes.
- **An allow-list of files.** Only files that `git ls-files --cached --others --exclude-standard` lists, so ignored files such as `.env`, `node_modules` and build output are never served, but a new plan not yet committed is. No path with a segment starting with `.`, so `.git/` and dotfiles are out even when tracked. The list is read again at most every few seconds.
- **An allow-list of types.** Markdown and text: `.md`, `.markdown`, `.txt`. Data: `.yaml`, `.yml`, `.json`. Code, for test links: the extensions `story-map tests` scans, `.js .mjs .cjs .jsx .ts .mts .cts .tsx`. Pages and styles: `.html`, `.css`. Images: `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`. Anything else is 404. Files over 2 MB are 404 too, with a message saying the file is too large to show.
- **Sandboxed pages.** HTML and SVG are served with `Content-Security-Policy: sandbox allow-scripts`. Their scripts run, so interactive mockups work, but in an opaque origin, so they cannot read the preview page, its edit token or its storage, and a save from them fails the edit server's `Origin` check. Text pages the preview renders get `default-src 'none'; style-src 'unsafe-inline'; sandbox`. Every response also carries `storyMapResponseHeaders`: `private, no-store` and `nosniff`.
- **`--read-only`.** The route stays on, because it only reads, and `--read-only` is about saving edits to the map. To turn the route off, pass `--source-base-url`. Decision C agreed this.
- **How to undo it.** Delete the route and the default base URL in `src/preview.tsx`, and the docs lines. Previews go back to plain-text sources. Hosts are unaffected, because the route exists only in `story-map preview`.

Each affected consumer: people running `story-map preview`, who get links and a route that reads their checkout; agents that start the preview, the same; host boards and the example host, none. Alternative considered: (a), the remote's web URL, not chosen because it fails for unpushed work, private repositories without a session, and remotes that aren't GitHub-shaped, as the table shows. Revisit if hosts need the preview to be reached from another machine, which the preview refuses by design, or if a Markdown dependency is added for another reason.

## Decisions to make

| Question | Agreed answer |
| --- | --- |
| A. Which approach? | (b): serve the checkout's own files from the preview over loopback, with the limits in [Architecture decisions](#architecture-decisions). Agreed by the owner on 30 November 2026. |
| B. How does the preview show Markdown? | As escaped, numbered text with heading and line anchors, in ESM-195. Rendered Markdown, with tables and embedded images, is a follow-up story if readers want it. It needs a renderer the package doesn't have, and a dependency changes the supply chain. |
| C. Does `--read-only` turn the route off? | No: it is about saving edits, and the route only reads. `--source-base-url` turns it off. |
| D. Fall back to (a) when there is no Git repository? | No: keep plain text, as today. A map with no repository has no remote to link to either. |
| E. Accept that another site can tell whether an image or stylesheet exists in the checkout? | Yes: it reveals no content, and blocking it would break sandboxed mockups. Revisit if browsers let a sandboxed page's requests be told apart. |

## Not now

- **Rendering Markdown fully.** See decision B.
- **Linking to the remote as well as the checkout**, such as a second icon per source. It adds every cost of (a) for little gain while the flag covers it.
- **Serving files at an earlier version**, for ESM-113 and ESM-115. They decide it when they land.
- **Host boards.** They pass `sourceBaseUrl` already, and the route exists only in the preview.

## Effort and release fit

| Story | Points |
| --- | --- |
| ESM-195: Link story sources in the local preview | 3 |
| **Total** | **3** |

The agreed 3 points was set before the approach was chosen. (a) fits it. (b) with Markdown as text, as decision B proposes, is close: the route, the path and type checks, the sandbox headers and their tests are most of the work. (b) with rendered Markdown would not fit, and is left out for that reason. The owner agreed (b) and kept the 3 points on 30 November 2026, saying the fit is not an issue. ESM-195 has no dependants, so it can move to a later release without holding anything up.
