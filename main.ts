// Rubik's Cube solver for make.fun's "Build the best Rubik's Cube solver, 6 December 2026".
//
// Two-phase (Kociemba-style) solver, written from scratch in this session.
// Phase 1 drives the cube into the subgroup G1 (all corners and edges oriented,
// middle-layer edges in the middle layer) with an IDA* search over the
// (twist, flip, slice) coordinates. Phase 2 solves inside G1 with an IDA*
// search over the (corner permutation, U/D edge permutation, middle edges)
// coordinates, always taking the shortest completion found. Every budget is a
// fixed node count, never the wall clock, so two runs write identical bytes.
//
// Input:  /input/<id>/cube.txt  (54-letter facelet string, Kociemba order U R F D L B)
// Output: /output/<id>/solution.txt (moves separated by spaces, half-turn metric)
//
// Node 22 runs this file as it is (erasable TypeScript syntax only).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Faces U R F D L B; corners URF UFL ULB UBR DFR DLF DBL DRB (0..7);
// edges UR UF UL UB DR DF DL DB FR FL BL BR (0..11). A quarter turn of a face
// is a cubie permutation plus an orientation change; the tables below are the
// cube's own definition (the same constants the kit's cube model uses).
const FACES = 'URFDLB';
const CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];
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
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of U R F D L B
const MOVE_NAMES = ['U', 'U2', "U'", 'R', 'R2', "R'", 'F', 'F2', "F'", 'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'"];
// Phase-2 moves: U U2 U' D D2 D' R2 L2 F2 B2 (move numbers).
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

export interface Cubie { cp: number[]; co: number[]; ep: number[]; eo: number[]; }

export function solvedCubie(): Cubie {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

export function applyQuarter(c: Cubie, face: number): Cubie {
  const ncp = new Array(8); const nco = new Array(8);
  const nep = new Array(12); const neo = new Array(12);
  const mcp = CP[face], mco = CO[face], mep = EP[face], meo = EO[face];
  for (let to = 0; to < 8; to++) { const from = mcp[to]; ncp[to] = c.cp[from]; nco[to] = (c.co[from] + mco[to]) % 3; }
  for (let to = 0; to < 12; to++) { const from = mep[to]; nep[to] = c.ep[from]; neo[to] = (c.eo[from] + meo[to]) % 2; }
  return { cp: ncp, co: nco, ep: nep, eo: neo };
}

export function applyMove(c: Cubie, m: number): Cubie {
  const face = (m / 3) | 0; const power = m % 3;
  let r = c;
  for (let k = 0; k <= power; k++) r = applyQuarter(r, face);
  return r;
}

export function applyMoves(c: Cubie, moves: number[]): Cubie {
  let r = c;
  for (const m of moves) r = applyMove(r, m);
  return r;
}

export function fromFacelets(s: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const want = s[CORNER_FACELET[i][ori]] + s[CORNER_FACELET[i][(ori + 1) % 3]] + s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.indexOf(want);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); c.cp[i] = j; c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.indexOf(a + b); let o = 0;
    if (j < 0) { j = EDGE_COLOR.indexOf(b + a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}

export function toFacelets(c: Cubie): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// ---------------------------------------------------------------- whole-cube rotations
// The two-phase search is defined relative to the U/D axis. Trying the other
// two axes (F/B and R/L as the "up/down" pair) explores genuinely different
// phase-1/phase-2 splits, and the shortest of the six searches (3 axes x
// forward/inverse) wins. Rotations are derived from 3D coordinates, so no
// hand-transcribed permutation can be wrong: the coordinate map is checked by
// the round-trip test in dev/diag12.mjs.
//
// A rotation is applied to the facelet string, then the colors are renamed so
// the centers are standard again (the color of face f becomes the color of the
// face it rotated onto). The renamed cube is the same cube seen from the
// rotated frame, so the standard solver can solve it, and each move maps back
// through the inverse face map with its power unchanged (a proper rotation
// preserves clockwise turns).
function faceletCoords(face: number, r: number, c: number): [number, number, number] {
  switch (face) {
    case 0: return [c - 1, 1, r - 1]; // U
    case 1: return [1, 1 - r, 1 - c]; // R
    case 2: return [c - 1, 1 - r, 1]; // F
    case 3: return [c - 1, -1, 1 - r]; // D
    case 4: return [-1, 1 - r, c - 1]; // L
    default: return [1 - c, 1 - r, -1]; // B
  }
}
function coordsToFacelet(face: number, x: number, y: number, z: number): number {
  // Invert faceletCoords for the given face: the facelet's 3D position alone
  // does not identify it (three facelets share one corner position), so the
  // face is an input, not something to infer.
  let r: number, c: number;
  switch (face) {
    case 0: r = z + 1; c = x + 1; break; // U
    case 1: r = 1 - y; c = 1 - z; break; // R
    case 2: r = 1 - y; c = x + 1; break; // F
    case 3: r = 1 - z; c = x + 1; break; // D
    case 4: r = 1 - y; c = z + 1; break; // L
    default: r = 1 - y; c = 1 - x; break; // B
  }
  return face * 9 + r * 3 + c;
}
// Rotation 0: identity (U/D axis). 1: +90° about the R axis (F/B axis).
// 2: -90° about the F axis (R/L axis).
const ROT_FNS: Array<(x: number, y: number, z: number) => [number, number, number]> = [
  (x, y, z) => [x, y, z],
  (x, y, z) => [x, -z, y],
  (x, y, z) => [y, -x, z],
];
interface Rot { perm: number[]; faceMap: number[]; invFaceMap: number[]; }
let ROTS: Rot[] | null = null;
function buildRots(): Rot[] {
  if (ROTS) return ROTS;
  ROTS = ROT_FNS.map((rf) => {
    const centers: Array<[number, number, number]> = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
    const faceMap = centers.map(([x, y, z]) => {
      const [x2, y2, z2] = rf(x, y, z);
      if (y2 === 1) return 0;
      if (y2 === -1) return 3;
      if (z2 === 1) return 2;
      if (z2 === -1) return 5;
      if (x2 === 1) return 1;
      return 4;
    });
    const perm = new Array<number>(54);
    for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      const [x, y, z] = faceletCoords(f, r, c);
      const [x2, y2, z2] = rf(x, y, z);
      perm[coordsToFacelet(faceMap[f], x2, y2, z2)] = f * 9 + r * 3 + c;
    }
    const invFaceMap = new Array<number>(6);
    for (let f = 0; f < 6; f++) invFaceMap[faceMap[f]] = f;
    return { perm, faceMap, invFaceMap };
  });
  return ROTS;
}

// The cube seen from rotated frame `ri` (null if the rotation is invalid,
// which never happens for a valid cube). Identity (ri 0) returns the cube.
export function rotateCubie(c: Cubie, ri: number): Cubie | null {
  if (ri === 0) return c;
  const rots = buildRots();
  const s = toFacelets(c);
  const perm = rots[ri].perm;
  const fm = rots[ri].faceMap;
  const out = new Array<string>(54);
  for (let j = 0; j < 54; j++) {
    const col = s[perm[j]];
    out[j] = FACES[fm[FACES.indexOf(col)]];
  }
  return fromFacelets(out.join(''));
}

// Map a move sequence from rotated frame `ri` back to the original frame.
export function unrotateMoves(seq: number[], ri: number): number[] {
  if (ri === 0) return seq;
  const inv = buildRots()[ri].invFaceMap;
  return seq.map((m) => inv[(m / 3) | 0] * 3 + (m % 3));
}
export function debugRots(): Rot[] { return buildRots(); }
export function debugFaceletCoords(face: number, r: number, c: number): [number, number, number] { return faceletCoords(face, r, c); }
export function debugCoordsToFacelet(face: number, x: number, y: number, z: number): number { return coordsToFacelet(face, x, y, z); }

// ---------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040];
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array(13).fill(0));
  CNK[n][0] = 1;
  for (let k = 1; k <= n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
}

export function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
export function twistToCo(t: number): number[] {
  const co = new Array(8); let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
export function flipOf(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
export function flipToEo(f: number): number[] {
  const eo = new Array(12); let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; sum += eo[i]; f = (f / 2) | 0; }
  eo[11] = sum % 2;
  return eo;
}
// Positions of the four middle-slice edges (FR FL BL BR, values 8..11), ranked.
export function sliceOf(ep: number[]): number {
  let idx = 0; let k = 0;
  for (let pos = 0; pos < 12; pos++) if (ep[pos] >= 8) { idx += CNK[pos][k + 1]; k++; }
  return idx;
}
export function sliceToPositions(s: number): number[] {
  const pos: number[] = []; let rem = s;
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (p + 1 <= 11 && CNK[p + 1][k + 1] <= rem) p++;
    pos.push(p); rem -= CNK[p][k + 1];
  }
  return pos.sort((a, b) => a - b);
}
export function permIndex(p: number[]): number {
  let idx = 0;
  for (let i = 0; i < p.length; i++) {
    let c = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[p.length - 1 - i];
  }
  return idx;
}
export function permUnrank(idx: number, n: number): number[] {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i]; const q = (idx / f) | 0; idx -= q * f;
    p[i] = avail.splice(q, 1)[0];
  }
  return p;
}
export function cpOf(cp: number[]): number { return permIndex(cp); }
export function epUDOf(ep: number[]): number { return permIndex(ep.slice(0, 8)); }
export function midOf(ep: number[]): number { return permIndex(ep.slice(8, 12).map((v) => v - 8)); }

