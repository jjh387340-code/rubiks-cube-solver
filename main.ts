// Rubik's Cube solver — Kociemba's two-phase algorithm, implemented from scratch.
//
// A scrambled 3x3x3 cube is reduced to the subgroup G1 = <U, D, R2, F2, L2, B2>
// (phase 1: orient all corners and edges, move the middle-slice edges home),
// then solved inside G1 (phase 2). Both phases run as IDA* over precomputed
// move and pruning tables, so the search is exact and fast.
//
// The search is deterministic by construction: it counts nodes, never the
// clock, and every decision depends only on node counts and the cube. Two runs
// on the same input therefore write the same bytes. After a first solution is
// found the search keeps going for shorter ones until its node budget is
// spent, and unspent budget rolls over to the later cubes. Each cube is also
// solved on all three axes (U/D, F/B, R/L as the phase-1 axis) and the
// shortest of the three is kept.
//
// Usage (as the grader runs it):  node main.ts
//   reads  $MAKEFUN_INPUT_DIR/<id>/cube.txt  (default /input)
//   writes $MAKEFUN_OUTPUT_DIR/<id>/solution.txt (default /output)
// A solution is a space-separated move string, half-turn metric.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Faces U R F D L B; corners URF UFL ULB UBR DFR DLF DBL DRB; edges
// UR UF UL UB DR DF DL DB FR FL BL BR. A state is a permutation plus an
// orientation per cubie (corners mod 3, edges mod 2).

const FACES = 'URFDLB';

