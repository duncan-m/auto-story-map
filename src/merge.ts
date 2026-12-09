import { parse } from "yaml";

/**
 * A three-way merge of story map text that Git can run as a merge driver.
 *
 * It splits each version into blocks of whole lines by indentation: top-level
 * sections, list items keyed by their `id` (or by their text for a list of
 * plain values), and each item's fields, and it merges block by block. A block
 * only one side changed takes that side's text, so comments and formatting are
 * kept as they were written. Two sides that add different stories, or change
 * different stories or different fields of one story, merge cleanly. Only a
 * block both sides changed differently, such as one field of one story, or
 * one ID added twice with different content, gets conflict markers.
 */

/** Options for `mergeStoryMaps`. */
export interface StoryMapMergeOptions {
  /** Length of conflict markers, as Git's `%L`. Defaults to 7. */
  markerSize?: number;
  /** Names after the `<<<<<<<` and `>>>>>>>` markers. Default to ours and theirs. */
  labels?: { ours?: string; theirs?: string };
}

/** The outcome of `mergeStoryMaps`. */
export interface StoryMapMergeResult {
  /** The merged text, with conflict markers around each block both sides changed differently. */
  source: string;
  /** How many conflicts `source` has. Zero is a clean merge. */
  conflicts: number;
}

/** Thrown inside the merge when a version is not in the shape it can split. The caller then falls back to a line merge. */
class Unsplittable extends Error {}

type Text = string | undefined;
interface Merged {
  text: Text;
  conflicts: number;
}
interface Entry {
  key: string;
  text: string;
}
interface Entries {
  /** Lines before the first entry, such as comments at the top of a file. */
  head: string;
  entries: Entry[];
}
interface Context {
  marker: number;
  ours: string;
  theirs: string;
}

const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
const indentOf = (line: string) => line.length - line.trimStart().length;
const isBlank = (line: string) => line.trim() === "";
const isComment = (line: string) => line.trimStart().startsWith("#");
const isDash = (line: string, indent: number) => indentOf(line) === indent && /^-(\s|$)/.test(line.slice(indent));
const keyPattern = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#'"-][^:#]*?|-[^\s:#][^:#]*?)\s*:(\s|$)/;

/** The key of a mapping line at `indent`, or null when the line does not start one. */
function keyOf(line: string, indent: number): string | null {
  if (indentOf(line) !== indent) return null;
  const match = keyPattern.exec(line.slice(indent));
  if (!match) return null;
  const raw = match[1].trim();
  if (raw.startsWith('"')) return JSON.parse(raw) as string;
  if (raw.startsWith("'")) return raw.slice(1, -1).replace(/''/g, "'");
  return raw;
}

/**
 * Splits lines at `indent` into entries: mapping keys, or list items for `seq`.
 * Blank lines and comments no deeper than `indent` go with the entry after them.
 */
function split(text: string, indent: number, kind: "map" | "seq"): Entries {
  const entries: { key: string; text: string }[] = [];
  let pending = "";
  for (const line of lines(text)) {
    const role = lineRole(line, indent, kind);
    if (role === "pending") {
      pending += line;
      continue;
    }
    if (role === "content") {
      if (!entries.length) throw new Unsplittable("content before the first entry");
      entries[entries.length - 1].text += pending + line;
    } else {
      entries.push({ key: role.key, text: pending + line });
    }
    pending = "";
  }
  if (!entries.length) return { head: pending, entries };
  entries[entries.length - 1].text += pending;
  if (kind === "seq") for (const entry of entries) entry.key = itemKey(entry.text, indent);
  return { head: "", entries };
}

/** Whether a line waits for the next entry, starts one, or belongs to the current one. */
function lineRole(line: string, indent: number, kind: "map" | "seq"): "pending" | "content" | { key: string } {
  if (isBlank(line) || (isComment(line) && indentOf(line) <= indent)) return "pending";
  const key = kind === "map" ? keyOf(line, indent) : isDash(line, indent) ? "" : null;
  if (key !== null) return { key };
  // Deeper lines, or a list written at its key's indent, belong to the current entry.
  if (indentOf(line) > indent || (kind === "map" && isDash(line, indent))) return "content";
  throw new Unsplittable(`unexpected line: ${line.trim().slice(0, 40)}`);
}

/** A list item's key: `id:` and its ID for a mapping with one, or its value for a plain value. */
function itemKey(text: string, indent: number): string {
  const body = lines(text).filter(line => !(isBlank(line) || (isComment(line) && indentOf(line) <= indent)));
  const dedented = body.map(line => line.slice(Math.min(indent, indentOf(line)))).join("");
  let value: unknown;
  try {
    value = parse(dedented);
  } catch {
    throw new Unsplittable("an item that does not parse");
  }
  const [item] = Array.isArray(value) ? value : [undefined];
  if (item && typeof item === "object" && !Array.isArray(item)) {
    const id = (item as Record<string, unknown>).id;
    if (typeof id === "string" || typeof id === "number") return `id:${id}`;
    throw new Unsplittable("an item with no id");
  }
  if (item === null || typeof item !== "object") return `value:${JSON.stringify(item)}`;
  throw new Unsplittable("a list of lists");
}

