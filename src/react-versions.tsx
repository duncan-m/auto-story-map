import type { ReactNode } from "react";
import { hasStoryMapChanges, needsPersonLabels, type GroupChanges, type StoryDiffRef, type StoryMapDiff, type StoryUpdate } from "./diff.js";
import { CloseButton, popoverTarget } from "./react-parts.js";
import { storyStatusLabels } from "./status.js";
import type { StoryMapNamedVersion, StoryMapVersions } from "./view-versions.js";

// The internal board's Version picker, the banner at an earlier version and its What changed since
// panel (ESM-115). Every control is a link or a popover button, so it all works without JavaScript.

/** The links the version controls need, built by the board so they keep its filters. */
export interface VersionHrefs {
  /** The board at a version, or the current map without one. With a story, its panel opens there. */
  version: (id?: string, story?: string) => string;
  /** The picker listing every named version again. */
  showAll: string;
  /** A story's panel on the current map. */
  story: (id: string) => string;
}

/** The anchor the story panel's link scrolls to, so the opened picker is in view. */
export const versionMenuAnchor = "esm-versions";

/** How many items each list in the What changed since panel shows before “and n more”. */
const listedItems = 5;

const shortCommit = (commit: string) => commit.slice(0, 7);
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function ClockIcon() {
  return (
    <svg className="esm-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="8" cy="8" r="6.2" />
      <path d="M8 4.6V8l2.4 1.5" />
    </svg>
  );
}

/** “27 Nov 2026 · 1200a72”, or “· 0.7.9 shipped” for a version named by a shipped release. */
function versionMeta(version: StoryMapNamedVersion, date: Intl.DateTimeFormat) {
  const names = version.shippedReleases.map(title => title.split(":")[0].trim() || title);
  const releases = names.length > 2 ? `${names.length} releases` : names.join(" and ");
  const shipped = !version.tags.length && names.length ? ` · ${releases} shipped` : "";
  return <>{date.format(new Date(version.at))}{shipped || <>{" · "}<code>{shortCommit(version.commit)}</code></>}</>;
}

/**
 * The toolbar's Version menu: Current, then the named versions, newest first, each a link that sets
 * `?version=`. With `?versionsOf=`, it opens on the versions that changed that story.
 */
export function VersionMenu({ versions, hrefs, date }: { versions: StoryMapVersions; hrefs: VersionHrefs; date: Intl.DateTimeFormat }) {
  const { shown, story } = versions;
  const summaries = new Map(story?.versions.map(item => [item.id, item.summary]));
  const listed = story ? versions.named.filter(version => summaries.has(version.id)) : versions.named;
  return (
    <details className="esm-menu esm-version-menu" id={versionMenuAnchor} open={story ? true : undefined}>
      <summary className="esm-select esm-menu-button esm-version-button">
        <ClockIcon />
        <span className="esm-visually-hidden">Version: </span>
        {shown?.id ?? "Current"}
      </summary>
      <div className="esm-menu-panel esm-version-panel">
        <p className="esm-version-hint">
          {story
            ? <>Versions that changed <strong>{story.id}</strong> · <a href={hrefs.showAll}>Show all</a></>
            : "Named versions, newest first"}
        </p>
        <ul>
          <li>
            <a className="esm-version-option" href={hrefs.version(undefined, story?.id)} aria-current={shown ? undefined : "true"}>
              <span className="esm-version-name">Current</span>
              <span className="esm-version-meta">Latest</span>
            </a>
          </li>
          {listed.map(version => (
            <li key={version.commit}>
              <a className="esm-version-option" href={hrefs.version(version.id, story?.id)} aria-current={shown?.commit === version.commit ? "true" : undefined}>
                <span className="esm-version-name">{version.id}</span>
                <span className="esm-version-meta">
                  {story ? <>{date.format(new Date(version.at))} · {summaries.get(version.id)}</> : versionMeta(version, date)}
                </span>
              </a>
            </li>
          ))}
        </ul>
        {story && !listed.length && <p className="esm-version-hint">No named version changed it.</p>}
        {!story && versions.skipped
          ? <p className="esm-version-hint">{`${plural(versions.skipped, "older named version is", "older named versions are")} not kept. story-map --at reads every version.`}</p>
          : null}
      </div>
    </details>
  );
}

