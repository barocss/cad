// Solid -> Modify -> Knurl (#2802):
// Generates exact closed watertight 2-manifold knurled collar solids for DIN 82 cylindrical
// knurling patterns:
// - `diamond` (DIN 82 RGE crisscross 4-faceted diamond pyramids)
// - `straight` (DIN 82 RAA parallel axial grip ridges with chamfered lead-in/lead-out)
// - `diagonal-right` (DIN 82 RBL right-hand helical grip ridges)
// - `diagonal-left` (DIN 82 RBR left-hand helical grip ridges)
// Uses exact planar analytic faces (`analyticPlane`) so boolean integration with any parent
// cylindrical shaft or hollow knob/ring is fast, deterministic, and strictly manifold.
import { KernelError } from '../core/barocss-error.js';
import { cross, dot, len, sub, unit } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import {
  buildBrep, checkBrep, lineCurve, type Brep, type BrepBuildInput, type BrepFaceInput,
} from '../brep/brep-core.js';
import { buildPlaneSurface, normalizeBrepEdgeNames } from '../brep/freeform-surface-utils.js';
import type { Curve, Point } from '../types.js';

export type KnurlPattern = 'diamond' | 'straight' | 'diagonal-right' | 'diagonal-left';
export type KnurlMode = 'raised' | 'cut';

export interface KnurlSleeveOptions {
  readonly id?: string;
  /** Outer valley radius of the knurled sleeve in mm. */
  readonly valleyRadius: number;
  /** Inner bore radius of the hollow knurled sleeve in mm (must be strictly < valleyRadius). */
  readonly innerRadius: number;
  /** Radial tooth / pyramid height above valleyRadius in mm. */
  readonly depth: number;
  /** Axial bottom coordinate z0 in local cylinder coordinates (mm). */
  readonly z0: number;
  /** Axial top coordinate z1 in local cylinder coordinates (mm). */
  readonly z1: number;
  /** Number of teeth around circumference (8..64). */
  readonly count: number;
  /** DIN 82 knurling pattern. */
  readonly pattern: KnurlPattern;
  /** Helix angle in degrees for diamond and diagonal patterns (15..45, default 30). */
  readonly helixAngleDeg?: number;
}

export interface KnurlReport {
  readonly pattern: KnurlPattern;
  readonly mode: KnurlMode;
  readonly count: number;
  readonly depth: number;
  readonly helixAngle: number;
  readonly diameter: number;
  readonly length: number;
  readonly startOffset: number;
  readonly end: '+' | '-';
}

export class FaceKnurlError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'GEOMETRY' | 'CAPABILITY', detail: string) {
    super(`knurl: ${detail}`, { code: refusal });
    this.name = 'FaceKnurlError';
  }
}

const VALID_PATTERNS: ReadonlySet<string> = new Set(['diamond', 'straight', 'diagonal-right', 'diagonal-left']);

