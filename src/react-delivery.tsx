import type { ReactNode } from "react";
import { flowWaitingStatuses, type FlowDay, type FlowWaitingStory, type StoryMapFlow } from "./flow.js";
import { AnalyticsRowsTable, plural } from "./react-parts.js";
import {
  baselineChangeLabels,
  baselineChangePoints,
  baselineGapText,
  type BaselineChange,
  type ReleaseBaseline,
} from "./release-baseline.js";
import { storyStatuses, storyStatusLabels, type StoryStatus } from "./status.js";

// The Analytics tab's Scope view (ESM-136) and Flow view (ESM-138). Each is a description, a
// one-sentence finding, a few tiles, a chart whose table is the accessible data, and a history
// note at the foot. Every link is an ordinary link, so it all works without JavaScript.

/** What the views need from the board: formats, links and where the history starts. */
export interface DeliveryViewContext {
  /** A UTC time as a day, such as “23 Nov 2026”. */
  date: (at: string) => string;
  /** A UTC time as a short day for chart axes and tables, such as “23 Nov”. */
  day: (at: string) => string;
  /** A duration, such as “22 hours” or “3.2 days”. */
  duration: (ms: number) => string;
  /** “History known from …”, for the note at the foot of the view, given where the history starts. */
  historyNote: (knownFrom: string | undefined) => string;
  storyHref: (id: string) => string | undefined;
  pullRequestHref: (number: number) => string | undefined;
  commitHref: (commit: string) => string | undefined;
  /** A release's short name, such as “0.7.6”, or its ID when it is not in the map. */
  releaseName: (id: string) => string;
  baseId: string;
}

function StoryName({ id, title, href }: { id: string; title?: string; href?: string }) {
  const name = <><span className="esm-card-id">{id}</span>{title}</>;
  return href ? <a href={href}>{name}</a> : name;
}

const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0");

/** Points under the tiles, such as “Points: 21 at the baseline, +17 with stories added or moved in, +20 estimated later, so 58 today.” */
function baselinePointsText(baseline: Required<Pick<ReleaseBaseline, "scope" | "today" | "totals">>) {
  const { scope, today, totals } = baseline;
  const withStories = totals.added.points + totals["moved-in"].points + totals["moved-out"].points + totals.cut.points;
  const parts = [`${scope.points} at the baseline`];
  if (withStories) parts.push(`${signed(withStories)} with stories that came or went`);
  if (totals["re-estimated"].count) parts.push(`${signed(totals["re-estimated"].points)} re-estimated`);
  if (totals["estimated-later"].count) parts.push(`${signed(totals["estimated-later"].points)} estimated later`);
  if (totals["estimate-removed"].count) parts.push(`${signed(totals["estimate-removed"].points)} with estimates removed`);
  const missing = today.stories - today.estimated;
  const unestimated = missing ? ` ${plural(missing, "story has", "stories have")} no estimate, so ${missing === 1 ? "it counts" : "they count"} in stories only.` : "";
  return `Points: ${parts.join(", ")}, so ${today.points} today.${unestimated}`;
}

/** The finding after “In 0.7.6:”. */
function baselineFinding(baseline: Required<Pick<ReleaseBaseline, "scope" | "today" | "totals">>) {
  const { scope, today, totals } = baseline;
  const came = [["added", totals.added.count], ["moved in", totals["moved-in"].count]].filter(([, n]) => n).map(([word, n]) => `${n} ${word}`);
  const went = totals["moved-out"].count + totals.cut.count;
  if (!came.length && !went) {
    return totals["re-estimated"].count || totals["estimated-later"].count || totals["estimate-removed"].count
      ? `no story came or went since the baseline, but estimates changed from ${scope.points} points to ${today.points}.`
      : "nothing has changed since the baseline.";
  }
  const verb = today.stories > scope.stories ? "grew" : today.stories < scope.stories ? "shrank" : "stayed";
  const size = verb === "stayed" ? `at ${plural(scope.stories, "story", "stories")}` : `from ${plural(scope.stories, "story", "stories")} to ${today.stories}`;
  const cut = went ? `${went} moved out or cut` : "none moved out or cut";
  return `it ${verb} ${size}, with ${came.length ? came.join(", ") : "none added"} and ${cut}.`;
}

