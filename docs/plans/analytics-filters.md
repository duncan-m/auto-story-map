# Plan: Combine the board's filters

Status: merged. The design was agreed, and the work is ESM-224 for the Analytics tab and ESM-226 for the Story map tab, both placed for now in the **0.8.4: Delivery intelligence** release of the map. Duncan Malcolm, the repository owner, approved both mockups in chat on 1 December 2026 and asked for the work to start. Their release and estimates are still to be agreed.

The Analytics tab has grown a view at a time, and each view brought its own menus. Release progress now shows Release, Chart, Units and Window, Delivered shows Period, Completed when and Chart, and Window too when it is shown by week, and the views that ESM-136 and ESM-138 add bring more. The same choice has different names on different views, such as Chart on one and Units on another for what is counted. On 1 December 2026 Duncan Malcolm, the repository owner, said the filters are getting busy and asked how they could be combined, then asked for this mockup, and then for the same on the Story map tab.

1. [One bar for the Analytics views](#the-design) (ESM-224)
2. [One Filters menu on the story map](#one-filters-menu-on-the-story-map) (ESM-226)

## What it builds on

Merged or shipped:

- **ESM-174**, [Spike delivery totals in an Analytics tab](delivery-metrics.md#spike-show-delivery-totals-in-an-analytics-tab): the Analytics tab and its toolbar.
- **ESM-132**, [Show burn-up and burn-down in Analytics](delivery-metrics.md#3-show-burn-up-and-burn-down-in-analytics): the Release progress view and its Chart, Units and Window menus.
- **ESM-133**, [Report throughput and velocity](delivery-metrics.md#4-report-throughput-and-velocity): the Delivered view and its Period, Completed when and Chart menus.
- **ESM-135**, [Measure lead time](delivery-metrics.md#6-measure-lead-time): the Lead time view, its release menu with All releases, and the one-row toolbar the owner asked for.
- **ESM-136**, [Baseline releases and expose scope changes](delivery-metrics.md#7-baseline-releases-and-expose-scope-changes), and **ESM-138**, [Display cumulative flow and bottlenecks](delivery-metrics.md#8-display-cumulative-flow-and-bottlenecks): the Scope and Flow views. ESM-224 folds Scope into Release progress and gives Flow the shared bar.

Planned, and overlapping: none.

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
| Delivered | — | Stories, Points, Tokens, Spend | Last 8 days by day, last 8 or 12 weeks by week, last 6 months by month | Yes |
| Release progress | One release | Stories, Points | 8 or 12 weeks | Yes |
| Lead time | One or All releases | — | — | Yes |
| Flow | One or All releases | — | 8 or 12 weeks | — |

A choice the view can't use falls back without an error: Tokens or Spend falls back to Stories on Release progress, and All releases falls back to the default release there. The choice is kept in the link, so going back to Delivered restores it.

The bar stays a form that works without JavaScript, with its Apply button, as now.

### Keep old links working

Analytics links are permalinks people paste into issues and notes, so the old parameters keep working. Read `chart` and `units` as `measure`, `period` with `window` as `time`, on Delivered as well as Release progress, and `completed=shipped` as Shipped only. Read `show=scope` as Release progress. New links use the new names only.

The exported `StoryMapFilters` type and `readStoryMapFilters` keep their fields, `period`, `chart`, `units`, `weeks`, `completed`, `burn` and `show`, with the values they have now. The new names are read in the URL and mapped onto those fields, so a host that reads the filters sees no change. `show` keeps `scope` as a value, read as Release progress.

Done when:

- Each view shows the bar in the table above, on one row at 1360 px, and wraps cleanly on a phone.
- Switching views keeps every choice the next view can use, and a choice it can't use falls back as described, without a warning.
- Every Analytics link from 0.8.3 and 0.8.4 opens the same view with the same choices.
- Release progress shows the baseline line and tile when the release has a baseline, and a tile saying how to set one when it doesn't.
- Burn-up and Burn-down switch on the chart, and the bar has no Chart menu on Release progress.

Not included: saving choices between visits, since the link already holds them, or new measures or time ranges.

## One Filters menu on the story map

ESM-226. The Story map tab's bar can hold Search, a Status menu, a For menu, a Changed menu, the Shipped as Released switch, Apply, the Version menu, Expand all and Collapse all, and Export. Its three filter menus are labelled only by their values, such as Active, Everyone and All time, so a reader has to open each one to see what it does.

1. **One Filters menu.** Status, For and Changed move into one panel with a heading for each, applied together. The button says Filters, with a count of the filters that differ from the default.
2. **Chips for filters that are on.** Under the bar, each filter that differs from the default shows as a chip, such as "For: Solo Builder", which removes it, next to the "Showing 89 of 172 stories" line that is there today. The default Active status shows no chip.
3. **Search and Shipped as Released stay on the bar**, since people use them most and they show their state already.
4. **Version, Expand and Export go to the end of the row**, together, because they change what is shown or downloaded, not which stories match.

The parameters don't change, so every story map link keeps working. Job and activity filters, which the Personas tab's links set, show as chips too, so they can be removed without going back to that tab.

Done when:

- The bar holds Search, Filters, Shipped as Released, Version, Expand and Export, on one row at 1360 px, and wraps cleanly on a phone.
- The Filters panel sets status, persona and changed together, and works without JavaScript with its Apply button.
- Each filter that is on, including a job or activity, shows as a chip that removes it, and the Filters button counts them.
- Every story map link from 0.8.3 opens the same stories.

Not included: new filters, or the customer view's bar, which has only Search and For.

## UI mockup

[analytics-filters-mockup.html](analytics-filters-mockup.html) is built on the real `styles.css` and the Analytics markup that `story-map preview` rendered from main on 1 December 2026, with this repository's map and history. This map has no baselines yet, so the mockup sets one for 0.8.4 on 23 November 2026. The bar, the switches, the Flow tab and the baseline line and tile are proposed.

![Release progress with the combined bar, and the bar on each view](analytics-filters-mockup.png)

[story-map-filters-mockup.html](story-map-filters-mockup.html) is built the same way from the Story map tab: the default view, the view filtered to Solo Builder stories changed in the last 7 days, and the same view with the Filters menu open. The Filters menu, its count, the chips and the grouping of Version and Export are proposed.

![The story map with one Filters menu: no filters on, two filters on, and the menu open](story-map-filters-mockup.png)

## Architecture decisions

None: keeps the existing design because the change stays inside the board's toolbars and the Analytics URL parsing in `src/filter.ts` and `src/react.tsx`, and adds no service, store or saved field. The story map keeps its parameters as they are.

- **Where it runs**: in the board, in the browser and in the static preview, as the toolbar does now.
- **Upstream**: the map and the delivery history, unchanged.
- **Downstream**: Analytics links people have saved. The old parameters keep working, so no saved link breaks. The package's exported `StoryMapFilters` type and `readStoryMapFilters` keep their fields and values, since only the URL names change.
- **Security boundaries**: none. The new parameters are read through the same allow-lists as the old ones.
- **How to undo it**: revert the PR. Links made with the new names would then open the default view, so keep reading them for one release if the revert comes after a release.

## Decisions

Settled by Duncan Malcolm approving both mockups in chat on 1 December 2026:

1. **Scope folds into Release progress**, as a baseline line and tile, leaving four Analytics views.
2. **Status goes inside the Filters menu** on the story map, with For and Changed.

Still open:

3. **Which release?** The stories sit in 0.8.4 so they can land with ESM-136 and ESM-138. They could instead start the next release, so 0.8.4 ships as planned.
4. **Estimates.** Neither story has one yet.
