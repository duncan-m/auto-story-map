import type { ReactNode } from "react";
import type { AnalyticsBurn, AnalyticsUnits } from "./analytics.js";
import type { ReleaseBurn, ReleaseBurnDay } from "./burn.js";
import type { ReleaseBaseline } from "./release-baseline.js";
import type { ReleaseScopeChange } from "./scope-history.js";
import { analyticsListRows, plural } from "./react-parts.js";

// The Analytics tab's Release progress view (ESM-132): a release's burn-up or burn-down as an SVG
// line chart, with the table as its accessible data. No chart library, and no JavaScript needed.
// When a person has set the release's baseline (ESM-136), the view draws it as a dashed line and a
// tile, which is all the Scope view showed before it joined this view (ESM-224).

const shortName = (title: string) => /^\s*(v?\d+(?:\.\d+)*)\s*:/i.exec(title)?.[1] ?? title;

/** Above this many days the chart leaves out the day labels on the line, and the table says what changed. */
const labelledDays = 21;

/** Dates for the view, in UTC like the series' days. */
function burnFormats(locale: string) {
  const axis = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", timeZone: "UTC" });
  const row = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  const short = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" });
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  const dateTime = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
  const points = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  return {
    axis: (at: string) => axis.format(new Date(at)),
    row: (at: string) => row.format(new Date(at)),
    short: (at: string) => short.format(new Date(at)),
    date: (at: string) => date.format(new Date(at)),
    dateTime: (at: string) => dateTime.format(new Date(at)),
    number: (value: number) => points.format(value),
  };
}
type BurnFormats = ReturnType<typeof burnFormats>;

/** A known day's snapshot, which every day outside an unknown run has. */
type KnownDay = ReleaseBurnDay & { snapshot: NonNullable<ReleaseBurnDay["snapshot"]> };
const isKnown = (day: ReleaseBurnDay): day is KnownDay => !!day.snapshot;

/** What entered scope during a day, such as “2 new, 1 from 0.7.5, 1 already merged”. */
function enteredNote(changes: readonly ReleaseScopeChange[], milestone: string, releaseName: (id: string) => string) {
  const counts = new Map<string, number>();
  const count = (text: string) => counts.set(text, (counts.get(text) ?? 0) + 1);
  for (const change of changes) {
    if (change.kind === "added") count(change.start ? "there when the history starts" : "new");
    else if (change.kind === "moved-in") count(`from ${releaseName(change.release ?? "")}`);
    else count("reinstated");
  }
  const done = changes.filter(change => change.alreadyComplete).length;
  const parts = [...counts].map(([text, value]) => `${value} ${text}`);
  if (done) parts.push(`${done} already ${milestone}`);
  return parts.join(", ");
}

