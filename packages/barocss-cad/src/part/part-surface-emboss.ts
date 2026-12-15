// Part-model feature handler for `surface-emboss`: conformal projection of closed 2D sketch profiles
// (or multi-component glyph sketches) onto curved analytic and freeform faces followed by outward emboss,
// inward deboss, or clean face splitting into watertight `strict: true` B-rep solids.
import { curveDomain, evaluateCurve } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { ProfileSegmentInput } from '../features/extruded-profile-solid.js';
import { evaluateNurbs2, nurbs2Domain, reverseNurbs2 } from '../nurbs/curves/nurbs-subcurve-2d.js';
import {
  surfaceEmbossOperation, SurfaceEmbossError,
  type SurfaceEmbossMode, type SurfaceEmbossProjection, type SurfaceEmbossRing,
} from '../features/surface-emboss.js';
import {
  transformWrapPoint2D,
  validateEmbossWrapPlacement,
  type NormalizedEmbossWrapPlacement,
} from '../brep/emboss-wrap.js';
import { baseName } from '../brep/polyhedral-boolean.js';
import type { Curve, Point } from '../types.js';
import { checkExpected, expectOf } from './part-expect.js';
import type { Tools } from './part-model.js';
import { frameNormal, mapPoint2To3, profileLoopToCurve } from './part-project-curve.js';
import { brepOf } from './part-runtime.js';
import type { CadPartDim, CadPartFeature, CadPartPoint3, Frame, Result } from './part-types.js';

const KEYS = new Set([
  'id', 'kind', 'target', 'faces', 'sketch', 'sketches', 'projection',
  'direction', 'depth', 'mode', 'tolerance', 'tangentChain',
  'offsetX', 'offsetY', 'rotation', 'expect', 'suppressed',
]);
const MAX_FACES = 64;
const MAX_SKETCHES = 64;

function sampleLoop2D(loop: readonly ProfileSegmentInput[]): [number, number][] {
  const pts: [number, number][] = [];
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    const s = loop[i];
    const next = loop[(i + 1) % n];
    if (s.kind === 'line') {
      pts.push([s.start[0], s.start[1]]);
    } else if (s.kind === 'arc') {
      const r = Math.hypot(s.start[0] - s.center[0], s.start[1] - s.center[1]);
      const a0 = Math.atan2(s.start[1] - s.center[1], s.start[0] - s.center[0]);
      let sweep = n === 1
        ? (s.direction === 'cw' ? -2 * Math.PI : 2 * Math.PI)
        : Math.atan2(next.start[1] - s.center[1], next.start[0] - s.center[0]) - a0;
      if (n > 1) {
        if (s.direction === 'ccw') while (sweep <= 1e-12) sweep += 2 * Math.PI;
        else while (sweep >= -1e-12) sweep -= 2 * Math.PI;
      }
      const steps = Math.max(8, Math.ceil(Math.abs(sweep) / (Math.PI / 12)));
      for (let k = 0; k < steps; k++) {
        const a = a0 + (sweep * k) / steps;
        pts.push([s.center[0] + r * Math.cos(a), s.center[1] + r * Math.sin(a)]);
      }
    } else {
      const [u0, u1] = nurbs2Domain(s);
      const steps = Math.max(12, s.controlPoints.length * 4);
      for (let k = 0; k < steps; k++) {
        const pt = evaluateNurbs2(s, u0 + ((u1 - u0) * k) / steps);
        pts.push([pt[0], pt[1]]);
      }
    }
  }
  return pts;
}

function signedArea2D(pts: readonly [number, number][]): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * area;
}

function segsIntersect2D(
  a0: readonly [number, number], a1: readonly [number, number],
  b0: readonly [number, number], b1: readonly [number, number],
): boolean {
  const cross2 = (o: readonly [number, number], p: readonly [number, number], q: readonly [number, number]) =>
    (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cross2(a0, a1, b0), d2 = cross2(a0, a1, b1);
  const d3 = cross2(b0, b1, a0), d4 = cross2(b0, b1, a1);
  return ((d1 > 1e-12 && d2 < -1e-12) || (d1 < -1e-12 && d2 > 1e-12))
    && ((d3 > 1e-12 && d4 < -1e-12) || (d3 < -1e-12 && d4 > 1e-12));
}

function polylineSelfIntersects2D(pts: readonly [number, number][]): boolean {
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a0 = pts[i], a1 = pts[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const b0 = pts[j], b1 = pts[(j + 1) % n];
      if (segsIntersect2D(a0, a1, b0, b1)) return true;
    }
  }
  return false;
}

