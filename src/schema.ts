import { z } from "zod";
import { LineCounter, isMap, isScalar, isSeq, parseDocument, visit, type Document, type Node } from "yaml";
import { jobStepCounter, storyPersonaResolver } from "./personas.js";
import { isStoryMapRuleId, type StoryMapRuleId } from "./rules.js";
import { isActiveStatus, storyStatuses } from "./status.js";

export { storyStatuses };
export type { StoryStatus } from "./status.js";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
const title = z.string().trim().min(1).max(120);
const summary = z.string().trim().max(500).optional();

/** Longest release notes, in characters. */
export const releaseNotesMaxLength = 800;
/** Most impact items on one release. */
export const releaseImpactMaxItems = 10;

/** The story point scale an estimate must use. Any other value fails validation. */
export const estimatePoints = [1, 2, 3, 5, 8, 13] as const;
export type EstimatePoints = typeof estimatePoints[number];

/** MoSCoW priorities a story can carry, most important first. */
export const storyPriorities = ["must", "should", "could"] as const;
export type StoryPriority = typeof storyPriorities[number];

/** Most personas on one map. */
export const personasMaxItems = 12;
/** Most jobs to be done on one persona. */
export const personaJobsMaxItems = 8;
/** Most jobs or personas on one story. */
export const storyPersonasMaxItems = 4;
/** Most stories one story can depend on. */
export const storyDependsOnMaxItems = 10;
/** Most workflow steps on one job. */
export const jobStepsMaxItems = 6;
/** Longest job step title, in characters. */
export const jobStepTitleMaxLength = 60;
/** Longest part of a job statement, in characters. */
export const jobStatementMaxLength = 200;
/** Longest `success` in a persona's context, in characters. */
export const personaSuccessMaxLength = 400;
/** Longest constraint in a persona's context, in characters. */
export const personaContextMaxLength = 200;
/** Most entries in a persona's `usesToday`. */
export const personaUsesTodayMaxItems = 8;
/** Longest entry in a persona's `usesToday`, in characters. */
export const personaUsesTodayMaxLength = 60;
/** Most constraints in a persona's context. */
export const personaConstraintsMaxItems = 6;

/** Most steps on one activity. */
export const activityStepsMaxItems = 12;

/** Weeks a story can stay in progress before it is flagged as stalled, when the map does not say. */
export const defaultStalledAfterWeeks = 4;

/**
 * Builds the format's schemas. There is one description of the format:
 * `strict` rejects unknown fields, for the current map, and lenient mode
 * drops them, for reading past versions of the map.
 */
