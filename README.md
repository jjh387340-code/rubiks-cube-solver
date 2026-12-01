# Rubik's Cube Solver

A fast, deterministic 3×3×3 solver written for make.fun's
**“Build the best Rubik's Cube solver”** bounty
(`rubiks-cube-solver-01-run-20261129`).

## Results (practice set, official local grading)

| | |
|---|---|
| **Score** | **684,838 / 1,000,000** |
| House baseline (two-phase 1.0.0) | 564,967 |
| Mean solution length | 19.3 moves (par 14–16) |
| Solved | 10 / 10 |
| Wall time | ~30–39 s of the 60 s budget (two runs, byte-identical) |

On 30 freshly drawn random cubes (same 16–18 move scramble distribution)
the solver averaged 18.5 moves and an estimated 727,921 points, solving
30/30.

## How it works

`main.ts` is a single self-contained file (Node 22, no dependencies, no
network). It implements Herbert Kociemba's **two-phase algorithm** from
scratch:

- **Phase 1** reduces the cube to the subgroup `<U, D, R2, F2, L2, B2>`
  (orient all corners and edges, bring the middle-slice edges home).
- **Phase 2** finishes the cube inside that subgroup.
- Both phases run as IDA\* over precomputed move and pruning tables
  (corner/edge orientation, slice, corner and edge permutations, parity),
  built once at startup in ~3 s.

On top of the plain algorithm it adds:

- **Three axes** — each cube is solved with U/D, F/B and R/L as the
  phase-1 axis (a rigid rotation plus face renaming, derived from the
  cubes' 3D geometry) and the shortest of the three is kept.
- **Continued search** — after a first solution it keeps searching for
  shorter ones until its node budget is spent, instead of stopping at the
  first ≤ 22-move solution the way the house baseline does.
- **Deterministic node budget** — 500M search nodes shared across the ten
  cubes, unspent budget rolling over to the later cubes, stopping a cube
  early at 16 moves. The search counts nodes, never the clock, so two runs
  on the same input write identical bytes.

## Running it

```sh
node main.ts
# reads  $MAKEFUN_INPUT_DIR/<id>/cube.txt   (default /input)
# writes $MAKEFUN_OUTPUT_DIR/<id>/solution.txt (default /output)
```

Local check on the practice set (from the unpacked kit):

```sh
MAKEFUN_INPUT_DIR=../<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
MAKEFUN_OUTPUT_DIR=out MAKEFUN_REFERENCE_DIR=../<kit>/practice/reference \
  MAKEFUN_SCORES_DIR=scores node ../<kit>/program/scorer/score.ts
```

Or the kit's own grading (no Docker needed):

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process
```

## Demo

`demo.html` is a self-contained visualiser (no network requests, no
libraries): a 3D cube with smooth eased move animations, drag-to-orbit
with inertia, scramble/solve playback with a progress bar, per-instance
stats with animated numbers, and crossfading instance switches. Open it
in any browser. It only plays back the practice set and this solver's
answers — it does not solve and it is not part of the graded program.

## License

MIT — see `LICENSE`.
