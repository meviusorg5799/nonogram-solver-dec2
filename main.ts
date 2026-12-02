// Nonogram solver for make.fun bounty nonogram-solver-01-run-20261202.
//
// Method: exact line DP over a per-clue automaton (forward/backward reachability)
// gives forced cells and queue-based propagation to a fixpoint. When propagation
// stalls, loopy belief propagation over the row/column line factors (sum-product
// on the same automaton, damped, fixed sweep counts) produces per-cell marginals;
// the most biased cells are fixed in batches (decimation) with snapshot
// backtracking that halves a batch on contradiction and flips single cells.
// Once few unknowns remain, an exact endgame takes over: probing (each unknown
// cell tried both ways, contradictions and common consequences applied) plus
// depth-first search with propagation at every node. All budgets count work
// (line DP calls), never the clock, and every iteration order is fixed, so two
// runs write identical bytes. Any grid satisfying every clue counts; every
// instance is always answered in format, with a marginal-rounded best-effort
// grid if a budget runs out.
//
// I/O: reads /input/<id>/puzzle.txt (MAKEFUN_INPUT_DIR overrides), writes
// /output/<id>/solution.txt (MAKEFUN_OUTPUT_DIR overrides).
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0, FILLED = 1, EMPTY = 2;

// Automaton for one clue. States: gap states G_j (j blocks completed, between
// blocks) and run states R_{j,r} (inside block j, r cells so far). A cell value
// drives one transition; accepting end states are G_k and R_{k-1,b_{k-1}}.
function buildAutomaton(clue) {
  const k = clue.length;
  const gapId = [];
  const runId = [];
  let n = 0;
  for (let j = 0; j <= k; j++) gapId.push(n++);
  for (let j = 0; j < k; j++) {
    runId.push([-1]);
    for (let r = 1; r <= clue[j]; r++) runId[j].push(n++);
  }
  const S = n;
  const trans0 = new Int32Array(S).fill(-1);
  const trans1 = new Int32Array(S).fill(-1);
  for (let j = 0; j <= k; j++) {
    trans0[gapId[j]] = gapId[j];
    if (j < k) trans1[gapId[j]] = runId[j][1];
  }
  for (let j = 0; j < k; j++) {
    for (let r = 1; r <= clue[j]; r++) {
      if (r < clue[j]) trans1[runId[j][r]] = runId[j][r + 1];
      if (r === clue[j]) trans0[runId[j][r]] = gapId[j + 1];
    }
  }
  const accept = new Uint8Array(S);
  accept[gapId[k]] = 1;
  if (k > 0) accept[runId[k - 1][clue[k - 1]]] = 1;
  return { S, trans0, trans1, start: gapId[0], accept };
}

// Exact boolean line DP: writes into `out` the value every consistent placement
// agrees on (UNKNOWN where placements disagree). False when no placement fits.
function lineBool(auto, line, out, scratch) {
  const L = line.length, S = auto.S;
  const fwd = scratch.fwd, bwd = scratch.bwd;
  fwd.fill(0); bwd.fill(0);
  fwd[auto.start] = 1;
  for (let i = 0; i < L; i++) {
    const c = line[i];
    const base = i * S, nb = (i + 1) * S;
    for (let s = 0; s < S; s++) {
      if (!fwd[base + s]) continue;
      if (c !== FILLED) { const t = auto.trans0[s]; if (t >= 0) fwd[nb + t] = 1; }
      if (c !== EMPTY) { const t = auto.trans1[s]; if (t >= 0) fwd[nb + t] = 1; }
    }
  }
  const endBase = L * S;
  let anyAccept = false;
  for (let s = 0; s < S; s++) if (auto.accept[s] && fwd[endBase + s]) { anyAccept = true; bwd[endBase + s] = 1; }
  if (!anyAccept) return false;
  for (let i = L - 1; i >= 0; i--) {
    const c = line[i];
    const base = i * S, nb = (i + 1) * S;
    for (let s = 0; s < S; s++) {
      let ok = 0;
      if (c !== FILLED) { const t = auto.trans0[s]; if (t >= 0 && bwd[nb + t]) ok = 1; }
      if (!ok && c !== EMPTY) { const t = auto.trans1[s]; if (t >= 0 && bwd[nb + t]) ok = 1; }
      bwd[base + s] = ok;
    }
  }
  for (let i = 0; i < L; i++) {
    const c = line[i];
    if (c !== UNKNOWN) { out[i] = c; continue; }
    const base = i * S, nb = (i + 1) * S;
    let can0 = false, can1 = false;
    for (let s = 0; s < S; s++) {
      if (!fwd[base + s]) continue;
      const t0 = auto.trans0[s]; if (t0 >= 0 && bwd[nb + t0]) can0 = true;
      const t1 = auto.trans1[s]; if (t1 >= 0 && bwd[nb + t1]) can1 = true;
      if (can0 && can1) break;
    }
    if (!can0 && !can1) return false;
    out[i] = can0 && can1 ? UNKNOWN : can1 ? FILLED : EMPTY;
  }
  return true;
}