function reverseProfileLoop(loop: readonly ProfileSegmentInput[]): ProfileSegmentInput[] {
  const n = loop.length;
  if (n === 1 && loop[0].kind === 'arc') {
    const s = loop[0];
    return [{ kind: 'arc', start: s.start, center: s.center, direction: s.direction === 'ccw' ? 'cw' : 'ccw' }];
  }
  const out: ProfileSegmentInput[] = [];
  for (let i = 0; i < n; i++) {
    const origIdx = n - 1 - i;
    const orig = loop[origIdx];
    const start = loop[(origIdx + 1) % n].start;
    if (orig.kind === 'line') {
      out.push({ kind: 'line', start });
    } else if (orig.kind === 'arc') {
      out.push({
        kind: 'arc',
        start,
        center: orig.center,
        direction: orig.direction === 'ccw' ? 'cw' : 'ccw',
      });
    } else {
      const rev = reverseNurbs2(orig);
      out.push({
        kind: 'nurbs',
        start,
        degree: rev.degree,
        knots: rev.knots,
        controlPoints: rev.controlPoints,
        weights: rev.weights,
      });
    }
  }
  return out;
}

function decimatePolyline2D(loop: readonly ProfileSegmentInput[], maxPts: number): [number, number][] {
  const pts = loop.map(s => [s.start[0], s.start[1]] as [number, number]);
  while (pts.length > maxPts && pts.length > 4) {
    let bestIdx = 0;
    let bestErr = Infinity;
    const m = pts.length;
    for (let i = 0; i < m; i++) {
      const a = pts[(i + m - 1) % m];
      const p = pts[i];
      const b = pts[(i + 1) % m];
      const abx = b[0] - a[0], aby = b[1] - a[1];
      const vv = abx * abx + aby * aby;
      let err: number;
      if (vv <= 1e-24) {
        err = Math.hypot(p[0] - a[0], p[1] - a[1]);
      } else {
        const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / vv));
        err = Math.hypot(p[0] - (a[0] + t * abx), p[1] - (a[1] + t * aby));
      }
      if (err < bestErr) {
        bestErr = err;
        bestIdx = i;
      }
    }
    pts.splice(bestIdx, 1);
  }
  return pts;
}

function lineLoopToLinearCurve(loop: readonly ProfileSegmentInput[], frame: Frame | undefined, id: string): Curve {
  const pts2 = decimatePolyline2D(loop, 62);
  const pts3 = pts2.map(p => mapPoint2To3(p, frame));
  const controlPoints: Point[] = [...pts3, pts3[0]];
  const m = controlPoints.length;
  const knots: number[] = [0];
  for (let i = 0; i < m; i++) knots.push(i);
  knots.push(m - 1);
  return {
    kind: 'curve',
    id,
    degree: 1,
    knots,
    controlPoints,
    weights: new Array<number>(m).fill(1),
  };
}

function transformProfileLoop2D(
  loop: readonly ProfileSegmentInput[],
  placement: NormalizedEmbossWrapPlacement,
): ProfileSegmentInput[] {
  if (placement.isIdentity) return [...loop];
  return loop.map((s) => {
    const start = transformWrapPoint2D(s.start, placement);
    if (s.kind === 'line') return { kind: 'line', start };
    if (s.kind === 'arc') {
      return {
        kind: 'arc',
        start,
        center: transformWrapPoint2D(s.center, placement),
        direction: s.direction,
      };
    }
    return {
      kind: 'nurbs',
      start,
      degree: s.degree,
      knots: [...s.knots],
      controlPoints: s.controlPoints.map(p => transformWrapPoint2D(p, placement)),
      weights: s.weights ? [...s.weights] : s.controlPoints.map(() => 1),
    };
  });
}

