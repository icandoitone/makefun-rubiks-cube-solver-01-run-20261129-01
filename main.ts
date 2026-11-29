// Rubik's Cube solver: my own two-phase search, written from scratch.
//
// Idea (Kociemba-style, implemented here from first principles):
//   Phase 1 drives the cube into the subgroup G1 (all edges and corners
//   oriented, E-slice edges inside the E slice) with an IDA* search guided by
//   two pruning tables (edge-flip x slice, corner-twist x slice).
//   Phase 2 finishes inside G1 (only U/D quarter turns and R/L/F/B half
//   turns) with a second IDA* guided by corner-perm x slice-perm and
//   edge-perm x slice-perm pruning tables.
//   All tables are built at startup by deterministic breadth-first search, so
//   nothing is shipped and nothing depends on the machine.
//   The outer loop tries total lengths L = 14, 15, ... upward and returns the
//   first solution found, so short solutions win; every level gets a fixed
//   node slice, so a hopeless level cannot eat the whole budget. Within a
//   level, phase 1 is enumerated by increasing depth, so the phase-1 states
//   that leave the most moves for phase 2 are tried first.
//   Search is budgeted purely in nodes, never in wall-clock time, so two
//   runs on the same set write identical bytes.
//
// Cube model: cubie form (corner perm/orientation, edge perm/orientation).
// Facelet order is Kociemba's: faces U, R, F, D, L, B, nine facelets each.
// A move is a face letter with nothing (quarter), 2 (half) or ' (counter).
// One move counts one in the half-turn metric.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';

// ---------------------------------------------------------------------------
// Quarter turns. A turn is stored as the cubie state it produces from a
// solved cube. Applying a move M to a state S gives, for every target slot:
//   newCp[to] = S.cp[M.cp[to]], newCo[to] = (S.co[M.cp[to]] + M.co[to]) % 3
// and likewise for edges modulo 2. The six faces, in U R F D L B order.
// ---------------------------------------------------------------------------
const Q_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const Q_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const Q_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const Q_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Corners URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB FR FL BL BR.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The 18 moves: move m = face * 3 + power, power 0 quarter, 1 half, 2 counter.
const MOVE_NAME = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAME.push(FACES[f] + ['', '2', "'"][p]);

// Move tables, built by applying each quarter turn to a solved cube.
const M_CP = new Int8Array(18 * 8);
const M_CO = new Int8Array(18 * 8);
const M_EP = new Int8Array(18 * 12);
const M_EO = new Int8Array(18 * 12);
function buildMoveTables() {
  for (let f = 0; f < 6; f++) {
    for (let p = 0; p < 3; p++) {
      const m = f * 3 + p;
      let cp = [0, 1, 2, 3, 4, 5, 6, 7];
      let co = [0, 0, 0, 0, 0, 0, 0, 0];
      let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
      let eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      for (let k = 0; k <= p; k++) {
        const ncp = new Array(8); const nco = new Array(8);
        const nep = new Array(12); const neo = new Array(12);
        for (let to = 0; to < 8; to++) {
          const from = Q_CP[f][to];
          ncp[to] = cp[from];
          nco[to] = (co[from] + Q_CO[f][to]) % 3;
        }
        for (let to = 0; to < 12; to++) {
          const from = Q_EP[f][to];
          nep[to] = ep[from];
          neo[to] = (eo[from] + Q_EO[f][to]) % 2;
        }
        cp = ncp; co = nco; ep = nep; eo = neo;
      }
      for (let i = 0; i < 8; i++) { M_CP[m * 8 + i] = cp[i]; M_CO[m * 8 + i] = co[i]; }
      for (let i = 0; i < 12; i++) { M_EP[m * 12 + i] = ep[i]; M_EO[m * 12 + i] = eo[i]; }
    }
  }
}

// Apply move m to a cubie state held in plain arrays; returns a fresh state.
function applyMove(cp, co, ep, eo, m) {
  const ncp = new Array(8); const nco = new Array(8);
  const nep = new Array(12); const neo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = M_CP[m * 8 + to];
    ncp[to] = cp[from];
    nco[to] = (co[from] + M_CO[m * 8 + to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = M_EP[m * 12 + to];
    nep[to] = ep[from];
    neo[to] = (eo[from] + M_EO[m * 12 + to]) % 2;
  }
  return { cp: ncp, co: nco, ep: nep, eo: neo };
}

// Parse a 54-letter facelet string into cubie form, or null if it names no cube.
function parseFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  const seenC = new Set(); const seenE = new Set();
  for (let i = 0; i < 8; i++) {
    // The corner's U/D colour sits at one of its three facelets; its place
    // there is the orientation. The other two colours name the cubie.
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_FACELET[i][ori]];
    const b = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === a && cc[1] === b && cc[2] === c);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Coordinates. Factorials and binomial coefficients for the encodings below.
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array(13).fill(0));
  CNK[n][0] = 1;
  for (let k = 1; k <= n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
}