/** What left scope during a day, such as “ESM-503 to 0.7.4” or “2 cut”. */
function leftNote(changes: readonly ReleaseScopeChange[], releaseName: (id: string) => string) {
  if (changes.length === 1) {
    const [change] = changes;
    return change.kind === "cut" ? `${change.storyId} cut` : `${change.storyId} to ${releaseName(change.release ?? "")}`;
  }
  const counts = new Map<string, number>();
  for (const change of changes) {
    const text = change.kind === "cut" ? "cut" : `to ${releaseName(change.release ?? "")}`;
    counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  return [...counts].map(([text, value]) => `${value} ${text}`).join(", ");
}

/** Why completion changed without new work: reopened stories, or completed ones that left. */
function completionNote(day: ReleaseBurnDay, units: AnalyticsUnits, milestone: string) {
  const parts: string[] = [];
  const reopened = day.completion.filter(change => change.kind === "reopened").length;
  if (reopened) parts.push(`${reopened} reopened`);
  const leftDone = day.left.filter(change => change.completed.stories < 0).length;
  if (leftDone) parts.push(`${leftDone} moved or cut, not reopened`);
  if (units === "points") {
    const unestimated = day.completion.filter(change => change.kind === "completed" && change.completed.estimated === 0).length;
    if (unestimated) parts.push(`${unestimated} ${milestone}, not estimated`);
  }
  return parts.join(", ");
}

const amount = (value: number, sign: "+" | "−", formats: BurnFormats) => `${sign}${formats.number(value)}`;

/** One known day's row in the table. */
function DayRow({ day, units, burn, milestone, releaseName, formats }: {
  day: KnownDay;
  units: AnalyticsUnits;
  burn: AnalyticsBurn;
  milestone: string;
  releaseName: (id: string) => string;
  formats: BurnFormats;
}) {
  const added = day.added[units];
  const removed = day.removed[units];
  const note = (text: string) => (text ? <span className="esm-analytics-cov">{text}</span> : null);
  const enteredText = day.entered.length ? enteredNote(day.entered, milestone, releaseName) : "";
  const addedCell = added > 0
    ? <td className="esm-added">{amount(added, "+", formats)}{note(enteredText)}</td>
    : units === "points" && day.addedUnestimated > 0
      ? <td><span aria-hidden="true">—</span><span className="esm-visually-hidden">No points</span>{note(`${plural(day.addedUnestimated, "story", "stories")} added, not estimated`)}</td>
      : <td>0{note(enteredText)}</td>;
  const leftText = day.left.length ? leftNote(day.left, releaseName) : "";
  const changed = day.changes.length > 0;
  const { scope, completed, remaining } = day.snapshot;
  return (
    <tr className={changed ? undefined : "esm-empty"}>
      <th scope="row">{formats.row(day.start)}</th>
      {addedCell}
      {removed > 0 ? <td className="esm-removed">{amount(removed, "−", formats)}{note(leftText)}</td> : <td>0{note(leftText)}</td>}
      {burn === "up" && <td>{formats.number(scope[units])}</td>}
      <td>{formats.number(completed[units])}{note(completionNote(day, units, milestone))}</td>
      <td>{formats.number(remaining[units])}</td>
    </tr>
  );
}

/** Days the history does not cover, grouped into one row, so they never read as zero. */
function UnknownRow({ days, columns, formats }: { days: readonly ReleaseBurnDay[]; columns: number; formats: BurnFormats }) {
  const [first] = days;
  const last = days[days.length - 1];
  const span = days.length === 1 ? formats.row(first.start) : `${formats.short(first.start)} to ${formats.short(last.start)}, ${days.length} days`;
  const why = first.unknown === "after-history" ? "after the history file was made" : "before the history starts";
  return (
    <tr className="esm-unknown">
      <th scope="row">{span}</th>
      <td colSpan={columns - 1}>{`Not known: ${why}`}</td>
    </tr>
  );
}

/** The table's rows: one per known day, and one for each run of unknown days. */
function tableRows(days: readonly ReleaseBurnDay[]) {
  const rows: (KnownDay | ReleaseBurnDay[])[] = [];
  for (const day of days) {
    const last = rows[rows.length - 1];
    if (isKnown(day)) rows.push(day);
    else if (Array.isArray(last) && last[0].unknown === day.unknown) last.push(day);
    else rows.push([day]);
  }
  return rows;
}

/** A tidy top for the chart's scale: 1, 2 or 5 times a power of ten, in four steps. */
function scaleOf(highest: number) {
  if (highest <= 0) return { top: 4, step: 1 };
  const rough = highest / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map(factor => factor * power).find(value => value >= rough) ?? 10 * power;
  const whole = Math.max(1, Math.round(step));
  return { top: whole * Math.ceil(highest / whole), step: whole };
}

const chart = { width: 720, height: 250, left: 44, right: 20, top: 30, bottom: 30 };

/**
 * The burn chart. Burn-up draws scope as a line and completed work as a shaded area, burn-down
 * the work left. Days the history does not cover break the lines rather than drop to zero. The
 * table holds the same numbers, so screen readers skip it.
 */
function BurnChart({ days, units, burn, baseline, formats }: { days: readonly ReleaseBurnDay[]; units: AnalyticsUnits; burn: AnalyticsBurn; baseline?: KnownBaseline; formats: BurnFormats }) {
  const known = days.filter(isKnown);
  if (!known.length) return null;
  const lineOf = (day: KnownDay) => (burn === "up" ? day.snapshot.scope : day.snapshot.remaining)[units];
  // The baseline is a scope, so only the burn-up draws it, from its day or the chart's first day.
  const baseFrom = burn === "up" && baseline ? days.findIndex(day => day.date >= baseline.date) : -1;
  const baseValue = baseFrom >= 0 && baseline ? baseline.scope[units] : undefined;
  const { top, step } = scaleOf(Math.max(...known.map(lineOf), baseValue ?? 0));
  const plotWidth = chart.width - chart.left - chart.right;
  const plotHeight = chart.height - chart.top - chart.bottom;
  const base = chart.top + plotHeight;
  const x = (index: number) => chart.left + (days.length === 1 ? plotWidth / 2 : (index * plotWidth) / (days.length - 1));
  const y = (value: number) => base - (value / top) * plotHeight;
  const point = (index: number, value: number) => `${x(index).toFixed(1)},${y(value).toFixed(1)}`;

  // Runs of known days, each drawn on its own.
  const runs: number[][] = [];
  days.forEach((day, index) => {
    if (!isKnown(day)) return;
    const last = runs[runs.length - 1];
    if (last && last[last.length - 1] === index - 1) last.push(index);
    else runs.push([index]);
  });
  const valueAt = (index: number, part: "scope" | "completed" | "remaining") => (days[index] as KnownDay).snapshot[part][units];
  const area = (run: number[], part: "completed" | "remaining") =>
    [...run.map(index => point(index, valueAt(index, part))), `${x(run[run.length - 1]).toFixed(1)},${base}`, `${x(run[0]).toFixed(1)},${base}`].join(" ");
  const line = (run: number[], part: "scope" | "completed" | "remaining") => run.map(index => point(index, valueAt(index, part))).join(" ");

  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, index) => index * step);
  const stride = Math.max(1, Math.ceil(days.length / 8));
  const labels = days.flatMap((day, index) => {
    const isLast = index === days.length - 1;
    if (index % stride !== 0 && !isLast) return [];
    if (isLast && index % stride !== 0 && index % stride < stride / 2) return [];
    const anchor = days.length === 1 ? "middle" : index === 0 ? "start" : isLast ? "end" : "middle";
    return [<text key={day.date} x={x(index)} y={chart.height - 6} style={{ textAnchor: anchor }}>{formats.axis(day.start)}</text>];
  });
  const changeLabels = days.length > labelledDays ? [] : days.flatMap((day, index) => {
    if (!isKnown(day)) return [];
    const parts = [day.added[units] > 0 ? amount(day.added[units], "+", formats) : "", day.removed[units] > 0 ? amount(day.removed[units], "−", formats) : ""].filter(Boolean);
    if (!parts.length) return [];
    const text = parts.join(" ");
    const width = text.length * 7.5 + 14;
    const cx = Math.min(Math.max(x(index), chart.left + width / 2), chart.width - width / 2);
    const cy = y(lineOf(day)) - 24;
    return [
      <g key={day.date}>
        <rect x={cx - width / 2} y={cy} width={width} height={20} rx={5} />
        <text x={cx} y={cy + 14}>{text}</text>
      </g>,
    ];
  });
  const changed = (index: number) => days[index].changes.some(change => change.scope[units] !== 0);
  return (
    <figure className="esm-burn" aria-hidden="true">
      <svg viewBox={`0 0 ${chart.width} ${chart.height}`} role="presentation" focusable="false">
        <g className="esm-burn-grid">
          {ticks.map(tick => <line key={`l${tick}`} x1={chart.left} x2={chart.width - chart.right} y1={y(tick)} y2={y(tick)} />)}
          {ticks.map(tick => <text key={`t${tick}`} x={chart.left - 12} y={y(tick) + 4}>{formats.number(tick)}</text>)}
        </g>
        {runs.map(run => burn === "up"
          ? (
            <g key={run[0]}>
              <polygon className="esm-burn-done-area" points={area(run, "completed")} />
              <polyline className="esm-burn-done" points={line(run, "completed")} />
              <polyline className="esm-burn-scope" points={line(run, "scope")} />
              {run.filter(changed).map(index => <circle key={index} className="esm-burn-point" cx={x(index)} cy={y(valueAt(index, "scope"))} r={4} />)}
            </g>
          )
          : (
            <g key={run[0]}>
              <polygon className="esm-burn-left-area" points={area(run, "remaining")} />
              <polyline className="esm-burn-left" points={line(run, "remaining")} />
            </g>
          ))}
        {baseValue !== undefined && baseline && (
          <g className="esm-burn-base">
            <line x1={x(baseFrom)} x2={chart.width - chart.right} y1={y(baseValue)} y2={y(baseValue)} />
            <text x={chart.width - chart.right - 4} y={y(baseValue) + 16}>{`Baseline, ${formats.short(`${baseline.date}T00:00:00Z`)}`}</text>
          </g>
        )}
        <g className="esm-burn-change">{changeLabels}</g>
        <g className="esm-burn-axis">{labels}</g>
      </svg>
    </figure>
  );
}

