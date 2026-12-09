import { createInterface } from "node:readline/promises";
import { proposeDraftConfirmation, StoryMapEditError, type StoryMapDraft, type StoryMapDraftTarget } from "../edit.js";
import { jobStatement } from "../personas.js";
import { parseStoryMap, type StoryMapDocument } from "../schema.js";
import { printEditResult, readMapInside } from "./edit.js";
import { writeStoryMapSource } from "../split-map.js";
import { ArgumentError, defineCommand, escapeLines, escapeText, optionValue, printJson, readFormat } from "./shared.js";

const formats = ["text", "json"] as const;

interface ConfirmOptions {
  map: string;
  write: boolean;
  format: (typeof formats)[number];
  target: StoryMapDraftTarget;
  /** The ID the person types back: the job, persona or release. */
  answer: string;
  /**
   * The person's words approving the confirmation in chat, with `--approved`.
   * It lets an agent write without a terminal, unless the map sets
   * `settings.draftConfirmation: terminal` (ESM-227).
   */
  approved?: string;
}

/** The lines a reader sees for one draft. */
export function describeDraft(draft: StoryMapDraft): string[] {
  if (draft.kind === "job") {
    const { job, persona } = draft;
    return [
      `Job ${job.id} (${persona.title}): ${jobStatement(job)}`,
      ...(job.steps ?? []).map(step => `  Step: ${step.title}${step.summary ? `. ${step.summary}` : ""}`),
    ];
  }
  if (draft.kind === "context") {
    const { context, persona } = draft;
    return [
      `Context of persona ${persona.id} (${persona.title}):`,
      ...(context.success ? ["  Success:", ...context.success.split("\n").map(line => (line ? `    ${line}` : ""))] : []),
      ...(context.usesToday?.length ? ["  Uses today:", ...context.usesToday.map(item => `    - ${item}`)] : []),
      ...(context.constraints?.length ? ["  Constraints:", ...context.constraints.map(item => `    - ${item}`)] : []),
    ];
  }
  const { item, release, position } = draft;
  return [
    `Impact ${position} of ${release.id} (${release.title}): ${item.metric}`,
    `  Expected: ${item.expected}`,
    ...(item.solves ? [`  Solves: ${item.solves}`] : []),
  ];
}

/** The release a release target names, as context for its drafts: its summary and notes, which are never drafts. */
export function releaseContext(source: string, target: StoryMapDraftTarget): Pick<StoryMapDocument["releases"][number], "id" | "title" | "summary" | "notes"> | undefined {
  const id = "allImpactOf" in target ? target.allImpactOf : "release" in target ? target.release : undefined;
  const release = id === undefined ? undefined : parseStoryMap(source).releases.find(item => item.id === id);
  return release && { id: release.id, title: release.title, ...(release.summary ? { summary: release.summary } : {}), ...(release.notes ? { notes: release.notes } : {}) };
}

/** The lines that show a release's summary and notes before its drafts, labelled as context that does not change. */
export function describeReleaseContext(release: NonNullable<ReturnType<typeof releaseContext>>): string[] {
  const indented = (text: string, label: string) => {
    const [first, ...more] = escapeLines(text);
    return [`  ${label}${first}`, ...more.map(line => (line ? `    ${line}` : ""))];
  };
  return [
    `Release ${escapeText(release.id)} (${escapeText(release.title)})`,
    ...(release.summary ? indented(release.summary, "Summary: ") : []),
    ...(release.notes ? ["  Notes (not drafts, and not changed):", ...escapeLines(release.notes).map(line => (line ? `    ${line}` : ""))] : []),
  ];
}

/**
 * Asks the person to type `answer` back and resolves true only for an exact match.
 * `ask` is the prompt, a readline question on the terminal.
 */
export async function personConfirms(answer: string, ask: (question: string) => Promise<string>): Promise<boolean> {
  return (await ask(`Type ${answer} to confirm: `)).trim() === answer;
}

/** Why there is nothing to confirm for a target. */
function nothingToConfirm(target: StoryMapDraftTarget) {
  if ("allJobsOf" in target) return `${target.allJobsOf} has no drafted jobs`;
  if ("allImpactOf" in target) return `${target.allImpactOf} has no drafted impact`;
  if ("release" in target) return `impact ${target.impact} of ${target.release} is not a draft`;
  return `${target.id} is not a draft`;
}

/** Prints the drafts as the reader sees them, after a release's summary and notes when confirming all its impact. */
function printDrafts(target: StoryMapDraftTarget, release: ReturnType<typeof releaseContext>, drafts: StoryMapDraft[]) {
  // Confirming all of a release's impact at once, the person reads what it is for first.
  if (release && "allImpactOf" in target) {
    for (const line of describeReleaseContext(release)) console.log(line);
    console.log("");
  }
  console.log(drafts.length === 1 ? "Confirms this draft:" : `Confirms these ${drafts.length} drafts:`);
  for (const draft of drafts) {
    console.log("");
    for (const line of describeDraft(draft).flatMap(escapeLines)) console.log(line);
  }
  console.log("");
}

/** Checks `--approved` against the other options, and returns it trimmed, ready to spread into the options. */
function readApproval(approved: string | undefined, write: boolean, format: ConfirmOptions["format"]): { approved?: string } {
  // Without an approval from chat, --write asks for the ID on a terminal, which JSON callers have not got.
  if (approved === undefined) {
    if (write && format === "json") throw new ArgumentError("--write asks you to type the ID back, so it does not go with --format json unless you add --approved");
    return {};
  }
  const words = approved.trim();
  if (!words) throw new ArgumentError("--approved needs the person's words approving the draft, such as \"get-oriented is right, confirm it\"");
  if (!write) throw new ArgumentError("--approved confirms with the person's approval from chat, so it goes with --write");
  return { approved: words };
}