// Weighted line DP (sum-product on the automaton): p[i] is the incoming
// probability that cell i is filled; msg[i] is the probability cell i is filled
// given this line's clue and every other cell's incoming probability (the
// cell's own incoming message is excluded). False when the weighted line has
// zero total mass. Per-step normalization keeps values in range.
function lineWeighted(auto, p, msg, scratch) {
  const L = p.length, S = auto.S;
  const alpha = scratch.alpha, beta = scratch.beta;
  alpha.fill(0); beta.fill(0);
  alpha[auto.start] = 1;
  for (let i = 0; i < L; i++) {
    const base = i * S, nb = (i + 1) * S;
    const p1 = p[i], p0 = 1 - p1;
    for (let s = 0; s < S; s++) {
      const a = alpha[base + s]; if (a === 0) continue;
      const t0 = auto.trans0[s]; if (t0 >= 0) alpha[nb + t0] += a * p0;
      const t1 = auto.trans1[s]; if (t1 >= 0) alpha[nb + t1] += a * p1;
    }
    let sum = 0;
    for (let s = 0; s < S; s++) sum += alpha[nb + s];
    if (sum > 0) { const inv = 1 / sum; for (let s = 0; s < S; s++) alpha[nb + s] *= inv; }
    else return false;
  }
  const endBase = L * S;
  let sum = 0;
  for (let s = 0; s < S; s++) if (auto.accept[s]) { beta[endBase + s] = alpha[endBase + s]; sum += beta[endBase + s]; }
  if (sum === 0) return false;
  for (let i = L - 1; i >= 0; i--) {
    const base = i * S, nb = (i + 1) * S;
    const p1 = p[i], p0 = 1 - p1;
    let s2 = 0;
    for (let s = 0; s < S; s++) {
      let v = 0;
      const t0 = auto.trans0[s]; if (t0 >= 0) v += p0 * beta[nb + t0];
      const t1 = auto.trans1[s]; if (t1 >= 0) v += p1 * beta[nb + t1];
      beta[base + s] = v; s2 += v;
    }
    if (s2 > 0) { const inv = 1 / s2; for (let s = 0; s < S; s++) beta[base + s] *= inv; }
    else return false;
  }
  for (let i = 0; i < L; i++) {
    const base = i * S, nb = (i + 1) * S;
    let w0 = 0, w1 = 0;
    for (let s = 0; s < S; s++) {
      const a = alpha[base + s]; if (a === 0) continue;
      const t0 = auto.trans0[s]; if (t0 >= 0) w0 += a * beta[nb + t0];
      const t1 = auto.trans1[s]; if (t1 >= 0) w1 += a * beta[nb + t1];
    }
    const tot = w0 + w1;
    msg[i] = tot > 0 ? w1 / tot : 0.5;
  }
  return true;
}

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [W, H] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (l) => { const t = l.trim(); return t === '0' || t === '' ? [] : t.split(/\s+/).map(Number); };
  const rows = lines.slice(1, 1 + H).map(clue);
  const cols = lines.slice(1 + H, 1 + H + W).map(clue);
  return { W, H, rows, cols };
}

