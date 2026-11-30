import type { AnalyticsMilestone } from "./analytics.js";
import type { StoryStatus } from "./status.js";

/** A release's delivery, from the map as it is now, for the summary on its lane. */
export interface ReleaseLaneProgress {
  /**
   * `shipped` when the release has done stories and all of them are shipped. Otherwise
   * `merged`, which counts merged and shipped stories, as the Analytics tab does.
   */
  milestone: AnalyticsMilestone;
  /** Stories that are not cut: the release's active scope. */
  total: number;
  /** Stories complete for the milestone. */
  done: number;
  /** Of `done`, those shipped, the solid part of the bar. */
  shipped: number;
  /** Of `done`, those merged but not shipped. Always 0 for `shipped`. */
  merged: number;
  /** Active stories not done yet, including blocked ones. */
  left: number;
  /** Of `left`, those blocked. */
  blocked: number;
  /** Cut stories, which are left out of every other number. */
  cut: number;
}

/**
 * Works out a release lane's summary from its story counts: how many of its stories are done,
 * left and blocked, with cut stories kept apart. Undefined when the release has no stories.
 */
export function releaseLaneProgress(counts: Readonly<Record<StoryStatus, number>>): ReleaseLaneProgress | undefined {
  const all = Object.values(counts).reduce((sum, count) => sum + count, 0);
  if (all === 0) return undefined;
  const total = all - counts.cut;
  const done = counts.merged + counts.shipped;
  const milestone: AnalyticsMilestone = done > 0 && counts.merged === 0 ? "shipped" : "merged";
  return {
    milestone,
    total,
    done,
    shipped: counts.shipped,
    merged: counts.merged,
    left: total - done,
    blocked: counts.blocked,
    cut: counts.cut,
  };
}
