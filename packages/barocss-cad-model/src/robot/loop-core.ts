// Pure closed-loop kinematics solver core (O24 a, PG-7), decoupled from `assembly/edit`, `assembly/faces`,
// `assembly/mates`, `robot/fk`, and `robot/ik` so both `robot/loop.ts` and `assembly/flexible.ts` can share it
// without creating a runtime dependency cycle.
import { unitVec3 as unit3 } from '../util/math-helpers-internal.js';
import { hostOf } from '../doc/occurrencePath';
import type { StudioDoc } from '../doc/types';
import type { Vec3 as V3 } from '../doc/refTypes';
import type { Joint, JointTree } from './joints';
import type { Motion } from './fk';
import type { FaceTable, Mate, MateFace, MateKind } from '../assembly/mates';
import { rotationMatrix } from '../engine/placement';
import { refusal } from '../engine/refusal';
import { dot as dot3 } from '../engine/vec3';

export type ForwardKinematicsFn = (tree: JointTree, q: Readonly<Record<string, number>>) => { motions: ReadonlyMap<string, Motion> };
export type MateFacesResolver = (mate: Mate, faces: { a: MateFace; b: MateFace }) => { as: MateKind; a: MateFace; b: MateFace };
export type FaceTablesLookup = (part: string) => FaceTable | undefined;

/** The joints from the base to a link, base first. */
function pathTo(tree: JointTree, link: string): Joint[] {
  const byChild = new Map(tree.joints.map(j => [j.child, j])), out: Joint[] = [];
  for (let l = link, guard = 0; l !== tree.base && guard < 4096; guard++) {
    const j = byChild.get(l);
    if (!j) return [];
    out.push(j);
    l = j.parent;
  }
  return out.reverse();
}

// ── O24 (a), PG-7: a loop closed on its own mates (the API lane's check.ts close(), lifted) ──
// Any loop — slides, chains, several loops at once — is held by the mates the tree left out, each as it holds at the
// solved pose: a concentric pair as two points of a's axis on b's line; two planes (coincident, distance) as a's point
// at b's plane's offset and the normals kept as they were; an angle as the normals' cosine; a lock as three of b's
// points where a carries them. The unknowns are every moving joint round the loops but the drivers (a gear follower
// moves with its leader); damped Gauss–Newton on the analytic Jacobian from the previous pose, reached by continuation
// in steps of at most 5° (5 mm), halved near trouble, so the assembled branch is kept. Where the passive joints lose
// rank against the assembled pose (a dead point), the step is refused, never let wander onto the other branch.

/** A loop mate's term: rows of residual, world at the solved pose. `p`: points on a (home world); `o`, `d` on b. */
export interface LoopTerm { mate: string; kind: 'line' | 'plane' | 'normal' | 'angle' | 'point'; a: string; b: string; p: V3[]; n: V3; o: V3; d: V3; at0: number }
const ROWS = { line: 6, plane: 1, normal: 3, angle: 1, point: 9 } as const;
/** (A point term holds each of its points: three for a lock, one for a ball, O24 c.) */
export const termRows = (terms: readonly LoopTerm[]) => terms.reduce((n, t) => n + (t.kind === 'point' ? 3 * t.p.length : ROWS[t.kind]), 0);
export const LOOP_RESIDUAL_MM = 1e-9;
const STEP_TURN = (5 * Math.PI) / 180, STEP_SLIDE = 5, MIN_STEP = 1e-3 / 5, LOOP_ITER = 60;