function makeSolver(puz, workObj) {
  const { W, H, rows, cols } = puz;
  const rowAuto = rows.map(buildAutomaton);
  const colAuto = cols.map(buildAutomaton);
  const maxS = Math.max(...rowAuto.map(a => a.S), ...colAuto.map(a => a.S));
  const maxL = Math.max(W, H);
  const scratch = {
    fwd: new Uint8Array((maxL + 1) * maxS), bwd: new Uint8Array((maxL + 1) * maxS),
    alpha: new Float64Array((maxL + 1) * maxS), beta: new Float64Array((maxL + 1) * maxS),
  };
  const lineBuf = new Int8Array(maxL), outBuf = new Int8Array(maxL);
  const pBuf = new Float64Array(maxL), mBuf = new Float64Array(maxL);

  function propagate(grid, dirtyR, dirtyC) {
    let more = true;
    while (more) {
      more = false;
      for (let y = 0; y < H; y++) {
        if (!dirtyR[y]) continue; dirtyR[y] = 0;
        let unk = 0;
        for (let x = 0; x < W; x++) { const c = grid[y * W + x]; lineBuf[x] = c; if (c === UNKNOWN) unk++; }
        if (unk === 0) continue;
        workObj.n++;
        if (!lineBool(rowAuto[y], lineBuf.subarray(0, W), outBuf.subarray(0, W), scratch)) return 'contradiction';
        for (let x = 0; x < W; x++) if (outBuf[x] !== lineBuf[x]) { grid[y * W + x] = outBuf[x]; dirtyC[x] = 1; more = true; }
      }
      for (let x = 0; x < W; x++) {
        if (!dirtyC[x]) continue; dirtyC[x] = 0;
        let unk = 0;
        for (let y = 0; y < H; y++) { const c = grid[y * W + x]; lineBuf[y] = c; if (c === UNKNOWN) unk++; }
        if (unk === 0) continue;
        workObj.n++;
        if (!lineBool(colAuto[x], lineBuf.subarray(0, H), outBuf.subarray(0, H), scratch)) return 'contradiction';
        for (let y = 0; y < H; y++) if (outBuf[y] !== lineBuf[y]) { grid[y * W + x] = outBuf[y]; dirtyR[y] = 1; more = true; }
      }
    }
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
    return verify(grid) ? 'solved' : 'contradiction';
  }

  function verify(grid) {
    const clueOf = (cells) => { const o = []; let r = 0; for (const c of cells) { if (c === FILLED) r++; else if (r) { o.push(r); r = 0; } } if (r) o.push(r); return o; };
    const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
    for (let y = 0; y < H; y++) if (!same(clueOf(grid.subarray(y * W, (y + 1) * W)), rows[y])) return false;
    const col = new Int8Array(H);
    for (let x = 0; x < W; x++) { for (let y = 0; y < H; y++) col[y] = grid[y * W + x]; if (!same(clueOf(col), cols[x])) return false; }
    return true;
  }

  // Loopy BP over line factors. Each cell sits in exactly one row factor and
  // one column factor, so the message a cell sends to its row is the message
  // it received from its column, and vice versa. Messages are clamped away
  // from 0 and 1 so the weighted DP always keeps positive mass.
  const EPS = 1e-9;
  const clampP = (v) => v < EPS ? EPS : v > 1 - EPS ? 1 - EPS : v;
  function runBP(grid, rowMsg, colMsg, sweeps, damp) {
    const N = W * H;
    for (let sw = 0; sw < sweeps; sw++) {
      let maxDelta = 0;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) { const i = y * W + x; pBuf[x] = grid[i] === FILLED ? 1 - EPS : grid[i] === EMPTY ? EPS : clampP(colMsg[i]); }
        workObj.n++;
        if (!lineWeighted(rowAuto[y], pBuf.subarray(0, W), mBuf.subarray(0, W), scratch)) return null;
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          if (grid[i] !== UNKNOWN) { rowMsg[i] = grid[i] === FILLED ? 1 : 0; continue; }
          const nv = clampP((1 - damp) * clampP(mBuf[x]) + damp * rowMsg[i]);
          const d = Math.abs(nv - rowMsg[i]); if (d > maxDelta) maxDelta = d;
          rowMsg[i] = nv;
        }
      }
      for (let x = 0; x < W; x++) {
        for (let y = 0; y < H; y++) { const i = y * W + x; pBuf[y] = grid[i] === FILLED ? 1 - EPS : grid[i] === EMPTY ? EPS : clampP(rowMsg[i]); }
        workObj.n++;
        if (!lineWeighted(colAuto[x], pBuf.subarray(0, H), mBuf.subarray(0, H), scratch)) return null;
        for (let y = 0; y < H; y++) {
          const i = y * W + x;
          if (grid[i] !== UNKNOWN) { colMsg[i] = grid[i] === FILLED ? 1 : 0; continue; }
          const nv = clampP((1 - damp) * clampP(mBuf[y]) + damp * colMsg[i]);
          const d = Math.abs(nv - colMsg[i]); if (d > maxDelta) maxDelta = d;
          colMsg[i] = nv;
        }
      }
      if (maxDelta < 1e-7) break;
    }
    const marg = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      if (grid[i] === FILLED) { marg[i] = 1; continue; }
      if (grid[i] === EMPTY) { marg[i] = 0; continue; }
      const r = rowMsg[i], c = colMsg[i];
      const num = r * c, den = num + (1 - r) * (1 - c);
      marg[i] = den > 0 ? num / den : 0.5;
    }
    return marg;
  }

  return { propagate, runBP, verify, W, H };
}

