import type { StoryDependencyProjection, StoryReadinessRisk } from "./readiness.js";
import type { StoryMapDocument, StoryStatus } from "./schema.js";

/** A story in a release's suggested delivery order. */
export interface ReleaseDeliveryStory {
  id: string;
  title: string;
  status: StoryStatus;
  /** The story's release ID. */
  release: string;
  /** False for an unfinished prerequisite from another release. */
  inRelease: boolean;
}

/** A prerequisite that is cut, blocked or in a later release than the story that waits for it. */
export interface ReleaseDeliveryRisk {
  /** The story that waits for the prerequisite: one of the release's stories, or a prerequisite from another release. */
  id: string;
  prerequisite: string;
  prerequisiteTitle: string;
  prerequisiteStatus: StoryStatus;
  /** The prerequisite's release ID. */
  prerequisiteRelease: string;
  risk: StoryReadinessRisk;
}

/**
 * A release's unfinished work as ordered steps, worked out from the recorded `dependsOn` links
 * each time and never saved. Dependency-only: it is not a priority, a claim or approval to build.
 * Internal only.
 */
export interface ReleaseDeliveryOrder {
  /**
   * The release's planned and in-progress stories and their unfinished prerequisites from other
   * releases. Each story comes after every prerequisite it has in an earlier step. Stories in the
   * same step can be built in parallel, and are listed in map order, not ranked.
   */
  steps: { stories: ReleaseDeliveryStory[] }[];
  /** Cut, blocked and later-release prerequisites, in step order. Cut and blocked ones are not in the steps. */
  risks: ReleaseDeliveryRisk[];
  /** IDs of the unfinished prerequisites from other releases, in step order. */
  outside: string[];
  /** True when none of the release's own stories is in the first step, so it cannot start until other releases' work lands. */
  waitsForOtherReleases?: true;
  /** True when none of these stories records a dependency, so the order says nothing yet. */
  noLinks?: true;
}

const unfinished: ReadonlySet<StoryStatus> = new Set(["planned", "in-progress"]);

/**
 * Suggests a delivery order for a release: its planned and in-progress stories, and every
 * unfinished prerequisite they reach in other releases, as steps by longest path from a story
 * with no unfinished prerequisite. Deterministic: the same map always gives the same order.
 * Returns undefined when the release has no planned or in-progress stories.
 */
export function releaseDeliveryOrder(
  map: StoryMapDocument,
  releaseId: string,
  projection: ReadonlyMap<string, StoryDependencyProjection>,
): ReleaseDeliveryOrder | undefined {
  const position = new Map(map.stories.map((story, index) => [story.id, index]));
  const byId = new Map(map.stories.map(story => [story.id, story]));
  const roots = map.stories.filter(story => story.release === releaseId && unfinished.has(story.status));
  if (!roots.length) return undefined;

  const prerequisitesOf = (id: string) => projection.get(id)?.prerequisites ?? [];
  // The release's open stories and the unfinished prerequisites they reach, through unfinished stories only.
  const scope = new Set<string>();
  for (let queue = roots.map(story => story.id); queue.length;) {
    const next: string[] = [];
    for (const id of queue) {
      if (scope.has(id)) continue;
      scope.add(id);
      next.push(...prerequisitesOf(id).filter(prerequisite => unfinished.has(byId.get(prerequisite)?.status ?? "cut")));
    }
    queue = next;
  }

  // The step is the longest path from a story with no unfinished prerequisite. `visiting` guards against a cycle in an unvalidated map.
  const steps = new Map<string, number>();
  const visiting = new Set<string>();
  const stepOf = (id: string): number => {
    const known = steps.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const step = Math.max(-1, ...prerequisitesOf(id).filter(prerequisite => scope.has(prerequisite)).map(stepOf)) + 1;
    visiting.delete(id);
    steps.set(id, step);
    return step;
  };
  const ordered = [...scope].sort((a, b) => stepOf(a) - stepOf(b) || (position.get(a) ?? 0) - (position.get(b) ?? 0));
  const grouped: { stories: ReleaseDeliveryStory[] }[] = [];
  for (const id of ordered) {
    const story = byId.get(id);
    if (!story) continue;
    const step = stepOf(id);
    grouped[step] ??= { stories: [] };
    grouped[step].stories.push({ id, title: story.title, status: story.status, release: story.release, inRelease: story.release === releaseId });
  }
  // Steps are consecutive from 0, since each story is one step after its latest prerequisite.
  const compact = grouped.filter(Boolean);

  const risks = ordered.flatMap(id => (projection.get(id)?.readiness?.blocking ?? []).flatMap((item): ReleaseDeliveryRisk[] =>
    item.risk
      ? [{ id, prerequisite: item.id, prerequisiteTitle: item.title, prerequisiteStatus: item.status, prerequisiteRelease: item.release, risk: item.risk }]
      : []));
  const outside = ordered.filter(id => byId.get(id)?.release !== releaseId);
  const firstStep = compact[0]?.stories ?? [];
  const noLinks = [...scope].every(id => !prerequisitesOf(id).length);
  return {
    steps: compact,
    risks,
    outside,
    ...(firstStep.some(story => story.inRelease) ? {} : { waitsForOtherReleases: true as const }),
    ...(noLinks ? { noLinks: true as const } : {}),
  };
}

/** What the release panel and the CLI say under the order, so neither reads it as a ranking. */
export const deliveryOrderCaveat =
  "Order follows recorded dependsOn links only. It is not priority, a claim or approval to build, and stories in the same step can be built in parallel. Missing links are unknown, not independence.";

/** “Ready now”, “After step 1”, with “any order” when the step has more than one story. */
export function deliveryStepLabel(index: number, size: number): string {
  return `${index === 0 ? "Ready now" : `After step ${index}`}${size > 1 ? " · any order" : ""}`;
}

const be = (n: number) => (n === 1 ? "is" : "are");

/** One sentence per risk, such as “ESM-140 depends on ESM-142, which is cut.” `releaseName` names a release. */
export function deliveryRiskText(risk: ReleaseDeliveryRisk, releaseName: (id: string) => string = id => id): string {
  const what = risk.risk === "later-release" ? `in a later release, ${releaseName(risk.prerequisiteRelease)}` : risk.risk;
  return `${risk.id} depends on ${risk.prerequisite}, which is ${what}.`;
}

/** The line about prerequisites outside the release, or undefined when there are none. */
export function deliveryOutsideText(order: ReleaseDeliveryOrder, releaseName: string): string | undefined {
  if (!order.outside.length) return undefined;
  const n = order.outside.length;
  const lead = `${n} unfinished ${n === 1 ? "prerequisite" : "prerequisites"} ${be(n)} outside ${releaseName}: ${order.outside.join(", ")}.`;
  return order.waitsForOtherReleases ? `${lead} Nothing in this release can start until work in other releases lands.` : lead;
}