/** The chart's key. Hidden from screen readers with the chart. */
function BurnKey({ units, burn, labelled, baseline }: { units: AnalyticsUnits; burn: AnalyticsBurn; labelled: boolean; baseline: boolean }) {
  const word = units === "points" ? "Points" : "Stories";
  return (
    <p className="esm-burn-key" aria-hidden="true">
      {burn === "up"
        ? <><span className="esm-burn-key-scope"><i />Scope</span><span className="esm-burn-key-done"><i />Completed</span></>
        : <span className="esm-burn-key-left"><i />{`Remaining ${units}`}</span>}
      {baseline && burn === "up" && <span className="esm-burn-key-base"><i />Baseline</span>}
      {labelled && <span><i className="esm-burn-key-change" />{`${word} added and removed that day`}</span>}
    </p>
  );
}

/** A baseline whose scope the history knows. */
type KnownBaseline = ReleaseBaseline & { scope: NonNullable<ReleaseBaseline["scope"]> };
const isKnownBaseline = (baseline: ReleaseBaseline | undefined): baseline is KnownBaseline => !!baseline?.scope;
/** The baseline in the chosen units, or undefined in points when none of its stories had an estimate, which is no number, not zero. */
const baselineValue = (baseline: KnownBaseline, units: AnalyticsUnits) =>
  (units === "points" && baseline.scope.stories > 0 && baseline.scope.estimated === 0 ? undefined : baseline.scope[units]);