// The six clockwise quarter turns: for each face, where the cubie at each
// position comes from, and the orientation added there.
const CP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const CO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const EP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const EO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Facelet positions (Kociemba order: faces U R F D L B, nine facelets each,
// read row by row as seen from outside). Corner i's three facelets, U/D colour
// first; edge i's two facelets, U/D (or F/B for the slice edges) first.
const CORNER_FACELET: number[][] = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET: number[][] = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

interface Cubie {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
}

function solvedState(): Cubie {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

/** this = this * BASIC[f]: apply one clockwise quarter turn of face f. */
function applyBasic(s: Cubie, f: number): void {
  const mcp = CP[f];
  const mco = CO[f];
  const mep = EP[f];
  const meo = EO[f];
  const cp = s.cp;
  const co = s.co;
  const ep = s.ep;
  const eo = s.eo;
  const ncp = new Array<number>(8);
  const nco = new Array<number>(8);
  for (let i = 0; i < 8; i++) {
    const from = mcp[i];
    ncp[i] = cp[from];
    nco[i] = (co[from] + mco[i]) % 3;
  }
  const nep = new Array<number>(12);
  const neo = new Array<number>(12);
  for (let i = 0; i < 12; i++) {
    const from = mep[i];
    nep[i] = ep[from];
    neo[i] = (eo[from] + meo[i]) % 2;
  }
  s.cp = ncp;
  s.co = nco;
  s.ep = nep;
  s.eo = neo;
}

/** Move numbers are face * 3 + power (0 quarter, 1 half, 2 counter-quarter). */
function applyMove(s: Cubie, m: number): void {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyBasic(s, f);
}

/** The cubie state a 54-letter facelet string names, or null if it names none. */
function parseFacelets(str: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(str)) return null;
  for (let i = 0; i < 6; i++) if (str[9 * i + 4] !== FACES[i]) return null;
  const s = solvedState();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (
      ori < 3 &&
      str[CORNER_FACELET[i][ori]] !== 'U' &&
      str[CORNER_FACELET[i][ori]] !== 'D'
    )
      ori++;
    if (ori === 3) return null;
    const c0 = str[CORNER_FACELET[i][ori]];
    const c1 = str[CORNER_FACELET[i][(ori + 1) % 3]];
    const c2 = str[CORNER_FACELET[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      if (
        CORNER_COLOR[k][0] === c0 &&
        CORNER_COLOR[k][1] === c1 &&
        CORNER_COLOR[k][2] === c2
      ) {
        j = k;
        break;
      }
    }
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    s.cp[i] = j;
    s.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = str[EDGE_FACELET[i][0]];
    const b = str[EDGE_FACELET[i][1]];
    let j = -1;
    let o = 0;
    for (let k = 0; k < 12; k++) {
      if (EDGE_COLOR[k][0] === a && EDGE_COLOR[k][1] === b) {
        j = k;
        break;
      }
    }
    if (j < 0) {
      for (let k = 0; k < 12; k++) {
        if (EDGE_COLOR[k][0] === b && EDGE_COLOR[k][1] === a) {
          j = k;
          o = 1;
          break;
        }
      }
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    s.ep[i] = j;
    s.eo[i] = o;
  }
  return s;
}

// ---------------------------------------------------------------- combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
const cnk = (n: number, k: number): number =>
  k < 0 || k > n ? 0 : FACT[n] / (FACT[k] * FACT[n - k]);

/** Colexicographic rank of a sorted k-subset of {0..n-1}: sum C(p[i], i+1). */
function colexRank(pos: number[]): number {
  let r = 0;
  for (let i = 0; i < pos.length; i++) r += cnk(pos[i], i + 1);
  return r;
}

/** Inverse of colexRank: the k-subset of {0..n-1} with the given rank. */
function colexUnrank(rank: number, k: number, n: number): number[] {
  const pos = new Array<number>(k);
  for (let i = k - 1; i >= 0; i--) {
    let p = i;
    while (p + 1 < n && cnk(p + 1, i + 1) <= rank) p++;
    pos[i] = p;
    rank -= cnk(p, i + 1);
  }
  return pos;
}

/** Lehmer (factorial number system) rank of a permutation of 0..k-1. */
function lehmerRank(seq: number[]): number {
  let r = 0;
  const k = seq.length;
  for (let i = 0; i < k; i++) {
    let c = 0;
    for (let j = i + 1; j < k; j++) if (seq[j] < seq[i]) c++;
    r = r * (k - i) + c;
  }
  return r;
}

/** Inverse of lehmerRank. */
function lehmerUnrank(rank: number, k: number): number[] {
  const items: number[] = [];
  for (let i = 0; i < k; i++) items.push(i);
  const seq: number[] = [];
  for (let i = 0; i < k; i++) {
    const f = FACT[k - 1 - i];
    const idx = (rank / f) | 0;
    rank %= f;
    seq.push(items.splice(idx, 1)[0]);
  }
  return seq;
}

// ---------------------------------------------------------------- coordinates
// Each coordinate is a {size, get, set} pair: get reads one aspect of a cubie
// state as an index, set builds a state with that index (everything the
// coordinate does not track is placed deterministically, orientations zero).
// A move table is then built by set(i) -> apply move -> get().
//
//   twist   2187  corner orientations (base-3 digits of co[0..6])
//   flip    2048  edge orientations (base-2 digits of eo[0..10])
//   slice  11880  the four middle-slice edges: combination of their positions
//                  (ranked from the back, so the home slice ranks 0) x24 their order
//   corner6 20160  corners URF..DLF: combination of their positions x720 order
//   edge6   20160  edges UR..DF: combination of their positions x720 order
//                  (only meaningful inside G1, where they stay on U/D faces;
//                   other entries are never read)
//   edge3a   1320  edges UR UF UL: combination of their positions x6 order
//   edge3b   1320  edges UB DR DF: combination of their positions x6 order

interface Coord {
  size: number;
  get(s: Cubie): number;
  set(s: Cubie, v: number): void;
}

function twistCoord(): Coord {
  return {
    size: 2187,
    get(s: Cubie): number {
      let v = 0;
      for (let i = 0; i < 7; i++) v = 3 * v + s.co[i];
      return v;
    },
    set(s: Cubie, v: number): void {
      let parity = 0;
      for (let i = 6; i >= 0; i--) {
        const ori = v % 3;
        v = (v / 3) | 0;
        s.co[i] = ori;
        parity += ori;
      }
      s.co[7] = (3 - (parity % 3)) % 3;
    },
  };
}

function flipCoord(): Coord {
  return {
    size: 2048,
    get(s: Cubie): number {
      let v = 0;
      for (let i = 0; i < 11; i++) v = 2 * v + s.eo[i];
      return v;
    },
    set(s: Cubie, v: number): void {
      let parity = 0;
      for (let i = 10; i >= 0; i--) {
        const ori = v % 2;
        v = (v / 2) | 0;
        s.eo[i] = ori;
        parity += ori;
      }
      s.eo[11] = (2 - (parity % 2)) % 2;
    },
  };
}

/** Positions of the tracked cubies, ascending. */
function trackedPositions(perm: number[], lo: number, hi: number): number[] {
  const pos: number[] = [];
  for (let i = 0; i < perm.length; i++) if (perm[i] >= lo && perm[i] <= hi) pos.push(i);
  return pos;
}

function sliceCoord(): Coord {
  return {
    size: 11880,
    get(s: Cubie): number {
      const pos = trackedPositions(s.ep, 8, 11);
      // Rank the positions from the back: the home slice {8,9,10,11} ranks 0.
      const back = pos.map((p) => 11 - p).reverse();
      const a = colexRank(back);
      const order = pos.map((p) => s.ep[p] - 8);
      return a * 24 + lehmerRank(order);
    },
    set(s: Cubie, v: number): void {
      const a = (v / 24) | 0;
      const b = v % 24;
      const back = colexUnrank(a, 4, 12);
      const pos = back.map((p) => 11 - p).reverse();
      const order = lehmerUnrank(b, 4);
      const rest = [0, 1, 2, 3, 4, 5, 6, 7];
      for (let i = 0; i < 12; i++) s.ep[i] = -1;
      for (let i = 0; i < 4; i++) s.ep[pos[i]] = 8 + order[i];
      let r = 0;
      for (let i = 0; i < 12; i++) if (s.ep[i] === -1) s.ep[i] = rest[r++];
    },
  };
}

function corner6Coord(): Coord {
  return {
    size: 20160,
    get(s: Cubie): number {
      const pos = trackedPositions(s.cp, 0, 5);
      const a = colexRank(pos);
      const order = pos.map((p) => s.cp[p]);
      return a * 720 + lehmerRank(order);
    },
    set(s: Cubie, v: number): void {
      const a = (v / 720) | 0;
      const b = v % 720;
      const pos = colexUnrank(a, 6, 8);
      const order = lehmerUnrank(b, 6);
      const rest = [6, 7];
      for (let i = 0; i < 8; i++) s.cp[i] = -1;
      for (let i = 0; i < 6; i++) s.cp[pos[i]] = order[i];
      let r = 0;
      for (let i = 0; i < 8; i++) if (s.cp[i] === -1) s.cp[i] = rest[r++];
    },
  };
}

function edge6Coord(): Coord {
  return {
    size: 20160,
    get(s: Cubie): number {
      const pos = trackedPositions(s.ep, 0, 5);
      const a = colexRank(pos);
      const order = pos.map((p) => s.ep[p]);
      return a * 720 + lehmerRank(order);
    },
    set(s: Cubie, v: number): void {
      const a = (v / 720) | 0;
      const b = v % 720;
      const pos = colexUnrank(a, 6, 12);
      const order = lehmerUnrank(b, 6);
      const rest = [6, 7, 8, 9, 10, 11];
      for (let i = 0; i < 12; i++) s.ep[i] = -1;
      for (let i = 0; i < 6; i++) s.ep[pos[i]] = order[i];
      let r = 0;
      for (let i = 0; i < 12; i++) if (s.ep[i] === -1) s.ep[i] = rest[r++];
    },
  };
}

function edge3Coord(lo: number): Coord {
  return {
    size: 1320,
    get(s: Cubie): number {
      const pos = trackedPositions(s.ep, lo, lo + 2);
      const a = colexRank(pos);
      const order = pos.map((p) => s.ep[p] - lo);
      return a * 6 + lehmerRank(order);
    },
    set(s: Cubie, v: number): void {
      const a = (v / 6) | 0;
      const b = v % 6;
      const pos = colexUnrank(a, 3, 12);
      const order = lehmerUnrank(b, 3);
      for (let i = 0; i < 12; i++) s.ep[i] = -1;
      for (let i = 0; i < 3; i++) s.ep[pos[i]] = lo + order[i];
    },
  };
}

/** Corner permutation parity (inversion count mod 2). */
function cornerParity(s: Cubie): number {
  let inv = 0;
  for (let i = 7; i >= 1; i--)
    for (let j = i - 1; j >= 0; j--) if (s.cp[j] > s.cp[i]) inv++;
  return inv % 2;
}

// ---------------------------------------------------------------- tables
const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495; // combination part of the slice coordinate
const N_SLICE_PERM = 24;
const N_CORNER6 = 20160;
const N_EDGE6 = 20160;
const N_EDGE3 = 1320;
const N_MERGE = 336; // edge3 indices inside G1: C(8,3) * 6

/** Phase 2 moves: U U2 U' R2 F2 D D2 D' L2 B2. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

/**
 * Moves allowed after a move of face `last` (6 = start): never the same face
 * twice running, and opposite faces only in the order U D, R L, F B.
 */
function allowedMoves(moves: number[]): Int8Array[] {
  const out: Int8Array[] = [];
  for (let last = 0; last <= 6; last++) {
    const list: number[] = [];
    for (const m of moves) {
      const f = (m / 3) | 0;
      if (last === 6 || (f !== last && f !== last - 3)) list.push(m);
    }
    out.push(Int8Array.from(list));
  }
  return out;
}
const NEXT1 = allowedMoves(Array.from({ length: 18 }, (_, m) => m));
const NEXT2 = allowedMoves(MOVES2);

/** A quarter turn flips corner parity; a half turn does not. */
const parityFlip = (parity: number, m: number): number =>
  m % 3 === 1 ? parity : parity ^ 1;

interface Tables {
  twist: Int32Array;
  flip: Int32Array;
  slice: Int32Array;
  corner6: Int32Array;
  edge6: Int32Array;
  edge3a: Int32Array;
  edge3b: Int32Array;
  merge: Int32Array;
  sliceTwist: Int8Array;
  sliceFlip: Int8Array;
  sliceCorner6Parity: Int8Array;
  sliceEdge6Parity: Int8Array;
}

/** Move table: entry [i * 18 + m] is the coordinate after move m. */
function buildMoveTable(coord: Coord): Int32Array {
  const tab = new Int32Array(coord.size * 18);
  const s = solvedState();
  for (let i = 0; i < coord.size; i++) {
    coord.set(s, i);
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) {
        applyBasic(s, f);
        const v = coord.get(s);
        // edge6 can leave its range under a non-G1 move; those entries are
        // never read (phase 2 only ever applies G1 moves to it).
        tab[i * 18 + f * 3 + p] = v < coord.size ? v : 0;
      }
      applyBasic(s, f); // fourth quarter turn restores the state
    }
  }
  return tab;
}