/** The scope in stories at the end of each day since the baseline, from the baseline and its changes. */
function baselineSeries(baseline: Required<Pick<ReleaseBaseline, "scope">> & ReleaseBaseline, now: number) {
  const dayMs = 24 * 60 * 60 * 1000;
  const first = Date.parse(baseline.end) - dayMs;
  const lastKnown = Math.min(now, Date.parse(baseline.generatedAt ?? baseline.end));
  const last = Math.max(first, Math.floor(lastKnown / dayMs) * dayMs);
  const oldestFirst = [...baseline.changes].reverse();
  const points: { start: number; stories: number }[] = [];
  let index = 0;
  let stories = baseline.scope.stories;
  // At most about a year of days, so an old baseline still draws quickly.
  const from = Math.max(first, last - 365 * dayMs);
  for (let start = first; start <= last; start += dayMs) {
    while (index < oldestFirst.length && Date.parse(oldestFirst[index].at) < start + dayMs) stories += oldestFirst[index++].scope.stories;
    if (start >= from) points.push({ start, stories });
  }
  return points;
}

/** The scope in stories each day since the baseline, against the baseline. The tiles and table hold the same numbers. */
function BaselineChart({ baseline, context, now }: { baseline: Required<Pick<ReleaseBaseline, "scope">> & ReleaseBaseline; context: DeliveryViewContext; now: number }) {
  const series = baselineSeries(baseline, now);
  if (series.length < 2) return null;
  const [width, height, left, top, bottom] = [1000, 200, 36, 16, 28];
  const highest = Math.max(1, baseline.scope.stories, ...series.map(point => point.stories));
  const x = (index: number) => left + (index / (series.length - 1)) * (width - left - 8);
  const y = (value: number) => top + (1 - value / highest) * (height - top - bottom);
  const line = series.map((point, index) => `${index ? "L" : "M"}${x(index).toFixed(1)},${y(point.stories).toFixed(1)}`).join(" ");
  const base = y(baseline.scope.stories);
  const area = `${line} L${x(series.length - 1).toFixed(1)},${base.toFixed(1)} L${x(0).toFixed(1)},${base.toFixed(1)} Z`;
  const ticks = [...new Set([0, Math.round(highest / 2), highest])];
  const labels = series.length <= 8 ? series.map((_, index) => index) : [0, Math.floor((series.length - 1) / 2), series.length - 1];
  const latest = series[series.length - 1].stories;
  return (
    <figure className="esm-analytics-figure">
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: on a phone the chart scrolls sideways, so keyboard users need to focus it to scroll it. */}
      <div className="esm-chart-scroll" role="region" tabIndex={0} aria-label="Scope chart">
        <svg className="esm-scope-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Scope by day since the baseline: ${baseline.scope.stories} stories on ${context.day(`${baseline.date}T00:00:00Z`)}, ${latest} by ${context.day(new Date(series[series.length - 1].start).toISOString())}.`}>
          {ticks.map(tick => <g key={tick}><line className="esm-chart-grid" x1={left} x2={width - 8} y1={y(tick)} y2={y(tick)} /><text className="esm-chart-tick" x={left - 8} y={y(tick) + 4} textAnchor="end">{tick}</text></g>)}
          <path className="esm-scope-growth" d={area} />
          <line className="esm-scope-base" x1={left} x2={width - 8} y1={base} y2={base} />
          <path className="esm-scope-line" d={line} />
          {labels.map(index => <text key={index} className="esm-chart-tick" x={x(index)} y={height - 8} textAnchor={index === 0 ? "start" : index === series.length - 1 ? "end" : "middle"}>{context.day(new Date(series[index].start).toISOString())}</text>)}
        </svg>
      </div>
      <figcaption className="esm-chart-key" aria-hidden="true">
        <span><i data-key="scope" />Scope</span>
        <span><i data-key="base" />Baseline scope</span>
        <span><i data-key="growth" />Changed since the baseline</span>
      </figcaption>
    </figure>
  );
}

