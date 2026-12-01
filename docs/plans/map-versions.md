# Plan: see earlier versions of the map

Status: in progress. ESM-113 and ESM-114 are merged, and ESM-115 is planned. Its decisions and mockup were agreed by Duncan Malcolm, the repository owner, in chat on 1 December 2026, so it can go `in-progress`. The work is ESM-113, ESM-114 and ESM-115 in the **0.8.2: Map versions, steps and audit** release of the map. The estimates are agreed.

The map already has a version every time it changes, because it lives in Git. But only an agent or someone at ease with Git can use those versions today: `story-map diff` compares the map with one ref, and the history file records each story's status changes. A product manager can't easily answer "what did the plan look like when we agreed 0.7.0?", "what changed in the map last month?" or "which stories did we drop since the last review?" without checking out an old commit.

This plan uses those Git versions as they are, so there's nothing new to record and no second store to keep in sync. Items are numbered in the order they should be built:

1. [Read the map as it was at a version](#1-read-the-map-as-it-was-at-a-version) (ESM-113)
2. [List the map's versions and compare any two](#2-list-the-maps-versions-and-compare-any-two) (ESM-114)
3. [Switch the board to an earlier version](#3-switch-the-board-to-an-earlier-version) (ESM-115)

## What counts as a version

A **version** is a commit on the branch's first-parent history, usually `main`, that changed the map file. This is the same walk `story-map history` already makes. A **named version** is one with a Git tag pointing at it, such as `v0.7.0`, or the first version after a release lane's stories all reached `shipped`. A version is referred to by any Git ref: a tag, a branch, a commit hash or `HEAD~3`, and also by a date with `--at 2026-10-01`, which picks the last version on or before that day.

Older versions may use an earlier format. They're read leniently, with `loadHistoricalStoryMap`, as `diff` and `history` already do. Anything that leaves out a field or a story from an old version says so.

## 1. Read the map as it was at a version

The read commands take `--at <ref or date>`: `story-map stories`, `story`, `releases`, `export` and `preview`.

```sh
npx --no-install story-map stories --at v0.7.0 --release v0-7-0
npx --no-install story-map story ESM-108 --at 2026-10-01
npx --no-install story-map preview --at v0.7.0
```

- **Same output, older map.** Each command prints what it would have printed then. The first line on stderr names the version, such as "Map as of v0.7.0 (a1b2c3d, 12 Oct 2026)".
- **Preview** shows a banner across the board: "You're viewing the map as of v0.7.0, 12 October 2026. Back to the current map." The board is read-only already, so nothing else changes. With `--history`, events after the version are left out, so "2 days ago" and the **Changed** filter read as they did then.
- **Missing or unreadable.** If the map didn't exist at that version, or wasn't valid YAML, the command exits 1 and names the nearest readable version before it. A shallow clone that lacks the ref fails with the same advice as `history`.
- **Agents** get the same `--at` on the JSON export, so a plan can cite what the map said when a decision was made.

The Git read moves from `src/commands/diff.ts` into a shared `readStoryMapAt(ref, mapPath)`, which `diff` keeps using.

## 2. List the map's versions and compare any two

`story-map versions` lists each version, newest first:

```text
v0.7.1  9f3e2a1  21 Nov 2026  Duncan Malcolm  #68   +1 story, 2 shipped
        4c7d0b8  18 Nov 2026  Sam Patel       #64   3 moved to 0.7.6, 1 cut
v0.7.0  a1b2c3d  12 Oct 2026  Duncan Malcolm  #57   +6 stories, release 0.7.0 added
```

- **Columns:** tags, short commit, date it reached the branch, who to credit (by the same rules as the history), the pull request when the history records one (ESM-801), and a one-line count from `diffStoryMaps` against the previous version.
- **Options:** `--limit <n>` (default 20), `--since <date>`, `--named` for tagged versions only, `--story <ID>` for versions that changed one story, and `--format json`.
- **Compare any two.** `story-map diff` takes an optional second ref: `story-map diff v0.7.0 v0.7.1` compares two versions with each other, rather than one with the working copy. Both sides are read leniently, and the existing note says what was left out of each.

Most of the walk already exists in `src/history-git.ts`. Versions reuse its commit list and the per-version maps it reads, so a repository with a long history isn't read twice.

## 3. Switch the board to an earlier version

The internal board gets a **Version** picker in the toolbar: "Current" and then the named versions, newest first. Choosing one shows the board as it was then, with the same banner as the preview and a **What changed since** link.

- **Data:** `story-map history --snapshots named` adds `snapshots` to the history file: each named version's commit, tags, date, and its map. `--snapshots none` is the default, so existing builds and file sizes don't change. The file keeps at most 30 snapshots, the newest, and the command warns when it skips older ones.
- **No JavaScript needed.** The picker sets `?version=v0.7.0`, and `getStoryMapPage` projects that snapshot on the server, as it does for filters. Links to an earlier version can be shared with the team.
- **What changed since:** opens a panel with the `formatStoryMapDiff` summary between that version and the current map, with each story linking to its panel.
- **Internal only.** Customers never see the picker, the snapshots or `?version`, which the customer view ignores. Snapshots can contain names in `updatedBy`, so the history file stays outside the static asset directory, as the guide already says.
- **Story panel:** "Last updated" gets a link, "See this story in earlier versions", that filters the picker's list to the versions that changed it.

This item needs items 1 and 2: it shows the same read through the same projection.

## UI mockup

![Mockup of the internal board with a Version picker open in the toolbar, the board as of tag v0.7.6 with a banner and a What changed since link, a What changed since panel with the diff summary, and the ESM-115 story panel with a link to see the story in earlier versions](map-versions-mockup.png)

The mockup is [map-versions-mockup.html](map-versions-mockup.html), built on the real `styles.css` and the board markup that `story-map preview` renders, filtered to Explore the board for the Product Manager with Shipped as Released on. The first board is the current map. The second is the map at tag v0.7.6, drawn by today's board in the same way, so it has the Released lane although v0.7.6 did not. The versions, dates and commits are the repository's real tags. The What changed since panel holds the real `story-map diff v0.7.6` output, and the story panel is the real ESM-115 panel with its history. The picker, the banner, the panel's layout, the story panel's link and their styles were agreed by the owner on 1 December 2026. To refresh the image, open it in a browser at 1360 px wide and take a full-page screenshot.

What it shows:

1. A **Version** menu in the toolbar, internal only: "Current", then the named versions, newest first. Each item is a link that sets `?version=`, so it works without JavaScript and can be shared (ESM-115).
2. The filters stay as they are when a version is chosen, so the earlier board shows the same activity and persona.
3. At an earlier version, the board shows the same banner as the preview with `--at` (ESM-113), with a **What changed since** link and a link back to the current map.
4. **What changed since** opens a panel with the `formatStoryMapDiff` summary between that version and the current map (ESM-114), and each story in it opens its panel.
5. The story panel's "See this story in earlier versions" link, beside Last updated, opens the picker filtered to the named versions that changed the story.

Named versions are tagged versions and release-shipped versions, as agreed under [Decisions to make](#decisions-to-make). The mockup shows tags only.

## Architecture decisions

Following [Record architecture decisions](../ENGINEERING-OVERVIEW.md#record-architecture-decisions):

- **Where it runs.** Inside the existing CLI and board. Git stays the only store of versions, so there is no new service, data store or package. The Git read moves into a shared `readStoryMapAt`, which `diff` keeps using, and `versions` reuses the walk in `src/history-git.ts`.
- **Data and contracts.** Upstream, it reads the map from Git at any ref, leniently, as `diff` and `history` do. Downstream: the read commands gain `--at`, which adds to their output without changing it; `story-map versions` is a new command with text and JSON output; `diff` takes an optional second ref; the history file gains an optional `snapshots` list; and the board gains a Version picker and `?version`. Boards and hosts that parse the history file are the consumers that change, and an older board must still read a file built with `--snapshots named`. That needs checking against `parseStoryMapHistory` when ESM-115 is built.
- **Boundaries.** [Project, then filter, then render](../ENGINEERING-OVERVIEW.md#security-boundaries-to-preserve): a snapshot goes through the same projection, and the customer view ignores `?version`. **History contains names**: snapshots can carry `updatedBy`, so they stay in the internal history file, outside static assets. **Git arguments are not shell input**: `--at` takes refs, so refs starting with `-` are rejected. **Bounded input**: at most 30 snapshots. **Permalinks reveal nothing new**: an unknown `?version` gives the current board.
- **Reversibility.** Items 1 and 2 are new flags and a new command, removed in a release with a changelog note. Item 3 is the harder one: hosts that build their history file with `--snapshots named` keep files with snapshots in them, so the parser has to accept the field from then on. `--snapshots none` is the default, so a host that never turns it on is unaffected.

Consequential decision, agreed by Duncan Malcolm, the repository owner, in chat on 1 December 2026, so ESM-115 can go `in-progress`: store named versions' maps in the history file as `snapshots`.

- **Consumers:** hosts that build the history file, which grows by up to 30 maps when they turn it on; the board, which reads snapshots to show an earlier version; and any host code that parses the history file.
- **Alternative considered:** reading the old map from Git when the board is viewed. Not chosen, because the board renders on the host's server and may have no Git checkout, as the history file already assumes.
- **Agreed by:** Duncan Malcolm, the repository owner, in chat on 1 December 2026.
- **Revisit if** history files with snapshots become too large to load per request, or hosts want every version on the board rather than named ones.

## Decisions to make

- **Which versions the board offers.** Agreed by the owner on 1 December 2026: named versions only, because a list of every commit is noise for most viewers and makes the history file large. Every version stays available from the CLI.
- **Release-shipped versions.** Agreed by the owner on 1 December 2026: count the first version after every story in a release lane is shipped as a named version, even without a tag, so products that don't tag releases still get useful entries.

## Not planned

**Storing versions in the YAML.** A `versions:` list in the map would repeat what Git already records, and would go stale whenever someone forgot to update it.

**Restoring an old version from the board.** Rolling the map back is a normal change: check out the old file, review the `diff`, and merge it in a PR. The hosted board stays read-only (ESM-404).

## Effort and release fit

They were first planned for 0.7.6, because ESM-112's local preview work and item 1's preview banner touch the same code. When 0.7.6 was split, they moved to 0.8.2 together, after ESM-112, so item 1 builds on its preview changes. If 0.8.0 is full, item 3 can move to the next release on its own.

| Story | Points |
| --- | --- |
| ESM-113: Read the map as it was at a version | 3 |
| ESM-114: List the map's versions and compare any two | 3 |
| ESM-115: Switch the board to an earlier version | 8 |
| **Total** | **14** |