function conflict(ours: Text, theirs: Text, context: Context): Merged {
  const { marker } = context;
  return {
    text: `${"<".repeat(marker)} ${context.ours}\n${ours ?? ""}${"=".repeat(marker)}\n${theirs ?? ""}${">".repeat(marker)} ${context.theirs}\n`,
    conflicts: 1,
  };
}

/** A block only one side changed takes that side. Both changed: `refine` merges inside it, or it conflicts. */
function mergeBlock(base: Text, ours: Text, theirs: Text, context: Context, refine?: (base: string, ours: string, theirs: string) => Merged | null): Merged {
  if (ours === theirs) return { text: ours, conflicts: 0 };
  if (base === ours) return { text: theirs, conflicts: 0 };
  if (base === theirs) return { text: ours, conflicts: 0 };
  // Added on both sides with different text, or deleted on one side and changed on the other.
  if (base === undefined || ours === undefined || theirs === undefined) return conflict(ours, theirs, context);
  return refine?.(base, ours, theirs) ?? conflict(ours, theirs, context);
}

const sameOrder = (a: string[], b: string[]) => a.length === b.length && a.every((key, index) => key === b[index]);

/**
 * The merged order of keys. The side that kept the shared keys in the base's order takes the
 * other's order, so a move on one side is kept. A key one side added goes after the key before
 * it on that side, and after anything the other side added there, so two additions at the end
 * of an activity both stay, ours first.
 */
function mergeOrder(base: string[], ours: string[], theirs: string[]): string[] {
  const inAll = (keys: string[]) => keys.filter(key => base.includes(key) && ours.includes(key) && theirs.includes(key));
  const oursMoved = !sameOrder(inAll(ours), inAll(base));
  const theirsMoved = !sameOrder(inAll(theirs), inAll(base));
  if (oursMoved && theirsMoved && !sameOrder(inAll(ours), inAll(theirs))) throw new Unsplittable("both sides reordered");
  const [skeleton, other] = theirsMoved && !oursMoved ? [theirs, ours] : [ours, theirs];
  const result = [...skeleton];
  const addedBySkeleton = (key: string) => !base.includes(key) && !other.includes(key);
  other.forEach((key, index) => {
    if (result.includes(key)) return;
    const before = other.slice(0, index).reverse().find(previous => result.includes(previous));
    let at = before === undefined ? 0 : result.indexOf(before) + 1;
    while (at < result.length && addedBySkeleton(result[at])) at++;
    result.splice(at, 0, key);
  });
  return result;
}

function mergeEntries(base: Entries, ours: Entries, theirs: Entries, context: Context, mergeOne: (base: Text, ours: Text, theirs: Text) => Merged): Merged {
  const maps = [base, ours, theirs].map(side => {
    const map = new Map(side.entries.map(entry => [entry.key, entry.text]));
    if (map.size !== side.entries.length) throw new Unsplittable("a key or ID that appears twice");
    return map;
  });
  const keys = [base, ours, theirs].map(side => side.entries.map(entry => entry.key));
  const head = mergeBlock(base.head, ours.head, theirs.head, context);
  let text = head.text ?? "";
  let conflicts = head.conflicts;
  for (const key of mergeOrder(keys[0], keys[1], keys[2])) {
    const merged = mergeOne(maps[0].get(key), maps[1].get(key), maps[2].get(key));
    text += merged.text ?? "";
    conflicts += merged.conflicts;
  }
  return { text, conflicts };
}