// Corner twist: base-3 number over the first seven corners (the eighth is forced).
function twistOf(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function twistToCo(t) {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; t = (t / 3) | 0; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
// Edge flip: base-2 number over the first eleven edges.
function flipOf(eo) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
function flipToEo(f) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = f % 2; f = (f / 2) | 0; sum += eo[i]; }
  eo[11] = sum % 2;
  return eo;
}
// E-slice coordinate: which four of the twelve edge slots hold a slice edge
// (ids 8..11), as a combinatorial number (colex order, 0..494). Solved = 494.
function sliceOf(ep) {
  let idx = 0; let k = 0;
  for (let p = 0; p < 12; p++) {
    if (ep[p] >= 8) { idx += CNK[p][k + 1]; k++; }
  }
  return idx;
}
const SOLVED_SLICE = 494;
function slicePositions(idx) {
  const pos = [0, 0, 0, 0];
  let rem = idx;
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (CNK[p + 1][k + 1] <= rem) p++;
    pos[k] = p;
    rem -= CNK[p][k + 1];
  }
  return pos;
}
// Lehmer code of a permutation of 0..n-1.
function permIdxOf(a) {
  const n = a.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function permOf(idx, n) {
  const a = new Array(n);
  const used = new Array(n).fill(false);
  let rem = idx;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = (rem / f) | 0;
    rem %= f;
    let seen = -1;
    for (let j = 0; j < n; j++) {
      if (used[j]) continue;
      seen++;
      if (seen === c) { a[i] = j; used[j] = true; break; }
    }
  }
  return a;
}
// Phase-2 coordinates: corner permutation (0..40319), permutation of the
// eight U/D edges among their slots (0..40319), and permutation of the four
// slice edges among the E slots (0..23).
function cornerPermOf(cp) { return permIdxOf(cp); }
function edgePermOf(ep) { return permIdxOf(ep.slice(0, 8)); }
function slicePermOf(ep) { return permIdxOf(ep.slice(8, 12).map((e) => e - 8)); }

// ---------------------------------------------------------------------------
// Coordinate move tables: for each coordinate, where each move takes it.
// ---------------------------------------------------------------------------
let TWIST_MOVE, FLIP_MOVE, SLICE_MOVE, CP_MOVE, EP_MOVE, SP_MOVE;
function buildCoordMoves() {
  TWIST_MOVE = new Uint16Array(2187 * 18);
  FLIP_MOVE = new Uint16Array(2048 * 18);
  SLICE_MOVE = new Uint16Array(495 * 18);
  CP_MOVE = new Uint16Array(40320 * 18);
  EP_MOVE = new Uint16Array(40320 * 18);
  SP_MOVE = new Uint8Array(24 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = twistToCo(t);
    for (let m = 0; m < 18; m++) {
      const nco = new Array(8);
      for (let to = 0; to < 8; to++) nco[to] = (co[M_CP[m * 8 + to]] + M_CO[m * 8 + to]) % 3;
      TWIST_MOVE[t * 18 + m] = twistOf(nco);
    }
  }
  for (let f = 0; f < 2048; f++) {
    const eo = flipToEo(f);
    for (let m = 0; m < 18; m++) {
      const neo = new Array(12);
      for (let to = 0; to < 12; to++) neo[to] = (eo[M_EP[m * 12 + to]] + M_EO[m * 12 + to]) % 2;
      FLIP_MOVE[f * 18 + m] = flipOf(neo);
    }
  }
  for (let s = 0; s < 495; s++) {
    const pos = slicePositions(s);
    const ep = new Array(12);
    let si = 0; let ni = 0;
    for (let p = 0; p < 12; p++) {
      if (si < 4 && pos[si] === p) { ep[p] = 8 + si; si++; } else { ep[p] = ni; ni++; }
    }
    for (let m = 0; m < 18; m++) {
      const nep = new Array(12);
      for (let to = 0; to < 12; to++) nep[to] = ep[M_EP[m * 12 + to]];
      SLICE_MOVE[s * 18 + m] = sliceOf(nep);
    }
  }
  for (let c = 0; c < 40320; c++) {
    const cp = permOf(c, 8);
    for (let m = 0; m < 18; m++) {
      const ncp = new Array(8);
      for (let to = 0; to < 8; to++) ncp[to] = cp[M_CP[m * 8 + to]];
      CP_MOVE[c * 18 + m] = permIdxOf(ncp);
    }
  }
  // Edge-perm and slice-perm tables only need the phase-2 moves (U/D turns
  // and R/L/F/B half turns), which keep U/D edges and slice edges in place.
  for (const m of P2_MOVES) {
    for (let e = 0; e < 40320; e++) {
      const ud = permOf(e, 8);
      const ep = ud.concat([8, 9, 10, 11]);
      const nep = new Array(12);
      for (let to = 0; to < 12; to++) nep[to] = ep[M_EP[m * 12 + to]];
      EP_MOVE[e * 18 + m] = permIdxOf(nep.slice(0, 8));
    }
    for (let s = 0; s < 24; s++) {
      const sp = permOf(s, 4);
      const ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(sp.map((x) => x + 8));
      const nep = new Array(12);
      for (let to = 0; to < 12; to++) nep[to] = ep[M_EP[m * 12 + to]];
      SP_MOVE[s * 18 + m] = permIdxOf(nep.slice(8, 12).map((x) => x - 8));
    }
  }
}