// ---------------------------------------------------------------- move tables
const NTWIST = 2187, NFLIP = 2048, NSLICE = 495, NCP = 40320, NEP = 40320, NMID = 24;
let twistMove: Int16Array;
let flipMove: Int16Array;
let sliceMove: Int16Array;
let cpMove: Int32Array;
let epMove: Int32Array;
let midMove: Int32Array;

function buildMoveTables(): void {
  twistMove = new Int16Array(NTWIST * 18);
  for (let t = 0; t < NTWIST; t++) {
    const co = twistToCo(t);
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0; const power = m % 3;
      let c2 = co;
      for (let k = 0; k <= power; k++) {
        const nc = new Array(8);
        for (let to = 0; to < 8; to++) nc[to] = (c2[CP[face][to]] + CO[face][to]) % 3;
        c2 = nc;
      }
      twistMove[t * 18 + m] = twistOf(c2);
    }
  }
  flipMove = new Int16Array(NFLIP * 18);
  for (let f = 0; f < NFLIP; f++) {
    const eo = flipToEo(f);
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0; const power = m % 3;
      let e2 = eo;
      for (let k = 0; k <= power; k++) {
        const ne = new Array(12);
        for (let to = 0; to < 12; to++) ne[to] = (e2[EP[face][to]] + EO[face][to]) % 2;
        e2 = ne;
      }
      flipMove[f * 18 + m] = flipOf(e2);
    }
  }
  sliceMove = new Int16Array(NSLICE * 18);
  for (let s = 0; s < NSLICE; s++) {
    const positions = sliceToPositions(s);
    let mask = 0;
    for (const p of positions) mask |= 1 << p;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0; const power = m % 3;
      let mk = mask;
      for (let k = 0; k <= power; k++) {
        let nm = 0;
        for (let to = 0; to < 12; to++) if (mk & (1 << EP[face][to])) nm |= 1 << to;
        mk = nm;
      }
      let idx = 0; let kk = 0;
      for (let pos = 0; pos < 12; pos++) if (mk & (1 << pos)) { idx += CNK[pos][kk + 1]; kk++; }
      sliceMove[s * 18 + m] = idx;
    }
  }
  // Phase-2 move tables are built on the FULL 12-edge array: a half turn of
  // R/L/F/B swaps U/D edges with middle edges mid-turn, so an 8-element
  // U/D-only array cannot represent the intermediate state.
  cpMove = new Int32Array(NCP * 10);
  for (let i = 0; i < NCP; i++) {
    const cp = permUnrank(i, 8);
    for (let mi = 0; mi < 10; mi++) {
      const m = P2[mi]; const face = (m / 3) | 0; const power = m % 3;
      let c2 = cp;
      for (let k = 0; k <= power; k++) {
        const nc = new Array(8);
        for (let to = 0; to < 8; to++) nc[to] = c2[CP[face][to]];
        c2 = nc;
      }
      cpMove[i * 10 + mi] = permIndex(c2);
    }
  }
  epMove = new Int32Array(NEP * 10);
  for (let i = 0; i < NEP; i++) {
    const ud = permUnrank(i, 8);
    const full = ud.concat([8, 9, 10, 11]);
    for (let mi = 0; mi < 10; mi++) {
      const m = P2[mi]; const face = (m / 3) | 0; const power = m % 3;
      let e2 = full;
      for (let k = 0; k <= power; k++) {
        const ne = new Array(12);
        for (let to = 0; to < 12; to++) ne[to] = e2[EP[face][to]];
        e2 = ne;
      }
      epMove[i * 10 + mi] = permIndex(e2.slice(0, 8));
    }
  }
  midMove = new Int32Array(NMID * 10);
  for (let i = 0; i < NMID; i++) {
    const mid = permUnrank(i, 4).map((v) => v + 8);
    const full = [0, 1, 2, 3, 4, 5, 6, 7].concat(mid);
    for (let mi = 0; mi < 10; mi++) {
      const m = P2[mi]; const face = (m / 3) | 0; const power = m % 3;
      let e2 = full;
      for (let k = 0; k <= power; k++) {
        const ne = new Array(12);
        for (let to = 0; to < 12; to++) ne[to] = e2[EP[face][to]];
        e2 = ne;
      }
      midMove[i * 10 + mi] = permIndex(e2.slice(8, 12).map((v) => v - 8));
    }
  }
}

