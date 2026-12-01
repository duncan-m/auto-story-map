# Plan: Combine the Analytics filters into one bar

Status: proposed. The work is ESM-224, placed for now in the **0.8.4: Delivery intelligence** release of the map. Its release and estimate are still to be agreed.

The Analytics tab has grown a view at a time, and each view brought its own menus. Release progress now shows Release, Chart, Units and Window, Delivered shows Period, Completed when and Chart, and the views that ESM-136 and ESM-138 add bring more. The same choice has different names on different views, such as Chart on one and Units on another for what is counted. On 1 December 2026 Duncan Malcolm, the repository owner, said the filters are getting busy and asked how they could be combined, then asked for this mockup.

## What it builds on

Merged or shipped:

- **ESM-174**, [Spike delivery totals in an Analytics tab](delivery-metrics.md#spike-show-delivery-totals-in-an-analytics-tab): the Analytics tab and its toolbar.
- **ESM-132**, [Show burn-up and burn-down in Analytics](delivery-metrics.md#3-show-burn-up-and-burn-down-in-analytics): the Release progress view and its Chart, Units and Window menus.
- **ESM-133**, [Report throughput and velocity](delivery-metrics.md#4-report-throughput-and-velocity): the Delivered view and its Period, Completed when and Chart menus.
- **ESM-135**, [Measure lead time](delivery-metrics.md#6-measure-lead-time): the Lead time view, its release menu with All releases, and the one-row toolbar the owner asked for.

Planned, and overlapping:

- **ESM-136**, [Baseline releases and expose scope changes](delivery-metrics.md#7-baseline-releases-and-expose-scope-changes), and **ESM-138**, [Display cumulative flow and bottlenecks](delivery-metrics.md#8-display-cumulative-flow-and-bottlenecks), in pull request 252. They add the Scope and Flow views. This story folds Scope into Release progress and gives Flow the shared bar, so build it after 252 merges.

## The design

1. **One bar, kept across views.** The view tabs come first, then up to three menus with the same names on every view, then a switch. A view shows only the menus it uses, in the same order:
   - **Release**: one release, or All releases where the view can show them.
   - **Measure**: Stories, Points, Tokens or Spend. It replaces the Chart menu on Delivered and the Units menu on Release progress.
   - **Time**: such as "Last 8 weeks, by week". It replaces the Period and Window menus.
2. **Shipped only** replaces the Completed when menu. It is a switch like the board's Shipped as Released, off by default, so stories count when they merge.
3. **Burn-up or Burn-down** moves onto the chart, as two small buttons above it, because it changes how the chart is drawn and not what is counted.
4. **Scope joins Release progress.** When a person has set a baseline with ESM-136, Release progress draws it as a dashed line on the chart and adds a Baseline tile. That leaves four view tabs: Delivered, Release progress, Lead time and Flow.

What each view shows:

| View | Release | Measure | Time | Shipped only |
| --- | --- | --- | --- | --- |
| Delivered | — | Stories, Points, Tokens, Spend | 30 days by day, 8 or 12 weeks by week, 12 months by month | Yes |
| Release progress | One release | Stories, Points | 8 or 12 weeks | Yes |
| Lead time | One or All releases | — | — | Yes |
| Flow | One or All releases | — | 8 or 12 weeks | — |

A choice the view can't use falls back without an error: Tokens or Spend falls back to Stories on Release progress, and All releases falls back to the default release there. The choice is kept in the link, so going back to Delivered restores it.

The bar stays a form that works without JavaScript, with its Apply button, as now.

### Keep old links working

Analytics links are permalinks people paste into issues and notes, so the old parameters keep working. Read `chart` and `units` as `measure`, `period` with `window` as `time`, and `completed=shipped` as Shipped only. Read `show=scope` as Release progress. New links use the new names only.

Done when:

- Each view shows the bar in the table above, on one row at 1360 px, and wraps cleanly on a phone.
- Switching views keeps every choice the next view can use, and a choice it can't use falls back as described, without a warning.
- Every Analytics link from 0.8.3 and 0.8.4 opens the same view with the same choices.
- Release progress shows the baseline line and tile when the release has a baseline, and a tile saying how to set one when it doesn't.
- Burn-up and Burn-down switch on the chart, and the bar has no Chart menu on Release progress.

Not included: saving choices between visits, since the link already holds them, or new measures or time ranges.

## UI mockup

[analytics-filters-mockup.html](analytics-filters-mockup.html) is built on the real `styles.css` and the Analytics markup that `story-map preview` rendered from main on 1 December 2026, with this repository's map and history. This map has no baselines yet, so the mockup sets one for 0.8.4 on 23 November 2026. The bar, the switches, the Flow tab and the baseline line and tile are proposed.

![Release progress with the combined bar, and the bar on each view](analytics-filters-mockup.png)

## Architecture decisions

None: keeps the existing design because the change stays inside the board's Analytics toolbar and its URL parsing in `src/filter.ts` and `src/react.tsx`, and adds no service, store or saved field.

- **Where it runs**: in the board, in the browser and in the static preview, as the toolbar does now.
- **Upstream**: the map and the delivery history, unchanged.
- **Downstream**: Analytics links people have saved. The old parameters keep working, so no saved link breaks. The package's exported props are unchanged.
- **Security boundaries**: none. The new parameters are read through the same allow-lists as the old ones.
- **How to undo it**: revert the PR. Links made with the new names would then open the default view, so keep reading them for one release if the revert comes after a release.

## Decisions to make

1. **Fold Scope into Release progress?** The mockup does, which saves a tab and shows scope change on the chart people already read. The alternative is to keep Scope as its own tab with the shared bar.
2. **Which release?** The story sits in 0.8.4 so it can land with ESM-136 and ESM-138. It could instead start the next release, so 0.8.4 ships as planned.
3. **Estimate.** The story has none yet.