/** The Baseline tile: the scope the team agreed, why it is unknown, or how to set one. */
function BaselineTile({ releaseId, baseline, units, formats }: { releaseId: string; baseline?: ReleaseBaseline; units: AnalyticsUnits; formats: BurnFormats }) {
  const known = isKnownBaseline(baseline);
  const counted = known ? baselineValue(baseline, units) : undefined;
  const value = counted === undefined ? "—" : formats.number(counted);
  const note = !baseline
    ? <>none set. A person sets one with <code>{`story-map release-baseline ${releaseId}`}</code></>
    : !known
      ? (baseline.gap === "future" ? `set for ${formats.short(`${baseline.date}T00:00:00Z`)}, after today` : `scope on ${formats.short(`${baseline.date}T00:00:00Z`)} is not in the history`)
      : `${units === "points" ? "points " : ""}agreed on ${formats.short(`${baseline.date}T00:00:00Z`)}`;
  return <div className="esm-analytics-total esm-burn-base-tile"><dt>Baseline</dt><dd>{value}<small>{note}</small></dd></div>;
}

/** The tiles: the baseline, then scope, completed and remaining for burn-up, remaining and completed for burn-down. */
function BurnTiles({ first, last, days, units, burn, milestoneText, baselineTile }: {
  first: KnownDay;
  last: KnownDay;
  days: readonly KnownDay[];
  units: AnalyticsUnits;
  burn: AnalyticsBurn;
  milestoneText: string;
  baselineTile: ReactNode;
}) {
  const { scope, completed, remaining } = last.snapshot;
  const enteredCount = days.reduce((sum, day) => sum + day.entered.length, 0);
  const movedOut = days.reduce((sum, day) => sum + day.left.filter(change => change.kind === "moved-out").length, 0);
  const cut = days.reduce((sum, day) => sum + day.left.filter(change => change.kind === "cut").length, 0);
  const value = (totals: typeof scope) => (units === "points" && totals.stories > 0 && totals.estimated === 0 ? "—" : String(totals[units]));
  const sub = (totals: typeof scope, text: string) => (units === "points" ? `${plural(totals.stories, "story", "stories")}${totals.estimated < totals.stories ? `, ${totals.estimated} estimated` : ""}` : text);
  // A story there on the first day is not an addition the window saw.
  const counted = enteredCount - first.entered.filter(change => change.start).length;
  const changes = `${counted} added, ${movedOut} moved out, ${cut ? `${cut} cut` : "none cut"}`;
  const tile = (title: string, totals: typeof scope, text: string) => (
    <div className="esm-analytics-total"><dt>{title}</dt><dd>{value(totals)}<small>{sub(totals, text)}</small></dd></div>
  );
  return (
    <dl className={`esm-analytics-totals ${burn === "up" ? "esm-burn-tiles-4" : "esm-burn-tiles-3"}`}>
      {baselineTile}
      {burn === "up" && tile("Scope", scope, changes)}
      {burn === "down" && tile("Remaining", remaining, "stories")}
      {tile("Completed", completed, milestoneText)}
      {burn === "up" && tile("Remaining", remaining, "stories")}
    </dl>
  );
}