/** Pruning table by breadth-first search from the solved state. */
function buildPrune(
  size: number,
  moves: number[],
  next: (i: number, m: number) => number,
): Int8Array {
  const tab = new Int8Array(size).fill(-1);
  tab[0] = 0;
  let frontier: number[] = [0];
  let depth = 0;
  while (frontier.length > 0) {
    depth++;
    const nextFrontier: number[] = [];
    for (const i of frontier) {
      for (const m of moves) {
        const j = next(i, m);
        if (tab[j] === -1) {
          tab[j] = depth;
          nextFrontier.push(j);
        }
      }
    }
    frontier = nextFrontier;
  }
  return tab;
}

function buildTables(): Tables {
  const twistC = twistCoord();
  const flipC = flipCoord();
  const sliceC = sliceCoord();
  const corner6C = corner6Coord();
  const edge6C = edge6Coord();
  const edge3aC = edge3Coord(0);
  const edge3bC = edge3Coord(3);

  const twist = buildMoveTable(twistC);
  const flip = buildMoveTable(flipC);
  const slice = buildMoveTable(sliceC);
  const corner6 = buildMoveTable(corner6C);
  const edge6 = buildMoveTable(edge6C);
  const edge3a = buildMoveTable(edge3aC);
  const edge3b = buildMoveTable(edge3bC);

  // merge[x][y]: the edge6 index of the cube whose UR/UF/UL edges sit as
  // edge3a x says and whose UB/DR/DF edges sit as edge3b y says (-1 on clash).
  const merge = new Int32Array(N_MERGE * N_MERGE);
  const a = solvedState();
  const b = solvedState();
  for (let x = 0; x < N_MERGE; x++) {
    for (let y = 0; y < N_MERGE; y++) {
      edge3aC.set(a, x);
      edge3bC.set(b, y);
      let ok = true;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) {
            ok = false;
            break;
          }
          b.ep[i] = a.ep[i];
        }
      }
      merge[x * N_MERGE + y] = ok ? edge6C.get(b) : -1;
    }
  }

  const all18 = Array.from({ length: 18 }, (_, m) => m);
  // Phase-1 distance: how far (twist, slice) and (flip, slice) are from G1.
  const sliceTwist = buildPrune(N_SLICE * N_TWIST, all18, (i, m) => {
    const sl = i % N_SLICE;
    const tw = (i / N_SLICE) | 0;
    return twist[tw * 18 + m] * N_SLICE + ((slice[sl * 24 * 18 + m] / 24) | 0);
  });
  const sliceFlip = buildPrune(N_SLICE * N_FLIP, all18, (i, m) => {
    const sl = i % N_SLICE;
    const fl = (i / N_SLICE) | 0;
    return flip[fl * 18 + m] * N_SLICE + ((slice[sl * 24 * 18 + m] / 24) | 0);
  });
  // Phase-2 distance: (corner6, slice perm, parity) and (edge6, slice perm, parity).
  const sliceCorner6Parity = buildPrune(
    N_SLICE_PERM * N_CORNER6 * 2,
    MOVES2,
    (i, m) => {
      const parity = i % 2;
      const sl = ((i / 2) | 0) % N_SLICE_PERM;
      const c = (i / 2 / N_SLICE_PERM) | 0;
      return (
        (corner6[c * 18 + m] * N_SLICE_PERM + slice[sl * 18 + m]) * 2 +
        parityFlip(parity, m)
      );
    },
  );
  const sliceEdge6Parity = buildPrune(
    N_SLICE_PERM * N_EDGE6 * 2,
    MOVES2,
    (i, m) => {
      const parity = i % 2;
      const sl = ((i / 2) | 0) % N_SLICE_PERM;
      const c = (i / 2 / N_SLICE_PERM) | 0;
      return (
        (edge6[c * 18 + m] * N_SLICE_PERM + slice[sl * 18 + m]) * 2 +
        parityFlip(parity, m)
      );
    },
  );

  return {
    twist,
    flip,
    slice,
    corner6,
    edge6,
    edge3a,
    edge3b,
    merge,
    sliceTwist,
    sliceFlip,
    sliceCorner6Parity,
    sliceEdge6Parity,
  };
}