/** The banner across the board at an earlier version, with What changed since and a link back. */
export function VersionBanner({ shown, panelId, currentHref, longDate }: { shown: StoryMapNamedVersion; panelId: string; currentHref: string; longDate: Intl.DateTimeFormat }) {
  return (
    <div className="esm-version-banner" role="status">
      <ClockIcon />
      <p>
        {"You’re viewing the map as of "}<strong>{shown.id}</strong>{`, ${longDate.format(new Date(shown.at))}. `}
        <button type="button" className="esm-version-changes" aria-haspopup="dialog" {...popoverTarget(panelId)}>{`What changed since ${shown.id}`}</button>
        {" · "}
        <a href={currentHref}>Back to the current map</a>
      </p>
    </div>
  );
}

/** The first few items of a list, then “and n more”. */
function Listed<Item>({ items, render, className = "esm-diff-bullets" }: { items: readonly Item[]; render: (item: Item, index: number) => ReactNode; className?: string }) {
  if (!items.length) return null;
  const more = items.length - listedItems;
  return (
    <ul className={className}>
      {items.slice(0, listedItems).map(render)}
      {more > 0 && <li className="esm-diff-more">{`and ${more} more`}</li>}
    </ul>
  );
}

/** “Status: Planned → Shipped”, “Release: 0.8.0 → 0.8.2” and the other changes to one story, as `story-map diff` lists them. */
export function storyUpdateLines(update: StoryUpdate): string[] {
  const ids = (list: string[]) => list.join(", ") || "none";
  const either = (value: string | number | undefined) => value ?? "none";
  return [
    update.status && `Status: ${storyStatusLabels[update.status.from]} → ${storyStatusLabels[update.status.to]}`,
    update.activity && `Activity: ${update.activity.from} → ${update.activity.to}`,
    update.step && `Step: ${either(update.step.from)} → ${either(update.step.to)}`,
    update.release && `Release: ${update.release.from} → ${update.release.to}`,
    update.titleChange && `Renamed from “${update.titleChange.from}”`,
    update.estimate && `Estimate: ${either(update.estimate.from)} → ${either(update.estimate.to)}`,
    update.priority && `Priority: ${either(update.priority.from)} → ${either(update.priority.to)}`,
    update.dependsOn && `Depends on: ${ids(update.dependsOn.from)} → ${ids(update.dependsOn.to)}`,
    update.jobs && `Jobs: ${ids(update.jobs.from)} → ${ids(update.jobs.to)}`,
    update.personas && `Personas: ${ids(update.personas.from)} → ${ids(update.personas.to)}`,
    update.details.length ? `Edited ${update.details.join(", ")}` : undefined,
  ].filter((line): line is string => !!line);
}

function groupLines(noun: string, changes: GroupChanges) {
  return [
    ...changes.added.map(group => `Added ${noun} ${group.title}`),
    ...changes.renamed.map(group => `Renamed ${noun} “${group.from}” to “${group.title}”`),
    ...changes.removed.map(group => `Removed ${noun} ${group.title}`),
  ];
}

function StoryGroup({ title, stories, hrefs, change }: { title: string; stories: readonly StoryDiffRef[]; hrefs: VersionHrefs; change: (story: StoryDiffRef) => string[] }) {
  if (!stories.length) return null;
  return (
    <details className="esm-diff-group" open>
      <summary><h5>{title}</h5><span className="esm-diff-count">{stories.length}</span></summary>
      <Listed
        className="esm-diff-rows"
        items={stories}
        render={story => (
          <li key={story.id}>
            <span><a className="esm-card-id" href={hrefs.story(story.id)}>{story.id}</a> {story.title}</span>
            {change(story).map(line => <span className="esm-diff-change" key={line}>{line}</span>)}
          </li>
        )}
      />
    </details>
  );
}