function formatSchemas(strict: boolean) {
  const object = <Shape extends z.ZodRawShape>(shape: Shape) => strict ? z.object(shape).strict() : z.object(shape);

  const customerCopy = object({
    title: title.describe("Customer-facing title. Add only after the wording is approved."),
    summary: summary.describe("Optional customer-facing summary."),
  });

  function groupFields(kind: "activity" | "release") {
    return {
      id: id.describe(`Stable ${kind} ID that stories reference. Keep it when renaming.`),
      title: title.describe(`Internal ${kind} title.`),
      summary: summary.describe(`Optional internal ${kind} summary.`),
      customer: customerCopy.optional().describe(`Customer-facing ${kind} label. Required before a customer-facing story can use this ${kind}.`),
    };
  }

  const activityStep = object({
    id: id.describe("Step ID, unique within its activity, that stories reference in their step. Keep it when renaming."),
    title: z.string().trim().min(1).max(jobStepTitleMaxLength).describe(`Internal step title, up to ${jobStepTitleMaxLength} characters.`),
    summary: summary.describe("Optional internal step summary."),
  }).describe("One step of an activity, left to right in the order of the journey. Internal only: customers never see steps.");

  const activity = object({
    ...groupFields("activity"),
    steps: z.array(activityStep).min(1).max(activityStepsMaxItems).optional()
      .describe(`Optional. Up to ${activityStepsMaxItems} steps that split the activity on the board, in journey order. Stories choose one with their step. Internal only.`),
  }).describe("Activities run left to right in the order of the user journey.");

  const impactItem = object({
    metric: z.string().trim().min(1).max(120).describe("What is measured, such as “Estimate turnaround time”."),
    expected: z.string().trim().min(1).max(200)
      .describe("The expected change, written for people, such as “Decrease from 3 days to 1 day”. Not parsed."),
    solves: z.string().trim().min(1).max(300).optional().describe("Optional. The problem this addresses."),
    actual: z.string().trim().min(1).max(200).optional().describe("Optional. The measured result, added after shipping."),
    draft: z.boolean().optional()
      .describe("true when an agent drafted this item and nobody has confirmed it yet. A person removes it, or an agent they asked to in chat."),
  });

  const statementPart = (lead: string, guidance: string, example: string) => z.string().trim().min(1).max(jobStatementMaxLength)
    .describe(`Written without its lead word, which the board adds: “${lead} …”. ${guidance} Such as “${example}”.`);

  const jobStep = object({
    title: z.string().trim().min(1).max(jobStepTitleMaxLength).describe(`A short name for the step, up to ${jobStepTitleMaxLength} characters, such as “Gather” or “Agree scope”.`),
    summary: summary.describe("Optional. What the persona does in this step."),
    activity: id.optional()
      .describe("Optional ID of the activity where the stories for this step live. The step's stories are those that serve its job and sit in this activity. A step without one has no stories of its own."),
  }).describe("One step of a job, in the order the persona does them. Internal only.");

  const job = object({
    id: id.describe("Stable job ID, unique across the map, that stories reference in their jobs. Keep it when rewording the job or moving it to another persona."),
    situation: statementPart("When", "The trigger and what makes it hard, not only the moment or a role.", "a release is being planned and its scope is spread across chat threads and tickets"),
    motivation: statementPart("I want", "What they want to do in that moment, in their words, without naming a feature.", "to agree its scope in the PR that changes the map"),
    outcome: statementPart("so that", "What gets better for them and what is at stake if it does not.", "engineers and product start from the same list, rather than finding out at the demo that they meant different things"),
    draft: z.boolean().optional()
      .describe("true when an agent drafted this job and nobody has confirmed it yet. A person removes it, or an agent they asked to in chat."),
    steps: z.array(jobStep).max(jobStepsMaxItems).optional()
      .describe(`Optional. Up to ${jobStepsMaxItems} workflow steps, in order, each pointing to the activity where its stories live. Any job can have steps, not only the core job.`),
  }).describe("A job to be done: “When <situation>, I want <motivation>, so that <outcome>.” Internal only.");

  const contextLine = z.string().trim().min(1).max(personaContextMaxLength);
  const personaContext = object({
    success: z.string().trim().min(1).max(personaSuccessMaxLength).optional()
      .describe("Optional. What a good result looks like to them, such as “Weekly forecast accuracy, judged by the VP of Sales” or “Every bill paid on time”."),
    usesToday: z.array(z.string().trim().min(1).max(personaUsesTodayMaxLength)).max(personaUsesTodayMaxItems).optional()
      .describe(`Optional. Up to ${personaUsesTodayMaxItems} products, tools and workarounds they rely on now, which a story competes with.`),
    constraints: z.array(contextLine).max(personaConstraintsMaxItems).optional()
      .describe(`Optional. Up to ${personaConstraintsMaxItems} constraints they work under, which change what a story can assume.`),
    draft: z.boolean().optional()
      .describe("true when an agent drafted this context and nobody has confirmed it yet. A person removes it, or an agent they asked to in chat."),
  }).describe("What success means to them, what they use today and their constraints. Needs at least one of success, usesToday and constraints. Internal only.");

  const persona = object({
    id: id.describe("Stable persona ID that stories reference in their personas. Keep it when renaming."),
    title: title.describe("Internal persona name, such as “Product manager”. The board takes the avatar's initials from it."),
    summary: summary.describe("Optional internal summary of who they are and what they own."),
    context: personaContext.optional().describe("Optional internal context: what success means to them, what they use today and their constraints. Never shown to customers."),
    jobs: z.array(job).max(personaJobsMaxItems).optional()
      .describe(`Optional. Up to ${personaJobsMaxItems} jobs to be done that stories serve. The first is the persona's core job, the one that matters most, so reordering the jobs changes it.`),
    customer: customerCopy.optional().describe("Customer-facing persona name. Add only after the wording is approved."),
  }).describe("A person the product serves. The order sets each persona's colour on the board.");

  const storyRefs = (kind: string, extra: string) => z.array(id).max(storyPersonasMaxItems).optional()
    .describe(`Optional. Up to ${storyPersonasMaxItems} ${kind} IDs, most important first. ${extra}`);

  const release = object({
    ...groupFields("release"),
    notes: z.string().trim().max(releaseNotesMaxLength).optional()
      .describe("Optional internal release notes: plain text up to 800 characters. Blank lines separate paragraphs. No Markdown."),
    impact: z.array(impactItem).max(releaseImpactMaxItems).optional()
      .describe("Optional, recommended. Up to 10 expected outcomes of the release. Internal only."),
    baselineDate: z.iso.date({ error: "Use a calendar date such as 2026-12-02." }).optional()
      .describe("Optional. The UTC day the team agreed the release's scope, such as 2026-12-02. Internal only. The scope at the end of that day is rebuilt from the history file, and changes after it are shown as scope changes. Only a person sets it, in a reviewed pull request, by hand or with story-map release-baseline."),
  }).describe("Releases run top to bottom in delivery order.");

  const story = object({
    id: id.describe("Stable story ID, such as BUILDER-102. Keep it when renaming or moving the story."),
    title: title.describe("Outcome-focused internal title."),
    activity: id.describe("ID of the activity column this story sits under."),
    step: id.optional().describe("Optional ID of one of its activity's steps. A story without one sits in the activity's No step column when the activity is expanded. Internal only."),
    release: id.describe("ID of the release lane this story belongs to."),
    summary: summary.describe("Optional internal summary, shown when the card is opened."),
    status: z.enum(storyStatuses).default("planned")
      .describe("planned: agreed work awaiting implementation. in-progress: work has started. merged: the work is merged to the default branch but not yet available to its intended users; customers see it as in progress. shipped: available to its intended users. blocked: started or agreed, but cannot continue. cut: deliberately dropped from its release. Blocked and cut stories are hidden by default and never shown to customers."),
    statusReason: z.string().trim().min(1).max(500).optional()
      .describe("Why the story is blocked or cut. Internal only."),
    jobs: storyRefs("job", "The story's personas include the persona that owns each job."),
    personas: storyRefs("persona", "For a persona the story helps without serving one of their jobs. Personas from jobs need not be repeated."),
    dependsOn: z.array(id).max(storyDependsOnMaxItems).optional()
      .describe(`Optional. Up to ${storyDependsOnMaxItems} IDs of stories that must land before this one, most important first. Internal only. The stories waiting for a story are worked out from these lists, so list each dependency once, on the story that waits.`),
    estimate: z.literal(estimatePoints, { error: `Use one of ${estimatePoints.join(", ")} story points.` }).optional()
      .describe(`Optional effort estimate in story points: ${estimatePoints.join(", ")}. Internal only. A story above 13 should be split.`),
    priority: z.enum(storyPriorities, { error: `Use one of ${storyPriorities.join(", ")}.` }).optional()
      .describe("Optional MoSCoW priority: must, should or could have. Internal only. The board shows it as an MH, SH or CH tag."),
    tokens: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional()
      .describe("Optional. Model tokens used to deliver the story, counting input, output and cache tokens, recorded in the pull request that finishes it, such as from `story-map tokens`. Internal only."),
    estimatedCostUsd: z.number().min(0).max(1_000_000_000).optional()
      .describe("Optional. Estimated cost of those tokens in US dollars at API list prices, such as from `story-map tokens`. Internal only. It is not what was billed: a subscription, discount or another provider changes that."),
    updatedBy: z.string().trim().min(1).max(120).optional().describe("Optional. Display name of the person to credit for this edit, when it is not the commit author. The status history credits Git otherwise."),
    notes: z.string().trim().max(4000).optional().describe("Internal engineering notes."),
    sources: z.array(z.string().trim().min(1).max(250)).max(20).optional()
      .describe("Supporting docs, tests or links. The first Markdown link with a #heading becomes the Engineering overview link."),
    customer: customerCopy.optional().describe("Customer-facing copy. Add only when the story is approved for all users."),
  });

  const settings = object({
    stalledAfterWeeks: z.number().int().min(0).max(104).optional()
      .describe("Flag a story as stalled when it has been in progress for longer than this many weeks. Defaults to 4. 0 turns the flag off. Needs the history file from `story-map history`."),
    plans: z.union([
      z.string().trim().min(1).max(250)
        .refine(folder => !/^([a-zA-Z]:)?[\\/]/.test(folder) && !folder.split(/[\\/]/).includes(".."), "Use a folder inside the repository, relative to its root, such as docs/plans."),
      z.literal(false),
    ]).optional()
      .describe("Whether this product keeps delivery plans: the repository-relative folder they go in, such as docs/plans, or false for no plans. Leave it out until a person has chosen, and validate asks for the choice. Set it with `story-map settings --plans`. See Write a delivery plan in docs/story-map.md."),
    storyIds: z.enum(["next", "lowest-free"]).optional()
      .describe("How `story-map add` numbers a new story when --id is left out. next, the default, takes one after the highest number. lowest-free takes the lowest unused number above the lowest one in use. Both use the prefix most stories have and count cut stories, so an ID is never reused."),
    architectureDecisions: z.enum(["recommended", "required"]).optional()
      .describe("How `validate --plans` treats an open plan whose Architecture decisions section is missing, empty, still holds the scaffold's hints, or answers None: with no reason. recommended, the default, reports it as a notice, which never fails. required reports it as a warning, which fails with --strict. See Check the architecture section in plans in docs/story-map.md."),
    draftConfirmation: z.enum(["chat", "terminal"]).optional()
      .describe("Who may confirm a drafted job, persona context or impact item. chat, the default, lets an agent confirm one with `story-map confirm --write --approved <quote>` once a person has approved it in chat. terminal keeps confirming for a person at a terminal, who types the ID back. Only `story-map confirm` reads it, not `pr-check`. See Confirm a draft in docs/story-map.md."),
    upgrade: z.enum(["simple", "advanced"]).optional()
      .describe("How `story-map upgrade` reviews the set-up. simple shows what changes for the team and applies the recommended changes, keeping the host's own edits. advanced also shows each part's diff, to accept or keep one at a time. Leave it out until a person has chosen, and the review asks. --mode overrides it for one run. Set it with `story-map settings --upgrade`. See Choose simple or advanced mode in docs/story-map.md."),
    storyFiles: z.enum(["activity", "story"]).optional()
      .describe("Pilot, a proposal not yet agreed: keeps the stories out of this file, in a stories folder beside it. activity keeps one file per activity, stories/<activity>.yaml. story keeps one file per story, stories/<ID>.yaml. Leave it out to keep every story in this file. Convert a map with `story-map split`. See docs/plans/split-map-files.md."),
  }).describe("Optional settings for everyone who views the map. Hosts can override them.");

  const map = object({
    version: z.literal(1).describe("Story map format version."),
    id: id.describe("Product-specific map ID."),
    title: title.describe("Internal map title."),
    summary: summary.describe("Optional internal map summary."),
    visibility: z.enum(["internal", "all-users"]).default("internal")
      .describe("internal: only internal viewers can see the map. all-users: signed-in users see the customer-facing view."),
    customer: customerCopy.optional().describe("Customer-facing map title and summary. Required when visibility is all-users."),
    settings: settings.optional(),
    personas: z.array(persona).max(personasMaxItems).optional()
      .describe(`Optional. Up to ${personasMaxItems} people the product serves, with their jobs to be done.`),
    activities: z.array(activity).min(1).max(50),
    releases: z.array(release).min(1).max(50),
    stories: z.array(story.describe("Stories appear in this order within each cell.")).max(1000),
  });
  return { map, story, impactItem, persona, job, jobStep, personaContext, activityStep };
}