/** The loops' terms from an already-solved document and its face tables, refused where a mate has no term (LOOP_MATE_UNSUPPORTED). */
export function loopTermsFromSolved(
  solved: StudioDoc,
  tables: FaceTablesLookup,
  tree: JointTree,
  resolveMateFaces: MateFacesResolver,
): LoopTerm[] {
  const out: LoopTerm[] = [];
  const placeOf = (part: string) => { const i = (solved.instances ?? []).find(x => x.id === hostOf(part)); return { R: i ? rotationMatrix(i.rotation) : [1, 0, 0, 0, 1, 0, 0, 0, 1], t: i ? i.position : [0, 0, 0] }; };
  const worldP = (part: string, p: readonly number[]): V3 => { const { R, t } = placeOf(part); return [0, 1, 2].map(i => R[i * 3] * p[0] + R[i * 3 + 1] * p[1] + R[i * 3 + 2] * p[2] + t[i]) as V3; };
  const worldV = (part: string, v: readonly number[]): V3 => { const { R } = placeOf(part); return unit3([0, 1, 2].map(i => R[i * 3] * v[0] + R[i * 3 + 1] * v[1] + R[i * 3 + 2] * v[2])); };
  for (const loop of tree.loops) for (const id of loop.mates) {
    const m = (solved.mates ?? []).find(x => x.id === id);
    if (!m) continue;
    const base = { mate: id, a: hostOf(m.a.part), b: hostOf(m.b.part), n: [0, 0, 0] as V3, at0: 0 };
    if (m.kind === 'lock') {
      const o = worldP(m.b.part, [0, 0, 0]);
      out.push({ ...base, kind: 'point', p: [o, worldP(m.b.part, [20, 0, 0]), worldP(m.b.part, [0, 20, 0])], o, d: [0, 0, 0] });
      continue;
    }
    const fa0 = tables(m.a.part)?.[m.a.face], fb0 = tables(m.b.part)?.[m.b.face], sf = fa0 && fb0 ? resolveMateFaces(m, { a: fa0, b: fb0 }) : null;
    const fa = sf?.a, fb = sf?.b, kind = sf?.as ?? m.kind;
    if (fa?.kind === 'sphere' && fb?.kind === 'sphere' && kind === 'concentric') {
      // (O24 c: a ball closing a loop — b's centre where a carries it.)
      const o = worldP(m.b.part, fb.point);
      out.push({ ...base, kind: 'point', p: [o], o, d: [0, 0, 0] });
    } else if (fa?.kind === 'cylinder' && fb?.kind === 'cylinder' && kind === 'concentric') {
      const p0 = worldP(m.a.part, fa.point), ax = worldV(m.a.part, fa.axis);
      out.push({ ...base, kind: 'line', p: [p0, [p0[0] + 20 * ax[0], p0[1] + 20 * ax[1], p0[2] + 20 * ax[2]]], o: worldP(m.b.part, fb.point), d: worldV(m.b.part, fb.axis) });
    } else if (fa?.kind === 'plane' && fb?.kind === 'plane' && (kind === 'coincident' || kind === 'distance' || kind === 'angle')) {
      const pa = worldP(m.a.part, fa.point), na = worldV(m.a.part, fa.normal), o = worldP(m.b.part, fb.point), nb = worldV(m.b.part, fb.normal);
      if (kind === 'angle') { out.push({ ...base, kind: 'angle', p: [], n: na, o, d: nb, at0: dot3(na, nb) }); continue; }
      out.push({ ...base, kind: 'plane', p: [pa], o, d: nb, at0: dot3([pa[0] - o[0], pa[1] - o[1], pa[2] - o[2]], nb) });
      out.push({ ...base, kind: 'normal', p: [], n: na, o, d: nb });
    } else throw refusal('LOOP_MATE_UNSUPPORTED', `${id} (${m.kind} between ${m.a.part}.${m.a.face} and ${m.b.part}.${m.b.face}) closes a loop, and no loop closure holds that mate yet: concentric round faces, edges, cones or spheres, coincident, distance or angle between flat faces, and lock do`);
  }
  return out;
}

/**
 * The loops' joints: every moving joint round them (on one part's path, not both), plus any upstream mimic leaders
 * (e.g. an off-loop gear pinion or rack driving a loop crank) so coupled mechanisms expose their true free drivers.
 */
export function loopJointsOf(tree: JointTree): { all: string[]; free: string[] } {
  const byKey = new Map(tree.joints.map(j => [j.key, j]));
  const all = new Set<string>();
  for (const l of tree.loops) {
    const pa = pathTo(tree, l.parts[0]), pb = pathTo(tree, l.parts[1]), common = new Set(pa.filter(j => pb.includes(j)).map(j => j.key));
    for (const j of [...pa, ...pb]) {
      if (common.has(j.key) || j.type === 'fixed') continue;
      let cur: Joint | undefined = j;
      for (let guard = 0; cur && guard <= tree.joints.length; guard++) {
        if (cur.type !== 'fixed') all.add(cur.key);
        cur = cur.mimic ? byKey.get(cur.mimic.joint) : undefined;
      }
    }
  }
  const keys = [...all], free = keys.filter(k => !byKey.get(k)?.mimic);
  return { all: keys, free };
}