function BaselineChangeRow({ change, context, title }: { change: BaselineChange; context: DeliveryViewContext; title?: string }) {
  const pullRequest = change.pullRequest !== undefined ? context.pullRequestHref(change.pullRequest) : undefined;
  const commit = context.commitHref(change.commit);
  const source = change.pullRequest !== undefined ? `#${change.pullRequest}` : change.commit.slice(0, 7);
  const href = pullRequest ?? commit;
  const other = change.release && <span className="esm-analytics-cov">{`${change.kind === "moved-in" ? "from" : "to"} ${context.releaseName(change.release)}`}</span>;
  const label = change.reinstated ? "Added, reinstated" : baselineChangeLabels[change.kind];
  return (
    <tr>
      <td>{context.day(change.at)}</td>
      <th scope="row" className="esm-analytics-story"><StoryName id={change.storyId} {...(title ? { title } : {})} {...(context.storyHref(change.storyId) ? { href: context.storyHref(change.storyId) } : {})} /></th>
      <td className="esm-analytics-note"><span className="esm-scope-kind" data-kind={change.kind}>{label}</span>{other}{change.alreadyComplete && <span className="esm-analytics-cov">already merged</span>}</td>
      <td>{signed(change.scope.stories)}</td>
      <td>{baselineChangePoints(change) === "no estimate" ? <span className="esm-analytics-none">no estimate</span> : baselineChangePoints(change)}</td>
      <td>{href ? <a href={href}>{source}</a> : source}</td>
    </tr>
  );
}

/** A release's tiles: the baseline, how much it grew and shrank, and today. */
function BaselineTiles({ baseline, context }: { baseline: Required<Pick<ReleaseBaseline, "scope" | "today" | "totals">> & ReleaseBaseline; context: DeliveryViewContext }) {
  const { scope, today, totals } = baseline;
  const grew = totals.added.count + totals["moved-in"].count;
  const shrank = totals["moved-out"].count + totals.cut.count;
  const grewNote = grew ? `stories: ${[[totals.added.count, "added"], [totals["moved-in"].count, "moved in"]].filter(([n]) => n).map(([n, word]) => `${n} ${word}`).join(", ")}` : "none added or moved in";
  const shrankNote = shrank ? `stories: ${[[totals["moved-out"].count, "moved out"], [totals.cut.count, "cut"]].filter(([n]) => n).map(([n, word]) => `${n} ${word}`).join(", ")}` : "none moved out or cut";
  return (
    <dl className="esm-analytics-totals">
      <div className="esm-analytics-total"><dt>{`Baseline, ${context.day(`${baseline.date}T00:00:00Z`)}`}</dt><dd>{scope.stories}<small>{`stories, ${scope.points} points`}</small></dd></div>
      <div className="esm-analytics-total"><dt>Grew by</dt><dd>{signed(grew)}<small>{grewNote}</small></dd></div>
      <div className="esm-analytics-total"><dt>Shrank by</dt><dd>{shrank}<small>{shrankNote}</small></dd></div>
      <div className="esm-analytics-total"><dt>Today</dt><dd>{today.stories}<small>{`stories, ${today.points} points`}</small></dd></div>
    </dl>
  );
}

/**
 * The Scope view (`show=scope`): a release's scope on its baseline day and each change since,
 * so a release that grew is not mistaken for one running late.
 */