const strictSchemas = formatSchemas(true);
const lenientSchemas = formatSchemas(false);

type Path = (string | number)[];
type Item = { id?: unknown; activity?: unknown; step?: unknown; release?: unknown; customer?: unknown; jobs?: unknown; personas?: unknown; dependsOn?: unknown; context?: unknown; steps?: unknown };

function items(value: unknown): Item[] {
  return Array.isArray(value) ? value.map(item => item && typeof item === "object" ? item as Item : {}) : [];
}

/**
 * Checks IDs and references across the map. It reads the input defensively, so
 * it can also report these problems for a map with structural errors.
 */
/** A problem the cross-reference checks find, with the rule it breaks. */
type CrossReferenceIssue = { path: Path; message: string; rule: StoryMapRuleId };

function crossReferenceIssues(input: unknown): CrossReferenceIssue[] {
  if (!input || typeof input !== "object") return [];
  const map = input as Record<string, unknown>;
  const issues: CrossReferenceIssue[] = [];
  const issue = (path: Path, message: string, rule: StoryMapRuleId) => issues.push({ path, message, rule });

  if (map.visibility === "all-users" && !map.customer) {
    issue(["customer"], "The all-users view requires customer-facing map copy. Add customer.title, or set visibility to internal.", "customer-copy-required");
  }

  for (const field of ["personas", "activities", "releases", "stories"] as const) {
    const ids = new Set<unknown>();
    items(map[field]).forEach((entry, index) => {
      if (typeof entry.id !== "string") return;
      if (ids.has(entry.id)) issue([field, index, "id"], `Duplicate ID '${entry.id}'. Give one of them a new ID.`, "duplicate-id");
      ids.add(entry.id);
    });
  }

  const activityIds = new Set(items(map.activities).map(activity => activity.id));
  items(map.activities).forEach((activity, activityIndex) => {
    const stepIds = new Set<unknown>();
    items(activity.steps).forEach((step, stepIndex) => {
      if (typeof step.id !== "string") return;
      if (stepIds.has(step.id)) issue(["activities", activityIndex, "steps", stepIndex, "id"], `Duplicate step ID '${step.id}'. Step IDs are unique within their activity, so give one of them a new ID.`, "duplicate-id");
      stepIds.add(step.id);
    });
  });
  const personaIds = new Set(items(map.personas).map(persona => persona.id));
  const jobIds = new Set<unknown>();
  items(map.personas).forEach((persona, personaIndex) => {
    const context = persona.context;
    if (context && typeof context === "object" && !Array.isArray(context)
      && !(["success", "usesToday", "constraints"] as const).some(field => (context as Record<string, unknown>)[field] !== undefined)) {
      issue(["personas", personaIndex, "context"], "Context needs at least one of success, usesToday and constraints. Add one, or remove context.", "empty-persona-context");
    }
    items(persona.jobs).forEach((job, jobIndex) => {
      items(job.steps).forEach((step, stepIndex) => {
        if (typeof step.activity === "string" && !activityIds.has(step.activity)) {
          issue(["personas", personaIndex, "jobs", jobIndex, "steps", stepIndex, "activity"], `Unknown activity '${step.activity}'. Use an activity ID from the map.`, "unknown-reference");
        }
      });
      if (typeof job.id !== "string") return;
      if (jobIds.has(job.id)) issue(["personas", personaIndex, "jobs", jobIndex, "id"], `Duplicate job ID '${job.id}'. Job IDs are unique across the map, so give one of them a new ID.`, "duplicate-id");
      jobIds.add(job.id);
    });
  });

  const activities = new Map(items(map.activities).map(activity => [activity.id, activity]));
  const releases = new Map(items(map.releases).map(release => [release.id, release]));

  const storyIds = new Set(items(map.stories).map(story => story.id).filter(storyId => typeof storyId === "string"));

  items(map.stories).forEach((story, index) => {
    const activity = activities.get(story.activity);
    const release = releases.get(story.release);

    if (typeof story.activity === "string" && !activity) issue(["stories", index, "activity"], `Unknown activity '${story.activity}'. Use an activity ID from the map.`, "unknown-reference");
    if (typeof story.step === "string" && activity) {
      const steps = items(activity.steps);
      if (!steps.some(step => step.id === story.step)) {
        const owner = items(map.activities).find(other => items(other.steps).some(step => step.id === story.step));
        const message = owner && typeof owner.id === "string"
          ? `Step '${story.step}' belongs to activity '${owner.id}', not '${story.activity}'. Move the story to '${owner.id}', or ${steps.length ? `choose a step of '${story.activity}'` : "remove the step"}.`
          : steps.length
            ? `Unknown step '${story.step}'. Use a step ID from activity '${story.activity}': ${steps.map(step => step.id).join(", ")}.`
            : `Unknown step '${story.step}'. Activity '${story.activity}' has no steps, so remove the step or add it to the activity.`;
        issue(["stories", index, "step"], message, "unknown-reference");
      }
    }
    if (typeof story.release === "string" && !release) issue(["stories", index, "release"], `Unknown release '${story.release}'. Use a release ID from the map.`, "unknown-reference");
    for (const [field, known, kind] of [["jobs", jobIds, "job"], ["personas", personaIds, "persona"]] as const) {
      const listed = Array.isArray(story[field]) ? story[field] as unknown[] : [];
      listed.forEach((ref, refIndex) => {
        if (typeof ref !== "string") return;
        if (listed.indexOf(ref) !== refIndex) issue(["stories", index, field, refIndex], `${kind === "job" ? "Job" : "Persona"} '${ref}' is listed twice. Remove one.`, "duplicate-reference");
        else if (!known.has(ref)) issue(["stories", index, field, refIndex], `Unknown ${kind} '${ref}'. Use a ${kind} ID from the map's personas.`, "unknown-reference");
      });
    }
    const dependsOn = Array.isArray(story.dependsOn) ? story.dependsOn as unknown[] : [];
    dependsOn.forEach((ref, refIndex) => {
      if (typeof ref !== "string") return;
      const path = ["stories", index, "dependsOn", refIndex];
      if (dependsOn.indexOf(ref) !== refIndex) issue(path, `Story '${ref}' is listed twice. Remove one.`, "duplicate-reference");
      else if (ref === story.id) issue(path, "A story cannot depend on itself. Remove the dependency.", "dependency-cycle");
      else if (!storyIds.has(ref)) issue(path, `Unknown story '${ref}'. Use a story ID from the map.`, "unknown-reference");
    });
    if (story.customer && activity && !activity.customer) {
      issue(["stories", index, "activity"], "A customer-facing story requires customer-facing copy for its activity. Add customer copy to the activity, or remove it from the story.", "customer-copy-required");
    }
    if (story.customer && release && !release.customer) {
      issue(["stories", index, "release"], "A customer-facing story requires customer-facing copy for its release. Add customer copy to the release, or remove it from the story.", "customer-copy-required");
    }
  });
  issues.push(...dependencyCycleIssues(items(map.stories)));
  return issues;
}

