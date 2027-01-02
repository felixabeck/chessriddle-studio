# Bundle-Budgets

`pnpm build-vite` writes Vite's manifest to `dist/.vite/manifest.json`. `node scripts/check-bundle-budget.mjs` (`pnpm bundle:check`) walks that graph and measures compressed transfer bytes (gzip), not source-file sizes:

- **Entry**: the initial route shell and all of its static JS/CSS imports.
- **Largest lazy**: the largest incremental dynamic import after Entry assets are cached. Its name is printed so an oversized route can be found immediately.
- **Total**: every emitted JS/CSS asset exactly once. It is printed for information and has no limit (`d-20261230-07`).

`bundle-budgets.json` holds the ceilings for Entry and largest lazy and the measurement they were set against.

## Current ceilings

Entry 692,000 B (`d-20270102-06`: the save schedule that keeps the crash copy of a game current belongs to the start code) and largest lazy 950,000 B (`d-20270102-13`: engine updates that redraw only what changed, lines that wait for the piece's landing, and engine results that the page fetches). The largest lazy import is the board route, `src/routes/index.lazy.tsx`. The measurement of 2027-01-02 was 691,971 B Entry and 949,029 B largest lazy.

The route tree owns dynamic imports, so navigation waits only for the selected feature route; sidebar intent-preload may warm the destination a user is about to select, without eagerly downloading every route.

## Changing a ceiling

- A red check is a finding about the diff. First look for code that can load later or go away.
- Raising a ceiling needs a decision in `tasks/decisions.md` with comparable production measurements of the published base and the candidate, built with the same installed dependencies, and the reason why the growth is needed. An independent review approves it. Update the ceiling and the measurement in `bundle-budgets.json` and "Current ceilings" above in the same commit. Earlier figures stay in the decisions and in git.
- Tightening a ceiling toward a measurement needs no reason beyond the measurement. A ceiling far above the measured route is not a gate: at 47 % above it, the check would not have noticed the flag pack returning to the board route (`f-20260920-03`).

## Flag pack

Two guards own the flag pack. `.oxlintrc.json` owns its placement: `no-restricted-imports` rejects any static value import or re-export of `mantine-flagpack`, so `pnpm lint` fails before a build if the pack returns to a route's static import closure. Type-only imports pass, and so does the dynamic `import("mantine-flagpack")` in `src/components/common/flagpack.ts`, the one sanctioned edge (`d-20260927-22`). The byte ceilings own size. They catch the pack only where it would cross a ceiling, which a smaller route would not.