export function ScopeView({ release, releaseName, baseline, titles, context, now }: {
  release: string;
  releaseName: string;
  baseline?: ReleaseBaseline;
  /** Story titles by ID, for the table. */
  titles: ReadonlyMap<string, string>;
  context: DeliveryViewContext;
  now: number;
}) {
  const intro = <p className="esm-analytics-intro">The dashed line is the scope the team agreed on the baseline date. Anything above it arrived later, so the release grew rather than slowed.</p>;
  if (!baseline) {
    return (
      <div className="esm-analytics esm-analytics-part">
        <h3>Scope since baseline</h3>
        {intro}
        <p className="esm-analytics-finding"><strong>{`${releaseName} has no baseline.`}</strong>{" When the team agrees its scope, a person sets one in a pull request with "}<code>{`story-map release-baseline ${release}`}</code>.</p>
      </div>
    );
  }
  if (!baseline.scope || !baseline.today || !baseline.totals) {
    return (
      <div className="esm-analytics esm-analytics-part">
        <h3>Scope since baseline</h3>
        {intro}
        <p className="esm-analytics-finding"><strong>{`Baseline ${context.date(`${baseline.date}T00:00:00Z`)}:`}</strong>{` ${baselineGapText(baseline, context.date)}`}</p>
      </div>
    );
  }
  const known = { ...baseline, scope: baseline.scope, today: baseline.today, totals: baseline.totals };
  const rows = baseline.changes.map((change, index) => <BaselineChangeRow key={`${change.commit}-${change.storyId}-${index}`} change={change} context={context} {...(titles.get(change.storyId) ? { title: titles.get(change.storyId) } : {})} />);
  const undated = baseline.undated.length
    ? ` ${plural(baseline.undated.length, "story", "stories")} in ${releaseName} ${baseline.undated.length === 1 ? "is" : "are"} not in the history yet, so ${baseline.undated.length === 1 ? "it is" : "they are"} in no count: ${baseline.undated.join(", ")}.`
    : "";
  return (
    <div className="esm-analytics esm-analytics-part">
      <h3>Scope since baseline</h3>
      {intro}
      <p className="esm-analytics-finding"><strong>{`In ${releaseName}:`}</strong>{` ${baselineFinding(known)}`}</p>
      <BaselineTiles baseline={known} context={context} />
      <p className="esm-analytics-points">{baselinePointsText(known)}</p>
      <BaselineChart baseline={known} context={context} now={now} />
      {rows.length ? (
        <AnalyticsRowsTable
          columns={["Date (UTC)", "Story", "Change", "Stories", "Points", "Pull request"]}
          widths={["12%", "40%", "22%", "8%", "8%", "10%"]}
          rows={rows}
          caption={`Changes to the scope of ${releaseName} since its baseline on ${context.date(`${baseline.date}T00:00:00Z`)}, newest first`}
          continued={(from, total) => `Changes ${from} to ${total} to the scope of ${releaseName}, continued`}
          captionId={`${context.baseId}-scope-caption`}
          textColumns={3}
          more={count => `Show ${count} more ${count === 1 ? "change" : "changes"}`}
        />
      ) : <p className="esm-empty">No changes since the baseline.</p>}
      <p className="esm-analytics-coverage">
        {`${context.historyNote(baseline.knownFrom)}The baseline is the scope at the end of ${context.date(`${baseline.date}T00:00:00Z`)}, UTC. Points are each story's estimate at the time, and stories with no estimate are counted in stories, never as zero points. Changes in status on the way to delivery are not scope changes.${undated}`}
      </p>
    </div>
  );
}

/** The order of the flow's bands, bottom up: done work at the bottom, so piles of waiting work sit on top of it. */
const flowBands: readonly StoryStatus[] = ["shipped", "merged", "in-progress", "blocked", "planned", "cut"];