// Exact endgame: probing (failed-literal + common consequences) then DFS with
// propagation. Returns 'solved' | 'unsat' | 'budget'.
function phaseB(S, grid, marg, budget, workObj) {
  const { W, H } = S;
  const N = W * H;
  const allR = () => new Uint8Array(H).fill(1), allC = () => new Uint8Array(W).fill(1);
  const dirtyFor = (cell) => { const dr = new Uint8Array(H), dc = new Uint8Array(W); dr[(cell / W) | 0] = 1; dc[cell % W] = 1; return [dr, dc]; };
  const countUnknown = (g) => { let n = 0; for (let i = 0; i < N; i++) if (g[i] === UNKNOWN) n++; return n; };

  function trial(base, cell, val) {
    const g = base.slice();
    g[cell] = val;
    const [dr, dc] = dirtyFor(cell);
    const st = S.propagate(g, dr, dc);
    return { g, st };
  }

  function probe(g) {
    let st = S.propagate(g, allR(), allC());
    if (st !== 'stuck') return st;
    let moved = true;
    while (moved) {
      moved = false;
      for (let cell = 0; cell < N; cell++) {
        if (g[cell] !== UNKNOWN) continue;
        if (workObj.n > budget) return 'stuck';
        const a = trial(g, cell, FILLED);
        if (a.st === 'solved') { g.set(a.g); return 'solved'; }
        const b = trial(g, cell, EMPTY);
        if (b.st === 'solved' && a.st === 'contradiction') { g.set(b.g); return 'solved'; }
        if (a.st === 'contradiction' && b.st === 'contradiction') return 'contradiction';
        let changed = false;
        if (a.st === 'contradiction') { g.set(b.g); changed = true; }
        else if (b.st === 'contradiction') { g.set(a.g); changed = true; }
        else {
          for (let i = 0; i < N; i++) if (g[i] === UNKNOWN && a.g[i] !== UNKNOWN && a.g[i] === b.g[i]) { g[i] = a.g[i]; changed = true; }
          if (changed) { st = S.propagate(g, allR(), allC()); if (st !== 'stuck') return st; }
        }
        if (changed) moved = true;
      }
    }
    return 'stuck';
  }

  function branchCell(g) {
    let best = -1, bestCount = Infinity;
    for (let y = 0; y < H; y++) {
      let n = 0, first = -1;
      for (let x = 0; x < W; x++) if (g[y * W + x] === UNKNOWN) { n++; if (first < 0) first = y * W + x; }
      if (n > 0 && n < bestCount) { bestCount = n; best = first; }
    }
    for (let x = 0; x < W; x++) {
      let n = 0, first = -1;
      for (let y = 0; y < H; y++) if (g[y * W + x] === UNKNOWN) { n++; if (first < 0) first = y * W + x; }
      if (n > 0 && n < bestCount) { bestCount = n; best = first; }
    }
    return best;
  }

  function dfs(g, depth) {
    if (workObj.n > budget) return 'budget';
    const unk = countUnknown(g);
    const st = (depth === 0 || unk <= 120) ? probe(g) : S.propagate(g, allR(), allC());
    if (st === 'solved') return 'solved';
    if (st === 'contradiction') return 'unsat';
    if (workObj.n > budget) return 'budget';
    const cell = branchCell(g);
    if (cell < 0) return S.verify(g) ? 'solved' : 'unsat';
    const firstVal = marg && marg[cell] < 0.5 ? EMPTY : FILLED;
    let sawBudget = false;
    for (const v of [firstVal, firstVal === FILLED ? EMPTY : FILLED]) {
      const g2 = g.slice();
      g2[cell] = v;
      const r = dfs(g2, depth + 1);
      if (r === 'solved') { g.set(g2); return 'solved'; }
      if (r === 'budget') sawBudget = true;
      if (workObj.n > budget) return 'budget';
    }
    return sawBudget ? 'budget' : 'unsat';
  }

  const workGrid = grid.slice();
  const r = dfs(workGrid, 0);
  if (r === 'solved') grid.set(workGrid);
  return r;
}

