# Plan: Confirm a release's drafted impact in one step

Status: shipped. Released in 0.8.4. The work is ESM-196 in the **0.8.2: Map versions, steps and audit** release of the map. Its estimate, 2 points, was agreed by Duncan Malcolm, the repository owner, in chat on 30 November 2026.

Agents draft each release's expected impact, and only a person confirms it. Today `story-map confirm` takes one impact item at a time, and asks the person to type the release ID back for each one. Confirming the eight drafted items in 0.8.1 to 0.8.4 took eight commands, with the ID typed eight times, and the person never saw a release's items side by side before approving them. This story lets the person read a release's summary, notes and every drafted impact item together, and confirm them all with one typed-back ID.

Items are numbered in the order they should be built:

1. [Confirm a release's drafted impact in one step](#1-confirm-a-releases-drafted-impact-in-one-step) (ESM-196)

## What it builds on

Merged or shipped:

- **ESM-110**, [Confirm drafts from the command line](local-triage.md#1-confirm-drafts-from-the-command-line): the `confirm` command, its dry run, the terminal check on `--write`, the typed-back ID and `proposeDraftConfirmation` in `src/edit.ts`. `--all-in <persona ID>` already confirms several drafted jobs after one typed-back ID, and this story does the same for a release's impact.
- **ESM-162**, [Show the map changes only a person should make](rules-as-checks.md#5-show-the-changes-only-a-person-should-make): `story-map diff` already lists each confirmed impact item under **Needs a person**, one line per item, so it needs no change.
- **ESM-163**, [Check pull requests for map rules in CI](rules-as-checks.md#6-check-pull-requests-in-ci): `pr-check` already fails a PR whose agent-written commits confirm drafts without `map-approved`, whichever command removed `draft`.
- **ESM-116**, [Serve the CLI over MCP](0.8.0-agents-and-adoption.md#1-serve-the-cli-over-mcp): the MCP server has no tool that confirms drafts, and its test checks that. It stays that way.
- **ESM-197**, [Approve map changes in chat](../story-map.md#approve-changes-in-chat): an agent may add `map-approved` only after the owner approves each Needs a person change in chat. Agents still never confirm a draft themselves.

Planned, and overlapping: none. ESM-114 compares map versions and ESM-109 audits the map, but neither touches `confirm` or drafted impact.

## 1. Confirm a release's drafted impact in one step

ESM-196. `story-map confirm <release ID> --impact all` confirms every drafted impact item of one release after the person types the release ID back once.
`--impact <n>` keeps working as it does today.

**What the person sees.** The dry run prints the release as the release panel shows it, then the drafts, then the diff:

```text
Release v0-8-2 (0.8.2: Map versions, steps and audit)
  Summary: Earlier versions of the map can be read, compared and viewed on the board, …
  Notes (not drafts, and not changed):
    Split from the original 0.7.6. …

Confirms these 3 drafts:

Impact 1 of v0-8-2 (0.8.2: Map versions, steps and audit): Map changes that are missing from feature PRs
  Expected: Found by the weekly audit and proposed in a PR
  Solves: The map drifting from the code when a PR forgets to update it

Impact 2 of v0-8-2 …
Impact 3 of v0-8-2 …

<line diff and story-map diff summary, as today>
```

- **Summary and notes are context.** They are printed so the person reads what the impact is for, labelled as not drafts, and are never changed. Each line is escaped as other map text is, because an agent may have written it.
- **Each draft keeps its number**, so the person can confirm one item with `--impact <n>` instead when they disagree with another. Confirmed items in the same release are left out of the list.
- **`--write`** prints the same, then asks `Type v0-8-2 to confirm:` once, and removes every listed `draft: true` line only on an exact match. A wrong ID writes nothing and exits 1. Only the `draft: true` lines change, and comments stay.
- **Without a terminal**, `--write` still refuses before it reads the map, with the message it gives today, and exits 1. There is still no option that skips the prompt, so an agent can only run the dry run.
- **A release with no drafted impact**, including one with no impact items at all, prints “Nothing to confirm: v0-8-2 has no drafted impact.” and exits 0, as `--all-in` does for a persona with no drafted jobs. With `--write` it asks nothing and writes nothing.
- **An unknown release** is refused with exit 1 and the closest release IDs, as today.
- **Any other `--impact` value that is not a number**, such as `ALL` or `x`, is a usage error, exit 2, whose message now names both forms: “--impact must be the item's number in the release's impact list, from 1, or all”. A number out of range, such as `0`, is still refused with exit 1, as today.
- **`--format json`** prints the same shape as today: `written`, `valid`, `changed`, `drafts`, which lists every drafted item, each with `kind: "impact"`, `release`, `position` and `item`, then `lineDiff`, `diff`, `summary`, `check` and `newIssues`. The top-level `summary` stays the diff summary. It adds `release` with the release's `id`, `title`, `summary` and `notes`, where `release.summary` is the release's own summary, for a script that shows the context. It never writes, and `--write` with `--format json` stays a usage error.
- **In `story-map diff`** and `pr-check`, nothing changes. The PR lists one **Needs a person** line per confirmed item, each ending “confirmed drafted impact “<metric>”” with the `draft-confirmed` rule, so a reviewer still sees each item that was approved. `pr-check` still needs `map-approved` when commits written with an agent change the map.
- **The MCP server** does not expose `confirm`, and still does not. Its instructions already say only a person confirms drafts.
- **The Actions tab and `story-map actions`** keep suggesting one `--impact <n>` command per drafted item. See decision B.

**In code**, `StoryMapDraftTarget` gains `{ allImpactOf: string }`, alongside `{ allJobsOf: string }`, and `proposeDraftConfirmation` loops over the release's impact items as it does over a persona's jobs. The parser maps `--impact all` to it. The help for `confirm`, the usage line in `src/cli.ts` and [Confirm a draft](../story-map.md#confirm-a-draft) gain the new form, with `story-map confirm v0-7-6 --impact all` as the example.

**Tests**, in `test/confirm.test.mjs` on its own small map, with a second release that has two drafted items and one confirmed one:

- `ESM-196: --impact all shows the release's summary, notes and every drafted impact item, and writes nothing`
- `ESM-196: --impact all removes only the draft lines of the release's impact and keeps comments`
- `ESM-196: --impact all leaves confirmed items, other releases and the notes unchanged`
- `ESM-196: --impact all with --write refuses without a terminal and writes nothing`
- `ESM-196: --impact all confirms only after the exact release ID is typed back once`
- `ESM-196: a release with no drafted impact has nothing to confirm and exits 0`
- `ESM-196: an unknown release and an --impact that is neither a number nor all are refused`
- `ESM-196: the JSON dry run lists every drafted item with the release's summary and notes`
- `ESM-196: story-map diff lists each item --impact all confirms under Needs a person`

The existing `ESM-110:` tests keep passing unchanged, which shows `--impact <n>`, `--all-in` and the JSON shape still work. The existing MCP test that no tool confirms drafts keeps passing.

Done when one command clears a release's drafted impact after one typed-back ID, its diff lists each item, and `npm run validate`, `npm run lint` and `npm test` pass.

## UI mockup

There is no mockup: this story changes only the `confirm` command's text and JSON output, and no board UI.

## Architecture decisions

- **Where it runs:** inside the existing `story-map confirm` command and `proposeDraftConfirmation` in `src/edit.ts`. No new command, service or file.
- **Data and contracts:** the saved map format does not change: `--impact all` removes the same `draft: true` lines that `--impact <n>` removes. Downstream, `story-map diff`, `pr-check`, the board and the history read the result as they do today. Two contracts widen, and both are additive. Together they are a **proposal for the owner to agree** before the story goes `in-progress`:
  - The exported type `StoryMapDraftTarget` gains a fourth form, `{ allImpactOf: string }`. Code that builds targets keeps working. Code that switches over every form of the union, which no known consumer does, would need a branch for it. The alternative was to accept `impact: "all"` in the existing `{ release, impact }` form, which changes the type of a field callers already read; a separate form mirrors `allJobsOf` and is clearer. Revisit if a third “all of” form is needed, when one `{ all: … }` form may read better.
  - The `confirm` JSON output gains a top-level `release` object when the target is a release. Scripts that read the existing fields are unaffected.
- **Boundaries:** it keeps the one boundary this command exists for: only a person at a terminal can confirm a draft. `--write` still refuses without a terminal, has no skip option, and the MCP server still has no confirm tool. Confirming several items at once makes one approval cover more, so the dry run shows every item, the summary and the notes first, and `diff` still lists each confirmed item for the reviewer and for `pr-check`.
- **Reversibility:** revert the change. Maps confirmed with it look the same as maps confirmed one item at a time, so nothing that depends on them changes, and anyone who used `--impact all` goes back to `--impact <n>`.

**Kept out: making a release's summary and notes confirmable.** They have no `draft` flag today. Adding one would add a field to the saved format, and change the validator, the board's Draft labels, `diff` and `pr-check`. That is a consequential decision that needs its own agreed architecture decision and story first. This story shows the summary and notes as context only.

## Decisions to make

| Question | Proposal |
| --- | --- |
| A. Should `--impact all` on a release with no drafts exit 0 or 1? | Exit 0 with “Nothing to confirm”, as `--all-in` does, so a person running it after a colleague has confirmed them is not told it failed. |
| B. Should `story-map actions` and the Actions tab suggest `--impact all` when a release has more than one drafted item? | Not in this story: they list one action per draft, and changing them changes board copy. Propose it as a follow-up once `--impact all` has been used. |
| C. Agree the two additive contract changes in **Architecture decisions**: the `{ allImpactOf }` target and the JSON `release` object. | Agree both, so the story can go `in-progress`. |
| D. Agree the estimate. | Agreed: 2 points, by the owner in chat on 30 November 2026. |

## Not now

- **Confirming a release's summary and notes.** Needs a saved-format field and its own decision, as above.
- **Confirming every draft in a release in one go**, such as jobs of personas its stories serve. Jobs belong to personas, not releases, and `--all-in <persona ID>` already covers them.
- **Choosing some items**, such as `--impact 1,3`. A person who disagrees with one item confirms the others one at a time, or edits the draft first. Add it if that turns out to be common.
- **Confirming several releases at once**, such as every release in 0.8. Each release has its own plan and notes, so one typed-back ID per release keeps each approval readable.
- **Confirming from the board.** The board cannot edit notes or impact, and keeping confirmation at a terminal is what keeps it out of agents' reach.

## Effort and release fit

| Story | Points |
| --- | --- |
| ESM-196: Confirm a release's drafted impact in one step | 2 |
| **Total** | **2** |

ESM-110 was 3 points: it built the `confirm` command from nothing, with three kinds of draft, `--all-in`, the terminal check, the typed-back ID, JSON output, the guide section and its tests. ESM-196 reuses all of that. The new work is one more target form that loops over a release's impact as `--all-in` loops over jobs, the release summary and notes in the dry run, the JSON `release` object, the help and guide text, and nine tests. That is more than a 1-point change, because it touches a public type, adds output that must escape agent-written text, and needs the refusal paths tested again, but clearly less than ESM-110. The owner agrees the estimate in chat before it goes in the map.

The story fits 0.8.2, which already names it in its notes. It depends on no other 0.8.2 story, so it can move to another release without affecting them.
