import { StoryMapHistoryError } from "../history-git.js";
import { defaultVersionsLimit, listStoryMapVersions, versionDate, type ListStoryMapVersionsOptions } from "../versions.js";
import { ArgumentError, count, defineCommand, escapeText, optionValue, printJson, readFormat } from "./shared.js";

const formats = ["text", "json"] as const;

interface VersionsOptions extends ListStoryMapVersionsOptions {
  map: string;
  format: (typeof formats)[number];
}

function readLimit(value: string) {
  if (!/^\d+$/.test(value) || Number(value) < 1) throw new ArgumentError(`--limit must be a whole number of at least 1, not ${value}`);
  return Number(value);
}

function readDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) throw new ArgumentError(`--since must be a date such as 2026-10-01, not ${value}`);
  return value;
}

export default defineCommand({
  parse(rest: string[]): VersionsOptions | null {
    const options: VersionsOptions = { map: "product/story-map.yaml", format: "text", botNames: [] };
    const botNames: string[] = [];
    const takes: Record<string, (value: string) => void> = {
      "--format": value => { options.format = readFormat(value, formats); },
      "--map": value => { options.map = value; },
      "--story": value => { options.story = value; },
      "--bot-names": value => { botNames.push(...value.split(",").map(botName => botName.trim()).filter(Boolean)); },
      "--limit": value => { options.limit = readLimit(value); },
      "--since": value => { options.since = readDate(value); },
    };
    for (let index = 0; index < rest.length; index++) {
      const arg = rest[index];
      const name = arg.split("=")[0];
      if (arg === "--named") {
        options.named = true;
      } else if (Object.hasOwn(takes, name)) {
        const [value, next] = optionValue(rest, index, name);
        index = next;
        takes[name](value);
      } else {
        return null;
      }
    }
    return { ...options, botNames };
  },

  async run(options) {
    let result: Awaited<ReturnType<typeof listStoryMapVersions>>;
    try {
      result = await listStoryMapVersions(options);
    } catch (error) {
      if (!(error instanceof StoryMapHistoryError)) throw error;
      console.error(`story-map: ${escapeText(error.message)}`);
      process.exitCode = 2;
      return;
    }
    if (options.format === "json") {
      printJson("versions", result);
      return;
    }
    const rows = result.versions.map(version => [
      version.tags.map(escapeText).join(", "),
      version.commit.slice(0, 7),
      versionDate(version.committedAt),
      escapeText(version.by ?? ""),
      version.pullRequest ? `#${version.pullRequest}` : "",
      escapeText(version.summary),
    ]);
    const widths = rows.reduce((max, row) => row.map((cell, index) => Math.max(max[index] ?? 0, cell.length)), [] as number[]);
    for (const row of rows) console.log(row.map((cell, index) => (index === row.length - 1 ? cell : cell.padEnd(widths[index]))).join("  ").trimEnd());
    if (!result.versions.length) console.error("No versions of the map match.");
    else console.error(`${count(result.versions.length, "version", "versions")}${result.more ? `; more with --limit, which is ${options.limit ?? defaultVersionsLimit}` : ""}`);
    if (!result.complete) console.error("warning: this is a shallow clone, so older versions are missing. Fetch the full history to list them.");
  },
});