/**
 * Finds each dependency cycle once, such as A → B → A, and reports it on the
 * `dependsOn` entry that closes it. Self-dependencies, duplicates and unknown
 * IDs are reported elsewhere, so they are skipped here.
 */
function dependencyCycleIssues(stories: Item[]): CrossReferenceIssue[] {
  const index = new Map<string, number>();
  stories.forEach((story, storyIndex) => {
    if (typeof story.id === "string" && !index.has(story.id)) index.set(story.id, storyIndex);
  });
  const edges = (storyIndex: number) => {
    const story = stories[storyIndex];
    const listed = Array.isArray(story.dependsOn) ? story.dependsOn as unknown[] : [];
    return listed.flatMap((ref, refIndex) => {
      const to = typeof ref === "string" && ref !== story.id ? index.get(ref) : undefined;
      return to !== undefined && listed.indexOf(ref) === refIndex ? [{ to, refIndex }] : [];
    });
  };
  const issues: CrossReferenceIssue[] = [];
  // 0: not visited, 1: on the current path, 2: done.
  const state = new Array<number>(stories.length).fill(0);
  for (let start = 0; start < stories.length; start++) {
    if (state[start] || typeof stories[start].id !== "string" || index.get(stories[start].id as string) !== start) continue;
    // Iterative depth-first search, so a long chain cannot overflow the stack.
    const path: number[] = [start];
    const next: number[] = [0];
    const children: { to: number; refIndex: number }[][] = [edges(start)];
    state[start] = 1;
    while (path.length) {
      const depth = path.length - 1;
      const edge = children[depth][next[depth]++];
      if (!edge) {
        state[path[depth]] = 2;
        path.pop();
        next.pop();
        children.pop();
        continue;
      }
      if (state[edge.to] === 1) {
        const loop = path.slice(path.indexOf(edge.to)).map(storyIndex => stories[storyIndex].id as string);
        issues.push({
          path: ["stories", path[depth], "dependsOn", edge.refIndex],
          message: `Dependency cycle: ${[...loop, loop[0]].join(" → ")}. Remove one of these dependencies.`,
          rule: "dependency-cycle",
        });
      } else if (state[edge.to] === 0) {
        state[edge.to] = 1;
        path.push(edge.to);
        next.push(0);
        children.push(edges(edge.to));
      }
    }
  }
  return issues;
}