// ---------------------------------------------------------------- pruning tables
// Breadth-first distances in the projected coordinate spaces; each is an
// admissible heuristic (a lower bound on the true distance).
let tfPrune: Uint8Array; // twist x flip (2187 x 2048)
let stPrune: Uint8Array; // slice x twist (495 x 2187)
let sfPrune: Uint8Array; // slice x flip (495 x 2048)
let cmPrune: Uint8Array; // corner perm x middle (40320 x 24)
let emPrune: Uint8Array; // U/D edge perm x middle (40320 x 24)

function bfs(size: number, next: (state: number, m: number) => number, nMoves: number, root = 0): Uint8Array {
  const pr = new Uint8Array(size);
  pr.fill(255);
  const q = new Int32Array(size);
  let head = 0, tail = 0;
  pr[root] = 0; q[tail++] = root;
  let depth = 0;
  while (head < tail) {
    const levelEnd = tail;
    while (head < levelEnd) {
      const s = q[head++];
      for (let m = 0; m < nMoves; m++) {
        const ns = next(s, m);
        if (pr[ns] === 255) { pr[ns] = depth + 1; q[tail++] = ns; }
      }
    }
    depth++;
  }
  return pr;
}

function buildPruningTables(): void {
  // The solved cube has twist 0, flip 0 and slice 494 (its four middle edges
  // sit at positions 8..11, the top-ranked combination), so the slice tables
  // are rooted at slice 494, not 0: each entry is the distance to G1.
  const SOLVED_SLICE = 494;
  tfPrune = bfs(NTWIST * NFLIP, (s, m) => {
    const tw = (s / NFLIP) | 0, fl = s % NFLIP;
    return twistMove[tw * 18 + m] * NFLIP + flipMove[fl * 18 + m];
  }, 18);
  stPrune = bfs(NSLICE * NTWIST, (s, m) => {
    const sl = (s / NTWIST) | 0, tw = s % NTWIST;
    return sliceMove[sl * 18 + m] * NTWIST + twistMove[tw * 18 + m];
  }, 18, SOLVED_SLICE * NTWIST);
  sfPrune = bfs(NSLICE * NFLIP, (s, m) => {
    const sl = (s / NFLIP) | 0, fl = s % NFLIP;
    return sliceMove[sl * 18 + m] * NFLIP + flipMove[fl * 18 + m];
  }, 18, SOLVED_SLICE * NFLIP);
  cmPrune = bfs(NCP * NMID, (s, mi) => {
    const cp = (s / NMID) | 0, md = s % NMID;
    return cpMove[cp * 10 + mi] * NMID + midMove[md * 10 + mi];
  }, 10);
  emPrune = bfs(NEP * NMID, (s, mi) => {
    const ep = (s / NMID) | 0, md = s % NMID;
    return epMove[ep * 10 + mi] * NMID + midMove[md * 10 + mi];
  }, 10);
}

