# Auto Story Map
Turn an existing repo into a visual product roadmap. See the user journey, what has shipped and what is planned, with links from stories to the pull requests and tests behind them. Your coding agent can draft the first map and help keep it current in the same PRs that ship features.

The board runs inside your app behind your existing sign-in, so there are no extra accounts, and the map exports to JSON for agents, or to Lucidchart, Miro, Visio or a spreadsheet. See [Export the map](#export-the-map).

[Explore the live map](https://autostorymap.com/demo/) · [Map your own repo](#map-your-own-repo)

## Map your own repo

From the root of your project, using Node.js 20 or newer, install Auto Story Map and create the starter files. The local board also needs React and React DOM, both at version 18 or both at version 19. If your project already has a supported pair, use it.

```sh
npm install auto-story-map
# Run this line if your project needs React and React DOM for the preview.
npm install react@19 react-dom@19
npx story-map init
```

`init` writes a starter map. To draft a map of your actual product, open your coding agent in the same checkout and paste this prompt.

```text
Draft the first product story map in product/story-map.yaml.
Follow the first-run workflow in docs/story-map.md, or in
node_modules/auto-story-map/docs/story-map.md if the repo has no copy. Run npx story-map survey
to see the repo's history, then read the docs, routes and tests for its
main user journey. Group stories into releases and distinguish shipped work
from plans. Link the evidence, flag uncertain statuses for my review, and run
npx story-map validate --check-sources product/story-map.yaml. If the repo
already has its own map, keep it and ask me what I want to update.
```

Open the draft with `npx story-map preview`. Go to [the local board](http://127.0.0.1:4173/story-map), check a few cards against their sources, and review the proposed release order before you commit the map. See the [full first-run guide][first-run] for the survey, validation and review steps.

## Code checks

[![Dependency Scan](https://github.com/duncan-m/auto-story-map/actions/workflows/dependency-scan.yml/badge.svg?branch=main)](https://github.com/duncan-m/auto-story-map/actions/workflows/dependency-scan.yml) - [![CodeQL](https://github.com/duncan-m/auto-story-map/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/duncan-m/auto-story-map/actions/workflows/codeql.yml) - [![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/duncan-m/auto-story-map/badge)](https://scorecard.dev/viewer/?uri=github.com/duncan-m/auto-story-map)

## Screenshot

![This library's own story map in the demo, as a super admin sees it. Under the title, a line says when the map was last updated, by whom, and which releases recent changes focused on. Story map, Personas, Dependencies, Actions and Analytics tabs sit above the search box, one Filters menu, a Shipped as Released switch, a Version menu and an Export menu. Activities from setting up to tracking delivery run across the top, each with avatars for the personas it serves, with a lane for each release and its expected impact, and story cards showing each story's ID, title, status and persona avatars.](https://raw.githubusercontent.com/duncan-m/auto-story-map/main/story-map-screenshot.png)

![Four overlapping views of the board. The Dependencies tab shows the graph for release 0.8.1, with dashed cards for prerequisites from earlier releases. Analytics Release progress shows the filter bar and a burn-up chart whose scope line jumps as stories are added. Analytics Lead time shows the median and 85th percentile lead times above a bar chart of how long stories took. Analytics Flow shows a cumulative flow chart of stories by status over time.](https://raw.githubusercontent.com/duncan-m/auto-story-map/main/docs/images/0.8.4-views.png)

## Features

**Map and board**

- The story map is a validated YAML file in your repo, with a JSON Schema for editor autocomplete.
- A board for React hosts puts activities across the top and releases down the side, with cards showing each story's status, personas, estimate and readiness. Activities can [expand into steps](https://github.com/duncan-m/auto-story-map/blob/main/docs/story-map.md#split-an-activity-into-steps).
- Search, one **Filters** menu for status, persona and recent change, with a chip for each filter that is on, filter by job from the Personas tab, collapse release lanes, and share permalinks to stories, releases and filtered views.
- A **Released** lane gathers everything shipped, and a **Version** menu [shows the map as it was](https://github.com/duncan-m/auto-story-map/blob/main/docs/story-map.md#switch-the-board-to-an-earlier-version) at an earlier tagged version.
- The board works without client-side JavaScript. The optional `board.js` applies filters as soon as you choose them.

**Dependencies**

- Record which stories depend on which, and each card and panel shows whether a story is ready to start or what it waits for.
- Each release gets a [suggested delivery order](https://github.com/duncan-m/auto-story-map/blob/main/docs/story-map.md#suggest-a-delivery-order-for-a-release), in steps that respect its dependencies, with risks for prerequisites that are blocked, cut or in a later release.
- A **Dependencies** tab [draws the chain as a graph](https://github.com/duncan-m/auto-story-map/blob/main/docs/story-map.md#explore-dependencies-as-a-graph), for a whole release or focused on one story, with prerequisites from other releases marked, or as a list.

**Analytics**

All from the map and its Git history, with no sprints, timesheets or extra database.

- **Delivered**: stories, points, tokens and spend completed each day, week or month, and velocity at the estimate each story had at the time.
- **Release progress**: [burn-up and burn-down](https://github.com/duncan-m/auto-story-map/blob/main/docs/story-map.md#see-a-releases-progress) for a release, with scope changes shown as they happened and an optional [baseline](https://github.com/duncan-m/auto-story-map/blob/main/docs/story-map.md#baseline-a-release), so a release that grew is not mistaken for one that slowed. Each release lane shows its progress too.
- **Lead time**: [how long stories take](https://github.com/duncan-m/auto-story-map/blob/main/docs/story-map.md#measure-lead-time) from entering the map to merged, and from merged to shipped, with the median and 85th percentile.
- **Flow**: [cumulative flow](https://github.com/duncan-m/auto-story-map/blob/main/docs/story-map.md#see-cumulative-flow) by status, and the stories waiting longest, to show where work piles up.
- One filter bar for every view: Release, Measure, Time and **Shipped only**.

**Delivery tracking**

- Status history from Git credits who changed each story, and flags stories stalled in progress.
- Each story links to the pull requests and commits that name it, and to the tests tagged with its ID.
- Releases record their notes and expected impact, and stories their estimate, priority and the tokens used to deliver them.
- Personas and their jobs to be done, with a Personas tab showing each job's steps, the stories that serve it and the gaps.
- An **Actions** tab lists what the map is waiting for, such as drafts to confirm and estimates to agree, and stories can be triaged from their panel without editing the YAML.

**Audience and access**

- The board uses your product's existing sign-in. Engineers and super admins see the internal map by default, and you can set your own permission rules.
- Signed-in customers see a roadmap of only the stories approved for them, with no internal notes, dependencies, analytics, blocked or cut stories.

**For agents**

- A CLI reads the map (`story`, `stories`, `releases`, `versions`, `diff`), validates it and edits it, with JSON output and a dry run before each write.
- `story-map init` sets up the map, the guide, the rules in `AGENTS.md` and a GitHub Actions check that summarises story changes on each PR, and fails a PR that makes a change only a person should make. `story-map upgrade` brings the set-up up to date and keeps your edits.
- [Briefs](https://github.com/duncan-m/auto-story-map/blob/main/docs/story-map.md#write-a-brief-for-an-agent) for a story or release, with its prerequisites, from the CLI or the board's **Copy brief** and **Open in Claude**.
- Evidence for each story, and claims so several agents can work on one map without clashing.
- `story-map mcp` serves the read, validate, evidence, edit and claim commands as MCP tools, with the same safeguards.
- An optional [weekly audit](https://github.com/duncan-m/auto-story-map/blob/main/docs/story-map.md#audit-the-map-on-a-schedule) runs an agent on the map and opens one PR of corrections for a person to review.
- A JSON export, with notes on its provenance and completeness, lets an agent review the map against the code, and `story-map preview` shows your own map as a board on your computer.

**Export**: JSON, Visio (`.vsdx`, for Lucidchart, Miro or Visio) and CSV.

**Requirements**: Node.js 20 or newer and a TypeScript or JavaScript backend. The board needs React 18 or 19.

## Roadmap

Planned:

- **0.9.0: Claude Code plugin**: one plugin that installs the story map skill and MCP server, which have shipped, and adds checks that run while Claude works and commands to start a story and fill in its pull request.
- **0.10.0: Edit release slices visually**: create a slice and set its outcome, reorder releases and move several stories at once on the board, then review a focused Git diff.
- **0.10.1: Review proposed maps in the browser**: compare the current and proposed release order, share a proposal as a private link, and open its draft pull request from the board.

The full plan, story by story, is in [this library's own map][example-map]. Plans can change, and [the changelog][changelog] records what shipped.

## Try the demo

The [live demo](https://autostorymap.com/demo) needs no install. To run it locally, use Node.js 20 or newer. Run these commands from a checkout of the [source repository][source].

```sh
npm ci
npm run validate
npm test
npm run demo
```

The demo shows this library’s own story map, `product/story-map.yaml`. It covers what each release delivered, what is merged for the next one, and what is planned.

Open [the local story map](http://127.0.0.1:4173/story-map). It starts as **Super admin**, who sees the full internal map.

Things to try:

- Select **Link stories to their engineering overview** to open its details, then follow the **Engineering overview** link into these docs.
- Select the **0.4.0: Delivery tracking** release title to see its notes, expected impact and progress.
- Search for “history”, or open **Filters** to filter by status, persona or recent change.
- Tick **Blocked** and **Cut** under **Status** in **Filters** to see the cut stories and their reasons. They are hidden by default.
- Open the **Personas** tab to see each persona, their jobs to be done and the stories that serve them.
- Open the **Dependencies** tab to see a release's dependency graph, and **Analytics** for its progress, lead time and flow.

The demo reads this repository’s Git history to show when each story changed and who changed it.

### Viewer roles

- **Super admin** sees the full internal map.
- **Regular user** sees the customer roadmap, where merged stories read as in progress.
- **Engineer**, **Product manager** and **Guest** views are also available. Product managers see the internal map because the demo host passes its own `canViewInternal` rule.

The demo listens on loopback and serves the same view as JSON at `/api/story-map`.

### Preview your own map

In a product that installs the library, `npx story-map preview` serves your own `product/story-map.yaml` as a board at `http://127.0.0.1:4173/story-map`, with internal and customer views, before you add the board to your product. It reads the map on every reload and shows validation errors on the page. See [Preview the map locally](docs/story-map.md#preview-the-map-locally).

## Embed it in a product

Install the package in your host product, then set it up:

```sh
npm install auto-story-map
npx story-map init
```

The core can run in a TypeScript or JavaScript backend. A React host can also use the board and stylesheet. To try unreleased changes, run `npm ci` and `npm pack` in a source checkout and install the resulting tarball instead.

| Import | Use |
| --- | --- |
| `auto-story-map` | Parse the YAML, select the viewer’s view and apply search filters on the server, and export it as JSON, Visio or CSV. |
| `auto-story-map/react` | Render a view with `<StoryMapBoard map={view} />`. |
| `auto-story-map/styles.css` | Style the board using namespaced CSS. |
| `auto-story-map/schema.json` | Give editors autocomplete and inline checks for the YAML. |

[The host integration][host] shows how a product can serve the board and JSON with the same audience rules. [The example delivery plan][delivery-plan] shows how plans reference stories by ID, using the builder estimates sample map in `test/fixtures/builder-estimates.yaml`.

The map lives in the product repo. The deployed product renders the file included in that revision. Use the host app’s verified session to resolve the viewer on the server and supply the projected view to the board.

## Upgrade an existing install

In your host repo:

1. Run `npm install auto-story-map@0.8.6`.
2. Keep your existing `product/story-map.yaml`.
3. Run `npx --no-install story-map upgrade` to review your set-up against this version's, keeping your own edits.
4. Rebuild the app with the updated stylesheet.

What each version needs from you:

| Version | What it adds | Upgrade steps |
| --- | --- | --- |
| 0.8.6 | A Git merge driver that merges the map story by story, `story-map resolve`, and optional plans for small work | None. Run `npx --no-install story-map merge-driver --install` once per clone to switch the driver on. `story-map upgrade` offers the new `AGENTS.md` rules. |
| 0.8.5 | Agents confirm drafts and approve map changes a person agreed in chat, unless `settings.draftConfirmation` is `terminal` | `story-map upgrade` offers the new `AGENTS.md` rule. Host tests that compare `pr-check`'s needs-a-person message need its new wording. |
| 0.8.4 | Dependency order and graph, earlier map versions, activity steps, a scheduled audit, delivery analytics and combined filters | Host CSS or end-to-end tests that target the board's old filter controls or release lane chip need updating, as does host code that switches over `StoryMapDraftTarget` or runs `story-map brief`. Follow the [0.8.4 upgrade steps][upgrade-084]. |
| 0.7.11 | Delivery plans, the upgrade review, map rules in CI, briefs from the command line, review and architecture checks, an Analytics tab and a Released lane | Host code that switches over validate's severities or compares its text needs updating, and the board scrolls with the page. Follow the [0.7.11 upgrade steps][upgrade-0711]. |
| 0.7.6 | An Actions tab, triage and persona editing without the YAML, priorities, readiness, and an MCP server and skill for agents | None |
| 0.7.5 | Agent briefs, evidence and claims for agents, story dependencies and tokens used | None |
| 0.7.4 | CLI commands, personas, links to code and estimates | None |
| 0.7.1 | JSON export for agents | None |
| 0.7.0 | Visio and CSV export, tests linked to stories, and a status filter with several choices | Host code that reads `filter.status` must treat it as an array. Follow the [0.7.0 upgrade steps][upgrade]. |

Upgrading from an older version? Follow these steps first, oldest first:

- From 0.2.0 or earlier: the [0.3.0 upgrade steps](https://github.com/duncan-m/auto-story-map/blob/main/docs/story-map.md#upgrade-to-030).
- From 0.3.0 or earlier: the [0.4.0 upgrade steps](https://github.com/duncan-m/auto-story-map/blob/main/docs/story-map.md#upgrade-to-040).

See [the changelog][changelog] for the details of each version.

## Populate the first map

Run `npx story-map init` in the host repo. It creates:

- a starter `product/story-map.yaml` that points editors at the JSON Schema,
- [the story map guide][guide] in `docs/story-map.md`,
- a story map section at the end of `AGENTS.md`, keeping any existing instructions,
- a GitHub Actions workflow in `.github/workflows/story-map.yml` that validates the map and its sources on each PR and adds a summary of the story changes, starting with what customers will see. Pass `--no-ci` to skip it. The workflow is written only when the repo uses npm.

Pass `--skill` to put the rules and common commands in a skill at `.claude/skills/story-map/SKILL.md` instead. `AGENTS.md` then gets a short pointer to the skill, so agents read the full rules only when a task needs them. The skill and the full section come from the same template.

First it prints how Auto Story Map works and the list of parts. Simple mode, the default, adds them all. `--mode advanced` or `--apply agents,guide` adds only the parts you choose. See [Choose the parts at install](docs/story-map.md#choose-the-parts-at-install). It never overwrites an existing file. In a repo that is already set up, it hands over to `story-map upgrade`, which reports what this version changes and writes only with `--write`. [This library’s own map][example-map] shows a fuller map.

For a repo that already has history, `npx story-map survey --format json` lists its release tags and changelog versions, its docs and their headings, and its open plans and `TODO` comments, for the agent to draft the map from. It reads and suggests only. See [Survey a repository](docs/story-map.md#survey-a-repository).

Use the [copyable agent prompt](#map-your-own-repo) to draft your map and review it locally.

## Read the map from the command line

Agents and people can read the map without opening the YAML file. Each command prints text, or JSON with `--format json`:

```sh
npx story-map stories --query "export" --status all
npx story-map story ESM-741
npx story-map releases
npx story-map evidence ESM-105
npx story-map brief ESM-126
npx story-map claim ESM-106 --agent audit-bot
npx story-map validate --format json product/story-map.yaml
```

`stories` takes the board's filters, `evidence` reports the branches, merged commits, plans, tests and broken sources that mention a story and suggests a status, `brief` prints a handoff prompt for an agent, the same as the board's Copy brief, `claim` tells a second agent that someone is already on a story, and `story-map help <command>` lists each command's options. See [Read the map from the command line](docs/story-map.md#read-the-map-from-the-command-line).

Change it the same way. Each edit is a dry run that prints the YAML diff, the PR summary and any problems it causes, until you add `--write`. Comments and untouched lines stay exactly as they were:

```sh
npx story-map edit ESM-744 --status in-progress
npx story-map add --activity review --release v0-7-5 --title "Check claims in CI" --write
```

See [Change the map from the command line](docs/story-map.md#change-the-map-from-the-command-line).

Agents that call tools rather than run commands can use the same reads, edits and claims over MCP with `npx story-map mcp`, after installing `@modelcontextprotocol/sdk`. See [Serve the map over MCP](docs/story-map.md#serve-the-map-over-mcp).

## Export the map

Exports are a one-way snapshot of the internal map. The YAML file stays the source of truth, and edits made elsewhere do not come back. Customers can never export the map.

### Review it with an agent

The JSON export is made for agents. It holds every activity and release, with their notes and expected impact, and every story with its summary, status, engineering notes, sources, status history and tagged tests. Two sections tell the agent how far to trust it:

- `provenance` says which version of the library wrote the file, when the history and tests were gathered, and that statuses are recorded in PRs and can lag behind the code.
- `completeness` counts the stories included and left out, and says what the agent cannot see, such as tests that do not name a story or a history built from a shallow clone.

Build the history and tests index, then export:

```sh
npx story-map history --out story-map-history.json
npx story-map tests --tests test --out story-map-tests.json
npx story-map export --format json --history story-map-history.json --tests-index story-map-tests.json --output story-map.json
```

Unlike the other formats, the JSON file includes every story and every release, even ones collapsed on the board. Give it to an agent with a task such as:

> Read `story-map.json`, starting with its `provenance` and `completeness` notes. Review the stories and their tests: flag merged or shipped stories with no tagged tests, statuses that look out of step with the code, and impact that is still a draft. Then suggest up to five features or improvements that fit the user journey, citing the story IDs each one builds on. Check anything you rely on against the repository before you recommend it.

The file includes internal notes and the names of people who edited the map, so keep it within the team. Internal viewers can also download it from the board's **Export** menu, as **JSON, for agents and scripts**, when the host sets `exportHref`, and a host can build it with `storyMapToJson`. The JSON export is new in 0.7.1. See [Export as JSON for agents][json-export] for the full format.

### Open it in other tools

- **Visio (`.vsdx`)**, for Lucidchart, Miro or Visio: one page laid out like the board, with each release's notes and impact and a card per story.
- **CSV**, for Miro or a spreadsheet: a row per story with its activity, release, ID and title.

Use `npx story-map export --format vsdx` or `--format csv`, or the board's **Export** menu. These formats include at most the 200 most recently changed stories, and keep the lanes collapsed on the board collapsed. See [Export the map][export] for host routes and options.

## Limitations

The deployed board is read-only. Every change to the map, including release notes and expected impact, is made in `product/story-map.yaml` through a PR, usually by an agent working in the host repo, and appears once that PR is merged and deployed.

You can’t edit the map in the deployed app. The map ships with each deployment, so an edit saved from the board would only appear after a merge and redeploy, and could overwrite newer changes on the default branch. Editing in the app would need the map stored on a separate hosted service instead of in the product repo. That isn’t part of this library. While you run the app on your own machine, the Personas tab can [edit personas][edit-personas] and save them to your checkout, ready for a PR.

## Related projects

[Story map on a Presto][presto] shows the next stories you can build on a [Pimoroni Presto](https://learn.pimoroni.com/article/getting-started-with-presto) touchscreen, and starts a Claude Code session to build one with a tap.

## Changes and releases

See [the changelog][changelog] for what changed in each version and [the release steps][releasing] for publishing a new one. To work on the library itself, start with [Contributing](CONTRIBUTING.md) and [the engineering overview][overview].

## Licence

Copyright (C) 2026 Duncan Malcolm.

Auto Story Map is licensed under the [GNU Affero General Public License, version 3 only][license] (`AGPL-3.0-only`).

## Disclaimer

Auto Story Map is pre-1.0 software. Until 1.0.0, any minor version, such as 0.4.0 to 0.5.0, can include breaking changes to the map format, the API, the CLI, or the board’s markup and class names. Each breaking change is marked **Breaking** in [the changelog][changelog] with its upgrade steps. Pin the version you install, read the changelog before you upgrade, and check the board and your CI after each upgrade.

This software and its documentation are provided “as is”, without warranties or conditions of any kind, either express or implied, including any warranties or conditions of title, non-infringement, merchantability or fitness for a particular purpose. No guarantee is made that the software will work as described, be free of errors or security vulnerabilities, or stay compatible with your product, its dependencies or future versions.

In no event shall the author or contributors be liable for any damages arising from the use of, or inability to use, this software, including direct, indirect, special, incidental or consequential damages, data loss, exposure of information, service interruption or lost profits, however caused and whether in contract, strict liability or tort (including negligence), even if advised of the possibility of such damages.

You use the software at your own risk and are responsible for reviewing, testing and securing it before using it in your product. That includes deciding who can see the map: the library decides what each viewer sees, but your product must sign viewers in, pass their roles from a verified session, and keep internal content out of public pages and caches.

The [GNU Affero General Public License, version 3][license], in particular its sections 15 (Disclaimer of Warranty) and 16 (Limitation of Liability), governs your use of this software. Where this summary and the licence differ, the licence applies.

[source]: https://github.com/duncan-m/auto-story-map
[presto]: https://github.com/duncan-m/auto-story-map-presto
[example-map]: https://github.com/duncan-m/auto-story-map/blob/main/product/story-map.yaml
[guide]: https://github.com/duncan-m/auto-story-map/blob/main/docs/story-map.md
[first-run]: https://github.com/duncan-m/auto-story-map/blob/main/docs/story-map.md#populate-the-first-map
[upgrade]: https://github.com/duncan-m/auto-story-map/blob/main/docs/story-map.md#upgrade-to-070
[upgrade-084]: https://github.com/duncan-m/auto-story-map/blob/main/docs/story-map.md#upgrade-to-084
[upgrade-0711]: https://github.com/duncan-m/auto-story-map/blob/main/docs/story-map.md#upgrade-to-0711
[delivery-plan]: https://github.com/duncan-m/auto-story-map/blob/main/docs/example-builder-estimate-plan.md
[host]: https://github.com/duncan-m/auto-story-map/blob/main/example/host.mjs
[changelog]: https://github.com/duncan-m/auto-story-map/blob/main/CHANGELOG.md
[releasing]: https://github.com/duncan-m/auto-story-map/blob/main/docs/releasing.md
[overview]: https://github.com/duncan-m/auto-story-map/blob/main/docs/ENGINEERING-OVERVIEW.md
[license]: https://github.com/duncan-m/auto-story-map/blob/main/LICENSE
[export]: https://github.com/duncan-m/auto-story-map/blob/main/docs/story-map.md#export-the-map
[edit-personas]: https://github.com/duncan-m/auto-story-map/blob/main/docs/story-map.md#edit-personas-on-your-machine
[json-export]: https://github.com/duncan-m/auto-story-map/blob/main/docs/story-map.md#export-as-json-for-agents