// Phase-2 moves: U U2 U' D D2 D' R2 L2 F2 B2.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const ALL_MOVES = [];
for (let m = 0; m < 18; m++) ALL_MOVES.push(m);

// ---------------------------------------------------------------------------
// Pruning tables, built by breadth-first search over coordinate pairs.
// ---------------------------------------------------------------------------
let PRUNE_FS, PRUNE_TS, PRUNE_CS, PRUNE_ES;
function buildPrune(sizeA, sizeB, moveA, moveB, moves, solvedA, solvedB) {
  const total = sizeA * sizeB;
  const depth = new Int8Array(total).fill(-1);
  const queue = new Int32Array(total);
  let head = 0; let tail = 0;
  const start = solvedA * sizeB + solvedB;
  depth[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const s = queue[head++];
    const a = (s / sizeB) | 0;
    const b = s - a * sizeB;
    const d = depth[s];
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const ns = moveA[a * 18 + m] * sizeB + moveB[b * 18 + m];
      if (depth[ns] < 0) {
        depth[ns] = d + 1;
        queue[tail++] = ns;
      }
    }
  }
  return depth;
}
function buildPruning() {
  PRUNE_FS = buildPrune(2048, 495, FLIP_MOVE, SLICE_MOVE, ALL_MOVES, 0, SOLVED_SLICE);
  PRUNE_TS = buildPrune(2187, 495, TWIST_MOVE, SLICE_MOVE, ALL_MOVES, 0, SOLVED_SLICE);
  PRUNE_CS = buildPrune(40320, 24, CP_MOVE, SP_MOVE, P2_MOVES, 0, 0);
  PRUNE_ES = buildPrune(40320, 24, EP_MOVE, SP_MOVE, P2_MOVES, 0, 0);
}

function h1(flip, twist, slice) {
  const a = PRUNE_FS[flip * 495 + slice];
  const b = PRUNE_TS[twist * 495 + slice];
  return a > b ? a : b;
}
function h2(cp, ep, sp) {
  const a = PRUNE_CS[cp * 24 + sp];
  const b = PRUNE_ES[ep * 24 + sp];
  return a > b ? a : b;
}

// ---------------------------------------------------------------------------
// Search. Budgets are node counts only, never the clock, so runs are
// deterministic. Opposite faces commute, so after U never D, after R never
// L, after F never B: each unordered pair is tried in one order only.
// ---------------------------------------------------------------------------
const BudgetOut = new Error('node budget exhausted');
let nodesLeft = 0;
function tick() {
  if (--nodesLeft < 0) throw BudgetOut;
}

// Phase-2 IDA*: finish a G1 state within `limit` moves. Returns the move
// list or null. cp/ep/sp are the phase-2 coordinates of the state.
function dfs2(depth, limit, prevFace, cp, ep, sp, path2) {
  tick();
  if (cp === 0 && ep === 0 && sp === 0) return [];
  if (depth === limit) return null;
  if (h2(cp, ep, sp) > limit - depth) return null;
  // Try the most promising moves first: order by the heuristic they reach.
  const cand = [];
  for (let i = 0; i < P2_MOVES.length; i++) {
    const m = P2_MOVES[i];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace === 0 && face === 3) continue; // D after U: same pair
    if (prevFace === 1 && face === 4) continue; // L2 after R2
    if (prevFace === 2 && face === 5) continue; // B2 after F2
    const ncp = CP_MOVE[cp * 18 + m];
    const nep = EP_MOVE[ep * 18 + m];
    const nsp = SP_MOVE[sp * 18 + m];
    const h = h2(ncp, nep, nsp);
    if (h > limit - depth - 1) continue;
    cand.push([h, m, ncp, nep, nsp]);
  }
  cand.sort((x, y) => x[0] - y[0]);
  for (let i = 0; i < cand.length; i++) {
    const c = cand[i];
    path2[depth] = c[1];
    const r = dfs2(depth + 1, limit, (c[1] / 3) | 0, c[2], c[3], c[4], path2);
    if (r !== null) return [c[1]].concat(r);
  }
  return null;
}

