import { historySnapshotChoices, historySnapshotsMaxItems, type StoryMapHistorySnapshots } from "../history.js";
import { buildStoryMapHistory, StoryMapHistoryError } from "../history-git.js";
import { ArgumentError, defineCommand, optionValue, writeOutput } from "./shared.js";

/** Warns about versions of the map that history could not read. They do not fail the build. */
function warnSkipped(result: Awaited<ReturnType<typeof buildStoryMapHistory>>) {
  if (!result.skippedCount) return;
  const shown = (result.skipped ?? []).slice(0, 3);
  const versions = result.skippedCount === 1 ? "1 version" : `${result.skippedCount} versions`;
  console.error(`warning: skipped ${versions} of the map that could not be read, so changes made in ${result.skippedCount === 1 ? "it are" : "them are"} missing:`);
  for (const version of shown) console.error(`  ${version.commit.slice(0, 12)}: ${version.reason}`);
  if (result.skippedCount > shown.length) console.error(`  and ${result.skippedCount - shown.length} more, listed in the file's skipped field`);
}

/** Warns when the file keeps fewer named versions' maps than there are. */
function warnSnapshots(result: Awaited<ReturnType<typeof buildStoryMapHistory>>) {
  if (!result.snapshotsSkipped) return;
  const older = result.snapshotsSkipped === 1 ? "1 older named version" : `${result.snapshotsSkipped} older named versions`;
  console.error(`warning: kept the newest ${historySnapshotsMaxItems} named versions' maps and skipped ${older}, so the board's Version picker leaves ${result.snapshotsSkipped === 1 ? "it" : "them"} out. The CLI still reads every version with --at.`);
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The scope changes the history found, and where it starts, such as “Known from 20 Nov 2026, 10:12 UTC”. */
export function scopeSummary(result: Pick<Awaited<ReturnType<typeof buildStoryMapHistory>>, "scopeEvents" | "firstVersion">) {
  const events = result.scopeEvents ?? [];
  const of = (type: string) => events.filter(event => event.type === type).length;
  const parts = [
    count(of("estimate"), "estimate change", "estimate changes"),
    count(of("release"), "release move", "release moves"),
    count(of("cut"), "cut", "cuts"),
    ...(of("reinstated") ? [count(of("reinstated"), "reinstatement", "reinstatements")] : []),
  ];
  const listed = `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  const stories = new Set(events.map(event => event.storyId)).size;
  const start = result.firstVersion
    ? ` Known from ${new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }).format(new Date(result.firstVersion.at)).replace(",", "")} UTC.`
    : " No version of the map could be read.";
  return `Scope changes: ${listed}${stories ? `, to ${count(stories, "story", "stories")}` : ""}.${start}`;
}

export default defineCommand({
  parse(rest: string[]) {
    const options = { map: "product/story-map.yaml", ref: "HEAD", out: undefined as string | undefined, allowShallow: false, botNames: [] as string[], snapshots: "none" as StoryMapHistorySnapshots };
    for (let index = 0; index < rest.length; index++) {
      const arg = rest[index];
      const name = arg.split("=")[0];
      if (name === "--map" || name === "--ref" || name === "--out") {
        const [value, next] = optionValue(rest, index, name);
        index = next;
        options[name.slice(2) as "map" | "ref" | "out"] = value;
      } else if (name === "--bot-names") {
        const [value, next] = optionValue(rest, index, name);
        index = next;
        options.botNames.push(...value.split(",").map(botName => botName.trim()).filter(Boolean));
      } else if (name === "--snapshots") {
        const [value, next] = optionValue(rest, index, name);
        index = next;
        if (!(historySnapshotChoices as readonly string[]).includes(value)) throw new ArgumentError(`--snapshots must be none or named, not ${value}`);
        options.snapshots = value as StoryMapHistorySnapshots;
      } else if (arg === "--allow-shallow") {
        options.allowShallow = true;
      } else {
        return null;
      }
    }
    return options;
  },

  async run(options) {
    try {
      const result = await buildStoryMapHistory({ map: options.map, ref: options.ref, allowShallow: options.allowShallow, botNames: options.botNames, snapshots: options.snapshots });
      warnSkipped(result);
      warnSnapshots(result);
      if (!await writeOutput(`${JSON.stringify(result, null, 2)}\n`, options.out)) return;
      const stories = new Set(result.events.map(event => event.storyId)).size;
      const named = result.changes?.length ?? 0;
      console.error(`${options.out}: ${result.events.length} changes to ${stories} stories, ${named} pull ${named === 1 ? "request or commit names" : "requests or commits name"} a story${result.complete ? "" : " (partial: shallow clone)"}`);
      console.error(scopeSummary(result));
      if (result.snapshots) console.error(`Snapshots: ${count(result.snapshots.length, "named version", "named versions")} kept for the board's Version picker.`);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = error instanceof StoryMapHistoryError ? 2 : 1;
    }
  },
});
