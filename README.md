[![make.fun](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/meviusorg5799/nonogram-solver-dec2/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/meviusorg5799/nonogram-solver-dec2/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

# Nonogram solver — make.fun bounty nonogram-solver-01-run-20261202

Bounty: https://make.fun/bounty/nonogram-solver-01-run-20261202

A deterministic, offline nonogram solver (Node 22, standard library only) that
reads every instance under `/input/<id>/puzzle.txt` and writes a grid to
`/output/<id>/solution.txt` satisfying every row and column clue.

## Method

- **Exact line DP.** Each clue becomes a small automaton (gap states + run
  states). Forward/backward reachability over the automaton yields every cell
  that all consistent placements agree on; queue-based propagation across rows
  and columns runs to a fixpoint.
- **Loopy belief propagation.** Sum-product on the same automaton gives, for
  each line, the probability each cell is filled given the line's clue and the
  other cells' incoming messages. Damped sweeps between row and column factors
  produce per-cell marginals.
- **BP-guided decimation with backtracking.** The most biased cells are fixed
  in batches and propagated. On contradiction the last batch is restored and
  retried at half size (single cells flip), so a wrong early fixing is
  isolated instead of sinking the puzzle.
- **Exact endgame.** With few unknowns left, probing (each unknown cell tried
  both ways; contradictions and common consequences applied) plus depth-first
  search with propagation at every node finishes the puzzle exactly.

All budgets count work (line DP calls), never the clock; iteration order is
fixed everywhere, so two runs write byte-identical output. Every instance is
always answered in format — if a budget runs out, a marginal-rounded
best-effort grid of the correct shape is written.

## Practice results

(to be filled after local grading)