/** Each unknown's columns: itself, and the followers that move with it (× their multiplier, followers of followers too). */
function columnsOf(tree: JointTree, unknowns: readonly string[]): { key: string; k: number }[][] {
  return unknowns.map(u => {
    const out = [{ key: u, k: 1 }];
    for (let i = 0; i < out.length; i++) for (const j of tree.joints) if (j.mimic?.joint === out[i].key) out.push({ key: j.key, k: out[i].k * j.mimic.multiplier });
    return out;
  });
}
const mv = (m: { R: Float64Array; t: Float64Array }, p: readonly number[], out: number[], vec: boolean) => { const R = m.R; out[0] = R[0] * p[0] + R[1] * p[1] + R[2] * p[2] + (vec ? 0 : m.t[0]); out[1] = R[3] * p[0] + R[4] * p[1] + R[5] * p[2] + (vec ? 0 : m.t[1]); out[2] = R[6] * p[0] + R[7] * p[1] + R[8] * p[2] + (vec ? 0 : m.t[2]); return out; };
const cross3 = (a: readonly number[], b: readonly number[], out: number[]) => { out[0] = a[1] * b[2] - a[2] * b[1]; out[1] = a[2] * b[0] - a[0] * b[2]; out[2] = a[0] * b[1] - a[1] * b[0]; return out; };

interface Jframe { turn: boolean; w: number[]; o: number[] }
/** The point x's (or direction's) rate on link L for a joint (its posed frame), 0 off L's path. */
function rateOn(f: Jframe, x: readonly number[], vec: boolean, out: number[]): number[] {
  if (!f.turn) { if (vec) { out[0] = out[1] = out[2] = 0; } else { out[0] = f.w[0]; out[1] = f.w[1]; out[2] = f.w[2]; } return out; }
  if (vec) return cross3(f.w, x, out);
  REL[0] = x[0] - f.o[0]; REL[1] = x[1] - f.o[1]; REL[2] = x[2] - f.o[2];
  return cross3(f.w, REL, out);
}
const REL = [0, 0, 0], PA = [0, 0, 0], O = [0, 0, 0], D = [0, 0, 0], NA = [0, 0, 0], V = [0, 0, 0], T1 = [0, 0, 0], T2 = [0, 0, 0], T3 = [0, 0, 0], T4 = [0, 0, 0], X = [0, 0, 0];

