import { version, type ReactNode } from "react";

// Small pieces the board's components share, kept apart so the Version picker's module can use them too.

// React 19 knows the popover attributes by their camelCase names. React 18 passes
// them through only when they are spelled in lowercase.
const reactMajor = Number(version.split(".")[0]);
export function popoverTarget(id: string, action?: "hide"): Record<string, string> {
  const [target, targetAction] = reactMajor >= 19
    ? ["popoverTarget", "popoverTargetAction"]
    : ["popovertarget", "popovertargetaction"];
  return action ? { [target]: id, [targetAction]: action } : { [target]: id };
}

export function CloseButton({ panelId }: { panelId: string }) {
  return (
    // biome-ignore lint/a11y/noAutofocus: opening a panel moves focus into it, as a dialog does, so Escape and Tab work from there.
    <button type="button" className="esm-close" aria-label="Close" autoFocus {...popoverTarget(panelId, "hide")}>
      <svg className="esm-icon" width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
        <path d="m4 4 8 8M12 4l-8 8" />
      </svg>
    </button>
  );
}

export function plural(count: number, one: string, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

/** How many rows each Analytics list shows before its Show more control. */
export const analyticsListRows = 8;

/**
 * An Analytics table that shows its first 8 rows, then the rest behind a Show N more control,
 * a `<details>` that opens in place without JavaScript. The rest are a second table with the
 * same column widths, which repeats the headers for screen readers only.
 */
export function AnalyticsRowsTable({ columns, widths, rows, caption, continued, captionId, more, textColumns = 1 }: {
  columns: readonly string[];
  /** How many leading columns hold text, so they align left. The rest are numbers, aligned right. */
  textColumns?: 1 | 3;
  /** Each column's width, such as `40%`, so both tables line up. */
  widths: readonly string[];
  rows: readonly ReactNode[];
  caption: string;
  /** The second table's caption, given the number of the first row it holds and the total. */
  continued: (from: number, total: number) => string;
  captionId: string;
  /** The control's words for the hidden rows, such as `(n) => "Show 3 more changes"`. */
  more: (count: number) => string;
}) {
  if (!rows.length) return null;
  const head = (hidden: boolean) => <thead className={hidden ? "esm-visually-hidden" : undefined}><tr>{columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>;
  const colgroup = <colgroup>{widths.map((width, index) => <col key={index} style={{ width }} />)}</colgroup>;
  const rest = rows.slice(analyticsListRows);
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: the table scrolls sideways, so keyboard users need to focus it to scroll it.
    <div className="esm-analytics-scroll" role="region" tabIndex={0} aria-labelledby={captionId}>
      <table className="esm-analytics-table esm-analytics-fixed" data-text-columns={textColumns}>
        {colgroup}
        <caption className="esm-visually-hidden" id={captionId}>{caption}</caption>
        {head(false)}
        <tbody>{rows.slice(0, analyticsListRows)}</tbody>
      </table>
      {rest.length > 0 && (
        <details className="esm-brief-details esm-analytics-more">
          <summary>{more(rest.length)}</summary>
          <table className="esm-analytics-table esm-analytics-fixed" data-text-columns={textColumns}>
            {colgroup}
            <caption className="esm-visually-hidden">{continued(analyticsListRows + 1, rows.length)}</caption>
            {head(true)}
            <tbody>{rest}</tbody>
          </table>
        </details>
      )}
    </div>
  );
}
