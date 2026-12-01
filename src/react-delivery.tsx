import type { ReactNode } from "react";
import { flowWaitingStatuses, type FlowDay, type FlowWaitingStory, type StoryMapFlow } from "./flow.js";
import { AnalyticsRowsTable, plural } from "./react-parts.js";
import { storyStatuses, storyStatusLabels, type StoryStatus } from "./status.js";

// The Analytics tab's Flow view (ESM-138): a description, a one-sentence finding, a few tiles, a
// chart whose table is the accessible data, and a history note at the foot. The Scope view that
// was here joined Release progress (ESM-224), which draws the baseline. Every link is an ordinary link, so it all works without JavaScript.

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
  /** A release's short name, such as “0.7.6”, or its ID when it is not in the map. */
  releaseName: (id: string) => string;
  baseId: string;
}

function StoryName({ id, title, href }: { id: string; title?: string; href?: string }) {
  const name = <><span className="esm-card-id">{id}</span>{title}</>;
  return href ? <a href={href}>{name}</a> : name;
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