/** The terms' residuals at q (into r) and, given J, their Jacobian over the unknowns' columns (row-major, rows × n). */
function evalLoop(
  tree: JointTree,
  terms: readonly LoopTerm[],
  q: Readonly<Record<string, number>>,
  r: Float64Array,
  J: Float64Array | null,
  cols: readonly { key: string; k: number }[][],
  onPath: ReadonlyMap<string, ReadonlySet<string>>,
  forwardKinematics: ForwardKinematicsFn,
): number {
  const fk = forwardKinematics(tree, q), n = cols.length, frames = new Map<string, Jframe>();
  if (J) { J.fill(0); for (const c of cols) for (const { key } of c) { const j = tree.joints.find(x => x.key === key)!, P = fk.motions.get(j.parent)!; frames.set(key, { turn: j.type !== 'prismatic', w: mv(P, j.axis, [0, 0, 0], true), o: mv(P, j.origin, [0, 0, 0], false) }); } }
  let row = 0, ss = 0;
  for (const t of terms) {
    const A = fk.motions.get(t.a)!, B = fk.motions.get(t.b)!, onA = onPath.get(t.a)!, onB = onPath.get(t.b)!;
    mv(B, t.o, O, false); mv(B, t.d, D, true);
    if (t.kind === 'line' || t.kind === 'point') {
      for (const p of t.p) {
        mv(A, p, PA, false);
        if (t.kind === 'line') { V[0] = PA[0] - O[0]; V[1] = PA[1] - O[1]; V[2] = PA[2] - O[2]; const s = dot3(V, D); for (let i = 0; i < 3; i++) { r[row + i] = V[i] - s * D[i]; ss += r[row + i] ** 2; } }
        else { mv(B, p, X, false); for (let i = 0; i < 3; i++) { r[row + i] = X[i] - PA[i]; ss += r[row + i] ** 2; } }
        if (J) for (let c = 0; c < n; c++) for (const { key, k } of cols[c]) {
          const f = frames.get(key)!, inA = onA.has(key), inB = onB.has(key);
          if (!inA && !inB) continue;
          if (t.kind === 'point') { // d(M_B p − M_A p)
            if (inB) { rateOn(f, X, false, T1); for (let i = 0; i < 3; i++) J[(row + i) * n + c] += k * T1[i]; }
            if (inA) { rateOn(f, PA, false, T1); for (let i = 0; i < 3; i++) J[(row + i) * n + c] -= k * T1[i]; }
            continue;
          }
          // r = v − (v·d) d, v = pA − o: dr = dv − (dv·d) d − (v·dd) d − (v·d) dd
          V[0] = PA[0] - O[0]; V[1] = PA[1] - O[1]; V[2] = PA[2] - O[2];
          T1[0] = T1[1] = T1[2] = 0; T2[0] = T2[1] = T2[2] = 0;
          if (inA) rateOn(f, PA, false, T1);
          if (inB) { rateOn(f, O, false, T3); T1[0] -= T3[0]; T1[1] -= T3[1]; T1[2] -= T3[2]; rateOn(f, D, true, T2); }
          const dvd = dot3(T1, D), vdd = dot3(V, T2), vd = dot3(V, D);
          for (let i = 0; i < 3; i++) J[(row + i) * n + c] += k * (T1[i] - dvd * D[i] - vdd * D[i] - vd * T2[i]);
        }
        row += 3;
      }
    } else if (t.kind === 'plane') {
      mv(A, t.p[0], PA, false); V[0] = PA[0] - O[0]; V[1] = PA[1] - O[1]; V[2] = PA[2] - O[2];
      r[row] = dot3(V, D) - t.at0; ss += r[row] ** 2;
      if (J) for (let c = 0; c < n; c++) for (const { key, k } of cols[c]) {
        const f = frames.get(key)!, inA = onA.has(key), inB = onB.has(key);
        if (!inA && !inB) continue;
        T1[0] = T1[1] = T1[2] = 0; T2[0] = T2[1] = T2[2] = 0;
        if (inA) rateOn(f, PA, false, T1);
        if (inB) { rateOn(f, O, false, T3); T1[0] -= T3[0]; T1[1] -= T3[1]; T1[2] -= T3[2]; rateOn(f, D, true, T2); }
        J[row * n + c] += k * (dot3(T1, D) + dot3(V, T2));
      }
      row += 1;
    } else {
      mv(A, t.n, NA, true);
      if (t.kind === 'normal') { cross3(NA, D, T4); for (let i = 0; i < 3; i++) { r[row + i] = T4[i]; ss += T4[i] ** 2; } }
      else { r[row] = dot3(NA, D) - t.at0; ss += r[row] ** 2; }
      if (J) for (let c = 0; c < n; c++) for (const { key, k } of cols[c]) {
        const f = frames.get(key)!, inA = onA.has(key), inB = onB.has(key);
        if (!inA && !inB) continue;
        T1[0] = T1[1] = T1[2] = 0; T2[0] = T2[1] = T2[2] = 0;
        if (inA) rateOn(f, NA, true, T1);
        if (inB) rateOn(f, D, true, T2);
        if (t.kind === 'normal') { cross3(T1, D, T3); cross3(NA, T2, T4); for (let i = 0; i < 3; i++) J[(row + i) * n + c] += k * (T3[i] + T4[i]); }
        else J[row * n + c] += k * (dot3(T1, D) + dot3(NA, T2));
      }
      row += t.kind === 'normal' ? 3 : 1;
    }
  }
  return ss;
}

