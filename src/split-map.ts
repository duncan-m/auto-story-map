import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { isMap, isScalar, isSeq, parse, parseDocument, type Pair, type YAMLMap } from "yaml";

/**
 * A pilot (OPS-126 in Kamili's map, ESM-?? here): keeping a story map in several files, so
 * pull requests that edit different stories no longer clash on one file.
 *
 * A map opts in with `settings.storyFiles` in its root file. The root keeps everything but the
 * stories, and the stories go in a `stories/` folder beside it: one file per activity
 * (`stories/<activity>.yaml`, a list) or one per story (`stories/<ID>.yaml`, one mapping).
 *
 * Every reader assembles the files into the single-file text, so parsing, validation, the
 * text-preserving edits and history all run unchanged on it. A writer splits the edited text
 * back into the files, writing only the ones that changed. A map without the setting is read
 * and written as one file, exactly as before.
 */

export const storyFileLayouts = ["activity", "story"] as const;
export type StoryFileLayout = (typeof storyFileLayouts)[number];

/** The folder beside the root file that holds a split map's stories. */
export const storyFilesFolder = "stories";

/** One file in the stories folder: its name in the folder, such as `receive.yaml`, and its text. */
export interface StoryFile {
  name: string;
  text: string;
}

/** Where a line of the assembled text came from: the stories file, or undefined for the root, and its line there. */
export interface StoryMapLineOrigin {
  file?: string;
  line: number;
  /** Columns the assembly added at the start of the line. Subtract it from a column in the assembled text. */
  indent: number;
}

export interface AssembledStoryMap {
  /** The single-file text every reader parses. */
  source: string;
  /** Where a 1-based line of `source` came from. */
  origin(line: number): StoryMapLineOrigin;
}

export class StoryFilesError extends Error {}

const safeName = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** The layout the root file opts into, or undefined for a single-file map. */
export function storyFileLayout(rootSource: string): StoryFileLayout | undefined {
  // Most maps are single files, so skip the full parse when the setting cannot be there.
  if (!/^\s*storyFiles\s*:/m.test(rootSource)) return undefined;
  let data: unknown;
  try {
    data = parse(rootSource, { uniqueKeys: false });
  } catch {
    return undefined;
  }
  const value = (data as { settings?: { storyFiles?: unknown } } | null)?.settings?.storyFiles;
  return storyFileLayouts.find(layout => layout === value);
}

/** “ESM-12” before “ESM-102”: the prefix in text order, then the number. */
export function compareStoryIds(a: string, b: string) {
  const [, pa = a, na = ""] = /^(.*?)(\d*)$/.exec(a) ?? [];
  const [, pb = b, nb = ""] = /^(.*?)(\d*)$/.exec(b) ?? [];
  if (pa !== pb) return pa < pb ? -1 : 1;
  if (na.length !== nb.length) return na.length - nb.length;
  return na < nb ? -1 : na > nb ? 1 : 0;
}

const withNewline = (text: string) => text === "" || text.endsWith("\n") ? text : `${text}\n`;
const fileStem = (name: string) => name.replace(/\.yaml$/, "");

function activityOrder(rootSource: string): string[] {
  try {
    const activities = (parse(rootSource, { uniqueKeys: false }) as { activities?: unknown } | null)?.activities;
    return Array.isArray(activities) ? activities.flatMap(activity => typeof activity?.id === "string" ? [activity.id] : []) : [];
  } catch {
    return [];
  }
}

function hasStoriesKey(rootSource: string) {
  const contents = parseDocument(rootSource, { uniqueKeys: false }).contents;
  return isMap(contents) && contents.has("stories");
}

/**
 * Joins a split map's root and story files into the single-file text. Activity files follow
 * the root's activity order, then any others by name. Story files are ordered by ID, which
 * sets the order of stories within each cell of the board.
 */
