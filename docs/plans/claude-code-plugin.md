# Plan: Claude Code plugin

Status: proposed. The work is ESM-200 and ESM-203 to ESM-207 in the **0.9.0: Claude Code plugin** release of the map. None has an agreed estimate yet.

Hosts that use Claude Code get the story map rules from the `AGENTS.md` section or the skill from `init --skill` (ESM-117), and its tools from `story-map mcp` (ESM-116). Each host sets these up by hand, in each repository, and the MCP server also needs the MCP SDK installed. After that, every check the rules ask for depends on the agent remembering it: validate after a map edit, claim before starting, `pr-check` and the **Tokens used** and **Story map changes** sections before the pull request. A missed step shows up only when CI fails, and the agent then spends another round reading the log and pushing again.

A Claude Code plugin brings these together in one install: the skill, the MCP server, hooks that run the checks at the moment they matter, and two commands for the start and end of a story. It works in Claude Code, and in Cowork when the session runs on the person's computer. It does nothing for claude.ai chat, which ignores local MCP servers and hooks.

Items are numbered in the order they should be built:

1. [Install the story map plugin in Claude Code](#1-install-the-story-map-plugin-in-claude-code) (ESM-200)
2. [Release the plugin with each package version](#2-release-the-plugin-with-each-package-version) (ESM-206)
3. [Check the map automatically while Claude works](#3-check-the-map-automatically-while-claude-works) (ESM-203)
4. [Start a story with one command](#4-start-a-story-with-one-command) (ESM-204)
5. [Fill in a pull request's story sections with one command](#5-fill-in-a-pull-requests-story-sections-with-one-command) (ESM-205)
6. [List the plugin in Claude's plugin directory](#6-list-the-plugin-in-claudes-plugin-directory) (ESM-207)

Before ESM-203 and ESM-205 start, measure how often agents miss these steps today, as [decision F](#decisions-to-make) proposes. If it is rare, those two stories can move out of the release.

## What it builds on

Merged or shipped:

- **ESM-116**, [Serve the CLI over MCP](0.8.0-agents-and-adoption.md#1-serve-the-cli-over-mcp): the plugin starts this server. Its tools, safeguards and `--read-only` mode do not change.
- **ESM-117**, [Install a story map skill](0.8.0-agents-and-adoption.md#2-install-a-story-map-skill), and **ESM-152**, [Carry the planning rules in the skill](host-planning-guidance.md#6-carry-the-planning-rules-in-the-skill): the plugin's skill is generated from the same `templates/SKILL.md`, so the three copies of the rules come from one template.
- **ESM-106**, [Claim stories](native-cli.md#6-claim-stories), and **ESM-126**, [Write agent briefs from the command line](agent-briefs.md#4-write-briefs-from-the-command-line): `/story-map:start` runs these in order.
- **ESM-145**, [Record the tokens used to deliver a story](token-usage.md#plan-record-the-tokens-used-to-deliver-a-story), and **ESM-163**, [Check pull requests in CI](rules-as-checks.md#6-check-pull-requests-in-ci): `/story-map:pr` and the pull request hook reuse `story-map tokens` and `pr-check`.
- **ESM-167**, [Report the state of each set-up part](upgrade-review.md#2-report-the-state-of-each-part): the upgrade review keeps reporting the host's own `AGENTS.md` section and skill. The plugin does not replace them.

Planned, and overlapping:

- **ESM-209**, [Add, rename and move releases from the command line](visual-slice-editing.md#1-add-rename-and-move-releases-from-the-command-line): this plan renumbered 0.9.0 and 0.9.1 to 0.10.0 and 0.10.1 by hand. Nothing here depends on it.

## 1. Install the story map plugin in Claude Code

ESM-200. A host installs the plugin with two commands, `/plugin marketplace add duncan-m/auto-story-map` and `/plugin install story-map@auto-story-map`, and Claude Code then has the story map skill and the MCP tools in that repository.

The plugin lives in this repository:

```text
.claude-plugin/marketplace.json     lists the plugin, for installs from this repository
plugins/story-map/
  .claude-plugin/plugin.json        name, version, licence AGPL-3.0-only
  package.json, package-lock.json   pins auto-story-map and @modelcontextprotocol/sdk
  skills/story-map/SKILL.md         generated from templates/SKILL.md
  scripts/mcp.js                    starts story-map mcp for the project
  README.md, LICENSE
```

Claude Code installs the plugin's own `package.json` dependencies into its copy of the plugin, from the lockfile, when the plugin is installed or updated. So the MCP server needs nothing in the host's `package.json`. `scripts/mcp.js` runs as `node ${CLAUDE_PLUGIN_ROOT}/scripts/mcp.js` and calls `createStoryMapMcpServer` with the project directory as its root, so every path stays inside the host repository, as it does today.

Done when:

- the two commands install the plugin in a host with no `auto-story-map` dependency, and `list_stories` answers there,
- a test checks the plugin's skill matches `templates/SKILL.md`, and fails when one changes without the other,
- CI runs `claude plugin validate plugins/story-map`, and a test checks the npm package's `files` leave the plugin out.

Not included: hooks, commands and the directory, which follow.

## 2. Release the plugin with each package version

ESM-206. The plugin pins one exact package version, so each npm release also releases the plugin.

The lockfile needs the published version and its integrity hash, so the plugin's version and pin are raised after `npm publish`, as the last step of the release. Between the publish and that bump, the plugin is one version behind on `main`. So the CI check warns, without failing, while the pin is behind the root `package.json` version. It fails only when the pin names a version that is not published, or is ahead of the package.

Done when: the release steps in the engineering overview include the plugin bump, and CI warns about a plugin that has fallen behind the package without failing unrelated pull requests.

Not included: updating installs. Claude Code leaves auto-update off for third-party marketplaces, so the README tells hosts how to update.

## 3. Check the map automatically while Claude works

ESM-203. Two hooks run the checks at the moment they matter:

- **After a map edit.** A `PostToolUse` hook on the edit tools runs `validate` when the edited file is the map, and returns any error to Claude straight away.
- **Before a pull request.** A `PreToolUse` hook on `Bash` runs `pr-check origin/<base>` when the command opens a pull request, such as `gh pr create`, and stops the command with the reason when it fails. When the command passes the description with `--body-file`, the hook passes the same file, so the **Tokens used** and **Review** checks run too. Otherwise it checks only the map rules, and CI checks the description.

Each hook is a file in the plugin, run as `node ${CLAUDE_PLUGIN_ROOT}/scripts/hooks/<name>.js`, using the plugin's installed package. The hooks never install anything or reach the network, apart from what `pr-check` already reads from Git.

Done when: an invalid map edit is reported in the same turn, a pull request whose map changes or `--body-file` description would fail `pr-check` is stopped with the reason, and both hooks do nothing in a repository without a map.

Not included: checks on `git push`, which CI already runs.

## 4. Start a story with one command

ESM-204. `/story-map:start <ID>` is a command in the plugin's skills. It claims the story with `claim_story`, or says who holds it and stops. It then loads the story's brief with `get_brief` and reads each plan section in its `sources`, so Claude starts with the scope, prerequisites and open decisions before it writes code.

When the team does not use claims, the command skips the claim and says so.

Done when: one command claims the story or reports the holder, and the session has the brief and plan before the first edit.

Not included: writing the plan, which stays with the person and agent.

## 5. Fill in a pull request's story sections with one command

ESM-205. `/story-map:pr` fills in the parts of the pull request description that come from the map:

- **Story map changes**, from `story-map diff origin/<base>`,
- **Tokens used**, from `story-map tokens --format markdown <ID>` for each story the branch marks merged, or a line saying why there is no count,
- what `pr-check` would fail, with the description as its `--body-file`.

It leaves the other sections, such as **What changes** and **Review**, for the agent and person to write.

Done when: on a branch that marks a story merged, the command writes both sections and `pr-check` passes on the result.

Not included: running the code review, or opening the pull request.

## 6. List the plugin in Claude's plugin directory

ESM-207. A person submits the plugin to Claude's plugin directory, at `claude.ai/directory/manage`, so teams can find it there as well as from this repository.

Submitting needs a paid Claude plan, and the repository must be public, which it is. Before submitting:

- the plugin passes Anthropic's pre-submission checklist, including a `LICENSE` or `license` in `plugin.json`, no `.DS_Store`, readable source and file size limits,
- its README says everything the plugin runs, sends and fetches: the npm packages it installs, and the Git remote that claims and evidence read, as the commands already do,
- it lists at least three example prompts, which the directory policy asks for.

Each version of a plugin that installs npm packages is held for an Anthropic reviewer before it goes live, so a directory release lags the npm release.

Done when: the plugin is submitted, and the README and checklist items above are in place.

Not included: a hosted MCP connector for claude.ai chat, in [Not now](#not-now).

## UI mockup

No mockup: the plugin adds no board UI. Its commands and hooks print text in Claude Code.

## Architecture decisions

Proposal, not yet agreed. The plugin is a new package that hosts install, so it is a consequential decision and a person agrees it before ESM-200 goes `in-progress`.

- **Where it runs.** In Claude Code on the developer's computer, and in Cowork sessions that run there. The plugin is a folder in this repository, distributed from this repository's marketplace and later the directory. It runs the existing package, installed into the plugin's own copy, and adds no service.
- **Data and contracts.**
  - *Hosts* get a second way to receive the rules, beside `AGENTS.md` and the skill from `init --skill`. The repository's own files stay the source for CI and other agents. The plugin's skill defers to them when both are present.
  - *The MCP tools* do not change. The plugin is a new consumer of `createStoryMapMcpServer` from `auto-story-map/mcp`, so that export becomes harder to change.
  - *`plugin.json` and `marketplace.json`* are new files that Claude Code reads. Their format is Anthropic's, not ours.
  - *The release* gains a step after `npm publish`, in ESM-206.
- **Boundaries.** The hooks run commands on the developer's computer whenever Claude edits the map or opens a pull request. They run only files in the plugin, with argument arrays, and install nothing at run time. **Source checks stay inside the repository** and **Git arguments are not shell input** apply unchanged. The plugin reaches npm only when Claude Code installs it, and the Git remote only where the commands already do.
- **Reversibility.** Hosts uninstall the plugin with one command, and nothing in their repository changes. Removing the plugin from this repository stops new installs, and a directory listing can be withdrawn. The hard part to undo is the `auto-story-map/mcp` export, which the plugin now depends on.
- **Alternative considered.** Run the host's own installed package, `npx --no-install story-map`, as `story-map mcp` does today. That matches the version the host's CI runs, but needs the package and MCP SDK in every host, and the directory's checklist asks that a plugin runs only what is inside its folder. See [decision A](#decisions-to-make).
- **Who agreed it:** not yet.
- **Revisit if** the directory refuses plugins that install npm packages, or hosts report the plugin's version disagreeing with their CI.

## Decisions to make

| Question | Proposal |
| --- | --- |
| A. Which copy of the package does the plugin run? | Its own pinned copy. When the host also has `auto-story-map` installed at another version, the hooks and MCP server say so, naming both versions, because the host's CI is what decides. |
| B. Which job does ESM-207 serve? | Add a draft job for the Solo Builder, finding and installing the tools for their agent, marked `draft: true` for a person to confirm. Until then the story names the persona only. |
| C. Should the pull request hook stop the command, or only warn? | Stop it, with the `pr-check` output as the reason, because CI would fail the pull request anyway. |
| D. How does a host whose map is not at `product/story-map.yaml` use the plugin? | Read `settings` and the map path the same way the CLI does, and document how to pass `--map` to the MCP server. |
| E. Who submits the plugin to the directory? | The repository owner, from their own paid account, once ESM-200 to ESM-206 are merged. |
| F. Is the problem big enough for ESM-203 and ESM-205? | Measure the last 30 merged pull requests first: CI failures from `validate` and `pr-check`, missing **Tokens used** or **Story map changes** sections, and stories started without a claim. Record the numbers in the release impact. |

## Not now

- **A hosted MCP connector for claude.ai chat and mobile.** It is the only way to reach chat, but it needs a GitHub App, OAuth, edits as pull requests, a privacy policy and a service to run. It is its own architecture decision, for when people outside the repository ask to use the map from chat.
- **A desktop extension (`.mcpb`).** The directory no longer accepts them, and a plugin can carry a local MCP server instead.
- **A map-keeper subagent** that checks a branch against the map and suggests status changes. It overlaps the scheduled audit (ESM-109), so it waits for that.
- **The same hooks for other agents,** such as Codex or Cursor. They keep `AGENTS.md` and CI.

## Effort and release fit

| Story | Points |
| --- | --- |
| ESM-200: Install the story map plugin in Claude Code | not agreed |
| ESM-206: Release the plugin with each package version | not agreed |
| ESM-203: Check the map automatically while Claude works | not agreed |
| ESM-204: Start a story with one command | not agreed |
| ESM-205: Fill in a pull request's story sections with one command | not agreed |
| ESM-207: List the plugin in Claude's plugin directory | not agreed |
| **Total** | **not agreed** |

ESM-200 and ESM-206 are the smallest useful release. ESM-203 and ESM-205 depend on decision F and can move to a later release on their own. ESM-207 waits for a person to submit it, so it can follow after the rest have shipped.