let tablesBuilt = false;
// Debug handles (harmless for the entry: the grader only runs main()).
export function debugTables(): { twistMove: Int16Array; flipMove: Int16Array; sliceMove: Int16Array; cpMove: Int32Array; epMove: Int32Array; midMove: Int32Array; tfPrune: Uint8Array; stPrune: Uint8Array; sfPrune: Uint8Array; cmPrune: Uint8Array; emPrune: Uint8Array } {
  buildTables();
  return { twistMove, flipMove, sliceMove, cpMove, epMove, midMove, tfPrune, stPrune, sfPrune, cmPrune, emPrune };
}
export function debugH1(t: number, f: number, s: number): number { buildTables(); return h1(t, f, s); }
export function debugPhase1(t: number, f: number, s: number, depth: number, maxSolutions?: number): { sols: number[][]; nodes: number; aborted: boolean } {
  buildTables();
  const sols = phase1AtDepth(t, f, s, depth, maxSolutions);
  return { sols, nodes: p1Nodes, aborted: p1Aborted };
}
export function debugH2(cp: number, ep: number, mid: number): number { buildTables(); return h2(cp, ep, mid); }
export function debugPhase2(cp: number, ep: number, mid: number, maxLen: number): { sol: number[] | null; nodes: number; aborted: boolean } {
  buildTables();
  const sol = phase2(cp, ep, mid, maxLen);
  return { sol, nodes: p2Nodes, aborted: p2Aborted };
}
export function debugPhase2Depth(cp: number, ep: number, mid: number, depth: number): { sol: number[] | null; nodes: number; aborted: boolean } {
  buildTables();
  p2Nodes = 0; p2Aborted = false; p2Found = null;
  dfs2(cp, ep, mid, depth, -1, []);
  return { sol: p2Found, nodes: p2Nodes, aborted: p2Aborted };
}
function buildTables(): void {
  if (tablesBuilt) return;
  buildMoveTables();
  buildPruningTables();
  tablesBuilt = true;
}