/** The one-sentence finding, after “In 0.7.6:”. */
function burnFinding(first: KnownDay, last: KnownDay, units: AnalyticsUnits, burn: AnalyticsBurn, milestone: string, formats: BurnFormats) {
  const word = units === "points" ? "points" : "stories";
  const unit = (value: number) => `${formats.number(value)} ${value === 1 ? (units === "points" ? "point" : "story") : word}`;
  const was = first.snapshot.scope[units];
  const now = last.snapshot.scope[units];
  const done = last.snapshot.completed[units];
  const left = last.snapshot.remaining[units];
  if (burn === "down") {
    const scopeText = now === was ? `Scope stayed at ${unit(now)}.` : `Scope went from ${unit(was)} to ${unit(now)}.`;
    return `${unit(left)} ${left === 1 ? "is" : "are"} left. ${scopeText}`;
  }
  const scopeText = now === was ? `it stayed at ${unit(now)}` : now > was ? `it grew from ${unit(was)} to ${unit(now)}` : `it shrank from ${unit(was)} to ${unit(now)}`;
  return `${scopeText}, and ${done === now && now > 1 ? `all ${formats.number(done)}` : formats.number(done)} ${done === 1 ? "is" : "are"} ${milestone}.`;
}

/** The sentence after the finding that compares today's scope with the baseline, such as “That is 2 stories above its baseline of 3 on 23 Nov.” */
function baselineFinding(baseline: ReleaseBaseline | undefined, last: KnownDay, units: AnalyticsUnits, formats: BurnFormats) {
  const base = isKnownBaseline(baseline) ? baselineValue(baseline, units) : undefined;
  if (!baseline || base === undefined) return "";
  const word = (value: number) => `${formats.number(value)} ${value === 1 ? (units === "points" ? "point" : "story") : units}`;
  const now = last.snapshot.scope[units];
  const on = formats.short(`${baseline.date}T00:00:00Z`);
  if (now === base) return ` That matches its baseline of ${word(base)} on ${on}.`;
  return ` That is ${word(Math.abs(now - base))} ${now > base ? "above" : "below"} its baseline of ${word(base)} on ${on}.`;
}

/** Burn-up or Burn-down, as two links above the chart, since they change how it is drawn, not what is counted. */
function BurnSwitch({ burn, hrefs }: { burn: AnalyticsBurn; hrefs: Readonly<Record<AnalyticsBurn, string>> }) {
  return (
    <nav className="esm-burn-switch" aria-label="Chart">
      <a className="esm-analytics-view" href={hrefs.up} aria-current={burn === "up" ? "page" : undefined}>Burn-up</a>
      <a className="esm-analytics-view" href={hrefs.down} aria-current={burn === "down" ? "page" : undefined}>Burn-down</a>
    </nav>
  );
}

/** The muted line under the tiles: points, which matter less on a first read than stories. */
function pointsLine(last: KnownDay, milestone: string) {
  const { scope, completed } = last.snapshot;
  if (!scope.stories) return null;
  if (!scope.estimated) return "Points: none of its stories had an estimate, so there are no points to show.";
  const others = scope.stories - scope.estimated;
  return `Points: ${scope.points} in scope and ${completed.points} ${milestone}, from the ${plural(scope.estimated, "story", "stories")} with an estimate.${others === 1 ? " The other story counts in stories only." : others ? ` The other ${others} count in stories only.` : ""}`;
}

/** Where the history starts, and where the chart does. */
function historyNote(result: ReleaseBurn, formats: BurnFormats) {
  const parts: string[] = [];
  if (result.knownFrom) {
    const shallow = result.complete ? "" : ", from a shallow clone, so earlier changes are missing";
    parts.push(`History known from ${formats.date(result.knownFrom)}${shallow}, up to ${formats.dateTime(result.generatedAt)} UTC.`);
  }
  parts.push("Each day shows the release as it stood at the end of that UTC day, with the stories, releases and estimates it had then.");
  const first = result.days[0];
  if (first && result.firstStoryAt) {
    parts.push(result.clipped
      ? `The chart starts with the last ${result.weeks} weeks, on ${formats.short(first.start)}. The release got its first story on ${formats.short(result.firstStoryAt)}.`
      : `The chart starts on ${formats.short(first.start)}, when the release got its first story.`);
  }
  parts.push("Stories added or moved in count as scope, never as completed work.");
  if (!result.valuesAtTheTime) parts.push("This history file was written before 0.8.3, so each story's release and estimate are today's values.");
  return parts;
}