/** (JᵀJ + λI) x = −Jᵀr by Gaussian elimination with pivoting (n a handful); false when singular. */
function solveNormal(J: Float64Array, r: Float64Array, m: number, n: number, A: Float64Array, b: Float64Array): boolean {
  let diag = 0;
  for (let a = 0; a < n; a++) {
    for (let c = 0; c < n; c++) { let s = 0; for (let i = 0; i < m; i++) s += J[i * n + a] * J[i * n + c]; A[a * n + c] = s; }
    let s = 0; for (let i = 0; i < m; i++) s += J[i * n + a] * r[i]; b[a] = -s; diag = Math.max(diag, A[a * n + a]);
  }
  const lambda = 1e-12 * Math.max(1, diag);
  for (let a = 0; a < n; a++) A[a * n + a] += lambda;
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let rr = c + 1; rr < n; rr++) if (Math.abs(A[rr * n + c]) > Math.abs(A[piv * n + c])) piv = rr;
    if (!(Math.abs(A[piv * n + c]) > 1e-300)) return false;
    if (piv !== c) { for (let k = 0; k < n; k++) { const t = A[c * n + k]; A[c * n + k] = A[piv * n + k]; A[piv * n + k] = t; } const t = b[c]; b[c] = b[piv]; b[piv] = t; }
    for (let rr = c + 1; rr < n; rr++) { const f = A[rr * n + c] / A[c * n + c]; for (let k = c; k < n; k++) A[rr * n + k] -= f * A[c * n + k]; b[rr] -= f * b[c]; }
  }
  for (let rr = n - 1; rr >= 0; rr--) { let s = b[rr]; for (let k = rr + 1; k < n; k++) s -= A[rr * n + k] * b[k]; b[rr] = s / A[rr * n + rr]; }
  return true;
}

/** The numerical rank of JᵀJ (n×n) by its eigenvalues (cyclic Jacobi), relative to the largest. */
function rankOf(J: Float64Array, m: number, n: number): number {
  const A = new Float64Array(n * n);
  for (let a = 0; a < n; a++) for (let c = 0; c < n; c++) { let s = 0; for (let i = 0; i < m; i++) s += J[i * n + a] * J[i * n + c]; A[a * n + c] = s; }
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0; for (let a = 0; a < n; a++) for (let c = a + 1; c < n; c++) off += A[a * n + c] ** 2;
    if (off < 1e-30) break;
    for (let p = 0; p < n; p++) for (let qq = p + 1; qq < n; qq++) {
      const apq = A[p * n + qq]; if (Math.abs(apq) < 1e-300) continue;
      const th = (A[qq * n + qq] - A[p * n + p]) / (2 * apq), t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < n; k++) { const akp = A[k * n + p], akq = A[k * n + qq]; A[k * n + p] = c * akp - s * akq; A[k * n + qq] = s * akp + c * akq; }
      for (let k = 0; k < n; k++) { const apk = A[p * n + k], aqk = A[qq * n + k]; A[p * n + k] = c * apk - s * aqk; A[qq * n + k] = s * apk + c * aqk; }
    }
  }
  const ev = Array.from({ length: n }, (_, i) => Math.abs(A[i * n + i])), top = Math.max(...ev, 0);
  return ev.filter(e => e > 1e-14 * top && e > 1e-24).length;
}

/** How far the loops' mates are from holding at q (mm, the residual's norm): a chord's midpoint between two closed poses, RS6. */
export function loopResidualWithFk(
  tree: JointTree,
  c: LoopCloser,
  q: Readonly<Record<string, number>>,
  forwardKinematics: ForwardKinematicsFn,
): number {
  return Math.sqrt(evalLoop(tree, c.terms, q, new Float64Array(termRows(c.terms)), null, [], c.onPath, forwardKinematics));
}

/**
 * Select `freedom` independent driver joints from `free` via matroid basis-complement deletion on `J` (`m × N`):
 * removing a candidate driver column is valid iff the remaining passive columns retain full rank `totalRank`.
 * Prefers joints explicitly configured in `doc.robot?.joints` and base-mounted joints (`j.parent === tree.base`).
 */