function solvePuzzle(puz, budget, workObj) {
  const S = makeSolver(puz, workObj);
  const { W, H } = puz;
  const N = W * H;
  const TAIL = 400;
  const countUnknown = (g) => { let n = 0; for (let i = 0; i < N; i++) if (g[i] === UNKNOWN) n++; return n; };
  const finish = (grid, marg) => {
    for (let i = 0; i < N; i++) if (grid[i] === UNKNOWN) grid[i] = marg && marg[i] < 0.5 ? EMPTY : FILLED;
    return grid;
  };

  const grid = new Int8Array(N);
  const allR = () => new Uint8Array(H).fill(1), allC = () => new Uint8Array(W).fill(1);
  let st = S.propagate(grid, allR(), allC());
  if (st === 'solved') return grid;
  if (st === 'contradiction') return finish(grid, null);
  if (countUnknown(grid) <= TAIL) {
    phaseB(S, grid, null, budget, workObj);
    return finish(grid, null);
  }

  const rowMsg = new Float64Array(N).fill(0.5), colMsg = new Float64Array(N).fill(0.5);
  let marg = S.runBP(grid, rowMsg, colMsg, 120, 0.4);
  if (!marg) return finish(grid, null);
  let bestGrid = grid.slice(), bestMarg = marg.slice(), bestUnk = countUnknown(grid);

  const stack = [];

  function applyBatch(batch, vals) {
    const dr = new Uint8Array(H), dc = new Uint8Array(W);
    for (let j = 0; j < batch.length; j++) { grid[batch[j]] = vals[j]; dr[(batch[j] / W) | 0] = 1; dc[batch[j] % W] = 1; }
    return S.propagate(grid, dr, dc);
  }

  // Restore the last decimation frame and retry it smaller: half the batch
  // (most biased half first), or the opposite value for a single cell.
  function backtrack() {
    while (stack.length) {
      if (workObj.n > budget) return false;
      const f = stack.pop();
      grid.set(f.snap); rowMsg.set(f.rowMsg); colMsg.set(f.colMsg); marg = f.marg;
      if (f.batch.length > 1) {
        const half = Math.ceil(f.batch.length / 2);
        const nb = f.batch.slice(0, half), nv = f.vals.slice(0, half);
        stack.push({ snap: f.snap, rowMsg: f.rowMsg, colMsg: f.colMsg, marg: f.marg, batch: nb, vals: nv, flipped: false });
        const s2 = applyBatch(nb, nv);
        if (s2 === 'solved') return 'solved';
        if (s2 === 'stuck') {
          const m2 = S.runBP(grid, rowMsg, colMsg, 25, 0.4);
          if (m2) { marg = m2; return true; }
        }
        continue;
      }
      if (!f.flipped) {
        const cell = f.batch[0], alt = f.vals[0] === FILLED ? EMPTY : FILLED;
        stack.push({ snap: f.snap, rowMsg: f.rowMsg, colMsg: f.colMsg, marg: f.marg, batch: [cell], vals: [alt], flipped: true });
        const s2 = applyBatch([cell], [alt]);
        if (s2 === 'solved') return 'solved';
        if (s2 === 'stuck') {
          const m2 = S.runBP(grid, rowMsg, colMsg, 25, 0.4);
          if (m2) { marg = m2; return true; }
        }
        continue;
      }
    }
    return false;
  }

  while (true) {
    if (workObj.n > budget) break;
    const unk = countUnknown(grid);
    if (unk < bestUnk) { bestUnk = unk; bestGrid = grid.slice(); bestMarg = marg.slice(); }
    if (unk === 0) {
      if (S.verify(grid)) return grid;
      const bt = backtrack(); if (bt === 'solved') return grid; if (!bt) break; continue;
    }
    if (unk <= TAIL) {
      const g2 = grid.slice();
      const r = phaseB(S, g2, marg, budget, workObj);
      if (r === 'solved') return g2;
      const bt = backtrack();
      if (bt === 'solved') return grid;
      if (!bt) break;
      continue;
    }
    const THRESH = 0.999, CAP = 250;
    let batch = [];
    for (let i = 0; i < N; i++) if (grid[i] === UNKNOWN && (marg[i] >= THRESH || marg[i] <= 1 - THRESH)) batch.push(i);
    batch.sort((a, b) => Math.abs(marg[b] - 0.5) - Math.abs(marg[a] - 0.5) || a - b);
    if (batch.length > CAP) batch = batch.slice(0, CAP);
    if (batch.length === 0) {
      const cand = [];
      for (let i = 0; i < N; i++) if (grid[i] === UNKNOWN) cand.push(i);
      cand.sort((a, b) => Math.abs(marg[b] - 0.5) - Math.abs(marg[a] - 0.5) || a - b);
      batch = cand.slice(0, Math.max(4, (unk / 12) | 0));
    }
    const vals = batch.map(i => marg[i] >= 0.5 ? FILLED : EMPTY);
    stack.push({ snap: grid.slice(), rowMsg: rowMsg.slice(), colMsg: colMsg.slice(), marg: marg.slice(), batch, vals, flipped: false });
    st = applyBatch(batch, vals);
    if (st === 'solved') return grid;
    if (st === 'contradiction') {
      const bt = backtrack();
      if (bt === 'solved') return grid;
      if (!bt) break;
      continue;
    }
    const m2 = S.runBP(grid, rowMsg, colMsg, 25, 0.4);
    if (!m2) { const bt = backtrack(); if (bt === 'solved') return grid; if (!bt) break; continue; }
    marg = m2;
  }
  return finish(bestGrid, bestMarg);
}