function makeRingFromLoop(
  loop: readonly ProfileSegmentInput[],
  role: 'outer' | 'hole',
  frame: Frame | undefined,
  id: string,
  fail: Tools['fail'],
): SurfaceEmbossRing {
  const pts = sampleLoop2D(loop);
  const area = signedArea2D(pts);
  if (pts.length < 3 || Math.abs(area) <= 1e-6) {
    fail('INPUT', '[SURFACE_EMBOSS_SELF_INTERSECT] profile loop is collapsed or encloses zero area.');
  }
  if (polylineSelfIntersects2D(pts)) {
    fail('INPUT', '[SURFACE_EMBOSS_SELF_INTERSECT] 2D sketch profile self-intersects.');
  }
  const wantPositive = role === 'outer';
  const oriented = (area > 0) === wantPositive ? loop : reverseProfileLoop(loop);
  const allLines = oriented.every(s => s.kind === 'line');
  const curve = allLines && oriented.length >= 3
    ? lineLoopToLinearCurve(oriented, frame, id)
    : profileLoopToCurve(oriented, frame, id);
  const nSketch = frameNormal(frame);
  const frameOrigin: Point = frame ? [...frame.o] : [0, 0, 0];
  const frameX: Point = frame ? [frame.m[0], frame.m[3], frame.m[6]] : [1, 0, 0];
  const frameY: Point = frame ? [frame.m[1], frame.m[4], frame.m[7]] : [0, 1, 0];
  const to2D = (p: Point): [number, number] => {
    const rel = sub(p, frameOrigin);
    return [dot(rel, frameX), dot(rel, frameY)];
  };
  const [d0, d1] = curveDomain(curve);
  const charScale = Math.sqrt(Math.abs(area));
  const step = Math.max(1e-3, Math.min(0.02, 1e-3 * charScale));
  const inwardPointAt = (t: number): Point => {
    const clamped = Math.min(d1, Math.max(d0, t));
    const h = Math.min(1e-4, 0.05 * (d1 - d0));
    const tA = Math.max(d0, clamped - h);
    const tB = Math.min(d1, clamped + h);
    const p = evaluateCurve(curve, clamped);
    const tang = sub(evaluateCurve(curve, tB), evaluateCurve(curve, tA));
    if (!(len(tang) > 1e-12)) return p;
    const inDir = unit(cross(nSketch, tang));
    return add(p, scale(inDir, step));
  };

  return {
    id,
    curve,
    role,
    inwardPointAt,
    domain2D: [d0, d1],
    evaluate2D: (t: number) => to2D(evaluateCurve(curve, Math.min(d1, Math.max(d0, t)))),
    inwardPointAt2D: (t: number) => to2D(inwardPointAt(t)),
  };
}