/** What the view leaves out: stories with no estimate in points, stories the history does not record, and versions it could not read. */
function gapsNote(result: ReleaseBurn, last: KnownDay | undefined, units: AnalyticsUnits, name: string) {
  const parts: string[] = [];
  const { scope } = last?.snapshot ?? { scope: undefined };
  const missing = scope ? scope.stories - scope.estimated : 0;
  if (units === "points" && scope && missing > 0 && scope.estimated > 0) {
    const them = missing === 1 ? "it" : "them";
    parts.push(`${missing} of ${plural(scope.stories, "story", "stories")} in ${name} had no estimate, so ${missing === 1 ? "it is" : "they are"} left out of points, not counted as zero. Choose Stories to see ${them}.`);
  }
  const undated = result.undated.length;
  if (undated) parts.push(`${plural(undated, "story", "stories")} in ${name} ${undated === 1 ? "is" : "are"} not in the history, so ${undated === 1 ? "it is" : "they are"} not counted.`);
  if (result.skippedVersions) parts.push(`${plural(result.skippedVersions, "version")} of the map could not be read, so their changes are missing.`);
  return parts;
}

/** Why there is no chart, in place of it. */
function BurnGap({ result, name, formats }: { result: ReleaseBurn; name: string; formats: BurnFormats }) {
  const since = result.knownFrom ? ` on ${formats.short(result.knownFrom)}` : "";
  const text = result.gap === "no-history"
    ? `Its stories were already merged, shipped or cut when the history starts${since}, so there is nothing to chart. Missing days are never shown as zero.`
    : `The history records no stories in ${name}, so there is nothing to chart yet.`;
  return (
    <div className="esm-analytics-state" role="status">
      <h4>{`Not enough history to chart ${name}`}</h4>
      <p>{text}</p>
    </div>
  );
}

/** The finding, tiles, points line, Burn-up and Burn-down links, chart and key, or why there are none yet. */
function BurnSummary({ result, release, known, units, burn, burnHrefs, name, milestoneText, formats }: Pick<ReleaseProgressProps, "result" | "release" | "units" | "burn" | "burnHrefs"> & {
  known: readonly KnownDay[];
  name: string;
  milestoneText: string;
  formats: BurnFormats;
}) {
  const first = known[0];
  const last = known[known.length - 1];
  if (!first || !last) return <p className="esm-analytics-finding"><strong>{`In ${name}:`}</strong>{" the history does not cover these days yet."}</p>;
  const milestone = result.milestone;
  const points = units === "stories" ? pointsLine(last, milestone) : null;
  // The chart draws a baseline it knows from its day on, so one after the chart's last day is left off.
  const baseline = release.baseline;
  const drawn = isKnownBaseline(baseline) && baselineValue(baseline, units) !== undefined && result.days.some(day => day.date >= baseline.date) ? baseline : undefined;
  return (
    <>
      <p className="esm-analytics-finding"><strong>{`In ${name}:`}</strong>{` ${burnFinding(first, last, units, burn, milestone, formats)}${baselineFinding(baseline, last, units, formats)}`}</p>
      <BurnTiles
        first={first} last={last} days={known} units={units} burn={burn} milestoneText={milestoneText}
        baselineTile={<BaselineTile releaseId={release.id} {...(baseline ? { baseline } : {})} units={units} formats={formats} />}
      />
      {points && <p className="esm-analytics-points">{points}</p>}
      <BurnSwitch burn={burn} hrefs={burnHrefs} />
      <BurnChart days={result.days} units={units} burn={burn} {...(drawn ? { baseline: drawn } : {})} formats={formats} />
      <BurnKey units={units} burn={burn} labelled={result.days.length <= labelledDays} baseline={!!drawn} />
    </>
  );
}