// ---------------------------------------------------------------- the search
const MOVE_NAME = (m: number): string =>
  FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------- whole-cube rotations
// The phase-1 subgroup is tied to the U/D axis. Solving the same cube with
// the F/B or R/L axis as "U/D" explores a different search tree and often
// finds a shorter solution. A change of axis is a rigid rotation of the cube
// plus a renaming of the faces by the same rotation, derived here from the
// 3D geometry of the 54 facelets (position + outward normal), so the
// resulting facelet string stays in canonical form (centres match faces).
// A move of the rotated cube maps back by the inverse face renaming.

function faceletGeom(face: number, row: number, col: number): number[] {
  switch (face) {
    case 0: return [col - 1, 1, row - 1, 0, 1, 0]; // U
    case 1: return [1, 1 - row, 1 - col, 1, 0, 0]; // R
    case 2: return [col - 1, 1 - row, 1, 0, 0, 1]; // F
    case 3: return [col - 1, -1, 1 - row, 0, -1, 0]; // D
    case 4: return [-1, 1 - row, col - 1, -1, 0, 0]; // L
    default: return [1 - col, 1 - row, -1, 0, 0, -1]; // B
  }
}

function faceletAt(pos: number[], normal: number[]): number {
  for (let f = 0; f < 6; f++)
    for (let r = 0; r < 3; r++)
      for (let c = 0; c < 3; c++) {
        const g = faceletGeom(f, r, c);
        if (
          g[0] === pos[0] && g[1] === pos[1] && g[2] === pos[2] &&
          g[3] === normal[0] && g[4] === normal[1] && g[5] === normal[2]
        )
          return f * 9 + r * 3 + c;
      }
  return -1;
}