// Budgets count line DP calls (work), never time. A per-puzzle cap keeps one
// hard puzzle from starving the rest of the set; a global cap keeps the whole
// set inside its wall on a slower machine. Puzzles past the global cap still
// get a small budget for a best-effort answer in format.
const PER_PUZZLE_CAP = 150000;
const GLOBAL_CAP = 550000;
const MIN_BUDGET = 20000;

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const workObj = { n: 0 };
const ids = readdirSync(I).sort().filter((id) => {
  try { return statSync(join(I, id)).isDirectory(); } catch { return false; }
});
for (const id of ids) {
  let puz = null;
  try { puz = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8')); } catch { puz = null; }
  mkdirSync(join(O, id), { recursive: true });
  if (!puz || !(puz.W > 0) || !(puz.H > 0)) continue;
  const remaining = GLOBAL_CAP - workObj.n;
  const cap = Math.max(MIN_BUDGET, Math.min(PER_PUZZLE_CAP, remaining));
  const budget = workObj.n + cap;
  let grid;
  try {
    grid = solvePuzzle(puz, budget, workObj);
  } catch {
    grid = new Int8Array(puz.W * puz.H);
  }
  const out = [];
  for (let y = 0; y < puz.H; y++) {
    let row = '';
    for (let x = 0; x < puz.W; x++) row += grid[y * puz.W + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  writeFileSync(join(O, id, 'solution.txt'), out.join('\n') + '\n');
}
