# Battleships — build spec (step 1)

Solitaire Battleships (Conceptis rules): find the hidden fleet in the sea grid
using logic alone. Source of rules:
https://www.conceptispuzzles.com/index.aspx?uri=puzzle/battleships

## Rules

- Ships are placed horizontally or vertically. **No ship touches another, not
  even diagonally.**
- Numbers on the **right of each row** and **bottom of each column** give how
  many cells of that line are occupied by ship segments.
- Some cells may be **given** at the start: water, or a ship segment with its
  shape visible — submarine (round), end cap (points toward the rest of the
  ship), middle segment. Given shapes carry directional information the solver
  must exploit.
- The player marks each cell **water** or **ship**; the puzzle is complete when
  the whole fleet is located. Segment shapes in the player's board are derived
  automatically from neighbors (no need to pick shapes by hand).

## Grids & fleets

| Tier | Grid  | Fleet                                   | Segments | Density |
|------|-------|-----------------------------------------|----------|---------|
| 1    | 6×6   | 1×3, 2×2, 3×1                           | 10       | 27.8%   |
| 2    | 8×8   | 1×4, 1×3, 2×2, 3×1                      | 14       | 21.9%   |
| 3    | 10×10 | 1×4, 2×3, 3×2, 4×1 (classic)            | 20       | 20.0%   |
| 4    | 10×10 | classic, minimal givens                 | 20       | 20.0%   |

Fleet composition per tier is a design constant (`configForTier`), validated
empirically during generator work — if a density proves ungenerateable at the
no-guess bar, the fleet/givens are re-tuned **before** the curve is locked.

## Difficulty = solver technique required (not sparseness)

The solver implements **graded, sound deduction tiers**. Every deduction either
proves-water or proves-ship; no guessing, ever. Exact grading is solver-smith's
job; the intended ladder:

- **T1 — Line counting & shape logic.** Row/col count satisfied → rest is
  water; remaining unknowns = remaining need → all ship. Auto-water the 8
  neighbors' diagonals of any ship cell. Given-shape implications (end cap →
  next cell inward is ship; submarine → ring of water; middle → straight line
  through it, so a blocked axis forces the other).
- **T2 — Single-line placement enumeration.** Enumerate every legal fill of one
  row/column consistent with its count, current cells, and adjacency; cells
  identical across all fills are forced.
- **T3 — Fleet accounting.** Reason over the remaining ships globally: all
  legal placements of the largest unplaced ship (cells common to all → ship;
  cells in none → water), capacity arguments (segments still to place vs. room
  available per region/line).

Tier targets (generator must hit the target tier **exactly**, per playbook):
Tier 1 → T1 only. Tier 2 → requires ≥1 T2 deduction, no T3. Tier 3 → requires
T2 throughout and ≥1 T3. Tier 4 → requires multiple T3 deductions, minimal
givens.

The solver supports `checkAgainstTruth`: every deduction is validated against
the ground-truth board the moment it is made; any contradiction is a hard
failure surfaced by the harness.

## Generator (gated)

Random fleet placement (seeded, mulberry32 + avalanche-mixed hash per playbook)
→ compute clues → choose givens → run solver → accept only if fully solvable
with max technique tier exactly matching the target. Rejected boards are
discarded, never shipped.

## Features

- Difficulty-select start screen (required), Continue when a save exists
- Tap cycles cell: unknown → water → ship → unknown; drag-paint water
- Fleet tracker showing which ships are already found (auto-detected)
- Undo, timer, auto-save to `localStorage`
- Hint button powered by the solver (reveals the next logical deduction)
- Stats per difficulty (played, win rate, streak, best/avg time)
- Share summary (emoji grid), lightweight win celebration per chosen design
- PWA: manifest, three iOS meta tags, service worker, icons

## Tech

Vanilla HTML/CSS/JS, single-page, no backend. `js/logic.js` (solver +
generator, browser AND Node — mind the shared-global-scope pitfall),
`js/game.js` (DOM only). Tests in `test/verify.js` run with `node`.
Mobile-first at ~390px, tap targets ≥44px. Deploy: GitHub (RutaBas) + Netlify.

## Design

Visual direction and difficulty-ladder names are Ruta's pick from
`design/moodboard.html`. The chosen brief will be recorded in
`design/BRIEF.md` and is binding for all UI work.