interface Rotation {
  perm: number[]; // facelet index -> facelet index under the rotation
  faceMap: number[]; // face -> face under the rotation
}

function buildRotation(rot: (v: number[]) => number[]): Rotation {
  const perm = new Array<number>(54);
  const faceMap = new Array<number>(6);
  for (let f = 0; f < 6; f++)
    for (let r = 0; r < 3; r++)
      for (let c = 0; c < 3; c++) {
        const g = faceletGeom(f, r, c);
        perm[f * 9 + r * 3 + c] = faceletAt(
          rot([g[0], g[1], g[2]]),
          rot([g[3], g[4], g[5]]),
        );
      }
  for (let f = 0; f < 6; f++) {
    const g = faceletGeom(f, 1, 1);
    const n = rot([g[3], g[4], g[5]]);
    faceMap[f] =
      n[1] === 1 ? 0 : n[1] === -1 ? 3 : n[0] === 1 ? 1 : n[0] === -1 ? 4 : n[2] === 1 ? 2 : 5;
  }
  return { perm, faceMap };
}

// +90 degrees about the x axis (U -> F) and about the z axis (R -> U).
const ROTATIONS: Rotation[] = [
  {
    perm: Array.from({ length: 54 }, (_, i) => i),
    faceMap: [0, 1, 2, 3, 4, 5],
  },
  buildRotation((v) => [v[0], -v[2], v[1]]),
  buildRotation((v) => [-v[1], v[0], v[2]]),
];