/** Why an approval from chat cannot confirm here, or undefined when it can or none was given. */
function approvalBlocked(options: ConfirmOptions, source: string) {
  if (!options.write || options.approved === undefined || draftConfirmationOf(source) !== "terminal") return undefined;
  return "This map sets settings.draftConfirmation: terminal, so a person confirms drafts at a terminal, typing the ID back. Ask them to run confirm --write themselves.";
}

/** The map's `settings.draftConfirmation`, or undefined when it is not set or the map does not parse. */
function draftConfirmationOf(source: string) {
  try {
    return parseStoryMap(source).settings?.draftConfirmation;
  } catch {
    return undefined;
  }
}

async function askOnTerminal(question: string) {
  const lines = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await lines.question(question);
  } finally {
    lines.close();
  }
}

export default defineCommand({
  parse(rest: string[]): ConfirmOptions | null {
    let map = "product/story-map.yaml";
    let write = false;
    let format: ConfirmOptions["format"] = "text";
    let impact: string | undefined;
    let allIn: string | undefined;
    let approved: string | undefined;
    const ids: string[] = [];
    for (let index = 0; index < rest.length; index++) {
      const arg = rest[index];
      const name = arg.split("=")[0];
      const value = () => {
        const [found, next] = optionValue(rest, index, name);
        index = next;
        return found;
      };
      if (arg === "--write") write = true;
      else if (name === "--format") format = readFormat(value(), formats);
      else if (name === "--map") map = value();
      else if (name === "--impact") impact = value();
      else if (name === "--all-in") allIn = value();
      else if (name === "--approved") approved = value();
      else if (arg.startsWith("-")) return null;
      else ids.push(arg);
    }
    const extra = readApproval(approved, write, format);
    if (allIn !== undefined) {
      if (ids.length || impact !== undefined) throw new ArgumentError("--all-in confirms one persona's jobs, so give no other ID or --impact with it");
      return { map, write, format, target: { allJobsOf: allIn }, answer: allIn, ...extra };
    }
    if (ids.length !== 1) return null;
    const [id] = ids;
    if (impact === undefined) return { map, write, format, target: { id }, answer: id, ...extra };
    if (impact === "all") return { map, write, format, target: { allImpactOf: id }, answer: id, ...extra };
    if (!/^\d+$/.test(impact)) throw new ArgumentError(`--impact must be the item's number in the release's impact list, from 1, or all, not ${impact}`);
    return { map, write, format, target: { release: id, impact: Number(impact) }, answer: id, ...extra };
  },

  async run(options) {
    const root = process.cwd();
    const refuse = (message: string) => {
      process.exitCode = 1;
      if (options.format === "json") printJson("confirm", { written: false, refused: { message } });
      else console.error(`story-map: ${escapeText(message)}`);
    };
    // Agents run commands without a terminal. Without an approval from chat, only a person at one can confirm a draft.
    if (options.write && options.approved === undefined && !process.stdin.isTTY) {
      refuse("confirm --write asks you to type the ID back, so it needs a terminal. If a person approved this draft in chat, add --approved with their words. Otherwise ask them to run it, or leave out --write to see what it would change.");
      return;
    }
    let mapPath: string;
    let result;
    let release: ReturnType<typeof releaseContext>;
    try {
      const map = await readMapInside(root, options.map);
      mapPath = map.path;
      result = await proposeDraftConfirmation(map.text, options.target, { check: { root } });
      release = releaseContext(map.text, options.target);
      const blocked = approvalBlocked(options, map.text);
      if (blocked) return refuse(blocked);
    } catch (error) {
      if (!(error instanceof StoryMapEditError)) throw error;
      refuse(error.message);
      return;
    }
    if (!result.valid) process.exitCode = 1;

    // An agent with an approval from chat writes here, with nothing typed back.
    const writeApproved = options.write && options.approved !== undefined && result.valid && result.changed;
    if (writeApproved) await writeStoryMapSource(mapPath, result.source);
    if (options.format === "json") {
      printJson("confirm", {
        written: writeApproved,
        ...(writeApproved ? { approved: options.approved } : {}),
        valid: result.valid,
        changed: result.changed,
        drafts: result.drafts,
        ...(release ? { release } : {}),
        lineDiff: result.lineDiff,
        ...(result.diff ? { diff: result.diff, summary: result.summary } : {}),
        check: result.check,
        newIssues: result.newIssues,
      });
      return;
    }
    if (!result.changed) {
      console.error(`Nothing to confirm: ${escapeText(nothingToConfirm(options.target))}.`);
      return;
    }
    printDrafts(options.target, release, result.drafts);
    printEditResult(options, result, writeApproved);
    if (writeApproved) {
      console.error(`Approved in chat: “${escapeText(options.approved ?? "")}”. Quote it under the item in the PR's Story map changes section.`);
      return;
    }
    if (!options.write || !result.valid) return;
    if (!(await personConfirms(options.answer, askOnTerminal))) {
      process.exitCode = 1;
      console.error("That is not the ID, so nothing was written.");
      return;
    }
    await writeStoryMapSource(mapPath, result.source);
    console.error(`Wrote ${escapeText(options.map)}.`);
  },
});