/** A field's comments and key line, the lines after it, and whether its value is on the key's line. */
function fieldParts(text: string, indent: number) {
  const all = lines(text);
  const start = all.findIndex(line => keyOf(line, indent) !== null);
  const keyLine = all[start];
  const keyEnd = indent + (keyPattern.exec(keyLine.slice(indent))?.[0].length ?? 0);
  const afterColon = keyLine.slice(keyEnd).replace(/(^|\s)#.*$/, "").trim();
  const rest = all.slice(start + 1);
  const first = rest.find(line => !isBlank(line) && !isComment(line));
  return {
    header: all.slice(0, start + 1).join(""),
    rest: rest.join(""),
    inline: afterColon !== "",
    childIndent: first === undefined ? undefined : indentOf(first),
    list: first !== undefined && /^-(\s|$)/.test(first.trimStart()),
  };
}

/** How a field's children are laid out on all three sides, or null when it holds one value or the sides differ. */
function childLayout(parts: ReturnType<typeof fieldParts>[], indent: number) {
  // A value on the key's line, such as `status: planned` or a block scalar, is one value.
  if (parts.some(part => part.inline)) return null;
  const nested = parts.filter(part => part.childIndent !== undefined);
  if (!nested.length) return null;
  const { childIndent, list } = nested[0] as { childIndent: number; list: boolean };
  if (nested.some(part => part.childIndent !== childIndent || part.list !== list)) return null;
  if (list ? childIndent < indent : childIndent <= indent) return null;
  return { childIndent, list };
}

/**
 * Merges inside a field both sides changed: a nested mapping key by key, and a list item by
 * item. A field whose value sits on its key's line, such as `status: planned`, conflicts.
 */
function mergeField(indent: number, context: Context) {
  return (base: string, ours: string, theirs: string): Merged | null => {
    const parts = [base, ours, theirs].map(text => fieldParts(text, indent));
    const layout = childLayout(parts, indent);
    if (!layout) return null;
    const { childIndent, list } = layout;
    const header = mergeBlock(parts[0].header, parts[1].header, parts[2].header, context);
    let body: Merged;
    try {
      const [b, o, t] = parts.map(part => split(part.rest, childIndent, list ? "seq" : "map"));
      body = list
        ? mergeEntries(b, o, t, context, (x, y, z) => mergeBlock(x, y, z, context, mergeItem(childIndent, context)))
        : mergeEntries(b, o, t, context, (x, y, z) => mergeBlock(x, y, z, context, mergeField(childIndent, context)));
    } catch (error) {
      // A top-level section that cannot be split falls back to a line merge of the whole file.
      // Deeper down, the field both sides changed conflicts as one block.
      if (indent === 0 || !(error instanceof Unsplittable)) throw error;
      return null;
    }
    return { text: (header.text ?? "") + (body.text ?? ""), conflicts: header.conflicts + body.conflicts };
  };
}

/** A list item's comments before it, and its fields, with the `- ` opened to spaces. Null when it cannot be split. */
function openItem(text: string, indent: number) {
  const all = lines(text);
  const dash = all.findIndex(line => isDash(line, indent));
  const line = all[dash];
  if (/^-\s*$/.test(line.slice(indent).trimEnd())) return null;
  const opened = `${line.slice(0, indent)} ${line.slice(indent + 1)}`;
  const fieldIndent = indentOf(opened);
  try {
    const fields = split([opened, ...all.slice(dash + 1)].join(""), fieldIndent, "map");
    return { prefix: all.slice(0, dash).join(""), fieldIndent, fields };
  } catch (error) {
    if (error instanceof Unsplittable) return null;
    throw error;
  }
}

/**
 * Merges inside a list item both sides changed, field by field. The item's first field shares
 * the `- ` line, so it must be the same on all three sides, as a story's `id:` is.
 */
function mergeItem(indent: number, context: Context) {
  return (base: string, ours: string, theirs: string): Merged | null => {
    const parts = [base, ours, theirs].map(text => openItem(text, indent));
    if (parts.some(part => part === null)) return null;
    const [b, o, t] = parts as NonNullable<(typeof parts)[number]>[];
    const fieldIndent = b.fieldIndent;
    if (o.fieldIndent !== fieldIndent || t.fieldIndent !== fieldIndent) return null;
    const firsts = [b, o, t].map(part => part.fields.entries[0]);
    if (firsts.some(first => !first || first.key !== firsts[0].key || first.text !== firsts[0].text)) return null;
    const prefix = mergeBlock(b.prefix, o.prefix, t.prefix, context);
    const rest = (part: typeof b): Entries => ({ head: "", entries: part.fields.entries.slice(1) });
    const fields = mergeEntries(rest(b), rest(o), rest(t), context, (x, y, z) => mergeBlock(x, y, z, context, mergeField(fieldIndent, context)));
    const first = firsts[0].text;
    const dashed = `${first.slice(0, indent)}-${first.slice(indent + 1)}`;
    return { text: (prefix.text ?? "") + dashed + (fields.text ?? ""), conflicts: prefix.conflicts + fields.conflicts };
  };
}

const withNewline = (text: string) => (text === "" || text.endsWith("\n") ? text : `${text}\n`);

/**
 * Merges three versions of a story map, story by story and field by field, keeping each side's
 * lines as written. Returns null when a version is not in a shape it can split, such as a map
 * with Windows line endings, a document marker, a list item with no `id`, or one ID listed twice:
 * merge those line by line instead, as `git merge-file` does.
 */
export function mergeStoryMaps(base: string, ours: string, theirs: string, options: StoryMapMergeOptions = {}): StoryMapMergeResult | null {
  const context: Context = { marker: options.markerSize ?? 7, ours: options.labels?.ours ?? "ours", theirs: options.labels?.theirs ?? "theirs" };
  const texts = [base, ours, theirs].map(withNewline);
  if (texts.some(text => text.includes("\r") || /^(---|\.\.\.)(\s|$)/m.test(text) || /^\t/m.test(text))) return null;
  try {
    const [b, o, t] = texts.map(text => split(text, 0, "map"));
    const merged = mergeEntries(b, o, t, context, (x, y, z) => mergeBlock(x, y, z, context, mergeField(0, context)));
    const source = merged.text ?? "";
    if (!merged.conflicts) parse(source);
    return { source, conflicts: merged.conflicts };
  } catch (error) {
    if (error instanceof Unsplittable || (error instanceof Error && error.name.startsWith("YAML"))) return null;
    throw error;
  }
}
