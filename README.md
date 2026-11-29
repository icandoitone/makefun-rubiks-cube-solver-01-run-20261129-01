# Deep Two-Phase Rubik's Cube Solver

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/icandoitone/makefun-rubiks-cube-solver-01-run-20261129-01/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/icandoitone/makefun-rubiks-cube-solver-01-run-20261129-01/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A single-file solver (`main.ts`, Node 22, no dependencies) that answers a
set of 10 scrambled 3x3x3 cubes as short as it can in the half-turn metric.

## How it works

A from-scratch implementation of Kociemba's two-phase algorithm:

- **Cube model** — cubie form (corner permutation/orientation, edge
  permutation/orientation) with the 18 face turns derived from the six
  quarter turns.
- **Phase 1** — IDA\* drives the cube into the subgroup G1 (all corners and
  edges oriented, E-slice edges in the E slice), guided by two pruning
  tables: edge-flip × E-slice and corner-twist × E-slice.
- **Phase 2** — a second IDA\* finishes inside G1 (only U/D quarter turns
  and R/L/F/B half turns), guided by corner-perm × slice-perm and
  edge-perm × slice-perm pruning tables.
- **Tables are built at startup** by deterministic breadth-first search
  (~1.2 s), so nothing is shipped and the repository stays small.
- **Short solutions win** — the outer loop tries total lengths 14, 15, …
  upward and returns the first solution found. Within a level, phase 1 is
  enumerated by increasing depth, so the phase-1 states that leave the most
  moves for phase 2 are tried first. Each level gets a fixed node slice, so
  a level with no solution cannot eat the whole budget.
- **Deterministic** — the search is budgeted purely in node counts, never
  in wall-clock time, so two runs on the same set write identical bytes.

## Practice-set results (kit's own scorer)

| instance | par | moves | points |
|----------|-----|-------|--------|
| i001 | 14 | 18 | 684 |
| i002 | 15 | 20 | 650 |
| i003 | 14 | 20 | 592 |
| i004 | 14 | 21 | 556 |
| i005 | 16 | 19 | 767 |
| i006 | 14 | 20 | 592 |
| i007 | 14 | 20 | 592 |
| i008 | 15 | 19 | 699 |
| i009 | 16 | 20 | 712 |
| i010 | 15 | 20 | 650 |

**Score 649,343 / 1,000,000** (mean 19.7 moves, par 14.7), against the house
two-phase baseline's 564,967 (mean 21.7 moves). Whole-set runtime ~12 s
of the 60 s budget. Two runs produce byte-identical output.

Two of the practice cubes were checked exhaustively at the level below
their answer: i002 has no two-phase solution of 19 moves or fewer, and
i004 none of 20 or fewer, so 21 is i004's two-phase floor.

## Run it

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `/input/<id>/cube.txt` (or `$MAKEFUN_INPUT_DIR`) and writes
`/output/<id>/solution.txt` (or `$MAKEFUN_OUTPUT_DIR`) for each instance.

## License

MIT — see `LICENSE`.