export const storyMapSchema = strictSchemas.map.superRefine((map, context) => {
  for (const { path, message, rule } of crossReferenceIssues(map)) {
    context.addIssue({ code: "custom", path, message, params: { rule } });
  }
}).meta({
  title: "Auto Story Map",
  description: "A Git-backed user story map. Validate cross-references with `story-map validate`.",
});

export type StoryMapDocument = z.infer<typeof storyMapSchema>;
export type ReleaseImpact = z.infer<typeof strictSchemas.impactItem>;
export type StoryMapPersona = z.infer<typeof strictSchemas.persona>;
export type StoryMapJob = z.infer<typeof strictSchemas.job>;
export type StoryMapJobStep = z.infer<typeof strictSchemas.jobStep>;
export type StoryMapActivityStep = z.infer<typeof strictSchemas.activityStep>;
export type StoryMapPersonaContext = z.infer<typeof strictSchemas.personaContext>;

/**
 * Errors make the map invalid. Warnings are advice, and fail validation only with `--strict`.
 * Notices are questions for a person, such as whether to use delivery plans, and never fail validation.
 */
export type StoryMapIssueSeverity = "error" | "warning" | "notice";

export interface StoryMapIssue {
  /** Errors make the map invalid. Warnings are advice: the map still parses and CI passes unless run with `--strict`. */
  severity: StoryMapIssueSeverity;
  /** Location in the map, such as `["stories", 3, "release"]`. Empty for the whole file. */
  path: (string | number)[];
  message: string;
  /** The rule the issue breaks, such as `unknown-reference`. Stable across releases, so scripts can match it. See `storyMapRules`. */
  rule: StoryMapRuleId;
  /** 1-based line in the YAML source, when it can be located. */
  line?: number;
  /** 1-based column in the YAML source, when it can be located. */
  column?: number;
  /** ID of the activity, release or story that contains the issue. */
  itemId?: string;
  /** What a warning asks for, so the Actions tab can group and explain it without reading `message`. Absent on errors. */
  kind?: StoryMapWarningKind;
}

/**
 * Every kind of warning `storyMapWarnings` and `validate --tests` return. `src/actions.ts` gives
 * each a title, who can act on it and the command that fixes it.
 */
export const storyMapWarningKinds = [
  "job-without-stories",
  "step-without-stories",
  "persona-without-stories",
  "stories-without-personas",
  "persona-without-job",
  "confirm-draft-job",
  "confirm-draft-context",
  "confirm-draft-impact",
  "missing-estimate",
  "story-without-tests",
  "missing-impact",
  "missing-status-reason",
  "depends-on-cut",
] as const;
export type StoryMapWarningKind = (typeof storyMapWarningKinds)[number];

// Each kind of warning is also the rule it breaks, so a new kind fails to compile until it is a rule.
const warningKindsAreRules: readonly StoryMapRuleId[] = storyMapWarningKinds;
void warningKindsAreRules;

/** A warning about a valid map, which always says what kind it is. */
export interface StoryMapWarning extends StoryMapIssue {
  severity: "warning";
  kind: StoryMapWarningKind;
}

/** A warning before its rule is set from its kind. */
export type StoryMapWarningDraft = Omit<StoryMapWarning, "rule">;

/** Sets each warning's rule to its kind. */
export const withWarningRules = (warnings: readonly StoryMapWarningDraft[]): StoryMapWarning[] =>
  warnings.map(warning => ({ ...warning, rule: warning.kind }));

/** Names the part of the map an issue is about, such as `stories.3.release (FINANCE-201)`. */
export function describeIssueTarget(issue: StoryMapIssue): string {
  const path = issue.path.join(".") || "map";
  return issue.itemId ? `${path} (${issue.itemId})` : path;
}

export function formatStoryMapIssue(issue: StoryMapIssue): string {
  const line = issue.line ? `line ${issue.line}: ` : "";
  const level = issue.severity === "error" ? "" : `${issue.severity}: `;
  return `${line}${level}${describeIssueTarget(issue)}: ${issue.message}`;
}

export class StoryMapValidationError extends Error {
  readonly issues: StoryMapIssue[];

  constructor(issues: StoryMapIssue[]) {
    super(issues.map(formatStoryMapIssue).join("\n"));
    this.name = "StoryMapValidationError";
    this.issues = issues;
  }
}

