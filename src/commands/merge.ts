import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve as resolvePath, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { mergeStoryMaps } from "../merge.js";
import { ArgumentError, count, defineCommand, escapeText, optionValue } from "./shared.js";

/** The name Git knows the driver by, in `merge=story-map` and `merge.story-map.driver`. */
export const mergeDriverName = "story-map";
/**
 * Git runs merge drivers from the repository's top level, where `npx` may not find the package,
 * such as when it is installed in a subfolder. So the driver runs this installed CLI by its path.
 * Git config is per clone, so the absolute path never leaves the machine.
 */
function defaultCommand() {
  const cli = fileURLToPath(new URL("../cli.js", import.meta.url));
  if (/["$`\\]/.test(cli)) throw new ArgumentError("the story-map path has a character a Git command cannot quote, so pass --command");
  return `node "${cli}"`;
}

function git(args: string[], cwd = process.cwd()) {
  return spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

/**
 * Merges three files, writing the result over `ours`. Uses the story-by-story merge, or
 * `git merge-file` when the map is not in a shape it can split. Returns the conflicts left.
 */
async function mergeFiles(base: string, ours: string, theirs: string, markerSize: number): Promise<number> {
  const [baseText, oursText, theirsText] = await Promise.all([base, ours, theirs].map(path => readFile(path, "utf8")));
  let merged: ReturnType<typeof mergeStoryMaps> = null;
  try {
    merged = mergeStoryMaps(baseText, oursText, theirsText, { markerSize });
  } catch (error) {
    // A merge must never be lost to a bug here: fall back to Git's own line merge.
    console.error(`story-map: merged line by line, as the story merge failed: ${escapeText(error instanceof Error ? error.message : String(error))}`);
  }
  if (merged) {
    await writeFile(ours, merged.source);
    return merged.conflicts;
  }
  const result = git(["merge-file", `--marker-size=${markerSize}`, "-L", "ours", "-L", "base", "-L", "theirs", ours, base, theirs]);
  if (result.error || result.status === null || result.status < 0 || result.status > 127) {
    throw new Error(`git merge-file failed: ${result.error?.message ?? result.stderr.trim()}`);
  }
  return result.status;
}

interface DriverOptions {
  install: false;
  base: string;
  ours: string;
  theirs: string;
  markerSize: number;
  path?: string;
}

interface InstallOptions {
  install: true;
  map: string;
  command: string;
}

/** Writes the `.gitattributes` line and this clone's Git config for the driver. */
async function install(options: InstallOptions) {
  const top = git(["rev-parse", "--show-toplevel"]);
  if (top.status !== 0) {
    console.error("story-map: merge-driver --install needs a Git repository");
    process.exitCode = 2;
    return;
  }
  const root = top.stdout.trim();
  // Both sides resolved, so a checkout reached through a symbolic link still gives a path inside the root.
  const pattern = relative(await realpath(root), resolvePath(await realpath(process.cwd()), options.map)).split(sep).join("/");
  if (pattern.startsWith("../")) {
    console.error(`story-map: ${escapeText(options.map)} is outside the repository`);
    process.exitCode = 2;
    return;
  }
  const attributesPath = join(root, ".gitattributes");
  const attributes = await readFile(attributesPath, "utf8").catch(() => "");
  const line = `${pattern} merge=${mergeDriverName}`;
  const present = attributes.split("\n").some(existing => existing.trim().split(/\s+/)[0] === pattern && existing.includes(`merge=${mergeDriverName}`));
  if (present) {
    console.log(`.gitattributes already merges ${escapeText(pattern)} with the story map driver.`);
  } else {
    await writeFile(attributesPath, `${attributes}${attributes && !attributes.endsWith("\n") ? "\n" : ""}${line}\n`);
    console.log(`Added to .gitattributes: ${escapeText(line)}\nCommit it, so every clone uses the driver once it is configured.`);
  }
  const driver = `${options.command} merge-driver %O %A %B %L`;
  for (const [key, value] of [[`merge.${mergeDriverName}.name`, "Auto Story Map: merge the story map story by story"], [`merge.${mergeDriverName}.driver`, driver]]) {
    const result = git(["config", key, value], root);
    if (result.status !== 0) {
      console.error(`story-map: git config ${key} failed: ${escapeText(result.stderr.trim())}`);
      process.exitCode = 1;
      return;
    }
  }
  console.log(`Set merge.${mergeDriverName}.driver in this clone's Git config: ${escapeText(driver)}\nRun this once in each clone. git fetch && git merge origin/main, or a rebase, then merges the map story by story.`);
}

/** Reads merge-driver's options and files. Returns null for an unknown option. */
function readDriverArgs(rest: string[]) {
  const read = { installing: false, map: "product/story-map.yaml", command: undefined as string | undefined, positional: [] as string[] };
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index];
    const name = arg.split("=")[0];
    if (arg === "--install") {
      read.installing = true;
    } else if (name === "--map" || name === "--command") {
      const [value, next] = optionValue(rest, index, name);
      index = next;
      read[name === "--map" ? "map" : "command"] = value;
    } else if (arg.startsWith("-")) {
      return null;
    } else {
      read.positional.push(arg);
    }
  }
  return read;
}

export const mergeDriver = defineCommand({
  parse(rest: string[]): DriverOptions | InstallOptions | null {
    const read = readDriverArgs(rest);
    if (!read) return null;
    const { installing, map, command, positional } = read;
    if (installing) {
      if (positional.length) return null;
      if (/\s/.test(map)) throw new ArgumentError("--map cannot contain spaces, which .gitattributes cannot match");
      return { install: true, map, command: command ?? defaultCommand() };
    }
    if (positional.length < 3) return null;
    // A path with spaces arrives as several arguments.
    const [base, ours, theirs, size, ...pathParts] = positional;
    const path = pathParts.length ? pathParts.join(" ") : undefined;
    const markerSize = size === undefined ? 7 : Number(size);
    if (!Number.isInteger(markerSize) || markerSize < 1 || markerSize > 100) throw new ArgumentError(`the marker size must be a whole number from 1 to 100, not ${size}`);
    return { install: false, base, ours, theirs, markerSize, path };
  },

  async run(options) {
    if (options.install) {
      await install(options);
      return;
    }
    let conflicts: number;
    try {
      conflicts = await mergeFiles(options.base, options.ours, options.theirs, options.markerSize);
    } catch (error) {
      // Git keeps whatever is in <ours> when a driver fails, so never leave it holding only our side.
      const marker = options.markerSize;
      const [ours, theirs] = await Promise.all([readFile(options.ours, "utf8"), readFile(options.theirs, "utf8")]);
      const line = (text: string) => (text.endsWith("\n") || !text ? text : `${text}\n`);
      await writeFile(options.ours, `${"<".repeat(marker)} ours\n${line(ours)}${"=".repeat(marker)}\n${line(theirs)}${">".repeat(marker)} theirs\n`);
      console.error(`story-map: could not merge, so the whole file is marked as a conflict: ${escapeText(error instanceof Error ? error.message : String(error))}`);
      process.exitCode = 1;
      return;
    }
    if (conflicts) {
      console.error(`story-map: ${count(conflicts, "conflict", "conflicts")} in ${escapeText(options.path ?? "the story map")}, where both sides changed the same field of a story differently`);
      process.exitCode = 1;
    }
  },
});

interface ResolveOptions {
  file: string;
}

/** The blob of each stage of an unmerged path: 1 is the base, 2 ours and 3 theirs. */
function unmergedStages(file: string): Map<number, string> {
  const listed = git(["ls-files", "-u", "-z", "--", file]);
  const stages = new Map<number, string>();
  for (const entry of listed.stdout.split("\0").filter(Boolean)) {
    const [mode, blob, stage] = entry.split("\t")[0].split(" ");
    if (mode && blob && stage) stages.set(Number(stage), blob);
  }
  return stages;
}

export const resolve = defineCommand({
  parse(rest: string[]): ResolveOptions | null {
    if (rest.length !== 1 || rest[0].startsWith("-")) return null;
    return { file: rest[0] };
  },

  async run(options) {
    const stages = unmergedStages(options.file);
    if (!stages.size) {
      console.error(`story-map: Git has no conflict in progress for ${escapeText(options.file)}. Run resolve during a merge or rebase that stopped on it.`);
      process.exitCode = 2;
      return;
    }
    if (!stages.has(2) || !stages.has(3)) {
      console.error(`story-map: one side deleted ${escapeText(options.file)}, so there is no story map to merge. Resolve it with git.`);
      process.exitCode = 1;
      return;
    }
    const folder = await mkdtemp(join(tmpdir(), "story-map-resolve-"));
    try {
      const paths = { base: join(folder, "base.yaml"), ours: join(folder, "ours.yaml"), theirs: join(folder, "theirs.yaml") };
      for (const [stage, path] of [[1, paths.base], [2, paths.ours], [3, paths.theirs]] as const) {
        const blob = stages.get(stage);
        const shown = blob ? git(["cat-file", "blob", blob]) : undefined;
        if (shown && shown.status !== 0) throw new Error(`git cat-file failed: ${shown.stderr.trim()}`);
        await writeFile(path, shown?.stdout ?? "");
      }
      const conflicts = await mergeFiles(paths.base, paths.ours, paths.theirs, 7);
      await writeFile(options.file, await readFile(paths.ours, "utf8"));
      if (conflicts) {
        console.error(`${escapeText(options.file)}: merged story by story, with ${count(conflicts, "conflict", "conflicts")} left where both sides changed the same field. Edit the marked lines, then git add it.`);
        process.exitCode = 1;
      } else {
        console.log(`${escapeText(options.file)}: merged story by story with no conflicts. Check it with story-map validate, then git add it.`);
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  },
});
