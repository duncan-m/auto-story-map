import { code, diffStoryMaps, formatStoryMapDiff } from "../diff.js";
import { StoryMapHistoryError } from "../history-git.js";
import { parseStoryMap, StoryMapValidationError, type HistoricalStoryMap, type StoryMapDocument } from "../schema.js";
import { readStoryMapAt, StoryMapVersionError } from "../versions.js";
import { readStoryMapSource } from "../split-map.js";
import { defineCommand, optionValue, readFormat, report, UsageError } from "./shared.js";

/** Reads the base version leniently, since it may use an earlier format. The current map is always checked strictly. */
export async function readMapAt(ref: string, mapPath: string): Promise<HistoricalStoryMap | null> {
  try {
    return await readStoryMapAt(ref, mapPath);
  } catch (error) {
    if (error instanceof StoryMapHistoryError) throw new UsageError(error.message);
    throw new Error(`The map at ${ref} is not valid, so it cannot be compared:\n${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The note on what a lenient read left out of one side of the comparison, or undefined when it left nothing out. */
function droppedText(ref: string, dropped: HistoricalStoryMap["dropped"]) {
  const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  const parts = [
    dropped.fields && `${count(dropped.fields, "field")} the format no longer has`,
    dropped.stories && `${count(dropped.stories, "story")} that no longer ${dropped.stories === 1 ? "validates" : "validate"}${dropped.storyIds.length ? ` (${dropped.storyIds.map(code).join(", ")})` : ""}`,
  ].filter(Boolean);
  return `> The map at ${code(ref)} uses an older format, so this comparison leaves out ${parts.join(" and ")} from it.`;
}

const droppedAny = (loaded: HistoricalStoryMap | null) => loaded && (loaded.dropped.stories || loaded.dropped.fields) ? loaded.dropped : undefined;

export default defineCommand({
  parse(rest: string[]) {
    let format: "markdown" | "json" = "markdown";
    let map = "product/story-map.yaml";
    const refs: string[] = [];
    for (let index = 0; index < rest.length; index++) {
      const arg = rest[index];
      const name = arg.split("=")[0];
      if (name === "--format" || name === "--map") {
        const [value, next] = optionValue(rest, index, name);
        index = next;
        if (name === "--map") map = value;
        else format = readFormat(value, ["markdown", "json"] as const);
      } else if (arg.startsWith("-")) {
        return null;
      } else {
        refs.push(arg);
      }
    }
    return refs.length === 1 || refs.length === 2 ? { format, map, base: refs[0], head: refs[1] } : null;
  },

  async run(options) {
    let after: StoryMapDocument;
    let afterLoaded: HistoricalStoryMap | null = null;
    if (options.head === undefined) {
      try {
        after = parseStoryMap(await readStoryMapSource(options.map));
      } catch (error) {
        if (error instanceof StoryMapValidationError) {
          for (const issue of error.issues) report(options.map, issue);
        } else {
          console.error(`${options.map}: ${error instanceof Error ? error.message : String(error)}`);
        }
        process.exitCode = 1;
        return;
      }
    }
    try {
      if (options.head !== undefined) {
        // Comparing two versions: both are read leniently, and the later one must exist.
        afterLoaded = await readMapAt(options.head, options.map);
        if (!afterLoaded) throw new StoryMapVersionError(`The map did not exist at ${options.head}, so there is nothing to compare.`);
        after = afterLoaded.map;
      }
      const before = await readMapAt(options.base, options.map);
      // biome-ignore lint/style/noNonNullAssertion: after is read from the file above, or from the second ref just now.
      const result = diffStoryMaps(before?.map ?? null, after!);
      const baseDropped = droppedAny(before);
      const headDropped = droppedAny(afterLoaded);
      if (options.format === "json") {
        console.log(JSON.stringify({ ...result, ...(baseDropped ? { baseDropped } : {}), ...(headDropped ? { headDropped } : {}) }, null, 2));
        return;
      }
      let markdown = formatStoryMapDiff(result);
      const notes = [baseDropped && droppedText(options.base, baseDropped), headDropped && options.head && droppedText(options.head, headDropped)].filter(Boolean);
      if (notes.length) {
        const note = `> [!NOTE]\n${notes.join("\n>\n")}`;
        markdown = markdown.replace(/^## Story map changes\n\n/, match => `${match}${note}\n\n`);
      }
      console.log(markdown);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = error instanceof UsageError ? 2 : 1;
    }
  },
});
