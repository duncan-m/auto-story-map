# Plan: board fixes

Status: planned. The work is in the **0.8.7: Board fixes** release of the map, which collects small fixes to how the board behaves in the browser. No story has an agreed estimate yet.

## 1. Keep the page still when you switch tab or view

ESM-228. Raised by the repository owner on 1 December 2026, who called it "10/10 annoying".

The board's tabs (Story map, Personas, Dependencies, Actions and Analytics), the Analytics views and the segment choices on the Analytics and Actions tabs are plain links, so they work without JavaScript. Each click loads a new page, and a new page starts at the top. A host that puts the board under its own header, or a reader who has scrolled down so the tabs sit near the top of the window, sees the page jump and has to scroll back to the tabs after every switch.

It builds on **ESM-192**, [Scroll the board with the page](page-scroll-board.md), shipped, which made the page, not a box, scroll the board, and on **ESM-224**, [the Analytics filter bar](analytics-filters.md), shipped, which added the Analytics view and segment links. It uses the same approach as the filters' focus restore in `src/board.ts`, which already carries the focused field across the reload in `sessionStorage`.

### Change

In `src/board.ts`, a new `enhanceStoryMapNavigation`, called with the board's other enhancements:

- On a plain left click on an `.esm-tab`, `.esm-analytics-view` or `.esm-segment` link to the same page (same origin and path, no modifier keys, no `target`), save to `sessionStorage` which row of links was clicked, how far its top was from the top of the window, the link's `href`, and the time.
- After the next page loads, if a saved entry is less than 10 seconds old and its `href` matches the new URL, find the same row of links and scroll the window by the difference, so the row sits where it was. Then focus the link for the current page without scrolling (`preventScroll`), so keyboard users keep their place. Remove the entry either way.
- When the row was above the window, so the reader had scrolled past it, put it at the top of the window instead, below the sticky activity row if there is one.
- With a boxed grid (`--esm-board-height`), only the window's scroll is restored.

A link with a hash, such as a permalink, keeps scrolling to its target. Without JavaScript, or without `sessionStorage`, the links behave as today.

### Options considered

| Option | Why not |
| --- | --- |
| **Restore the row's position after the reload** (chosen) | |
| Load the new tab with `fetch` and swap it into the page | Avoids the reload, but every enhancement in `board.js`, the edit forms and the host's own scripts would need to rerun on the new markup, and the browser's back button would need `history` handling. Much larger for the same result. |
| Add `#esm-tabs` to each link | Works without JavaScript, but always puts the tabs at the very top of the window, so the page still moves, and it clashes with permalink hashes. |
| Restore the same `scrollY` | Lands somewhere arbitrary when the new tab is shorter or longer above the tabs, such as a host page with different content. |

### Docs

A line in the changelog. The board section of `docs/story-map.md` needs no change, because hosts do nothing new.

### Tests

Name each `ESM-228: …`.

- A click on a tab saves the row, its offset and the `href`, and a click with a modifier key, on a link with a hash or to another page saves nothing.
- On load, a fresh matching entry scrolls the window by the difference and focuses the current tab, and a stale or mismatched entry is removed without scrolling.
- A row that was above the window ends at the top of it.

The tests do not run a browser, so check by hand in Chrome, Firefox and Safari: each tab, each Analytics view and segment, the Actions categories, a host page with a header above the board, and the back button.

## Architecture decisions

Following [Record architecture decisions](../ENGINEERING-OVERVIEW.md#record-architecture-decisions).

ESM-228. None: keeps the existing design because the change is a progressive enhancement in the existing `board.js`, like the filters' focus restore.

- **Where it runs.** In the viewer's browser, in `board.js`. No new service, data store, export or saved format.
- **Data and contracts.** The board's markup and links do not change, so hosts and links people have saved keep working. One new `sessionStorage` key, which lives only in that browser tab.
- **Boundaries.** None of the [security boundaries](../ENGINEERING-OVERVIEW.md#security-boundaries-to-preserve). It reads only the board's own links and never follows a saved `href`.
- **Reversibility.** Easy: removing the function restores today's behaviour.

## Questions for review

- **Forms.** The story map's Filters menu, the Analytics selects and the Dependencies tab's release and story choices submit a form, which also reloads at the top. Should ESM-228 cover them too? It would save the toolbar's position the same way.
- **Release.** Placed in a new **0.8.7: Board fixes** release, after 0.8.6. It was 0.8.6 until the merge driver took that number.
  The repository owner said on 7 December 2026 that it goes out in a new release once it is done, with the other recent fixes, rather than waiting for 0.9.0.
  They called it a minor release, but 0.9.0 is the Claude Code plugin, so the map numbers it 0.8.7, after the merge driver release. Is that the right number?

## Estimate

Not agreed yet.