// Replay the phase-1 path from the start state and try to finish in phase 2.
function tryPhase2(init, path1, d1, rem) {
  let st = init;
  for (let i = 0; i < d1; i++) st = applyMove(st.cp, st.co, st.ep, st.eo, path1[i]);
  const cp = cornerPermOf(st.cp);
  const ep = edgePermOf(st.ep);
  const sp = slicePermOf(st.ep);
  const path2 = new Array(rem);
  const r = dfs2(0, rem, -1, cp, ep, sp, path2);
  if (r === null) return null;
  return path1.slice(0, d1).concat(r);
}

// Phase-1 DFS to exactly depth maxD; only at a leaf inside G1 is phase 2
// tried, with the remaining moves of the total. The outer loop enumerates
// increasing phase-1 depths, so short phase-1 prefixes (which leave the
// most moves for phase 2, where solutions are likeliest) are tried first,
// instead of a depth-first walk that reaches deep G1 states with almost
// nothing left for phase 2 before the shallow ones are done.
function dfs1(depth, maxD, prevFace, flip, twist, slice, rem, init, path1) {
  tick();
  const h = h1(flip, twist, slice);
  if (depth === maxD) {
    if (h !== 0) return null;
    return tryPhase2(init, path1, depth, rem);
  }
  if (h > maxD - depth) return null;
  const cand = [];
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace === 0 && face === 3) continue;
    if (prevFace === 1 && face === 4) continue;
    if (prevFace === 2 && face === 5) continue;
    const nf = FLIP_MOVE[flip * 18 + m];
    const nt = TWIST_MOVE[twist * 18 + m];
    const ns = SLICE_MOVE[slice * 18 + m];
    const nh = h1(nf, nt, ns);
    if (nh > maxD - depth - 1) continue;
    cand.push([nh, m, nf, nt, ns]);
  }
  cand.sort((x, y) => x[0] - y[0]);
  for (let i = 0; i < cand.length; i++) {
    const c = cand[i];
    path1[depth] = c[1];
    const r = dfs1(depth + 1, maxD, (c[1] / 3) | 0, c[2], c[3], c[4], rem, init, path1);
    if (r !== null) return r;
  }
  return null;
}

// One total-length level: phase 1 at increasing depths up to min(12, L),
// phase 2 with whatever the total leaves. A level's slice is shared by all
// its phase-1 depths.
function searchLevel(init, L, sliceNodes) {
  const flip = flipOf(init.eo);
  const twist = twistOf(init.co);
  const slice = sliceOf(init.ep);
  nodesLeft = sliceNodes;
  const lb1 = h1(flip, twist, slice);
  const maxD = L < 12 ? L : 12;
  for (let d1 = lb1; d1 <= maxD; d1++) {
    const path1 = new Array(d1);
    const sol = dfs1(0, d1, -1, flip, twist, slice, L - d1, init, path1);
    if (sol !== null) return sol;
  }
  return null;
}

// Node slices per total length L = 14..24. The tight levels (18, 19, 20)
// get the most: on the practice set an 18-move solution appeared within a
// few thousand nodes, 19-move ones within 900k, a 20-move one needed 1.74M
// nodes and a 21-move one 1.02M, while a level with no solution at all is
// proved after ~1.9M nodes, so slices past ~2M mostly pay for proofs.
const LEVEL_SLICES = [100, 100, 100, 100, 500000, 900000, 2000000, 1200000, 500000, 200000, 100000];

function solveOne(init) {
  const lb = h1(flipOf(init.eo), twistOf(init.co), sliceOf(init.ep));
  const firstL = lb > 14 ? lb : 14;
  for (let L = firstL; L <= 24; L++) {
    try {
      const sol = searchLevel(init, L, LEVEL_SLICES[L - 14]);
      if (sol !== null) return sol;
    } catch (e) {
      if (e !== BudgetOut) throw e;
      // Slice spent without a solution at this length: move on.
    }
  }
  // Last resort: one generous search at total 24.
  try {
    const sol = searchLevel(init, 24, 500000);
    if (sol !== null) return sol;
  } catch (e) {
    if (e !== BudgetOut) throw e;
  }
  return [];
}

// ---------------------------------------------------------------------------
// Driver: read /input/<id>/cube.txt, write /output/<id>/solution.txt.
// ---------------------------------------------------------------------------
function main() {
  buildMoveTables();
  buildCoordMoves();
  buildPruning();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    let moves = [];
    try {
      const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
      const init = parseFacelets(text);
      if (init !== null) moves = solveOne(init);
    } catch {
      moves = [];
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAME[m]).join(' ') + '\n');
  }
}

main();