// ---------------------------------------------------------------- search
// Fixed work budgets (node counts), never the clock: the same input always
// yields the same output.
const P1_MAX_SOLUTIONS = 30;
const P1_NODE_CAP = 8000000;
const P2_NODE_CAP = 2000000;

let p1Nodes = 0;
let p1Aborted = false;
let p1Solutions: number[][] = [];
let p1MaxSolutions = 30;

function h1(t: number, f: number, s: number): number {
  const a = tfPrune[t * NFLIP + f];
  const b = stPrune[s * NTWIST + t];
  const c = sfPrune[s * NFLIP + f];
  return a > b ? (a > c ? a : c) : (b > c ? b : c);
}

// Depth-first phase-1 search at exactly `rem` more moves; collects solutions.
function dfs1(t: number, f: number, s: number, rem: number, prev: number, seq: number[]): void {
  if (p1Aborted || p1Solutions.length >= p1MaxSolutions) return;
  p1Nodes++;
  if (p1Nodes > P1_NODE_CAP) { p1Aborted = true; return; }
  if (rem === 0) {
    if (t === 0 && f === 0 && s === 494) p1Solutions.push(seq.slice());
    return;
  }
  if (h1(t, f, s) > rem) return;
  for (let m = 0; m < 18; m++) {
    if (prev >= 0) {
      const pf = (prev / 3) | 0, mf = (m / 3) | 0;
      if (mf === pf) continue; // same face twice collapses to one move
      if (mf === OPP[pf] && mf < pf) continue; // opposite faces commute: one order only
    }
    seq.push(m);
    dfs1(twistMove[t * 18 + m], flipMove[f * 18 + m], sliceMove[s * 18 + m], rem - 1, m, seq);
    seq.pop();
    if (p1Aborted || p1Solutions.length >= p1MaxSolutions) return;
  }
}