/** The `story-map diff` summary between a version and the current map, in a panel. */
export function VersionChangesPanel({ shown, panelId, hrefs, date }: { shown: StoryMapNamedVersion & { changes: StoryMapDiff }; panelId: string; hrefs: VersionHrefs; date: Intl.DateTimeFormat }) {
  const titleId = `${panelId}-title`;
  const diff = shown.changes;
  const { added, removed, updated } = diff.stories;
  const statusChanged = updated.filter(story => story.status);
  const edited = updated.filter(story => !story.status);
  const totals = [
    [added.length, "story added", "stories added"],
    [statusChanged.length, "changed status", "changed status"],
    [edited.length, "moved or edited", "moved or edited"],
    [removed.length, "story removed", "stories removed"],
    [diff.releases.added.length, "release added", "releases added"],
  ] as const;
  const storyLink = (ref: StoryDiffRef) => <a className="esm-card-id" href={hrefs.story(ref.id)}>{ref.id}</a>;
  const structure = [...groupLines("activity", diff.activities), ...groupLines("release", diff.releases)];
  return (
    <div className="esm-detail esm-version-detail" id={panelId} popover="auto" role="dialog" aria-labelledby={titleId}>
      <div className="esm-detail-head">
        <div>
          <p className="esm-card-id">Compared with the current map</p>
          <h3 id={titleId}>{`What changed since ${shown.id}`}</h3>
        </div>
        <div className="esm-detail-actions"><CloseButton panelId={panelId} /></div>
      </div>
      <p className="esm-detail-summary">{`${shown.id}, ${date.format(new Date(shown.at))} (`}<code>{shortCommit(shown.commit)}</code>), to the current map.</p>
      {!hasStoryMapChanges(diff) ? <p className="esm-detail-summary">Nothing has changed since then.</p> : <>
        <ul className="esm-diff-totals">
          {totals.filter(([count]) => count > 0).map(([count, one, many]) => <li key={one}><strong>{count}</strong> {count === 1 ? one : many}</li>)}
        </ul>
        {diff.customer.length > 0 && (
          <section className="esm-detail-section">
            <h4>Customer-facing changes</h4>
            <Listed items={diff.customer} render={change => (
              <li key={change.id}>
                <strong>{change.change === "now-visible" ? "Now visible:" : change.change === "no-longer-visible" ? "No longer visible:" : "Updated:"}</strong>{" "}
                {storyLink(change)} “{change.title}”{change.details.length ? `: ${change.details.join("; ")}` : ""}
              </li>
            )} />
          </section>
        )}
        {diff.needsPerson.length > 0 && (
          <section className="esm-detail-section">
            <h4>Needs a person</h4>
            <Listed items={diff.needsPerson} render={(change, index) => (
              <li key={index}><strong>{`${needsPersonLabels[change.rule]}:`}</strong>{` ${change.itemType} `}<code>{change.itemId}</code>{` ${change.title}: ${change.change}`}</li>
            )} />
          </section>
        )}
        {diff.blockedOrCut.length > 0 && (
          <section className="esm-detail-section">
            <h4>Blocked and cut</h4>
            <Listed items={diff.blockedOrCut} render={change => (
              <li key={change.id}>
                <strong>{change.change === "entered" ? `${storyStatusLabels[change.to]}:` : `No longer ${storyStatusLabels[change.from ?? change.to].toLowerCase()}:`}</strong>{" "}
                {storyLink(change)} {change.title}{change.change === "entered" ? ` (${change.from ? `was ${storyStatusLabels[change.from]}` : "added"}).` : `, now ${storyStatusLabels[change.to]}.`}
                {change.reason ? ` Reason: ${change.reason}` : ""}
              </li>
            )} />
          </section>
        )}
        {(added.length > 0 || updated.length > 0 || removed.length > 0) && (
          <section className="esm-detail-section">
            <h4>Stories</h4>
            <StoryGroup title="Changed status" stories={statusChanged} hrefs={hrefs} change={story => storyUpdateLines(story as StoryUpdate)} />
            <StoryGroup title="Moved or edited" stories={edited} hrefs={hrefs} change={story => storyUpdateLines(story as StoryUpdate)} />
            <StoryGroup title="Added" stories={added} hrefs={hrefs} change={story => {
              const addition = added.find(item => item.id === story.id);
              return addition ? [`Added to ${addition.activity} / ${addition.release} as ${storyStatusLabels[addition.status]}`] : [];
            }} />
            {removed.length > 0 && (
              <details className="esm-diff-group" open>
                <summary><h5>Removed</h5><span className="esm-diff-count">{removed.length}</span></summary>
                <Listed className="esm-diff-rows" items={removed} render={story => <li key={story.id}><span><span className="esm-card-id">{story.id}</span> {story.title}</span></li>} />
              </details>
            )}
          </section>
        )}
        {structure.length > 0 && (
          <section className="esm-detail-section">
            <h4>Activities and releases</h4>
            <Listed items={structure} render={line => <li key={line}>{line}</li>} />
          </section>
        )}
      </>}
      <p className="esm-version-footnote">The same summary as <code>{`story-map diff ${shown.id}`}</code>. Each story opens its panel on the current map.</p>
    </div>
  );
}
