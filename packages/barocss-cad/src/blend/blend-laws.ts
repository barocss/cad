// Blend radius laws & curvature limits (#1545):
// - Constant-chord-width fillet radius law: r(s) = w / (2 * sin(phi(s) / 2)) = w / (2 * cos(alpha(s) / 2))
// - Edge-chain dihedral angle & adjacent-face normal curvature limit analyzer
// - Curvature-clamped station generator producing `RadiusAt[]` for `finishBrepEdges`
import type { Brep, BrepEdge, BrepFace } from '../brep/brep-core.js';
import { BrepError } from '../brep/brep-core.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { cross, dot, unit, dir3, neg, unitCross } from '../core/vec3.js';
import { evaluateSurfaceCurvature } from '../nurbs/surfaces/local-curvature.js';
import type { Point, Surface } from '../types.js';
import { invertOn, normalOn, sheetOf, type RadiusAt } from './rolling-ball.js';
import { indexById, indexFieldById } from '../core/kernel-ssot-utils.js';

export interface EdgeCurvatureLimitEntry {
  readonly edgeName: string;
  readonly minDihedralDeg: number;
  readonly maxDihedralDeg: number;
  readonly maxSafeRadiusMM: number;
  readonly limitingFace: string | null;
}

export interface EdgeCurvatureLimitReport {
  readonly maxSafeRadiusMM: number;
  readonly edges: readonly EdgeCurvatureLimitEntry[];
}

export interface ChordWidthStationOptions {
  /** Number of evenly-spaced parameter stations per edge (default: 5, minimum: 2). */
  readonly samplesPerEdge?: number;
  /** Clamp each station radius to `safetyFactor * maxSafeRadiusMM` against local face curvature (default: false). */
  readonly clampToCurvature?: boolean;
  /** Safety margin multiplier when clamping against face curvature radius (default: 0.9). */
  readonly curvatureSafetyFactor?: number;
}

export interface ChordWidthStationResult {
  readonly chordWidthMM: number;
  readonly stations: readonly RadiusAt[];
  readonly maxRadiusMM: number;
  readonly minRadiusMM: number;
  readonly clamped: boolean;
  readonly curvatureReport: EdgeCurvatureLimitReport;
}

/**
 * Exact rolling-ball radius `r` producing constant chord width `w` between tangent contacts
 * for an interior dihedral angle `dihedralAngleRad` in `(0, pi)`.
 *
 * Since the normal turning angle is `phi = pi - alpha`, the chord between tangent contacts is
 * `w = 2 * r * sin(phi / 2) = 2 * r * cos(alpha / 2)`, giving `r = w / (2 * cos(alpha / 2))`.
 */
export function chordWidthRadiusForAngle(chordWidthMM: number, dihedralAngleRad: number): number {
  if (!(Number.isFinite(chordWidthMM) && chordWidthMM > 0)) {
    throw new BrepError('INPUT', `PARAMETER: chordWidthMM must be a positive finite number (got ${chordWidthMM})`);
  }
  if (!(Number.isFinite(dihedralAngleRad) && dihedralAngleRad > 1e-6 && dihedralAngleRad < Math.PI - 1e-6)) {
    throw new BrepError('INPUT', `PARAMETER: dihedralAngleRad must lie strictly inside (0, pi) (got ${dihedralAngleRad})`);
  }
  const cosHalf = Math.cos(dihedralAngleRad / 2);
  return chordWidthMM / (2 * Math.max(1e-9, cosHalf));
}

function faceOutwardNormal(face: BrepFace, pt: Point): { readonly n: Point; readonly uv: readonly [number, number] } | null {
  if (face.surface.kind !== 'surface') return null;
  const s = sheetOf(face.surface as Surface, face.sense);
  const uv = invertOn(s, pt);
  const n = normalOn(s, uv[0], uv[1]);
  return { n, uv };
}

/**
 * Maximum inward-bending curvature along the face at `(u, v)` in the direction of fillet rolling.
 * Returns the tightest positive radius of curvature `1 / kappa` that bounds a rolling ball on the
 * `sigma` side (`sigma = -1` convex fillet rolls inward, `sigma = +1` concave fillet rolls outward).
 */