export interface ReleaseProgressProps {
  result: ReleaseBurn;
  /** The release, with its baseline when a person has set one. */
  release: { id: string; title: string; baseline?: ReleaseBaseline };
  /** Every release's title, by ID, for moves to and from other releases. */
  releaseTitles: ReadonlyMap<string, string>;
  units: AnalyticsUnits;
  burn: AnalyticsBurn;
  /** The links that draw this view as a burn-up or a burn-down. */
  burnHrefs: Readonly<Record<AnalyticsBurn, string>>;
  locale: string;
  captionId: string;
}

/**
 * The Release progress view (`show=release`): a release's burn-up or burn-down, its tiles and a
 * table of each day's scope, completed and remaining work, the table being the accessible data.
 */
export function ReleaseProgressView({ result, release, releaseTitles, units, burn, burnHrefs, locale, captionId }: ReleaseProgressProps) {
  const formats = burnFormats(locale);
  const name = shortName(release.title);
  const milestone = result.milestone;
  const milestoneText = milestone === "merged" ? "merged or shipped" : "shipped";
  const releaseName = (id: string) => shortName(releaseTitles.get(id) ?? id);
  const intro = burn === "up"
    ? `The line is the release's scope and the shaded area is the work done. When the line jumps, stories were added, so the release grew rather than slowed.${isKnownBaseline(release.baseline) ? " The dashed line is the scope the team agreed, so anything above it arrived later." : ""}`
    : `The line is the work left. It falls as stories are ${milestone} and rises when stories are added.`;
  const heading = <h3>Release progress</h3>;
  if (result.gap) {
    return <div className="esm-analytics esm-analytics-part">{heading}<BurnGap result={result} name={name} formats={formats} /></div>;
  }
  const known = result.days.filter(isKnown);
  const last = known[known.length - 1];
  const columns = ["Day (UTC)", "Added", "Removed", ...(burn === "up" ? ["Scope"] : []), "Completed", "Remaining"];
  const widths = burn === "up" ? ["16%", "22%", "22%", "12%", "16%", "12%"] : ["18%", "24%", "24%", "18%", "16%"];
  const colgroup = <colgroup>{widths.map((width, index) => <col key={index} style={{ width }} />)}</colgroup>;
  const head = (hidden: boolean) => <thead className={hidden ? "esm-visually-hidden" : undefined}><tr>{columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>;
  const rows = tableRows(result.days);
  const render = (items: typeof rows): ReactNode[] => items.map(item => (Array.isArray(item)
    ? <UnknownRow key={item[0].date} days={item} columns={columns.length} formats={formats} />
    : <DayRow key={item.date} day={item} units={units} burn={burn} milestone={milestone} releaseName={releaseName} formats={formats} />));
  const rest = rows.slice(analyticsListRows);
  const restDays = rest.reduce((sum, item) => sum + (Array.isArray(item) ? item.length : 1), 0);
  const what = burn === "up" ? `Scope, completed and remaining ${units}` : `Remaining ${units}`;
  const caption = `${what} in ${release.title} at the end of each UTC day, ${milestoneText}`;
  return (
    <div className="esm-analytics esm-analytics-part">
      {heading}
      <p className="esm-analytics-intro">{intro}</p>
      <BurnSummary result={result} release={release} known={known} units={units} burn={burn} burnHrefs={burnHrefs} name={name} milestoneText={milestoneText} formats={formats} />
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: the table scrolls sideways, so keyboard users need to focus it to scroll it. */}
      <div className="esm-analytics-scroll" role="region" tabIndex={0} aria-labelledby={captionId}>
        <table className="esm-analytics-table esm-analytics-fixed">
          {colgroup}
          <caption className="esm-visually-hidden" id={captionId}>{caption}</caption>
          {head(false)}
          <tbody>{render(rows.slice(0, analyticsListRows))}</tbody>
        </table>
        {rest.length > 0 && (
          <details className="esm-brief-details esm-analytics-more">
            <summary>{`Show ${plural(restDays, "more day")}`}</summary>
            <table className="esm-analytics-table esm-analytics-fixed">
              {colgroup}
              <caption className="esm-visually-hidden">{`${caption}, continued`}</caption>
              {head(true)}
              <tbody>{render(rest)}</tbody>
            </table>
          </details>
        )}
      </div>
      <p className="esm-analytics-coverage">{[...historyNote(result, formats), ...gapsNote(result, last, units, name)].join(" ")}</p>
    </div>
  );
}