/** Build a closed watertight hollow annular knurled collar B-rep in local Z-axis coordinates. */
export function buildKnurlSleeveBrep(opts: KnurlSleeveOptions): Brep {
  const id = opts.id ?? 'knurl';
  const { valleyRadius: rV, innerRadius: rIn, depth, z0, z1, count: N, pattern } = opts;
  const helixAngleDeg = opts.helixAngleDeg ?? 30;

  if (!VALID_PATTERNS.has(pattern)) {
    throw new FaceKnurlError('PARAMETER', `pattern must be diamond, straight, diagonal-right, or diagonal-left`);
  }
  if (!Number.isInteger(N) || N < 8 || N > 64) {
    throw new FaceKnurlError('PARAMETER', 'tooth count must be an integer between 8 and 64');
  }
  if (!(rV > 0.5 && rIn > 0.1 && rIn < rV - 0.05)) {
    throw new FaceKnurlError('PARAMETER', 'invalid knurl sleeve radii');
  }
  if (!(depth >= 0.1 && depth <= rV * 0.4)) {
    throw new FaceKnurlError('PARAMETER', `knurl depth (${depth} mm) must be between 0.1 and ${(rV * 0.4).toFixed(2)} mm`);
  }
  const L = z1 - z0;
  if (!(L >= 1.0)) {
    throw new FaceKnurlError('PARAMETER', 'knurled axial length must be at least 1.0 mm');
  }
  if (!(Number.isFinite(helixAngleDeg) && helixAngleDeg >= 15 && helixAngleDeg <= 45)) {
    throw new FaceKnurlError('PARAMETER', 'helix angle must be between 15° and 45°');
  }

  const rC = rV + depth;
  const tol = linearToleranceMM(Math.max(rC * 2, L, 20));
  const twoPi = Math.PI * 2;

  const vertices: { id: string; point: Point; tolerance: number }[] = [];
  const edges: { id: string; curve: Curve; vertices: [string, string]; tolerance: number }[] = [];
  const edgeMap = new Map<string, { id: string; v0: string; v1: string }>();
  const faces: BrepFaceInput[] = [];

  const addVertex = (p: Point): number => {
    const idx = vertices.length;
    vertices.push({ id: `${id}_v${idx}`, point: p, tolerance: tol });
    return idx;
  };

  const getEdge = (a: number, b: number): { edge: string; sense: 'forward' | 'reversed' } => {
    const va = vertices[a].id;
    const vb = vertices[b].id;
    const kFwd = `${va}>${vb}`;
    const foundFwd = edgeMap.get(kFwd);
    if (foundFwd) return { edge: foundFwd.id, sense: 'forward' };
    const kRev = `${vb}>${va}`;
    const foundRev = edgeMap.get(kRev);
    if (foundRev) return { edge: foundRev.id, sense: 'reversed' };
    const eid = `${id}_e${edges.length}`;
    edges.push({
      id: eid,
      curve: lineCurve(eid, vertices[a].point, vertices[b].point),
      vertices: [va, vb],
      tolerance: tol,
    });
    edgeMap.set(kFwd, { id: eid, v0: va, v1: vb });
    return { edge: eid, sense: 'forward' };
  };

  /** Add a planar convex polygon face whose vertices [i0, i1, ...] are ordered CCW when viewed from outside. */
  const addPolyFace = (name: string, idxs: readonly number[]) => {
    const pts = idxs.map(i => vertices[i].point);
    const p0 = pts[0];
    // Newell normal for robust orientation even on small triangles
    let nx = 0; let ny = 0; let nz = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      nx += (a[1] - b[1]) * (a[2] + b[2]);
      ny += (a[2] - b[2]) * (a[0] + b[0]);
      nz += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-12) return;
    const n: Point = [nx / nLen, ny / nLen, nz / nLen];

    let xAxis = unit(sub(pts[1], p0));
    if (len(xAxis) < 1e-12) {
      xAxis = unit(cross(Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], n));
    }
    const yAxis = unit(cross(n, xAxis));

    let minU = Infinity; let maxU = -Infinity;
    let minV = Infinity; let maxV = -Infinity;
    for (const p of pts) {
      const d = sub(p, p0);
      const u = dot(d, xAxis);
      const v = dot(d, yAxis);
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const pad = Math.max(0.5, (maxU - minU + maxV - minV) * 0.15);
    const fid = `${id}_f${faces.length}`;
    const { surface, analytic } = buildPlaneSurface(
      `${fid}_s`,
      p0,
      xAxis,
      yAxis,
      minU - pad,
      maxU + pad,
      minV - pad,
      maxV + pad,
    );
    const uses = idxs.map((vi, k) => getEdge(vi, idxs[(k + 1) % idxs.length]));
    faces.push({
      id: fid,
      name,
      surface,
      analytic,
      sense: 'forward',
      loops: [{ kind: 'outer', uses }],
    });
  };

  /** Add a planar face with one outer loop (CCW from outside) and one inner loop (CW from outside). */
  const addAnnularCapFace = (
    name: string,
    outerIdxs: readonly number[],
    innerIdxs: readonly number[],
    normal: Point,
  ) => {
    const zPlane = vertices[outerIdxs[0]].point[2];
    const p0: Point = [0, 0, zPlane];
    const xAxis: Point = [1, 0, 0];
    const yAxis: Point = normal[2] > 0 ? [0, 1, 0] : [0, -1, 0];
    const extent = rC + Math.max(2, rC * 0.1);
    const fid = `${id}_f${faces.length}`;
    const { surface, analytic } = buildPlaneSurface(`${fid}_s`, p0, xAxis, yAxis, -extent, extent, -extent, extent);
    const outerUses = outerIdxs.map((vi, k) => getEdge(vi, outerIdxs[(k + 1) % outerIdxs.length]));
    const innerUses = innerIdxs.map((vi, k) => getEdge(vi, innerIdxs[(k + 1) % innerIdxs.length]));
    faces.push({
      id: fid,
      name,
      surface,
      analytic,
      sense: 'forward',
      loops: [
        { kind: 'outer', uses: outerUses },
        { kind: 'inner', uses: innerUses },
      ],
    });
  };

  const cylPt = (r: number, theta: number, z: number): Point => [
    r * Math.cos(theta),
    r * Math.sin(theta),
    z,
  ];

  let botOuterRing: number[];
  let topOuterRing: number[];
  let botInnerRing: number[];
  let topInnerRing: number[];

  if (pattern === 'diamond') {
    // Exact DIN 82 RGE staggered 4-faceted diamond pyramid lattice.
    const tanA = Math.tan((helixAngleDeg * Math.PI) / 180);
    const halfRowPitch = (Math.PI * rV) / (N * tanA);
    const pairs = Math.max(1, Math.min(8, Math.round(L / (2 * halfRowPitch))));
    const M = pairs * 2; // even number of half-rows so rings 0 and M share identical phase

    // Create M + 1 valley rings of N vertices each
    const rings: number[][] = [];
    for (let r = 0; r <= M; r++) {
      const z = z0 + (L * r) / M;
      const phaseShift = (r % 2) * 0.5;
      const ring: number[] = [];
      for (let k = 0; k < N; k++) {
        ring.push(addVertex(cylPt(rV, (twoPi * (k + phaseShift)) / N, z)));
      }
      rings.push(ring);
    }

    // Helper: add a 4-facet raised pyramid over valley quad (vBot, vRight, vTop, vLeft) in CCW order from outside
    const addDiamondPyramid = (
      tag: string,
      vBot: number,
      vRight: number,
      vTop: number,
      vLeft: number,
      thetaMid: number,
      zMid: number,
    ) => {
      const apex = addVertex(cylPt(rC, thetaMid, zMid));
      addPolyFace(`${tag}_a`, [vBot, vRight, apex]);
      addPolyFace(`${tag}_b`, [vRight, vTop, apex]);
      addPolyFace(`${tag}_c`, [vTop, vLeft, apex]);
      addPolyFace(`${tag}_d`, [vLeft, vBot, apex]);
    };

    // Type A full diamonds centered on every odd ring r = 1, 3, ..., M - 1
    for (let r = 1; r < M; r += 2) {
      const zMid = z0 + (L * r) / M;
      for (let k = 0; k < N; k++) {
        const kPrev = (k + N - 1) % N;
        addDiamondPyramid(
          `${id}.da_${r}_${k}`,
          rings[r - 1][k],
          rings[r][k],
          rings[r + 1][k],
          rings[r][kPrev],
          (twoPi * k) / N,
          zMid,
        );
      }
    }

    // Type B full diamonds centered on every interior even ring r = 2, 4, ..., M - 2
    for (let r = 2; r < M; r += 2) {
      const zMid = z0 + (L * r) / M;
      for (let k = 0; k < N; k++) {
        const kNext = (k + 1) % N;
        addDiamondPyramid(
          `${id}.db_${r}_${k}`,
          rings[r - 1][k],
          rings[r][kNext],
          rings[r + 1][k],
          rings[r][k],
          (twoPi * (k + 0.5)) / N,
          zMid,
        );
      }
    }

    // Bottom boundary half-triangles closing ring 0 to ring 1
    for (let k = 0; k < N; k++) {
      const kNext = (k + 1) % N;
      addPolyFace(`${id}.bot_tri_${k}`, [rings[0][k], rings[0][kNext], rings[1][k]]);
    }

    // Top boundary half-triangles closing ring M-1 to ring M
    for (let k = 0; k < N; k++) {
      const kNext = (k + 1) % N;
      addPolyFace(`${id}.top_tri_${k}`, [rings[M - 1][k], rings[M][kNext], rings[M][k]]);
    }

    botOuterRing = rings[0];
    topOuterRing = rings[M];
    botInnerRing = Array.from({ length: N }, (_, k) => addVertex(cylPt(rIn, (twoPi * k) / N, z0)));
    topInnerRing = Array.from({ length: N }, (_, k) => addVertex(cylPt(rIn, (twoPi * k) / N, z1)));
  } else {
    // Straight (RAA) or Diagonal Helical (RBL / RBR) knurling with chamfered end lead-ins.
    const K = N * 2; // alternating valley (even) and crest (odd) vertices
    const bevel = Math.min(depth * 0.9, L * 0.14);
    const zBotTooth = z0 + bevel;
    const zTopTooth = z1 - bevel;
    const spanTooth = zTopTooth - zBotTooth;

    const sign = pattern === 'diagonal-right' ? 1 : pattern === 'diagonal-left' ? -1 : 0;
    const tanA = sign === 0 ? 0 : Math.tan((helixAngleDeg * Math.PI) / 180);
    const totalTwist = sign * ((spanTooth * tanA) / rV);
    const maxSagMM = Math.min(0.02, depth * 0.05);
    const cosHalfMax = Math.max(0.9, 1 - maxSagMM / rV);
    const maxStepRad = Math.min(twoPi / N, 2 * Math.acos(cosHalfMax));
    const toothSlices = sign === 0
      ? 1
      : Math.max(3, Math.min(128, Math.ceil(Math.abs(totalTwist) / maxStepRad)));

    const rings: number[][] = [];
    // Bottom flat-radius transition ring at z0 (all at rV so end bevel closes smoothly)
    rings.push(Array.from({ length: K }, (_, j) => addVertex(cylPt(rV, (twoPi * j) / K, z0))));
    // Tooth body rings from zBotTooth to zTopTooth
    for (let s = 0; s <= toothSlices; s++) {
      const f = s / toothSlices;
      const z = zBotTooth + spanTooth * f;
      const twist = totalTwist * f;
      rings.push(
        Array.from({ length: K }, (_, j) => {
          const r = j % 2 === 1 ? rC : rV;
          return addVertex(cylPt(r, (twoPi * j) / K + twist, z));
        }),
      );
    }
    // Top flat-radius transition ring at z1 (at final twist phase)
    rings.push(Array.from({ length: K }, (_, j) => addVertex(cylPt(rV, (twoPi * j) / K + totalTwist, z1))));

    // Stitch consecutive rings with exact planar triangles (or planar quads for straight body)
    for (let r = 0; r < rings.length - 1; r++) {
      const r0 = rings[r];
      const r1 = rings[r + 1];
      const isStraightBody = sign === 0 && r > 0 && r < rings.length - 2;
      for (let j = 0; j < K; j++) {
        const jNext = (j + 1) % K;
        if (isStraightBody) {
          addPolyFace(`${id}.tooth_${r}_${j}`, [r0[j], r0[jNext], r1[jNext], r1[j]]);
        } else if (sign > 0 && r > 0 && r < rings.length - 2) {
          // Use the shorter helical diagonal (r0[jNext] -> r1[j]) on right-hand twist to avoid skew chords.
          addPolyFace(`${id}.triA_${r}_${j}`, [r0[j], r0[jNext], r1[j]]);
          addPolyFace(`${id}.triB_${r}_${j}`, [r0[jNext], r1[jNext], r1[j]]);
        } else {
          addPolyFace(`${id}.triA_${r}_${j}`, [r0[j], r0[jNext], r1[jNext]]);
          addPolyFace(`${id}.triB_${r}_${j}`, [r0[j], r1[jNext], r1[j]]);
        }
      }
    }

    botOuterRing = rings[0];
    topOuterRing = rings[rings.length - 1];
    // Keep inner bore strictly vertical (untwisted) across [z0, z1] so long diagonal knurls never collapse or self-intersect (#3736).
    botInnerRing = Array.from({ length: K }, (_, j) => addVertex(cylPt(rIn, (twoPi * j) / K, z0)));
    topInnerRing = Array.from({ length: K }, (_, j) => addVertex(cylPt(rIn, (twoPi * j) / K, z1)));
  }

  // Inner cylindrical bore wall (inward-pointing normal -> CW from +Z when looking down)
  const nInner = botInnerRing.length;
  for (let k = 0; k < nInner; k++) {
    const kNext = (k + 1) % nInner;
    // Outward normal of inner bore points toward axis (-radial) -> [botNext, bot, top, topNext]
    // Check cross(bot - botNext, top - botNext): tangent(-theta) x (+Z) = -radial!
    addPolyFace(`${id}.inner_${k}`, [botInnerRing[kNext], botInnerRing[k], topInnerRing[k], topInnerRing[kNext]]);
  }

  // Bottom annular cap at z0 (outward normal = [0, 0, -1])
  // Outer loop CW from +Z (CCW from -Z); inner loop CCW from +Z (CW from -Z)
  addAnnularCapFace(`${id}.cap_bot`, [...botOuterRing].reverse(), botInnerRing, [0, 0, -1]);

  // Top annular cap at z1 (outward normal = [0, 0, +1])
  // Outer loop CCW from +Z; inner loop CW from +Z
  addAnnularCapFace(`${id}.cap_top`, topOuterRing, [...topInnerRing].reverse(), [0, 0, 1]);

  const input: BrepBuildInput = {
    source: { family: 'face-knurl', id },
    vertices,
    edges,
    bodies: [{
      id: `${id}_body`,
      kind: 'solid',
      shells: [{ id: `${id}_shell`, closed: true, faces }],
    }],
    tolerance: tol,
  };
  const brep = buildBrep(input);
  normalizeBrepEdgeNames(brep);
  const check = checkBrep(brep, { strict: true });
  if (!check.valid) {
    throw new FaceKnurlError(
      'GEOMETRY',
      `knurl sleeve produced invalid B-rep (${check.issues.slice(0, 3).join('; ')})`,
    );
  }
  return brep;
}