export function assembleStoryMap(rootSource: string, files: readonly StoryFile[], layout: StoryFileLayout): AssembledStoryMap {
  if (hasStoriesKey(rootSource)) {
    throw new StoryFilesError(`The root file sets settings.storyFiles: ${layout} but still lists stories. Move them into ${storyFilesFolder}/, or remove the setting.`);
  }
  const yamlFiles = files.filter(file => /\.yaml$/.test(file.name));
  let ordered: StoryFile[];
  if (layout === "activity") {
    const order = activityOrder(rootSource);
    const rank = (file: StoryFile) => {
      const at = order.indexOf(fileStem(file.name));
      return at === -1 ? order.length : at;
    };
    ordered = [...yamlFiles].sort((a, b) => rank(a) - rank(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } else {
    ordered = [...yamlFiles].sort((a, b) => compareStoryIds(fileStem(a.name), fileStem(b.name)));
  }

  const root = withNewline(rootSource);
  const rootLines = root.split("\n").slice(0, -1);
  const lines: string[] = [];
  const origins: StoryMapLineOrigin[] = rootLines.map((_, index) => ({ line: index + 1, indent: 0 }));
  // The stories key has no line of its own in any file: report it against the root's last line.
  origins.push({ line: Math.max(rootLines.length, 1), indent: 0 });
  const keyIndent = layout === "activity" ? "  " : "    ";
  for (const file of ordered) {
    let first = true;
    withNewline(file.text).split("\n").slice(0, -1).forEach((line, index) => {
      let prefix = "";
      if (line.trim() !== "") {
        prefix = layout === "story" && first && !line.trimStart().startsWith("#") ? "  - " : keyIndent;
        if (prefix === "  - ") first = false;
      }
      lines.push(prefix + line);
      origins.push({ file: file.name, line: index + 1, indent: prefix.length });
    });
  }
  const source = `${root}${lines.length ? "stories:\n" : "stories: []\n"}${lines.map(line => `${line}\n`).join("")}`;
  return {
    source,
    origin: line => origins[line - 1] ?? { line, indent: 0 },
  };
}

const lineStart = (text: string, offset: number) => text.lastIndexOf("\n", offset - 1) + 1;

/** The text of a split map: its root and the files of its stories folder. */
export interface SplitStoryMap {
  root: string;
  files: Map<string, string>;
}

/**
 * Splits single-file text into the root and the story files for `layout`, keeping each
 * story's lines byte for byte apart from the indent the assembly adds. Throws
 * `StoryFilesError` when the stories cannot be split without changing them, such as a
 * flow-style list or two stories with one ID.
 */
export function splitStoryMap(source: string, layout: StoryFileLayout): SplitStoryMap {
  const document = parseDocument(source, { uniqueKeys: false });
  const contents = document.contents;
  if (!isMap(contents)) throw new StoryFilesError("The map is not a YAML mapping.");
  const pairs = contents.items as Pair[];
  const at = pairs.findIndex(pair => isScalar(pair.key) && pair.key.value === "stories");
  if (at === -1) throw new StoryFilesError("The map has no stories list.");
  const pair = pairs[at];
  const key = pair.key as { range?: [number, number, number] };
  const seq = pair.value;
  const regionStart = lineStart(source, key.range?.[0] ?? 0);
  const nextKey = pairs[at + 1]?.key as { range?: [number, number, number] } | undefined;
  const seqEnd = (seq as { range?: [number, number, number] } | null)?.range?.[1];
  const afterList = seqEnd === undefined ? source.length : (source.indexOf("\n", seqEnd - 1) + 1 || source.length);
  const regionEnd = nextKey?.range ? Math.min(lineStart(source, nextKey.range[0]), afterList) : source.length;
  const root = source.slice(0, regionStart) + source.slice(regionEnd);
  const files = new Map<string, string>();
  if (isScalar(seq) && seq.value === null) return { root, files };
  if (!isSeq(seq) || seq.flow) {
    if (isSeq(seq) && !seq.items.length) return { root, files };
    throw new StoryFilesError("Write the stories as a block list, one `- id:` item each, before splitting the map.");
  }

  const items = seq.items as YAMLMap[];
  const firstLine = source.indexOf("\n", regionStart) + 1;
  const used = new Map<string, string>();
  const parts = new Map<string, string[]>();
  // Each story starts at its dash line, taking the comment lines right above it, so a heading comment moves with its story.
  const starts = items.map((item, index) => {
    if (!isMap(item) || !item.range) throw new StoryFilesError(`Story ${index + 1} is not a mapping.`);
    if (index === 0) return firstLine;
    let start = lineStart(source, item.range[0]);
    while (start > firstLine) {
      const above = lineStart(source, start - 1);
      if (!source.slice(above, start).trimStart().startsWith("#")) break;
      start = above;
    }
    return start;
  });
  items.forEach((item, index) => {
    const name = storyFileName(item, index, layout);
    if (layout === "story") {
      // Two IDs that differ only in case would share a file on macOS and Windows.
      const clash = used.get(name.toLowerCase());
      if (clash) throw new StoryFilesError(`Stories ${clash} and ${fileStem(name)} would share one file. Give each story its own ID.`);
      used.set(name.toLowerCase(), fileStem(name));
    }
    const text = dedentStory(source, starts[index], starts[index + 1] ?? regionEnd, (item.range as [number, number, number])[0], layout);
    parts.set(name, [...(parts.get(name) ?? []), text]);
  });
  for (const [name, texts] of parts) files.set(name, texts.join(""));
  return { root, files };
}

function storyFileName(item: YAMLMap, index: number, layout: StoryFileLayout) {
  const id = item.get("id");
  const stem = layout === "story" ? id : item.get("activity");
  if (typeof stem !== "string" || !safeName.test(stem)) {
    throw new StoryFilesError(`Story ${typeof id === "string" ? id : index + 1} has no ${layout === "story" ? "valid ID" : "valid activity"} to name its file by.`);
  }
  return `${stem}.yaml`;
}

/**
 * One story's lines, `source` from `start` to `end`, without the indent the stories list gives
 * them. An activity file keeps the list's dashes. A story file is the bare mapping, so its dash
 * line loses the dash too.
 */
function dedentStory(source: string, start: number, end: number, keyOffset: number, layout: StoryFileLayout) {
  const itemLine = lineStart(source, keyOffset);
  const keyColumn = keyOffset - itemLine;
  const strip = layout === "activity" ? source.indexOf("-", itemLine) - itemLine : keyColumn;
  const dashLine = source.slice(start, itemLine).split("\n").length - 1;
  return source.slice(start, end).split("\n").map((line, lineIndex) => {
    if (layout === "story" && lineIndex === dashLine) return line.slice(keyColumn);
    const spaces = /^ */.exec(line)?.[0].length ?? 0;
    return line.slice(Math.min(spaces, strip));
  }).join("\n");
}

/** The stories folder of the map at `path`. */
export function storyFilesPath(mapPath: string) {
  return join(dirname(mapPath), storyFilesFolder);
}

async function listStoryFiles(folder: string): Promise<StoryFile[]> {
  let names: string[];
  try {
    names = (await readdir(folder, { withFileTypes: true })).filter(entry => entry.isFile() && /\.yaml$/.test(entry.name)).map(entry => entry.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return Promise.all(names.map(async name => ({ name, text: await readFile(join(folder, name), "utf8") })));
}

/** Reads the map at `path`, assembling a split map's files. A single-file map is its own text. */
export async function readStoryMapFiles(path: string): Promise<AssembledStoryMap & { layout?: StoryFileLayout }> {
  const root = await readFile(path, "utf8");
  const layout = storyFileLayout(root);
  if (!layout) return { source: root, origin: line => ({ line, indent: 0 }) };
  return { ...assembleStoryMap(root, await listStoryFiles(storyFilesPath(path)), layout), layout };
}

/** The map's single-file text, assembled from its files when it is split. */
export async function readStoryMapSource(path: string): Promise<string> {
  return (await readStoryMapFiles(path)).source;
}

/**
 * Saves single-file text to the map at `path`. A split map writes only the root and story
 * files whose text changed, and removes story files no story uses any more. Returns the
 * paths it wrote or removed.
 */
export async function writeStoryMapSource(path: string, source: string): Promise<string[]> {
  const layout = storyFileLayout(source);
  if (!layout) {
    await writeFile(path, source, "utf8");
    return [path];
  }
  const split = splitStoryMap(source, layout);
  const folder = storyFilesPath(path);
  const existing = new Map((await listStoryFiles(folder)).map(file => [file.name, file.text]));
  const changed: string[] = [];
  // Story files first and the root last, so a write that fails part-way leaves the root as it was.
  await mkdir(folder, { recursive: true });
  for (const [name, text] of split.files) {
    if (existing.get(name) === text) continue;
    await writeFile(join(folder, name), text, "utf8");
    changed.push(join(folder, name));
  }
  for (const name of existing.keys()) {
    if (split.files.has(name)) continue;
    await unlink(join(folder, name));
    changed.push(join(folder, name));
  }
  const current = await readFile(path, "utf8").catch(() => undefined);
  if (current !== split.root) {
    await writeFile(path, split.root, "utf8");
    changed.push(path);
  }
  return changed;
}

// ---------------------------------------------------------------------------
// Reading a split map from Git, for history, versions and diff.

function gitBuffer(cwd: string, args: string[], input?: string): Promise<Buffer> {
  return new Promise((resolvePromise, reject) => {
    const child = execFile("git", ["-c", "core.quotePath=false", ...args], { cwd, encoding: "buffer", maxBuffer: 1024 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(new Error(stderr.toString("utf8").trim() || `git ${args[0]} failed.`), { stderr: stderr.toString("utf8") }));
      else resolvePromise(stdout);
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(input ?? "");
  });
}

/**
 * Reads a map at a commit from Git, assembling it when that version is split. Blobs are cached
 * by object ID, so walking history reads each version of a story file once. Throws when the
 * root file does not exist at the commit, as `git show` does.
 */
export class GitStoryMapReader {
  private readonly blobs = new Map<string, string>();
  constructor(private readonly cwd: string) {}

  /** The paths a log must follow for the map at `mapPath`, a `./`-relative Git path: the root file and its stories folder. */
  static logPaths(mapPath: string) {
    // Only story files: a single-file map may sit beside an unrelated stories folder, such as Storybook's.
    return [mapPath, `${posix.join(posix.dirname(mapPath), storyFilesFolder)}/*.yaml`];
  }

  async source(commit: string, mapPath: string): Promise<string> {
    const root = (await gitBuffer(this.cwd, ["show", `${commit}:${mapPath}`])).toString("utf8");
    const layout = storyFileLayout(root);
    if (!layout) return root;
    const folder = posix.join(posix.dirname(mapPath), storyFilesFolder);
    const listing = (await gitBuffer(this.cwd, ["ls-tree", "-z", commit, "--", `${folder}/`])).toString("utf8");
    const entries = listing.split("\0").filter(Boolean).flatMap(line => {
      const [meta, path] = line.split("\t");
      const [, type, oid] = meta.split(" ");
      const name = posix.basename(path);
      return type === "blob" && /\.yaml$/.test(name) ? [{ name, oid }] : [];
    });
    const missing = entries.filter(entry => !this.blobs.has(entry.oid));
    if (missing.length) {
      const output = await gitBuffer(this.cwd, ["cat-file", "--batch"], missing.map(entry => `${entry.oid}\n`).join(""));
      let offset = 0;
      for (const entry of missing) {
        const end = output.indexOf(0x0a, offset);
        const size = Number(output.subarray(offset, end).toString("utf8").split(" ")[2]);
        this.blobs.set(entry.oid, output.subarray(end + 1, end + 1 + size).toString("utf8"));
        offset = end + 1 + size + 1;
      }
    }
    return assembleStoryMap(root, entries.map(entry => ({ name: entry.name, text: this.blobs.get(entry.oid) ?? "" })), layout).source;
  }
}

// ---------------------------------------------------------------------------
// Converting a map between one file and several.

/** The layouts a map can be converted to: `single` keeps every story in the root file. */
export type StoryMapLayout = StoryFileLayout | "single";

type Ranged = { range: [number, number, number] };
const keyOffset = (map: YAMLMap, name: string) =>
  ((map.items as Pair[]).find(pair => isScalar(pair.key) && pair.key.value === name)?.key as Ranged | undefined)?.range[0];

/** Sets or removes `settings.storyFiles` in single-file text, keeping every other line. */
export function withStoryFileLayout(source: string, layout: StoryMapLayout): string {
  const contents = parseDocument(source, { uniqueKeys: false }).contents;
  if (!isMap(contents)) throw new StoryFilesError("The map is not a YAML mapping.");
  const settings = contents.get("settings", true);
  if (isMap(settings) && !settings.flow && settings.items.length) return withSetting(source, contents, settings, layout);
  if (layout === "single") return source;
  if (settings) throw new StoryFilesError("Write settings as a block mapping before splitting the map.");
  const activities = keyOffset(contents, "activities");
  const at = activities === undefined ? source.length : lineStart(source, activities);
  return `${source.slice(0, at)}settings:\n  storyFiles: ${layout}\n${source.slice(at)}`;
}

function withSetting(source: string, contents: YAMLMap, settings: YAMLMap, layout: StoryMapLayout) {
  const existing = keyOffset(settings, "storyFiles");
  if (existing === undefined) {
    if (layout === "single") return source;
    const first = ((settings.items[0] as Pair).key as Ranged).range[0];
    const at = lineStart(source, first);
    return `${source.slice(0, at)}${" ".repeat(first - at)}storyFiles: ${layout}\n${source.slice(at)}`;
  }
  const from = lineStart(source, existing);
  const to = source.indexOf("\n", from) + 1 || source.length;
  if (layout !== "single") return `${source.slice(0, from)}${source.slice(from, to).replace(/storyFiles\s*:.*/, `storyFiles: ${layout}`)}${source.slice(to)}`;
  // When it was the only setting, remove the settings key too.
  const start = settings.items.length > 1 ? from : lineStart(source, keyOffset(contents, "settings") ?? from);
  return source.slice(0, start) + source.slice(to);
}

/**
 * Converts the map at `path` to `layout`, writing the root and story files, or, for `single`,
 * the whole map back into the root and removing the story files. Returns the paths it changed.
 */
export async function convertStoryMapFiles(path: string, layout: StoryMapLayout): Promise<string[]> {
  const source = withStoryFileLayout(await readStoryMapSource(path), layout);
  if (layout !== "single") return writeStoryMapSource(path, source);
  const changed = await writeStoryMapSource(path, source);
  const folder = storyFilesPath(path);
  for (const file of await listStoryFiles(folder)) {
    await unlink(join(folder, file.name));
    changed.push(join(folder, file.name));
  }
  return changed;
}