function selectIndependentLoopDrivers(
  doc: StudioDoc,
  tree: JointTree,
  free: readonly string[],
  J: Float64Array,
  m: number,
  totalRank: number,
): string[] {
  const N = free.length;
  const freedom = N - totalRank;
  if (freedom <= 0 || N === 0) return [];
  if (totalRank === 0) return [...free];

  const byKey = new Map(tree.joints.map(j => [j.key, j]));
  const robotCfg = doc.robot?.joints ?? {};
  const candidates = Array.from({ length: N }, (_, idx) => idx).sort((a, b) => {
    const ka = free[a], kb = free[b];
    const cfgA = robotCfg[ka] ? 0 : 1, cfgB = robotCfg[kb] ? 0 : 1;
    if (cfgA !== cfgB) return cfgA - cfgB;
    const baseA = byKey.get(ka)?.parent === tree.base ? 0 : 1;
    const baseB = byKey.get(kb)?.parent === tree.base ? 0 : 1;
    if (baseA !== baseB) return baseA - baseB;
    return a - b;
  });

  const chosen = new Set<number>();
  for (const cand of candidates) {
    if (chosen.size >= freedom) break;
    const remCols: number[] = [];
    for (let c = 0; c < N; c++) {
      if (c !== cand && !chosen.has(c)) remCols.push(c);
    }
    if (remCols.length < totalRank) continue;
    const subJ = new Float64Array(m * remCols.length);
    for (let row = 0; row < m; row++) {
      for (let k = 0; k < remCols.length; k++) {
        subJ[row * remCols.length + k] = J[row * N + remCols[k]];
      }
    }
    if (rankOf(subJ, m, remCols.length) === totalRank) {
      chosen.add(cand);
    }
  }
  return Array.from({ length: N }, (_, idx) => idx)
    .filter(idx => chosen.has(idx))
    .map(idx => free[idx]);
}

/** A closer for a tree's loops: its terms, which joints are round them, and a canonical basis of independent drivers. */
export interface LoopCloser { terms: LoopTerm[]; all: string[]; free: string[]; drivers: string[]; freedom: number; onPath: Map<string, Set<string>> }

/** The closer of an already-solved document's loops (null: none): its loops' freedom from the Jacobian's rank at the solved pose. */
export function loopCloserFromSolved(
  solved: StudioDoc,
  tables: FaceTablesLookup,
  tree: JointTree,
  resolveMateFaces: MateFacesResolver,
  forwardKinematics: ForwardKinematicsFn,
): LoopCloser | null {
  if (!tree.loops.length) return null;
  const terms = loopTermsFromSolved(solved, tables, tree, resolveMateFaces), { all, free } = loopJointsOf(tree), onPath = new Map<string, Set<string>>();
  // (A cam's follower round a loop moves by its lobe's lift, not linearly: the closer does not hold it yet.)
  const cam = columnsOf(tree, free).flat().map(c => tree.joints.find(j => j.key === c.key)!).find(j => j.cam);
  if (cam) throw refusal('CAM_IN_LOOP', `${cam.key} follows a cam (${cam.cam!.mate}) and moves a closed loop: a loop through a cam is not closed yet`);
  for (const t of terms) for (const l of [t.a, t.b]) if (!onPath.has(l)) onPath.set(l, new Set(pathTo(tree, l).map(j => j.key)));
  const m = termRows(terms), r = new Float64Array(m), J = new Float64Array(m * free.length);
  evalLoop(tree, terms, {}, r, J, columnsOf(tree, free), onPath, forwardKinematics);
  const totalRank = rankOf(J, m, free.length);
  const freedom = free.length - totalRank;
  const drivers = selectIndependentLoopDrivers(solved, tree, free, J, m, totalRank);
  return { terms, all, free, drivers, freedom, onPath };
}

/**
 * The loops closed with the drivers at their values: the other free loop joints solved, from `from` (their previous
 * values; absent: the solved pose's 0) by continuation. Refused: more drivers than the loops' freedom (LOOP_PASSIVE), a
 * driver that is not round a loop, no closure (NO_CLOSURE), a dead point (DEAD_POINT).
 */