/** Each mapping's entries by key, built once so that every lookup is one step per path segment. */
type KeyIndex = WeakMap<Node, Map<unknown, { offset?: number; value: unknown }>>;

function entry(node: Node, key: string | number, keyIndex: KeyIndex) {
  if (!isMap(node)) return undefined;
  let entries = keyIndex.get(node);
  if (!entries) {
    entries = new Map();
    for (const item of node.items) {
      const keyNode = item.key as (Node & { value?: unknown }) | null;
      const name = isScalar(keyNode) ? keyNode.value : keyNode;
      if (!entries.has(name)) entries.set(name, { offset: keyNode?.range?.[0], value: item.value });
    }
    keyIndex.set(node, entries);
  }
  return entries.get(key);
}

/** The nodes from the document root down `path`, stopping where the path leaves the document. */
function nodesAlong(document: Document, path: (string | number)[], keyIndex: KeyIndex) {
  const nodes = [document.contents as Node | null];
  for (const segment of path) {
    const node = nodes[nodes.length - 1];
    const next = isSeq(node) && typeof segment === "number" ? node.items[segment] : node ? entry(node, segment, keyIndex)?.value : undefined;
    if (!next) break;
    nodes.push(next as Node);
  }
  return nodes;
}

function locate(document: Document, lineCounter: LineCounter, keyIndex: KeyIndex, path: (string | number)[], key?: string) {
  const nodes = nodesAlong(document, path, keyIndex);
  for (let depth = nodes.length - 1; depth >= 0; depth--) {
    const node = nodes[depth];
    if (!node?.range) continue;
    let offset = node.range[0];
    if (key !== undefined && depth === path.length) offset = entry(node, key, keyIndex)?.offset ?? offset;
    const { line, col } = lineCounter.linePos(offset);
    return { line, column: col };
  }
  return {};
}

function itemIdAt(data: unknown, path: (string | number)[]) {
  const [field, index] = path;
  if (typeof field !== "string" || typeof index !== "number" || !data || typeof data !== "object") return undefined;
  const list = (data as Record<string, unknown>)[field];
  const item = Array.isArray(list) ? list[index] : undefined;
  const itemId = item && typeof item === "object" ? (item as Record<string, unknown>).id : undefined;
  return typeof itemId === "string" ? itemId : undefined;
}

/**
 * Parses and validates a story map. Throws a `StoryMapValidationError` whose
 * `issues` give the path, item ID and source line of each problem.
 */
export function parseStoryMap(source: string): StoryMapDocument {
  return loadStoryMap(source).map;
}

/**
 * Checks a valid map for problems that should not fail validation, such as a
 * blocked story with no reason. Paths point into the map like error paths.
 */
export function storyMapWarnings(map: StoryMapDocument): StoryMapWarning[] {
  const warnings: StoryMapWarningDraft[] = [];
  const releasesWithShipped = new Set<string>();
  const releasesWithActive = new Set<string>();
  for (const story of map.stories) {
    if (isActiveStatus(story.status)) releasesWithActive.add(story.release);
    if (story.status === "shipped") releasesWithShipped.add(story.release);
  }
  map.releases.forEach((release, index) => {
    if (releasesWithActive.has(release.id) && !release.impact?.length) {
      warnings.push({
        severity: "warning",
        kind: "missing-impact",
        path: ["releases", index],
        message: "Add impact: what the release is expected to change, and how it will be measured.",
        itemId: release.id,
      });
    }
    if (!releasesWithShipped.has(release.id)) return;
    release.impact?.forEach((item, itemIndex) => {
      if (!item.draft) return;
      warnings.push({
        severity: "warning",
        kind: "confirm-draft-impact",
        path: ["releases", index, "impact", itemIndex, "draft"],
        message: `Confirm the drafted impact for “${item.metric}” and remove draft: true. The release has shipped stories.`,
        itemId: release.id,
      });
    });
  });
  const cutStories = new Set(map.stories.filter(story => story.status === "cut").map(story => story.id));
  const releasesWithEstimates = new Map<string, number>();
  for (const story of map.stories) {
    if (story.estimate !== undefined) releasesWithEstimates.set(story.release, (releasesWithEstimates.get(story.release) ?? 0) + 1);
  }
  map.stories.forEach((story, index) => {
    if ((story.status === "planned" || story.status === "in-progress") && story.estimate === undefined
      && (releasesWithEstimates.get(story.release) ?? 0) > 0) {
      warnings.push({
        severity: "warning",
        kind: "missing-estimate",
        path: ["stories", index],
        message: "Add an estimate: other stories in this release have one, so the release total leaves this story out.",
        itemId: story.id,
      });
    }
    if (story.status !== "cut") {
      story.dependsOn?.forEach((ref, refIndex) => {
        if (!cutStories.has(ref)) return;
        warnings.push({
          severity: "warning",
          kind: "depends-on-cut",
          path: ["stories", index, "dependsOn", refIndex],
          message: `Depends on ${ref}, which is cut, so that work will not land. Remove the dependency, or cut or replan this story.`,
          itemId: story.id,
        });
      });
    }
    if ((story.status === "blocked" || story.status === "cut") && !story.statusReason) {
      warnings.push({
        severity: "warning",
        kind: "missing-status-reason",
        path: ["stories", index, "status"],
        message: `Add a statusReason explaining why the story is ${story.status}.`,
        itemId: story.id,
      });
    }
  });
  warnings.push(...personaWarnings(map));
  return withWarningRules(warnings);
}

/**
 * Advice about personas and jobs: ones no story uses, stories that say nothing
 * about who they are for, and drafts that have shipped. A map with no personas,
 * or no active stories yet, gets none.
 */
