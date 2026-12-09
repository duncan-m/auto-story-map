# Plan: Keep the map in several files (pilot)

Status: proposed. A pilot, not yet agreed. The work is ESM-229 in the **Icebox: Hosted review ideas** release of this map, and OPS-126 in Kamili's map. Keeping stories in several files changes the saved format, so Duncan Malcolm, the repository owner, decides whether it ships. Nothing here is released.

## The problem

Kamili, a purchasing app built by several agents at once, keeps one `product/story-map.yaml` of 4,300 lines. 48 of its last 60 merged pull requests changed it, so agents working on unrelated stories keep clashing on that one file.

The question for the pilot: is one file per activity enough, or does each story need its own file? It is done when two pull requests that edit different stories in the same activity both merge cleanly, and each story's status history survives the split.

## What it builds on

Merged or shipped:

- **ESM-307**, [Show status history from Git](../story-map.md#show-status-history), and **ESM-114**, list the map's versions: both read the map at each commit. The pilot changes only how a version is read.
- **ESM-744**, [Propose map edits from the command line](../story-map.md#change-the-map-from-the-command-line): text-preserving edits, which keep every line they don't change. The pilot runs them unchanged on the assembled text.
- **ESM-112** and **ESM-156**, [Change a story from the board](../story-map.md#change-a-story-from-the-board) on the local preview and in a host: the edit server reads the map, applies an edit to its text and writes it back, refusing a save when the file changed. The pilot keeps that check.
- **ESM-106**, [Claim stories so several agents do not clash](../story-map.md#coordinate-several-agents): claims stop two agents starting one story, but not two pull requests adding stories to one file.

Planned, and overlapping:

- **ESM-211**, Collect board edits and review their Git diff before saving, and **ESM-209**, Add, rename and move releases from the command line: both write the map. Built after this, they would write through `writeStoryMapSource`.

## Where the library reads or writes the map

Every reader takes the map as one string of YAML text, and every writer saves one string. History, versions and `pr-check` also name the one path to Git.

| Where | What it does | What it assumes about one file |
| --- | --- | --- |
| `loadMapOrReport` in `commands/shared.ts`, used by `story`, `stories`, `releases`, `actions`, `evidence`, `brief`, `plan`, `tokens`, `claim`, `export`, `tests` | Reads and validates the map | Reads one path. Problems are reported as `path:line:column` in that file |
| `validate` | Reads each path and checks it | Same, and GitHub annotations point at lines of that file |
| `edit`, `add`, `release-impact`, `release-baseline`, `settings` (`commands/edit.ts`) | Applies operations to the text and writes it | Reads and writes one path. `add` appends the new story after the last one in the list |
| `confirm` | Confirms a draft and writes the map | Same |
| `claim` | Checks the ID is in the map, then writes a claim ref or file | Reads the map only. Claims are stored apart from it |
| The board's edit server (`edit-server.ts`) and `story-map preview` | Shows the map, saves panel edits, refuses a save when the file changed since the page loaded | Reads one file, writes one file, and takes the revision from its text |
| `story-map mcp` | Reads for its tools, writes from `propose_edit` | Same as `edit` |
| `history` (`history-git.ts`) | Walks first-parent commits that touched the map, reads it at each with `git show <sha>:<path>`, and records each story's changes | `git log -- <path>` finds the versions, and `git show` reads one blob per commit. A merge is credited to the branch's last author of that path |
| `versions`, `--at`, and the base side of `diff` and `pr-check` (`versions.ts`) | Reads the map at a ref or date | Same as history |
| `pr-check` | Lists the PR's commits that changed the map, to find agent-written changes that need a person | `git log base..head -- <path>` |
| `evidence` | Counts a commit that only changes plans and the map as planning, not merged work | Compares each changed file with the one map path |
| `diff` | Compares the map at a ref with the working map | Reads one path on each side |
| `init`, `upgrade`, `survey` | Write or look for `product/story-map.yaml` | Name the one file in templates, CI and `AGENTS.md` |

So almost everything depends on one thing: getting the single-file text. Only Git paths, and where problems are reported, need to know there are several files.

## The prototype

A map opts in with one setting in its root file:

```yaml
settings:
  storyFiles: activity   # or story
```

The root file keeps the settings, personas, activities and releases. The stories go in a `stories/` folder beside it:

- **activity**: `stories/<activity ID>.yaml`, a list of that activity's stories, in board order.
- **story**: `stories/<story ID>.yaml`, one story's fields as a mapping.

Every reader assembles the files into the single-file text (`src/split-map.ts`), so parsing, validation, the text-preserving edits, the board, history and diff run unchanged on it. Writers split the edited text back and write only the files that changed. A map without the setting is read and written as one file, exactly as before, and its in-memory map is the same either way.

- **Reading**: `readStoryMapSource` replaces `readFile` in the commands, the edit server, the preview and MCP.
- **Writing**: `writeStoryMapSource` replaces `writeFile` for the map. It writes the root and each changed story file, and removes a story file no story uses any more.
- **Git**: `GitStoryMapReader` reads the root at a commit and, when it is split, lists the stories folder with `git ls-tree` and reads the files with one `git cat-file --batch`, caching each file version, so history reads each version of a story file once. History, versions, `pr-check` and the branch-author lookup follow the root file and the `.yaml` files in the stories folder, so a single-file map beside an unrelated `stories/` folder, such as Storybook's, is unaffected. A split version whose files cannot be joined is skipped as unreadable, with the reason.
- **Problems** in a story file are reported at that file and its own line, such as `product/stories/B-103.yaml:5:9`.
- **Converting**: `story-map split --layout activity|story|single [--write]` moves stories between one file and several. A dry run says what it would write.

Order: one file per activity keeps the order of stories within every board cell, since each cell is in one activity. One file per story orders each cell by ID. In this map, 4 of 72 cells change order. In Kamili's, 12 of 46 do. Nothing else depends on the order of the list.

## The experiment

`test/split-map.test.mjs` scripts it. A repository starts with the map in one file and gives story B-101 a status change. Then it converts the map, and branches four pull requests from the same commit, all in the **build** activity:

- two status edits, B-101 to merged and B-103 to in-progress;
- two new stories, B-106 and B-107, added with `story-map add`.

They merge one at a time with `git merge --no-ff`, as GitHub merges pull requests.

| Layout | Status edits to two stories | Two new stories in one activity |
| --- | --- | --- |
| One file | Both merge | The second clashes |
| One file per activity | Both merge | The second clashes |
| One file per story | Both merge | Both merge |

After the per-story merges, `story-map history` dates B-101's start on the day it happened in one file and its merge on the day after the split. The split commit itself records no change. A later test converts a map from one file to per-activity, to per-story and back, and history and `diff` read every version.

Status edits merge in every layout here, because Git only clashes when two changes touch the same or neighbouring lines, and the two stories' status lines are apart. What clashes in one file is adding stories: `add` appends after the last story, so every pull request that adds one edits the same place. One file per activity moves that place to the end of each activity's file, so two pull requests that add stories to one activity still clash.

### What Kamili's pull requests changed

Of Kamili's 60 most recent merged pull requests that touched the map:

- 30 added stories, 96 in all;
- 32 edited existing stories;
- 8 changed the root parts, such as release notes, and 1 changed only those.

Taking pull requests merged within five of each other as ones that were open together, 91 of 285 pairs both added stories, which clash in one file. 35 of those pairs added to the same activity, so one file per activity would still clash on them. Only 4 pairs both changed the root parts, the only clash one file per story leaves. Kamili's busiest activity, reconcile, holds 40 stories.

## Recommendation

**One file per story.** Kamili's clashes come mostly from adding stories, and one file per activity keeps 35 of the 91 clashing pairs. One file per story merges them all, keeps history, and leaves only real clashes: two pull requests that edit one story, or that give two new stories the same ID.

Whether to ship it is Duncan's decision. The pilot suggests shipping it as an opt-in setting, after the follow-ups below, and trying it in Kamili first. Single-file maps don't change.

## Trade-offs

| | One file per activity | One file per story |
| --- | --- | --- |
| **Merge clashes** | Status edits merge. Two new stories in one activity clash, and so do edits to neighbouring lines of two stories, such as adding a source to the end of one | Only edits to the same story clash. Two branches that `add` with the same next ID both create one file, and Git reports it, which is better than a silent duplicate |
| **History** | Kept across the split. Reading a version lists one folder and reads its changed files | The same. More files per version, but each version of a file is read once |
| **The board's editing** | Unchanged: it saves into the activity's file | Unchanged: it saves into the story's file. A story that moves activity stays in its file |
| **Order within a cell** | Kept | By ID. A team that orders stories by hand loses that |
| **Reading the map by hand** | 8 to 10 files for most products. An activity's file can still run to hundreds of lines | One file a story: easy to find, but 180 files in a folder |
| **Migrating** | `story-map split --layout activity --write` | `story-map split --layout story --write` |

Either way, problems are reported at the story file, and the root file still clashes when two pull requests change release notes or personas at once.

## Architecture decisions

This is a proposal. Duncan has not agreed it.

- **Where it runs**: in the library, in the CLI, the edit server and the preview. No service, store or network call is added.
- **Saved format**: adds `settings.storyFiles` and a `stories/` folder beside the map. That is a new field in a saved format, so a person agrees it before ESM-229 goes in progress. A single-file map is unchanged and stays valid.
- **Upstream and downstream**:
  - Hosts that read the file themselves, such as a host route that calls `readFile` and `getStoryMapForViewer`, would need `readStoryMapSource` for a split map. It would become a package export. The edit server and preview already use it.
  - CI that runs `validate` and `pr-check` works unchanged. A workflow that only runs on changes to `product/story-map.yaml` also needs `product/stories/**`.
  - An older version of the library reading a split map fails validation: the root has no stories, and `storyFiles` is an unknown field. It does not read a partial map.
- **Security boundaries**: story files are named from IDs and activity IDs, which the format already limits to letters, digits, `_` and `-`, so a name can't leave the folder. Two IDs that differ only in case are refused, since they'd share a file on macOS and Windows. The edit server's revision check covers every file, because the revision is taken from the assembled text.
- **Alternatives considered**:
  - One file per activity: keeps most add clashes, as above.
  - A merge driver or `.gitattributes` `merge=union` on the one file: union merges keep both sides' lines, which can corrupt YAML silently, and each clone would need the driver set up.
  - Sorting stories by ID within one file: fewer appends at one place, but two adds still clash when their IDs are next to each other.
- **How to undo it**: `story-map split --layout single --write` moves every story back into the root file. Removing the setting and the code leaves single-file maps as they were.
- **What would justify revisiting**: if teams want hand-ordered cells, add an optional `rank` field. If a folder of hundreds of files is slow to read, read only changed files from Git.

## Before it ships

The pilot covers the CLI, the edit server, the preview and MCP. These remain:

- Export `readStoryMapSource` and `writeStoryMapSource`, and say in the guide how a host route reads a split map.
- `story-map init` and `upgrade`: the CI template's `paths` filter, and `AGENTS.md` naming the stories folder.
- `survey` and the guide's first-run workflow don't know about split maps.
- A page in the guide, a changelog entry for the release, and a decision on whether `story-map split` keeps its name.
- History reads Kamili's 4,300-line map at each commit today. With 180 story files, each version is still one `git ls-tree` and one `cat-file` call, but this should be timed on Kamili's history before it ships.

Not included: changing Kamili's map. That waits for this decision.