export function closeLoopsWithFk(
  tree: JointTree,
  c: LoopCloser,
  drivers: Readonly<Record<string, number>>,
  forwardKinematics: ForwardKinematicsFn,
  from: Readonly<Record<string, number>> = {},
): { q: Record<string, number>; residual: number; steps: number } {
  const given = Object.keys(drivers).filter(k => c.all.includes(k));
  if (given.some(k => !c.free.includes(k))) throw refusal('JOINT_MIMIC', `${given.filter(k => !c.free.includes(k)).join(', ')} follows another joint: give its leader`);
  if (given.length > c.freedom) throw refusal('LOOP_PASSIVE', `the loop${tree.loops.length > 1 ? 's have' : ' has'} ${c.freedom} degree${c.freedom === 1 ? '' : 's'} of freedom: give ${c.freedom} of ${c.free.join(', ')}, and the rest are solved (${given.join(', ')} given)`);
  const unknowns = c.free.filter(k => !given.includes(k)), n = unknowns.length, m = termRows(c.terms), cols = columnsOf(tree, unknowns);
  const r = new Float64Array(m), J = new Float64Array(m * n), A = new Float64Array(n * n), b = new Float64Array(n);
  const q: Record<string, number> = { ...from }; for (const k of c.free) q[k] ??= 0;
  const target = (k: string) => drivers[k] ?? q[k], start = Object.fromEntries(given.map(k => [k, q[k]]));
  const turnOf = (k: string) => tree.joints.find(j => j.key === k)!.type !== 'prismatic';
  // (The solve at one set of driver values, from q: false when it does not reach the tolerance.)
  const solveAt = (): boolean => {
    let ss = evalLoop(tree, c.terms, q, r, J, cols, c.onPath, forwardKinematics);
    for (let it = 0; it < LOOP_ITER && Math.sqrt(ss) > LOOP_RESIDUAL_MM * 1e-2; it++) {
      if (!n || !solveNormal(J, r, m, n, A, b)) break;
      for (let j = 0; j < n; j++) q[unknowns[j]] += b[j];
      ss = evalLoop(tree, c.terms, q, r, J, cols, c.onPath, forwardKinematics);
    }
    return Math.sqrt(ss) <= LOOP_RESIDUAL_MM;
  };
  const rank0 = n ? rankOf((evalLoop(tree, c.terms, q, r, J, cols, c.onPath, forwardKinematics), J), m, n) : 0;
  let u = 0, du = 1, steps = 0;
  const span = Math.max(0, ...given.map(k => Math.abs(target(k) - start[k]) / (turnOf(k) ? STEP_TURN : STEP_SLIDE)));
  du = span > 1 ? 1 / Math.ceil(span) : 1;
  if (!given.length && !solveAt()) throw refusal('NO_CLOSURE', 'the loop does not close at the solved pose');
  while (u < 1 - 1e-15 && given.length) {
    const next = Math.min(1, u + du), keep = { ...q };
    for (const k of given) q[k] = start[k] + next * (target(k) - start[k]);
    const closed = solveAt(), regular = !n || rankOf(J, m, n) >= rank0, missed = Math.sqrt(evalLoop(tree, c.terms, q, r, null, cols, c.onPath, forwardKinematics));
    if (closed && regular) { u = next; steps++; if (du < 1 / Math.max(1, Math.ceil(span))) du *= 2; continue; }
    Object.assign(q, keep);
    if (du * Math.max(1, span) <= MIN_STEP) {
      const at = given.map(k => `${k} = ${(start[k] + next * (target(k) - start[k])).toPrecision(6)}`).join(', ');
      if (closed) throw refusal('DEAD_POINT', `at ${at} the loop reaches a dead point (its passive joints lose a degree of freedom): past it the linkage would change branch`);
      throw refusal('NO_CLOSURE', `at ${at} the loop does not close (its mates ${missed.toExponential(3)} mm apart after ${LOOP_ITER} steps): past a toggle, or out of the loop's reach`);
    }
    du /= 2;
  }
  const res = Math.sqrt(evalLoop(tree, c.terms, q, r, null, cols, c.onPath, forwardKinematics));
  return { q, residual: res, steps };
}