/** Stories by status at the end of each day, as stacked bands. The table below is the accessible data. */
function FlowChart({ days, context }: { days: readonly FlowDay[]; context: DeliveryViewContext }) {
  const known = days.map((day, index) => ({ day, index })).filter(item => item.day.counts);
  if (known.length < 2) return null;
  const [width, height, left, top, bottom] = [1000, 240, 36, 16, 28];
  const highest = Math.max(1, ...known.map(item => item.day.total ?? 0));
  const x = (index: number) => left + (index / (days.length - 1)) * (width - left - 8);
  const y = (value: number) => top + (1 - value / highest) * (height - top - bottom);
  const below = known.map(() => 0);
  const bands = flowBands.map(status => {
    const lower = [...below];
    known.forEach((item, position) => { below[position] += item.day.counts?.[status] ?? 0; });
    const upper = known.map((item, position) => `${x(item.index).toFixed(1)},${y(below[position]).toFixed(1)}`);
    const base = known.map((item, position) => `${x(item.index).toFixed(1)},${y(lower[position]).toFixed(1)}`).reverse();
    return { status, d: `M${upper.join(" L")} L${base.join(" L")} Z` };
  });
  const ticks = [...new Set([0, Math.round(highest / 2), highest])];
  const labels = days.length <= 8 ? days.map((_, index) => index) : [0, Math.floor((days.length - 1) / 2), days.length - 1];
  const unknownTo = known[0].index;
  return (
    <figure className="esm-analytics-figure">
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: on a phone the chart scrolls sideways, so keyboard users need to focus it to scroll it. */}
      <div className="esm-chart-scroll" role="region" tabIndex={0} aria-label="Cumulative flow chart. The table below has the same numbers.">
        <svg className="esm-flow-chart" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
          {unknownTo > 0 && <rect className="esm-chart-unknown" x={left} y={top} width={x(unknownTo) - left} height={height - top - bottom} />}
          {ticks.map(tick => <g key={tick}><line className="esm-chart-grid" x1={left} x2={width - 8} y1={y(tick)} y2={y(tick)} /><text className="esm-chart-tick" x={left - 8} y={y(tick) + 4} textAnchor="end">{tick}</text></g>)}
          {bands.map(band => <path key={band.status} className="esm-flow-band" data-status={band.status} d={band.d} />)}
          {labels.map(index => <text key={index} className="esm-chart-tick" x={x(index)} y={height - 8} textAnchor={index === 0 ? "start" : index === days.length - 1 ? "end" : "middle"}>{context.day(`${days[index].date}T00:00:00Z`)}</text>)}
        </svg>
      </div>
      <figcaption className="esm-chart-key" aria-hidden="true">
        {flowBands.map(status => <span key={status}><i data-status={status} />{storyStatusLabels[status]}</span>)}
        {unknownTo > 0 && <span><i data-key="unknown" />Before the history</span>}
      </figcaption>
    </figure>
  );
}

/** The Flow view's finding, after “Across the map:” or “In 0.7.6:”. */
function flowFinding(flow: StoryMapFlow, context: DeliveryViewContext) {
  const known = flow.days.filter(day => day.counts);
  if (!known.length) return "the history does not cover these days yet.";
  const today = known[known.length - 1];
  const waiting = flowWaitingStatuses.map(status => [status, today.counts?.[status] ?? 0] as const).filter(([, n]) => n);
  const now = waiting.length
    ? `${waiting.map(([status, n]) => `${n} ${status === "merged" ? "merged but not shipped" : storyStatusLabels[status].toLowerCase()}`).join(", ")} on ${context.day(`${today.date}T00:00:00Z`)}`
    : "nothing blocked, in progress or waiting to ship";
  const peak = known.reduce((best, day) => ((day.counts?.merged ?? 0) > (best.counts?.merged ?? 0) ? day : best), known[0]);
  const peakMerged = peak.counts?.merged ?? 0;
  const pile = peakMerged > (today.counts?.merged ?? 0) ? `; merged work waiting to ship peaked at ${peakMerged} on ${context.day(`${peak.date}T00:00:00Z`)}` : "";
  return `${now}${pile}.`;
}

function FlowRow({ day, context }: { day: FlowDay; context: DeliveryViewContext }) {
  return (
    <tr className={day.counts ? undefined : "esm-empty"}>
      <th scope="row">{context.day(`${day.date}T00:00:00Z`)}</th>
      {day.counts
        ? <>{storyStatuses.map(status => <td key={status}>{day.counts?.[status]}</td>)}<td>{day.total}</td></>
        : <td colSpan={storyStatuses.length + 1} className="esm-analytics-note">{day.unknown === "after-history" ? "After the history file was made" : "Before the history starts"}</td>}
    </tr>
  );
}