/** The facelet string of the cube seen from a rotated frame, faces renamed. */
function rotateFacelets(str: string, rot: Rotation): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 54; i++)
    out[rot.perm[i]] = FACES[rot.faceMap[FACES.indexOf(str[i])]];
  return out.join('');
}

/** Map moves of the rotated cube back to moves of the original cube. */
function mapMovesBack(moves: number[], rot: Rotation): number[] {
  const inv = new Array<number>(6);
  for (let f = 0; f < 6; f++) inv[rot.faceMap[f]] = f;
  return moves.map((m) => inv[(m / 3) | 0] * 3 + (m % 3));
}

/**
 * Solve one cube. Returns the shortest solution found within `nodeBudget`
 * search nodes (and at most 22 moves), or null if none was found in budget.
 * Deterministic: the only budget is the node count.
 */
function solveCube(
  t: Tables,
  cube: Cubie,
  nodeBudget: number,
): { moves: number[]; nodes: number } | null {
  const flip0 = flipCoord().get(cube);
  const twist0 = twistCoord().get(cube);
  const sliceFull0 = sliceCoord().get(cube);
  const slice0 = (sliceFull0 / 24) | 0;
  const corner60 = corner6Coord().get(cube);
  const edge3a0 = edge3Coord(0).get(cube);
  const edge3b0 = edge3Coord(3).get(cube);
  const parity0 = cornerParity(cube);

  const { twist, flip, slice, corner6, edge6, edge3a, edge3b, merge } = t;
  const { sliceTwist, sliceFlip, sliceCorner6Parity, sliceEdge6Parity } = t;

  const dist1 = (fl: number, tw: number, sl: number): number => {
    const a = sliceFlip[fl * N_SLICE + sl];
    const b = sliceTwist[tw * N_SLICE + sl];
    return a > b ? a : b;
  };
  const dist2 = (e6: number, c6: number, sl: number, parity: number): number => {
    const a = sliceEdge6Parity[(e6 * N_SLICE_PERM + sl) * 2 + parity];
    const b = sliceCorner6Parity[(c6 * N_SLICE_PERM + sl) * 2 + parity];
    return a > b ? a : b;
  };

  const path = new Int8Array(32);
  let best: number[] | null = null;
  let bestLen = 23; // accept at most 22 moves
  let spent = 0;
  let stop = false;

  function phase2(
    depth: number,
    togo: number,
    e6: number,
    c6: number,
    sl: number,
    parity: number,
    last: number,
  ): boolean {
    if (++spent > nodeBudget) {
      stop = true;
      return false;
    }
    const d = dist2(e6, c6, sl, parity);
    if (togo === 0) return d === 0;
    if (d > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (
        phase2(
          depth + 1,
          togo - 1,
          edge6[e6 * 18 + m],
          corner6[c6 * 18 + m],
          slice[sl * 18 + m],
          parityFlip(parity, m),
          (m / 3) | 0,
        )
      )
        return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1: number): void {
    let c6 = corner60;
    let sl = sliceFull0; // full slice coordinate (A=0 once in G1)
    let parity = parity0;
    let e3a = edge3a0;
    let e3b = edge3b0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      c6 = corner6[c6 * 18 + m];
      sl = slice[sl * 18 + m];
      parity = parityFlip(parity, m);
      e3a = edge3a[e3a * 18 + m];
      e3b = edge3b[e3b * 18 + m];
    }
    const e6 = merge[e3a * N_MERGE + e3b];
    if (e6 < 0) return;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(e6, c6, sl, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, e6, c6, sl, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(
    depth: number,
    togo: number,
    fl: number,
    tw: number,
    sl: number,
    last: number,
  ): void {
    if (++spent > nodeBudget) {
      stop = true;
      return;
    }
    if (togo === 0) {
      // In G1 when all three coordinates are home; skip when the last move
      // already belongs to phase 2 (that solution is found with a shorter
      // phase 1 instead).
      if (
        dist1(fl, tw, sl) === 0 &&
        (depth === 0 || !MOVES2.includes(path[depth - 1]))
      )
        startPhase2(depth);
      return;
    }
    if (dist1(fl, tw, sl) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(
        depth + 1,
        togo - 1,
        flip[fl * 18 + m],
        twist[tw * 18 + m],
        (slice[sl * 24 * 18 + m] / 24) | 0,
        (m / 3) | 0,
      );
      if (stop) return;
    }
  }

  // Iterative deepening on the phase-1 depth. A solution of 16 moves is
  // already strong (at worst 812 of 1000 points), so stop there and save
  // the remaining budget for the harder cubes.
  for (let d1 = 0; d1 < bestLen && !stop; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6);
    if (bestLen <= 16) break;
  }
  return best === null ? null : { moves: best, nodes: spent };
}

/**
 * Solve one cube on all three axes (U/D, then F/B, then R/L as the phase-1
 * axis), splitting `nodeBudget` evenly between them, and return the shortest
 * solution found, mapped back to the original cube's moves. Stops early once
 * a 16-move solution is found: that is already strong, and the saved nodes
 * are worth more on the harder cubes.
 */
function solveWithAxes(
  t: Tables,
  facelets: string,
  nodeBudget: number,
): { moves: number[]; nodes: number } {
  let best: number[] | null = null;
  let bestLen = 23;
  let spent = 0;
  for (let a = 0; a < ROTATIONS.length; a++) {
    const share =
      a === ROTATIONS.length - 1
        ? nodeBudget - spent
        : Math.floor(nodeBudget / ROTATIONS.length);
    if (share <= 0) break;
    const cube = parseFacelets(rotateFacelets(facelets, ROTATIONS[a]));
    if (cube === null) throw new Error('rotated cube names no cube');
    const found = solveCube(t, cube, share);
    spent += found === null ? share : found.nodes;
    if (found !== null && found.moves.length < bestLen) {
      best = mapMovesBack(found.moves, ROTATIONS[a]);
      bestLen = found.moves.length;
      if (bestLen <= 16) break;
    }
  }
  if (best === null) {
    // Safety net: a valid cube always has a solution, and the first one is
    // normally found in far fewer nodes than a share. If the budget somehow
    // ran out first, keep searching with a fixed extra budget.
    const cube = parseFacelets(facelets);
    if (cube === null) throw new Error('cube names no cube');
    const found = solveCube(t, cube, 50_000_000);
    if (found === null) throw new Error('no solution found');
    return { moves: found.moves, nodes: spent + found.nodes };
  }
  return { moves: best, nodes: spent };
}

// ---------------------------------------------------------------- driver
// Total search nodes for the whole set, shared across the ten cubes: each
// cube gets an equal share of what is left, and whatever it does not spend
// rolls over to the next. Node counts, not wall time, decide everything.
const TOTAL_NODE_BUDGET = 500_000_000;

function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

  const tables = buildTables();

  const ids = readdirSync(inputDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();

  let remaining = TOTAL_NODE_BUDGET;
  for (let k = 0; k < ids.length; k++) {
    const id = ids[k];
    const facelets = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const cube = parseFacelets(facelets);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const share = Math.max(1_000_000, Math.floor(remaining / (ids.length - k)));
    const found = solveWithAxes(tables, facelets, share);
    remaining -= found.nodes;
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(
      join(outputDir, id, 'solution.txt'),
      found.moves.map(MOVE_NAME).join(' ') + '\n',
    );
  }
}

main();