// Collect phase-1 solutions at exactly `depth` moves (empty if none / capped).
function phase1AtDepth(t: number, f: number, s: number, depth: number, maxSolutions = P1_MAX_SOLUTIONS): number[][] {
  p1Nodes = 0; p1Aborted = false; p1Solutions = []; p1MaxSolutions = maxSolutions;
  dfs1(t, f, s, depth, -1, []);
  return p1Solutions;
}

let p2Nodes = 0;
let p2Aborted = false;
let p2Found: number[] | null = null;

function h2(cp: number, ep: number, mid: number): number {
  const a = cmPrune[cp * NMID + mid];
  const b = emPrune[ep * NMID + mid];
  return a > b ? a : b;
}

function dfs2(cp: number, ep: number, mid: number, rem: number, prev: number, seq: number[]): void {
  if (p2Aborted || p2Found) return;
  p2Nodes++;
  if (p2Nodes > P2_NODE_CAP) { p2Aborted = true; return; }
  if (rem === 0) {
    if (cp === 0 && ep === 0 && mid === 0) p2Found = seq.slice();
    return;
  }
  if (h2(cp, ep, mid) > rem) return;
  for (let mi = 0; mi < 10; mi++) {
    const m = P2[mi];
    if (prev >= 0) {
      const pf = (prev / 3) | 0, mf = (m / 3) | 0;
      if (mf === pf) continue;
      if (mf === OPP[pf] && mf < pf) continue;
    }
    seq.push(m);
    dfs2(cpMove[cp * 10 + mi], epMove[ep * 10 + mi], midMove[mid * 10 + mi], rem - 1, m, seq);
    seq.pop();
    if (p2Aborted || p2Found) return;
  }
}

// Shortest phase-2 completion of length at most maxLen, or null.
function phase2(cp: number, ep: number, mid: number, maxLen: number): number[] | null {
  const h0 = h2(cp, ep, mid);
  for (let depth = h0; depth <= maxLen; depth++) {
    p2Nodes = 0; p2Aborted = false; p2Found = null;
    dfs2(cp, ep, mid, depth, -1, []);
    if (p2Found) return p2Found;
    if (p2Aborted) return null;
  }
  return null;
}

export function solveCube(cube: Cubie): number[] | null {
  let best: number[] | null = null;
  // Three axes (U/D, F/B, R/L as the phase-1 axis) x forward/inverse: the
  // two-phase search is not symmetric in either direction, so the shortest
  // of the six searches wins (first axis wins ties, determinism).
  for (let ri = 0; ri < 3; ri++) {
    const rc = rotateCubie(cube, ri);
    if (!rc) continue;
    const fwd = solveCubeOnce(rc);
    if (fwd) {
      const m = unrotateMoves(fwd, ri);
      if (!best || m.length < best.length) best = m;
    }
    const invSol = solveCubeOnce(invertCubie(rc));
    if (invSol) {
      const back = unrotateMoves(invertSeq(invSol), ri);
      if (!best || back.length < best.length) best = back;
    }
  }
  return best;
}