function WaitingRow({ story, context }: { story: FlowWaitingStory; context: DeliveryViewContext }) {
  const href = context.storyHref(story.id);
  return (
    <tr>
      <td><span className="esm-status" data-status={story.status}>{storyStatusLabels[story.status]}</span></td>
      <th scope="row" className="esm-analytics-story"><StoryName id={story.id} title={story.title} {...(href ? { href } : {})} /></th>
      <td className="esm-analytics-note">{context.releaseName(story.release)}</td>
      <td>{story.since ? context.day(story.since) : <span className="esm-analytics-none">before the history</span>}</td>
      <td>{story.waitedMs !== undefined ? context.duration(story.waitedMs) : <span className="esm-analytics-none">not known</span>}</td>
    </tr>
  );
}

/**
 * The Flow view (`show=flow`): every story by status at the end of each day, and the stories
 * waiting now, longest first, each linking to its panel. Nothing here is ranked by person.
 */
export function FlowView({ flow, scopeName, context }: { flow: StoryMapFlow; scopeName: string; context: DeliveryViewContext }): ReactNode {
  const newestFirst = [...flow.days].reverse();
  const where = flow.release ? `In ${scopeName}:` : "Across the map:";
  const undated = flow.undated.length
    ? ` ${plural(flow.undated.length, "story is", "stories are")} not in the history yet, so ${flow.undated.length === 1 ? "it is" : "they are"} in no day.`
    : "";
  const releaseNote = flow.release
    ? flow.valuesAtTheTime ? ` A story counts in the release it was in that day.` : " This history file has no release moves, so each story counts in its release today."
    : "";
  return (
    <>
      <div className="esm-analytics esm-analytics-part">
        <h3>Cumulative flow</h3>
        <p className="esm-analytics-intro">Each band counts the stories in one status at the end of each day. A band that widens is work piling up there.</p>
        <p className="esm-analytics-finding"><strong>{where}</strong>{` ${flowFinding(flow, context)}`}</p>
        <FlowChart days={flow.days} context={context} />
        <AnalyticsRowsTable
          columns={["Day (UTC)", ...storyStatuses.map(status => storyStatusLabels[status]), "In the map"]}
          widths={["16%", ...storyStatuses.map(() => "12%"), "12%"]}
          rows={newestFirst.map(day => <FlowRow key={day.date} day={day} context={context} />)}
          caption={`Stories by status at the end of each day in ${scopeName}, newest first`}
          continued={(from, total) => `Days ${from} to ${total} of the flow in ${scopeName}, continued`}
          captionId={`${context.baseId}-flow-caption`}
          more={count => `Show ${count} more ${count === 1 ? "day" : "days"}`}
        />
      </div>
      <div className="esm-analytics esm-analytics-part">
        <h3>Waiting now</h3>
        <p className="esm-analytics-intro">Stories blocked, in progress or merged but not shipped, longest wait first. Nothing here is ranked by person.</p>
        {flow.waiting.length ? (
          <AnalyticsRowsTable
            columns={["Status", "Story", "Release", "In this status since", "Waiting"]}
            widths={["14%", "40%", "18%", "14%", "14%"]}
            rows={flow.waiting.map(story => <WaitingRow key={story.id} story={story} context={context} />)}
            caption={`Stories waiting in ${scopeName}, longest wait first`}
            continued={(from, total) => `Waiting stories ${from} to ${total} in ${scopeName}, continued`}
            captionId={`${context.baseId}-waiting-caption`}
            textColumns={3}
            more={count => `Show ${count} more ${count === 1 ? "story" : "stories"}`}
          />
        ) : <p className="esm-empty">{`Nothing in ${scopeName} is blocked, in progress or waiting to ship.`}</p>}
        <p className="esm-analytics-coverage">
          {`${context.historyNote(flow.knownFrom)}Each story counts once a day, in its status at the end of the day, under the ID it has in the map today.${releaseNote}${undated} A story removed from the map, or given a new ID, is not in the flow before its new ID was added, because the history does not record when a story leaves the map.`}
        </p>
      </div>
    </>
  );
}