function safeRadiusAtFacePoint(face: BrepFace, uv: readonly [number, number], sigma: -1 | 1): number {
  if (face.analytic) {
    const a = face.analytic;
    if (a.kind === 'plane') return Infinity;
    if (a.kind === 'cylinder') {
      return a.outward * sigma < 0 ? a.radius : Infinity;
    }
    if (a.kind === 'sphere') {
      return a.outward * sigma < 0 ? a.radius : Infinity;
    }
    if (a.kind === 'torus') {
      return a.outward * sigma < 0 ? a.minorRadius : Infinity;
    }
  }
  if (face.surface.kind !== 'surface') return Infinity;
  try {
    const curv = evaluateSurfaceCurvature(face.surface as Surface, uv[0], uv[1]);
    // Native curvature uses forward Su x Sv; flip sign when face.sense is reversed.
    const senseSign = face.sense === 'reversed' ? -1 : 1;
    // A surface curving toward `sigma * n_out` has `sigma * senseSign * k > 0`.
    let maxK = 0;
    for (const k of curv.principalCurvaturesPer) {
      const signedK = sigma * senseSign * k;
      if (signedK > maxK) maxK = signedK;
    }
    return maxK > 1e-9 ? 1 / maxK : Infinity;
  } catch {
    return Infinity;
  }
}

function resolveEdgeUses(body: Brep, edgeNames: readonly string[]): readonly { readonly edge: BrepEdge; readonly faces: readonly [BrepFace, BrepFace]; readonly senses: readonly ['forward' | 'reversed', 'forward' | 'reversed'] }[] {
  const faceById = indexById(body.faces);
  const faceByLoop = indexFieldById(body.loops, 'face');
  const edgeByName = new Map(body.edges.map(e => [e.name ?? e.id, e]));
  const coedgesByEdge = new Map<string, typeof body.coedges[number][]>();
  for (const c of body.coedges) {
    let list = coedgesByEdge.get(c.edge);
    if (!list) { list = []; coedgesByEdge.set(c.edge, list); }
    list.push(c);
  }
  const out: { edge: BrepEdge; faces: [BrepFace, BrepFace]; senses: ['forward' | 'reversed', 'forward' | 'reversed'] }[] = [];
  for (const name of edgeNames) {
    const edge = edgeByName.get(name) ?? body.edges.find(e => e.id === name);
    if (!edge) throw new BrepError('INPUT', `SELECTION: no edge named '${name}'`);
    const uses = coedgesByEdge.get(edge.id) ?? [];
    if (uses.length !== 2) throw new BrepError('INPUT', `SELECTION: edge '${name}' does not join exactly two faces`);
    const f0 = faceById.get(faceByLoop.get(uses[0].loop)!)!;
    const f1 = faceById.get(faceByLoop.get(uses[1].loop)!)!;
    out.push({ edge, faces: [f0, f1], senses: [uses[0].sense, uses[1].sense] });
  }
  return out;
}

function sampleEdgeStation(
  edge: BrepEdge,
  faces: readonly [BrepFace, BrepFace],
  senses: readonly ['forward' | 'reversed', 'forward' | 'reversed'],
  t: number,
  t0: number,
  t1: number,
): { readonly at: Point; readonly dihedralRad: number; readonly convex: boolean; readonly safeRadiusMM: number; readonly limitingFace: string | null } {
  const at = evaluateCurve(edge.curve, t);
  const h = 1e-6 * Math.max(1e-9, t1 - t0);
  const ta = Math.max(t0, t - h), tb = Math.min(t1, t + h);
  const tan = dir3(evaluateCurve(edge.curve, tb), evaluateCurve(edge.curve, ta));

  const r0 = faceOutwardNormal(faces[0], at);
  const r1 = faceOutwardNormal(faces[1], at);
  if (!r0 || !r1) {
    return { at, dihedralRad: Math.PI / 2, convex: true, safeRadiusMM: Infinity, limitingFace: null };
  }
  const dir0 = senses[0] === 'forward' ? tan : neg(tan);
  const dir1 = senses[1] === 'forward' ? tan : neg(tan);
  const w0 = unitCross(r0.n, dir0);
  const w1 = unitCross(r1.n, dir1);
  const dihedralRad = Math.acos(Math.max(-1, Math.min(1, dot(w0, w1))));
  const convex = dot(w1, r0.n) < 0;
  const sigma: -1 | 1 = convex ? -1 : 1;

  const lim0 = safeRadiusAtFacePoint(faces[0], r0.uv, sigma);
  const lim1 = safeRadiusAtFacePoint(faces[1], r1.uv, sigma);
  let safeRadiusMM = Infinity;
  let limitingFace: string | null = null;
  if (lim0 < safeRadiusMM) { safeRadiusMM = lim0; limitingFace = faces[0].name ?? faces[0].id; }
  if (lim1 < safeRadiusMM) { safeRadiusMM = lim1; limitingFace = faces[1].name ?? faces[1].id; }

  return { at, dihedralRad, convex, safeRadiusMM, limitingFace };
}