/** Evaluate a `surface-emboss` feature inside `part-model.ts`. */
export function surfaceEmbossPartOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, ref, xyz, dim, at } = t;
  for (const key of Object.keys(f)) {
    if (!KEYS.has(key)) fail('INPUT', `surface-emboss has no field ${key}`);
  }

  const mode = f.mode as unknown;
  if (mode !== 'emboss' && mode !== 'deboss' && mode !== 'split-face') {
    fail('INPUT', '[SURFACE_EMBOSS_INPUT] mode must be "emboss", "deboss", or "split-face"');
  }

  const projection = (f.projection ?? 'along-direction') as unknown;
  if (projection !== 'along-direction' && projection !== 'closest-point' && projection !== 'wrap') {
    fail('INPUT', '[SURFACE_EMBOSS_DIRECTION] projection must be "along-direction", "closest-point", or "wrap"');
  }

  if (f.tangentChain !== undefined && typeof f.tangentChain !== 'boolean') {
    fail('INPUT', '[EMBOSS_WRAP_INVALID_INPUT] tangentChain must be a boolean');
  }
  const tangentChain = Boolean(f.tangentChain);

  const placementCheck = validateEmbossWrapPlacement({
    offsetX: f.offsetX as number | undefined,
    offsetY: f.offsetY as number | undefined,
    rotationDeg: f.rotation as number | undefined,
  });
  if (!placementCheck.ok) {
    return fail('INPUT', `[${placementCheck.code}] ${placementCheck.message}`);
  }
  const placement = placementCheck.value;

  if (typeof f.target !== 'string' || !f.target) {
    fail('INPUT', '[SURFACE_EMBOSS_FACES] target must name a body');
  }
  const targetRef = ref(f.target, 'target');
  if (targetRef.result.kind !== 'solid') {
    return fail('REFERENCE', `[SURFACE_EMBOSS_FACES] target ${targetRef.id} is not a body`);
  }
  const targetSolid = targetRef.result as Extract<Result, { kind: 'solid' }>;
  const targetParts = targetRef.part === null ? targetSolid.parts : [targetSolid.parts[targetRef.part]];
  if (targetParts.length !== 1) {
    return fail('REFERENCE', '[SURFACE_EMBOSS_FACES] target must resolve to one body (name as id/k)');
  }

  const rawFaces = f.faces as unknown;
  let faces: string[] = [];
  if (rawFaces === undefined && projection === 'wrap') {
    faces = [];
  } else if (Array.isArray(rawFaces) && rawFaces.length === 0 && projection === 'wrap') {
    faces = [];
  } else {
    if (!Array.isArray(rawFaces) || rawFaces.length === 0 || rawFaces.length > MAX_FACES || !rawFaces.every(n => typeof n === 'string' && n.trim() !== '')) {
      fail('INPUT', `[SURFACE_EMBOSS_FACES] faces must list 1 to ${MAX_FACES} face names`);
    }
    faces = rawFaces as string[];
  }

  const depth = mode === 'split-face'
    ? 0
    : dim(f.depth as CadPartDim, 'depth', false);
  if (mode !== 'split-face' && (!Number.isFinite(depth) || depth <= 1e-4)) {
    fail('INPUT', '[SURFACE_EMBOSS_INPUT] depth must be a positive finite distance (> 1e-4 mm)');
  }

  const sketchIds: string[] = [];
  if (f.sketch !== undefined) {
    if (typeof f.sketch !== 'string' || !f.sketch) return fail('INPUT', '[SURFACE_EMBOSS_INPUT] sketch must reference a sketch id');
    sketchIds.push(f.sketch);
  }
  if (f.sketches !== undefined) {
    if (!Array.isArray(f.sketches) || !f.sketches.length || f.sketches.length > MAX_SKETCHES || !f.sketches.every(s => typeof s === 'string' && s !== '')) {
      fail('INPUT', `[SURFACE_EMBOSS_INPUT] sketches must list 1 to ${MAX_SKETCHES} sketch ids`);
    }
    for (const s of f.sketches as string[]) sketchIds.push(s);
  }
  if (!sketchIds.length) {
    fail('INPUT', '[SURFACE_EMBOSS_INPUT] provide a sketch or sketches array with closed profile(s)');
  }

  const rings: SurfaceEmbossRing[] = [];
  let primaryFrame: Frame | undefined;
  for (let si = 0; si < sketchIds.length; si++) {
    const skRef = ref(sketchIds[si], si === 0 ? 'sketch' : `sketches[${si}]`);
    if (skRef.result.kind !== 'sketch') {
      return fail('REFERENCE', `[SURFACE_EMBOSS_INPUT] ${sketchIds[si]} is not a sketch`);
    }
    const sk = skRef.result as Extract<Result, { kind: 'sketch' }>;
    if (si === 0) primaryFrame = sk.frame;
    const prePlace = (lp: readonly ProfileSegmentInput[]) =>
      projection === 'wrap' ? lp : transformProfileLoop2D(lp, placement);
    rings.push(makeRingFromLoop(prePlace(sk.outer), 'outer', sk.frame, `${sketchIds[si]}_outer`, fail));
    for (let ri = 0; ri < (sk.regions?.length ?? 0); ri++) {
      rings.push(makeRingFromLoop(prePlace(sk.regions![ri]), 'outer', sk.frame, `${sketchIds[si]}_reg${ri}`, fail));
    }
    for (let hi = 0; hi < (sk.holes?.length ?? 0); hi++) {
      rings.push(makeRingFromLoop(prePlace(sk.holes![hi]), 'hole', sk.frame, `${sketchIds[si]}_hole${hi}`, fail));
    }
  }

  let explicitDirection: Point | undefined;
  if (f.direction !== undefined) {
    explicitDirection = xyz(f.direction as CadPartPoint3, 'direction');
  }

  if (f.tolerance !== undefined && (typeof f.tolerance !== 'number' || !Number.isFinite(f.tolerance) || f.tolerance <= 0)) {
    fail('INPUT', '[SURFACE_EMBOSS_INPUT] tolerance must be a positive finite number');
  }
  const tolerance = f.tolerance as number | undefined;
  const expect = expectOf(f, fail);

  return () => {
    const brep = brepOf(targetParts[0], at);
    if (expect) checkExpected(brep, expect, false, 'surface-emboss', fail);

    let dir = explicitDirection;
    if (!dir && projection === 'along-direction') {
      const skNormal = frameNormal(primaryFrame);
      const skOrigin: Point = primaryFrame ? [...primaryFrame.o] : [0, 0, 0];
      // Compute target faces' vertex centroid to orient projection ray toward the chosen surface(s)
      const faceSet = new Set<string>(faces);
      const matched = brep.faces.filter(bf => faceSet.has(bf.id) || (bf.name && (faceSet.has(bf.name) || faceSet.has(baseName(bf.name)))));
      const verts = new Map(brep.vertices.map(v => [v.id, v.point]));
      const loops = new Map(brep.loops.map(l => [l.id, l]));
      const coedges = new Map(brep.coedges.map(c => [c.id, c]));
      const edges = new Map(brep.edges.map(e => [e.id, e]));
      let sum: Point = [0, 0, 0], count = 0;
      for (const bf of matched) {
        for (const lid of bf.loops) {
          const l = loops.get(lid);
          if (!l) continue;
          for (const cid of l.coedges) {
            const c = coedges.get(cid);
            const e = c ? edges.get(c.edge) : undefined;
            const vp = e ? verts.get(e.vertices[0]) : undefined;
            if (vp) {
              sum = [sum[0] + vp[0], sum[1] + vp[1], sum[2] + vp[2]];
              count++;
            }
          }
        }
      }
      if (count > 0) {
        const centroid: Point = [sum[0] / count, sum[1] / count, sum[2] / count];
        const signed = dot(sub(centroid, skOrigin), skNormal);
        dir = signed < -1e-4 ? scale(skNormal, -1) : skNormal;
      } else {
        dir = skNormal;
      }
    }

    try {
      const sketchPlane = primaryFrame
        ? {
            origin: [...primaryFrame.o] as Point,
            normal: frameNormal(primaryFrame),
            xAxis: [primaryFrame.m[0], primaryFrame.m[3], primaryFrame.m[6]] as Point,
          }
        : { origin: [0, 0, 0] as Point, normal: [0, 0, 1] as Point, xAxis: [1, 0, 0] as Point };
      const out = surfaceEmbossOperation({
        id: at,
        brep,
        faces,
        rings,
        mode: mode as SurfaceEmbossMode,
        depth,
        projection: projection as SurfaceEmbossProjection,
        ...(dir ? { direction: dir } : {}),
        ...(tolerance !== undefined ? { tolerance } : {}),
        ...(tangentChain ? { tangentChain: true } : {}),
        ...(projection === 'wrap' && placement.offsetX !== 0 ? { offsetX: placement.offsetX } : {}),
        ...(projection === 'wrap' && placement.offsetY !== 0 ? { offsetY: placement.offsetY } : {}),
        ...(projection === 'wrap' && placement.rotationDeg !== 0 ? { rotationDeg: placement.rotationDeg } : {}),
        sketchPlane,
      });
      return {
        kind: 'solid',
        parts: [{ solid: { kind: 'brep', brep: out.brep }, surfaceEmboss: out.report }],
      };
    } catch (cause) {
      if (cause instanceof SurfaceEmbossError) return fail(cause.refusal, cause.message);
      throw cause;
    }
  };
}