function personaWarnings(map: StoryMapDocument): StoryMapWarningDraft[] {
  const personas = map.personas ?? [];
  const active = map.stories.filter(story => isActiveStatus(story.status));
  if (!personas.length || !active.length) return [];
  const warnings: StoryMapWarningDraft[] = [];
  const resolve = storyPersonaResolver(map);
  const used = new Set(map.stories.flatMap(story => resolve(story)));
  const served = new Set(active.flatMap(story => story.jobs ?? []));
  const shippedStories = map.stories.filter(story => story.status === "shipped");
  const shipped = new Set(shippedStories.flatMap(story => story.jobs ?? []));
  const shippedFor = new Set(shippedStories.flatMap(story => resolve(story)));
  const stepStories = jobStepCounter(map);
  const activityTitles = new Map(map.activities.map(activity => [activity.id, activity.title]));

  personas.forEach((persona, index) => {
    if (!used.has(persona.id)) {
      warnings.push({
        severity: "warning",
        kind: "persona-without-stories",
        path: ["personas", index],
        message: `No story is for ${persona.title}. Tag the stories that serve them, or remove the persona.`,
        itemId: persona.id,
      });
    }
    persona.jobs?.forEach((job, jobIndex) => {
      if (!served.has(job.id)) {
        warnings.push({
          severity: "warning",
          kind: "job-without-stories",
          path: ["personas", index, "jobs", jobIndex],
          // The first job is the core job, so a gap there matters most.
          message: `${jobIndex === 0 ? "Core job" : "Job"} ${job.id} (${persona.title}) has no stories. Tag the stories that serve it, or review whether the job is still right.`,
          itemId: persona.id,
        });
      }
      // A job with no stories at all is warned about above, so its steps add nothing.
      if (served.has(job.id)) {
        job.steps?.forEach((step, stepIndex) => {
          if (step.activity === undefined || stepStories(job.id, step.activity)) return;
          const activity = activityTitles.get(step.activity) ?? step.activity;
          warnings.push({
            severity: "warning",
            kind: "step-without-stories",
            path: ["personas", index, "jobs", jobIndex, "steps", stepIndex],
            message: `Step “${step.title}” of job ${job.id} (${persona.title}) has no stories in ${activity}. Tag the stories there that serve the job, or point the step to another activity.`,
            itemId: persona.id,
          });
        });
      }
      if (job.draft && shipped.has(job.id)) {
        warnings.push({
          severity: "warning",
          kind: "confirm-draft-job",
          path: ["personas", index, "jobs", jobIndex, "draft"],
          message: `Confirm the drafted job ${job.id} and remove draft: true. Stories that serve it have shipped.`,
          itemId: persona.id,
        });
      }
    });
    if (persona.context?.draft && shippedFor.has(persona.id)) {
      warnings.push({
        severity: "warning",
        kind: "confirm-draft-context",
        path: ["personas", index, "context", "draft"],
        message: `Confirm the drafted context for ${persona.title} and remove draft: true. Stories for them have shipped.`,
        itemId: persona.id,
      });
    }
  });

  const untagged = active.filter(story => !resolve(story).length).length;
  if (untagged * 2 > active.length) {
    warnings.push({
      severity: "warning",
      kind: "stories-without-personas",
      path: ["personas"],
      message: `${untagged} of ${active.length} active stories do not say who they are for. Add the jobs each serves, or its personas.`,
    });
  }

  const byId = new Map(personas.map(persona => [persona.id, persona]));
  map.stories.forEach((story, index) => {
    if (!isActiveStatus(story.status)) return;
    story.personas?.forEach((id, personaIndex) => {
      const persona = byId.get(id);
      if (!persona?.jobs?.length || persona.jobs.some(job => story.jobs?.includes(job.id))) return;
      warnings.push({
        severity: "warning",
        kind: "persona-without-job",
        path: ["stories", index, "personas", personaIndex],
        message: `For ${persona.title}, but serves none of their jobs, so it may not match a known need. Add the job it serves, or draft one.`,
        itemId: story.id,
      });
    });
  });
  return warnings;
}

export interface LoadedStoryMap {
  map: StoryMapDocument;
  /** Problems that do not make the map invalid, in source order. */
  warnings: StoryMapIssue[];
  /** Finds the source position of a path in the map, such as `["stories", 2, "sources", 0]`. */
  locate(path: (string | number)[]): { line?: number; column?: number };
}

/**
 * Brings data written in an earlier version of the format up to date. Both
 * parsers run it before validating. It changes nothing today: when a change
 * to the format renames a field or a status, map the old form to the new one
 * here, so past versions of the map still read correctly.
 */
export function migrateStoryMap(data: unknown): unknown {
  return data;
}

/**
 * Finds repeated scalar keys in each mapping, as the YAML library's own
 * `uniqueKeys` check does, but with one lookup per key. The library compares
 * every key with every earlier one, which takes seconds on a large map.
 */
function duplicateKeyOffsets(document: Document) {
  const offsets: number[] = [];
  visit(document, {
    Map(_, map) {
      const seen = new Set<unknown>();
      for (const { key } of map.items) {
        if (!isScalar(key) || Number.isNaN(key.value)) continue;
        if (seen.has(key.value)) offsets.push(key.range?.[0] ?? 0);
        else seen.add(key.value);
      }
    },
  });
  return offsets;
}

/** Reads the YAML with the same safety settings for every parser: unique keys and a limit on aliases. */
function readYaml(source: string) {
  const lineCounter = new LineCounter();
  const document = parseDocument(source, { uniqueKeys: false, lineCounter });
  const problems: StoryMapIssue[] = document.errors.map(error => {
    const position = error.linePos?.[0];
    return {
      severity: "error" as const,
      path: [],
      message: `${error.message.replace(/ at line \d+, column \d+:[\s\S]*$/, "").trim().replace(/\.?$/, ".")} Fix the YAML at this position.`,
      rule: "yaml-syntax" as const,
      line: position?.line,
      column: position?.col,
    };
  });
  for (const offset of duplicateKeyOffsets(document)) {
    const { line, col } = lineCounter.linePos(offset);
    problems.push({ severity: "error", path: [], message: "Map keys must be unique. Remove or rename the repeated key.", rule: "duplicate-key", line, column: col });
  }
  if (problems.length) {
    problems.sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0));
    throw new StoryMapValidationError(problems);
  }
  return { document, lineCounter, data: migrateStoryMap(document.toJS({ maxAliasCount: 20 })) };
}

