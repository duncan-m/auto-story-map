import { relative } from "node:path";
import { parseStoryMap } from "../schema.js";
import { convertStoryMapFiles, readStoryMapSource, splitStoryMap, storyFileLayout, storyFilesPath, withStoryFileLayout, type StoryMapLayout } from "../split-map.js";
import { defineCommand, escapeText, optionValue } from "./shared.js";

const layouts = ["activity", "story", "single"] as const;

function dryRun(source: string, map: string, layout: StoryMapLayout) {
  const folder = escapeText(relative(process.cwd(), storyFilesPath(map)) || ".");
  if (layout === "single") return `Would move every story back into ${escapeText(map)} and remove ${folder}/. Run again with --write.`;
  const files = splitStoryMap(withStoryFileLayout(source, layout), layout).files.size;
  return `Would keep settings, personas, activities and releases in ${escapeText(map)}, and write ${files} story ${files === 1 ? "file" : "files"} in ${folder}/. Run again with --write.`;
}

/**
 * `story-map split`: a pilot that converts the map between one file and several. A dry run
 * lists the files it would write; `--write` writes them. The map must be valid first.
 */
export default defineCommand({
  parse(rest: string[]) {
    let layout: StoryMapLayout | undefined;
    let write = false;
    const paths: string[] = [];
    for (let index = 0; index < rest.length; index++) {
      const arg = rest[index];
      if (arg === "--write") write = true;
      else if (arg.split("=")[0] === "--layout") {
        const [value, next] = optionValue(rest, index, "--layout");
        index = next;
        if (!(layouts as readonly string[]).includes(value)) return null;
        layout = value as StoryMapLayout;
      } else if (arg.startsWith("-")) return null;
      else paths.push(arg);
    }
    return layout && paths.length <= 1 ? { layout, write, map: paths[0] ?? "product/story-map.yaml" } : null;
  },

  async run(options) {
    try {
      const source = await readStoryMapSource(options.map);
      parseStoryMap(source);
      const from = storyFileLayout(source) ?? "single";
      if (from === options.layout) {
        console.log(`${escapeText(options.map)} already uses the ${options.layout} layout.`);
        return;
      }
      if (!options.write) {
        console.log(dryRun(source, options.map, options.layout));
        return;
      }
      const changed = await convertStoryMapFiles(options.map, options.layout);
      console.log(`Wrote the ${options.layout} layout: ${changed.length} ${changed.length === 1 ? "file" : "files"} changed.`);
    } catch (error) {
      process.exitCode = 1;
      console.error(`story-map: ${escapeText(error instanceof Error ? error.message : String(error))}`);
    }
  },
});