// Invert a cubie (the cube that undoes it): permutation inverted, corner
// orientation negated at the moved position, edge orientation unchanged.
function invertCubie(c: Cubie): Cubie {
  const cp = new Array<number>(8), co = new Array<number>(8);
  const ep = new Array<number>(12), eo = new Array<number>(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}

// Invert a move sequence: reverse the order and invert each move
// (quarter <-> counter-quarter; half-turn is its own inverse).
function invertSeq(seq: number[]): number[] {
  return seq.slice().reverse().map((m) => (m % 3 === 0 ? m + 2 : m % 3 === 2 ? m - 2 : m));
}

function solveCubeOnce(cube: Cubie): number[] | null {
  buildTables();
  const t0 = twistOf(cube.co), f0 = flipOf(cube.eo), s0 = sliceOf(cube.ep);
  const h0 = h1(t0, f0, s0);
  let p1Depth = -1;
  let p1Sols: number[][] = [];
  for (let depth = h0; depth <= 12; depth++) {
    const sols = phase1AtDepth(t0, f0, s0, depth);
    if (sols.length > 0) { p1Depth = depth; p1Sols = sols; break; }
    if (p1Aborted) break; // out of budget: do not deepen blindly
  }
  if (p1Depth < 0) return null;
  // Deeper: far more phase-1 solutions, often with a much shorter phase 2.
  // A depth-d1 solution is rare (a handful); at d1+1/d1+2 there are hundreds,
  // and the best total usually comes from one of those.
  let extra: number[][] = [];
  if (p1Depth < 12) extra = extra.concat(phase1AtDepth(t0, f0, s0, p1Depth + 1, 3000));
  if (p1Depth < 11) extra = extra.concat(phase1AtDepth(t0, f0, s0, p1Depth + 2, 3000));
  // Rank every candidate by its lower bound on the total (length + phase-2 heuristic).
  interface Cand { seq: number[]; lb: number; }
  const cands: Cand[] = [];
  for (const seq of p1Sols.concat(extra)) {
    const g1 = applyMoves(cube, seq);
    const lb = seq.length + h2(cpOf(g1.cp), epUDOf(g1.ep), midOf(g1.ep));
    cands.push({ seq, lb });
  }
  cands.sort((a, b) => a.lb - b.lb);
  let best: number[] | null = null;
  let bestLen = 99;
  // Try the candidates, accepting only totals up to capTotal. The cap bounds
  // the phase-2 search: a candidate whose shortest completion would exceed it
  // is skipped quickly instead of grinding through deep IDA* thresholds.
  const tryCandidates = (list: Cand[], limit: number, capTotal: number): void => {
    for (const cand of list.slice(0, limit)) {
      const seq1 = cand.seq;
      const limit2 = Math.min(capTotal, bestLen - 1);
      if (cand.lb > limit2) continue;
      const g1 = applyMoves(cube, seq1);
      const cp = cpOf(g1.cp), ep = epUDOf(g1.ep), mid = midOf(g1.ep);
      const h = h2(cp, ep, mid);
      if (seq1.length + h > limit2) continue;
      const maxLen = Math.min(18, limit2 - seq1.length);
      if (maxLen < h) continue;
      const seq2 = phase2(cp, ep, mid, maxLen);
      if (seq2) {
        const total = seq1.length + seq2.length;
        if (total < bestLen) { bestLen = total; best = seq1.concat(seq2); }
      }
    }
  };
  tryCandidates(cands, 1000, p1Depth + 12);
  if (!best) tryCandidates(cands, 1000, p1Depth + 14);
  if (!best) {
    // Last resort: the most promising candidate's full phase-2 search (diameter 18).
    const seq1 = cands[0].seq;
    const g1 = applyMoves(cube, seq1);
    const seq2 = phase2(cpOf(g1.cp), epUDOf(g1.ep), midOf(g1.ep), 18);
    if (seq2) { best = seq1.concat(seq2); bestLen = best.length; }
  }
  return best;
}

// ---------------------------------------------------------------- entry point
const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

function main(): void {
  buildTables();
  const ids = readdirSync(INPUT).sort();
  for (const id of ids) {
    const text = readFileSync(join(INPUT, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(text);
    let sol = '';
    if (cube) {
      const moves = solveCube(cube);
      if (moves) sol = moves.map((m) => MOVE_NAMES[m]).join(' ');
    }
    mkdirSync(join(OUTPUT, id), { recursive: true });
    writeFileSync(join(OUTPUT, id, 'solution.txt'), sol + '\n');
  }
}

const isMain = !!process.argv[1] && process.argv[1].endsWith('main.ts');
if (isMain) main();