/** The value at `path` in parsed YAML, or undefined when the path leaves it. */
function valueAt(data: unknown, path: readonly (string | number)[]) {
  let value = data;
  for (const segment of path) {
    if (!value || typeof value !== "object") return undefined;
    value = (value as Record<string | number, unknown>)[segment];
  }
  return value;
}

/** The rule a schema issue breaks, from its code and, for the cross-reference checks, the rule they set. */
function schemaIssueRule(issue: z.core.$ZodIssue, data: unknown): StoryMapRuleId {
  if (issue.code === "custom") return isStoryMapRuleId(issue.params?.rule) ? issue.params.rule : "invalid-value";
  if (issue.code === "unrecognized_keys") return "unknown-field";
  if (issue.code === "invalid_type" && valueAt(data, issue.path as (string | number)[]) === undefined) return "missing-field";
  return "invalid-value";
}

const errorMessages: z.core.$ZodErrorMap = issue => {
  if (issue.code === "invalid_type" && issue.input === undefined) return "Missing required field.";
  if (issue.code === "invalid_value" && issue.values.length > 1) {
    return `Use one of ${issue.values.map(value => `'${String(value)}'`).join(", ")}.`;
  }
  return undefined;
};

/** Like `parseStoryMap`, but keeps source positions for reporting problems found later. */
export function loadStoryMap(source: string): LoadedStoryMap {
  const { document, lineCounter, data } = readYaml(source);
  const result = storyMapSchema.safeParse(data, { error: errorMessages });
  if (result.success) {
    const keyIndex: KeyIndex = new WeakMap();
    const find = (path: (string | number)[]) => locate(document, lineCounter, keyIndex, path);
    const warnings = storyMapWarnings(result.data)
      .map(warning => ({ ...warning, ...find(warning.path) }))
      .sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
    return { map: result.data, warnings, locate: find };
  }

  // Zod skips the cross-reference checks once a field fails, so run them here
  // too and report every problem in one pass.
  const reported = new Set(result.error.issues.map(issue => `${issue.path.join(".")}\n${issue.message}`));
  const extra = crossReferenceIssues(data)
    .filter(issue => !reported.has(`${issue.path.join(".")}\n${issue.message}`))
    .map(({ rule, ...issue }) => ({ ...issue, code: "custom" as const, params: { rule } }));

  const issues: StoryMapIssue[] = [];
  const keyIndex: KeyIndex = new WeakMap();
  for (const issue of [...result.error.issues, ...extra] as z.core.$ZodIssue[]) {
    const path = issue.path.map(segment => typeof segment === "number" ? segment : String(segment));
    const itemId = itemIdAt(data, path);
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) {
        issues.push({ severity: "error", path: [...path, key], message: "Unknown field. Remove it, or correct its spelling.", rule: "unknown-field", itemId, ...locate(document, lineCounter, keyIndex, path, key) });
      }
      continue;
    }
    issues.push({ severity: "error", path, message: issue.message, rule: schemaIssueRule(issue, data), itemId, ...locate(document, lineCounter, keyIndex, path) });
  }
  issues.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
  throw new StoryMapValidationError(issues);
}

export interface HistoricalStoryMap {
  map: StoryMapDocument;
  /** What was left out to read this version with today's format. */
  dropped: {
    /** Stories that still did not validate, such as one with a status that no longer exists. */
    stories: number;
    /** IDs of the dropped stories, where they had one. */
    storyIds: string[];
    /** Fields the format no longer has. */
    fields: number;
  };
}

const plain = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** Counts the keys in `input` that the parse left out of `output`. */
function droppedFields(input: unknown, output: unknown): number {
  if (Array.isArray(input) && Array.isArray(output)) {
    return input.reduce<number>((total, item, index) => total + droppedFields(item, output[index]), 0);
  }
  if (!plain(input) || !plain(output)) return 0;
  let total = 0;
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    total += Object.hasOwn(output, key) ? droppedFields(value, output[key]) : 1;
  }
  return total;
}

const lenientMap = lenientSchemas.map.extend({ stories: z.array(z.unknown()).max(1000) });

/**
 * Reads a past version of the map, which may use an earlier format. Unlike
 * `loadStoryMap`, it drops fields the format no longer has, drops stories that
 * still do not validate instead of failing the whole map, and skips the
 * cross-reference checks. It still fails on YAML errors and on a map whose
 * other parts do not validate. History and `story-map diff` use it for
 * earlier versions only: the current map is always checked strictly.
 */
export function loadHistoricalStoryMap(source: string): HistoricalStoryMap {
  return parseHistoricalStoryMap(readYaml(source).data);
}

/**
 * Reads a past version of the map from data already parsed, such as a snapshot in the history
 * file, as leniently as `loadHistoricalStoryMap`. Throws `StoryMapValidationError` when it does
 * not validate even leniently.
 */
export function parseHistoricalStoryMap(data: unknown): HistoricalStoryMap {
  const result = lenientMap.safeParse(data, { error: errorMessages });
  if (!result.success) {
    throw new StoryMapValidationError(result.error.issues.map(issue => ({
      severity: "error" as const,
      path: issue.path.map(segment => typeof segment === "number" ? segment : String(segment)),
      message: issue.message,
      rule: schemaIssueRule(issue, data),
    })));
  }

  const { stories: rawStories, ...rest } = result.data;
  let fields = droppedFields({ ...(data as Record<string, unknown>), stories: undefined }, rest);
  const stories: StoryMapDocument["stories"] = [];
  const storyIds: string[] = [];
  for (const raw of rawStories) {
    const story = lenientSchemas.story.safeParse(raw);
    if (story.success) {
      stories.push(story.data);
      fields += droppedFields(raw, story.data);
    } else if (plain(raw) && typeof raw.id === "string") {
      storyIds.push(raw.id);
    }
  }
  return {
    map: { ...rest, stories },
    dropped: { stories: rawStories.length - stories.length, storyIds, fields },
  };
}