/**
 * Analyze dihedral angles and curvature-induced maximum safe fillet radii along a set of B-rep edges.
 */
export function analyzeEdgeCurvatureLimits(
  body: Brep,
  edgeNames: readonly string[],
  samplesPerEdge = 7,
): EdgeCurvatureLimitReport {
  const k = Math.max(2, Math.floor(samplesPerEdge));
  const resolved = resolveEdgeUses(body, edgeNames);
  const edges: EdgeCurvatureLimitEntry[] = [];
  let globalMaxSafe = Infinity;

  for (const { edge, faces, senses } of resolved) {
    const [t0, t1] = curveDomain(edge.curve);
    let minD = Infinity, maxD = 0, edgeSafe = Infinity;
    let limitingFace: string | null = null;
    for (let i = 0; i < k; i++) {
      const frac = i / (k - 1);
      const t = t0 + (t1 - t0) * frac;
      const st = sampleEdgeStation(edge, faces, senses, t, t0, t1);
      const deg = st.dihedralRad * (180 / Math.PI);
      if (deg < minD) minD = deg;
      if (deg > maxD) maxD = deg;
      if (st.safeRadiusMM < edgeSafe) {
        edgeSafe = st.safeRadiusMM;
        limitingFace = st.limitingFace;
      }
    }
    if (edgeSafe < globalMaxSafe) globalMaxSafe = edgeSafe;
    edges.push({
      edgeName: edge.name ?? edge.id,
      minDihedralDeg: minD,
      maxDihedralDeg: maxD,
      maxSafeRadiusMM: edgeSafe,
      limitingFace,
    });
  }

  return { maxSafeRadiusMM: globalMaxSafe, edges };
}

/**
 * Generate variable-radius `RadiusAt[]` stations along `edgeNames` that maintain a constant chord
 * width `chordWidthMM` across varying dihedral angles, with optional curvature-limit clamping.
 */
export function computeChordWidthStations(
  body: Brep,
  edgeNames: readonly string[],
  chordWidthMM: number,
  options: ChordWidthStationOptions = {},
): ChordWidthStationResult {
  if (!(Number.isFinite(chordWidthMM) && chordWidthMM > 0)) {
    throw new BrepError('INPUT', `PARAMETER: chordWidthMM must be positive (got ${chordWidthMM})`);
  }
  const samples = Math.max(2, Math.floor(options.samplesPerEdge ?? 5));
  const clamp = options.clampToCurvature ?? false;
  const safety = options.curvatureSafetyFactor ?? 0.9;
  const resolved = resolveEdgeUses(body, edgeNames);
  const curvatureReport = analyzeEdgeCurvatureLimits(body, edgeNames, samples);

  const stations: RadiusAt[] = [];
  let minRadiusMM = Infinity;
  let maxRadiusMM = 0;
  let clamped = false;
  const seen = new Set<string>();

  for (const { edge, faces, senses } of resolved) {
    const [t0, t1] = curveDomain(edge.curve);
    for (let i = 0; i < samples; i++) {
      const frac = i / (samples - 1);
      const t = t0 + (t1 - t0) * frac;
      const st = sampleEdgeStation(edge, faces, senses, t, t0, t1);
      const key = st.at.map(v => Math.round(v * 1e6)).join(':');
      if (seen.has(key)) continue;
      seen.add(key);

      let radius = chordWidthRadiusForAngle(chordWidthMM, st.dihedralRad);
      if (clamp && Number.isFinite(st.safeRadiusMM)) {
        const cap = st.safeRadiusMM * safety;
        if (radius > cap) {
          radius = cap;
          clamped = true;
        }
      }
      if (radius < minRadiusMM) minRadiusMM = radius;
      if (radius > maxRadiusMM) maxRadiusMM = radius;
      stations.push({ at: st.at, radius });
    }
  }

  return {
    chordWidthMM,
    stations,
    maxRadiusMM,
    minRadiusMM,
    clamped,
    curvatureReport,
  };
}
