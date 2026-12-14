// Surface Extrude (layer 3 feature):
// Extrudes any closed or open 2D/3D sketch profile (rectangles, circles, polygons, arcs, NURBS
// curves) along the sketch normal into a strict zero-thickness open sheet B-rep (no end caps),
// supporting One-sided, Symmetric, and Two-sided depths plus optional draft taper.
import { KernelError } from '../core/barocss-error.js';
import { curveDomain, evaluateCurve, validateCurve } from '../core/math.js';
import { add, dist, len, scale, unit } from '../core/vec3.js';
import {
  buildBrep, checkBrep, lineCurve,
  type Brep, type BrepFaceInput,
} from '../brep/brep-core.js';
import {
  normalizeBrepEdgeNames,
  type BrepBodyInput, type BrepEdgeInput, type BrepVertexInput,
} from '../brep/freeform-surface-utils.js';
import { ruledSurface, RuledSurfaceError } from './ruled-surface.js';
import type { ProfileSegmentInput } from './extruded-profile-solid.js';
import type { ThinChainSegmentInput } from './thin-extrude.js';
import type { Curve, Point, XY } from '../types.js';

export type SurfaceExtrudeDirection = 'one' | 'symmetric' | 'two';

export interface SurfaceExtrudeFrame {
  readonly o: Point;
  readonly m: readonly number[];
}

export interface ExtrudeSurfaceSheetOptions {
  readonly id?: string;
  /** 3D base curves forming a connected open chain or closed loop (world coordinates). */
  readonly curves: readonly Curve[];
  /** Extrusion pull direction (typically the sketch plane normal). */
  readonly axis: Point;
  /** Primary extrusion distance in mm (> 0). */
  readonly distance: number;
  /** Extrusion extent mode: one-sided, symmetric about the sketch plane, or two-sided. */
  readonly direction?: SurfaceExtrudeDirection;
  /** Second-side extrusion distance in mm (> 0, used when direction === 'two'). */
  readonly distance2?: number;
  /** Optional draft / taper angle in degrees (-45 to +45, default 0). */
  readonly draftAngle?: number;
  /** Flip primary extrusion direction (applies when direction === 'one'). */
  readonly flip?: boolean;
  readonly tolerance?: number;
}

export interface ExtrudeSurfaceSheetReport {
  readonly faceCount: number;
  readonly edgeCount: number;
  readonly closedLoop: boolean;
  readonly direction: SurfaceExtrudeDirection;
  readonly distance: number;
  readonly distance2: number;
  readonly draftAngle: number;
  readonly maxBoundaryGap: number;
}

export interface ExtrudeSurfaceSheetResult {
  readonly brep: Brep;
  readonly report: ExtrudeSurfaceSheetReport;
}

export class SurfaceExtrudeError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'GEOMETRY', detail: string) {
    super(`surface extrude: ${detail}`, { code: refusal });
    this.name = 'SurfaceExtrudeError';
  }
}

function makeWorldMapper(frame?: SurfaceExtrudeFrame): (p: Point) => Point {
  if (!frame) return p => [p[0], p[1], p[2]];
  const { o, m } = frame;
  return p => [
    o[0] + p[0] * m[0] + p[1] * m[1] + p[2] * m[2],
    o[1] + p[0] * m[3] + p[1] * m[4] + p[2] * m[5],
    o[2] + p[0] * m[6] + p[1] * m[7] + p[2] * m[8],
  ];
}

export function frameNormalOf(frame?: SurfaceExtrudeFrame): Point {
  if (!frame) return [0, 0, 1];
  return unit([frame.m[2], frame.m[5], frame.m[8]]);
}

function buildRationalArc(
  id: string,
  center: XY,
  radius: number,
  a0: number,
  sweep: number,
  toWorld: (p: Point) => Point,
): Curve {
  const spans = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const dTheta = sweep / spans;
  const wMid = Math.cos(dTheta / 2);
  const rMid = radius / wMid;
  const cps: Point[] = [];
  const weights: number[] = [];
  const knots: number[] = [0, 0, 0];

  for (let s = 0; s < spans; s++) {
    const t0 = a0 + s * dTheta;
    const tMid = t0 + dTheta / 2;
    const t1 = a0 + (s + 1) * dTheta;
    if (s === 0) {
      cps.push(toWorld([center[0] + radius * Math.cos(t0), center[1] + radius * Math.sin(t0), 0]));
      weights.push(1);
    }
    cps.push(toWorld([center[0] + rMid * Math.cos(tMid), center[1] + rMid * Math.sin(tMid), 0]));
    weights.push(wMid);
    cps.push(toWorld([center[0] + radius * Math.cos(t1), center[1] + radius * Math.sin(t1), 0]));
    weights.push(1);
    const uEnd = (s + 1) / spans;
    if (s < spans - 1) {
      knots.push(uEnd, uEnd);
    } else {
      knots.push(1, 1, 1);
    }
  }
  const curve: Curve = { kind: 'curve', id, degree: 2, knots, controlPoints: cps, weights };
  validateCurve(curve);
  return curve;
}

function arcSegmentsToCurves(
  idPrefix: string,
  start: XY,
  end: XY,
  center: XY,
  direction: 'ccw' | 'cw',
  toWorld: (p: Point) => Point,
): Curve[] {
  const dx0 = start[0] - center[0], dy0 = start[1] - center[1];
  const radius = Math.hypot(dx0, dy0);
  if (!(radius > 1e-9)) {
    throw new SurfaceExtrudeError('GEOMETRY', 'arc segment has zero radius');
  }
  const a0 = Math.atan2(dy0, dx0);
  const fullCircle = Math.hypot(end[0] - start[0], end[1] - start[1]) <= 1e-9 * Math.max(1, radius);
  if (fullCircle) {
    const half = direction === 'ccw' ? Math.PI : -Math.PI;
    return [
      buildRationalArc(`${idPrefix}_a`, center, radius, a0, half, toWorld),
      buildRationalArc(`${idPrefix}_b`, center, radius, a0 + half, half, toWorld),
    ];
  }
  const a1 = Math.atan2(end[1] - center[1], end[0] - center[0]);
  let sweep = direction === 'ccw' ? a1 - a0 : a0 - a1;
  while (sweep <= 1e-9) sweep += 2 * Math.PI;
  while (sweep > 2 * Math.PI + 1e-9) sweep -= 2 * Math.PI;
  const signedSweep = direction === 'ccw' ? sweep : -sweep;
  if (Math.abs(signedSweep) > Math.PI + 1e-6) {
    const half = signedSweep / 2;
    return [
      buildRationalArc(`${idPrefix}_a`, center, radius, a0, half, toWorld),
      buildRationalArc(`${idPrefix}_b`, center, radius, a0 + half, half, toWorld),
    ];
  }
  return [buildRationalArc(idPrefix, center, radius, a0, signedSweep, toWorld)];
}

/** Converts a sketch result (closed outer loop, openChain, or openCurves) into 3D world NURBS curves. */
export function sketchToWorldCurves(
  id: string,
  sketch: {
    readonly outer: readonly ProfileSegmentInput[];
    readonly openChain?: readonly ThinChainSegmentInput[];
    readonly openCurves?: readonly Curve[];
    readonly frame?: SurfaceExtrudeFrame;
  },
): Curve[] {
  const toWorld = makeWorldMapper(sketch.frame);
  if (sketch.openCurves && sketch.openCurves.length > 0) {
    return sketch.openCurves.map((c, idx) => {
      const curve: Curve = {
        ...c,
        id: `${id}_c${idx}`,
        controlPoints: c.controlPoints.map(p => toWorld(p)),
      };
      validateCurve(curve);
      return curve;
    });
  }
  if (sketch.openChain && sketch.openChain.length > 0) {
    const curves: Curve[] = [];
    const chain = sketch.openChain;
    for (let idx = 0; idx < chain.length; idx++) {
      const seg = chain[idx];
      const nextStart = (): XY | undefined => {
        const nxt = chain[idx + 1];
        return nxt && 'start' in nxt ? nxt.start : undefined;
      };
      if (seg.kind === 'line') {
        const endPt = seg.end ?? nextStart();
        if (!endPt) throw new SurfaceExtrudeError('INPUT', `open chain line segment ${idx} missing end point`);
        curves.push(lineCurve(`${id}_c${idx}`, toWorld([seg.start[0], seg.start[1], 0]), toWorld([endPt[0], endPt[1], 0])));
      } else if (seg.kind === 'arc') {
        const endPt = seg.end ?? nextStart();
        if (!endPt) throw new SurfaceExtrudeError('INPUT', `open chain arc segment ${idx} missing end point`);
        curves.push(...arcSegmentsToCurves(`${id}_c${idx}`, seg.start, endPt, seg.center, seg.direction, toWorld));
      } else if (seg.kind === 'nurbs') {
        const cps = seg.controlPoints.map(p => toWorld([p[0], p[1], 0]));
        const weights = seg.weights ? [...seg.weights] : cps.map(() => 1);
        const curve: Curve = { kind: 'curve', id: `${id}_c${idx}`, degree: seg.degree, knots: [...seg.knots], controlPoints: cps, weights };
        validateCurve(curve);
        curves.push(curve);
      } else if (seg.kind === 'spline') {
        const curve: Curve = {
          ...seg.curve,
          id: `${id}_c${idx}`,
          controlPoints: seg.curve.controlPoints.map(p => toWorld(p)),
        };
        validateCurve(curve);
        curves.push(curve);
      }
    }
    return curves;
  }
  if (sketch.outer && sketch.outer.length > 0) {
    const n = sketch.outer.length;
    const curves: Curve[] = [];
    for (let i = 0; i < n; i++) {
      const seg = sketch.outer[i];
      const end = sketch.outer[(i + 1) % n].start;
      if (seg.kind === 'line') {
        curves.push(lineCurve(`${id}_c${i}`, toWorld([seg.start[0], seg.start[1], 0]), toWorld([end[0], end[1], 0])));
      } else if (seg.kind === 'arc') {
        curves.push(...arcSegmentsToCurves(`${id}_c${i}`, seg.start, end, seg.center, seg.direction, toWorld));
      } else if (seg.kind === 'nurbs') {
        const cps = seg.controlPoints.map(p => toWorld([p[0], p[1], 0]));
        const weights = seg.weights ? [...seg.weights] : cps.map(() => 1);
        const curve: Curve = { kind: 'curve', id: `${id}_c${i}`, degree: seg.degree, knots: [...seg.knots], controlPoints: cps, weights };
        validateCurve(curve);
        curves.push(curve);
      }
    }
    return curves;
  }
  throw new SurfaceExtrudeError('INPUT', 'sketch has no profile curves to extrude');
}

function translateCurve(curve: Curve, delta: Point): Curve {
  if (Math.abs(delta[0]) <= 1e-12 && Math.abs(delta[1]) <= 1e-12 && Math.abs(delta[2]) <= 1e-12) return curve;
  return {
    ...curve,
    controlPoints: curve.controlPoints.map(p => add(p, delta)),
  };
}

/**
 * Stitch two draft-extruded ruled-surface halves (`pos` along +axis and `neg` along -axis)
 * cleanly along their shared sketch boundary curves on Z=0 into one strict manifold open sheet.
 */
function stitchBiDirectionalDraftSheet(
  id: string,
  posBrep: Brep,
  negBrep: Brep,
  tol: number,
): Brep {
  const weldTol = Math.max(tol * 20, 1e-4);
  const vertices: BrepVertexInput[] = posBrep.vertices.map(v => ({
    id: v.id,
    point: [v.point[0], v.point[1], v.point[2]] as Point,
    tolerance: v.tolerance,
  }));
  const edges: BrepEdgeInput[] = posBrep.edges.map(e => ({
    id: e.id,
    ...(e.name ? { name: e.name } : {}),
    curve: e.curve,
    vertices: [e.vertices[0], e.vertices[1]],
    tolerance: e.tolerance,
  }));

  // Map neg vertices onto existing pos vertices when coincident (shared sketch boundary), else add new vertices.
  const negVertMap = new Map<string, string>();
  for (const nv of negBrep.vertices) {
    let matchedId: string | null = null;
    for (const pv of posBrep.vertices) {
      if (dist(nv.point, pv.point) <= weldTol) {
        matchedId = pv.id;
        break;
      }
    }
    if (matchedId) {
      negVertMap.set(nv.id, matchedId);
    } else {
      const nid = `${id}_neg_${nv.id}`;
      negVertMap.set(nv.id, nid);
      vertices.push({
        id: nid,
        point: [nv.point[0], nv.point[1], nv.point[2]] as Point,
        tolerance: nv.tolerance,
      });
    }
  }

  // Index pos edges by unordered vertex pair + curve midpoint to weld shared sketch base edges cleanly.
  const edgeMidpoint = (c: Curve): Point => {
    const [t0, t1] = curveDomain(c);
    return evaluateCurve(c, (t0 + t1) * 0.5);
  };
  const posEdgeEntries = posBrep.edges.map(e => ({
    id: e.id,
    v0: e.vertices[0],
    v1: e.vertices[1],
    mid: edgeMidpoint(e.curve),
  }));

  const negEdgeMap = new Map<string, { edgeId: string; flipSense: boolean }>();
  for (const ne of negBrep.edges) {
    const mv0 = negVertMap.get(ne.vertices[0])!;
    const mv1 = negVertMap.get(ne.vertices[1])!;
    const nMid = edgeMidpoint(ne.curve);
    let matched: { edgeId: string; flipSense: boolean } | null = null;
    for (const pe of posEdgeEntries) {
      if (pe.v0 === mv0 && pe.v1 === mv1 && dist(pe.mid, nMid) <= weldTol * 2) {
        matched = { edgeId: pe.id, flipSense: false };
        break;
      }
      if (pe.v0 === mv1 && pe.v1 === mv0 && dist(pe.mid, nMid) <= weldTol * 2) {
        matched = { edgeId: pe.id, flipSense: true };
        break;
      }
    }
    if (matched) {
      negEdgeMap.set(ne.id, matched);
    } else {
      const eid = `${id}_neg_${ne.id}`;
      negEdgeMap.set(ne.id, { edgeId: eid, flipSense: false });
      edges.push({
        id: eid,
        curve: { ...ne.curve, id: eid },
        vertices: [mv0, mv1],
        tolerance: ne.tolerance,
      });
    }
  }

  const posLoopById = new Map(posBrep.loops.map(l => [l.id, l]));
  const posCeById = new Map(posBrep.coedges.map(c => [c.id, c]));
  const faces: BrepFaceInput[] = posBrep.faces.map((f, idx) => ({
    id: `${id}_f${idx}`,
    name: `${id}.face${idx}`,
    surface: f.surface,
    sense: f.sense,
    loops: f.loops.map(lid => {
      const lp = posLoopById.get(lid)!;
      return {
        kind: lp.kind,
        uses: lp.coedges.map(cid => {
          const ce = posCeById.get(cid)!;
          return { edge: ce.edge, sense: ce.sense };
        }),
      };
    }),
  }));

  // Flip neg faces' orientation so outward normals match pos across the shared sketch crease
  // and shared Z=0 base edges receive strictly opposite twin coedge senses.
  const negLoopById = new Map(negBrep.loops.map(l => [l.id, l]));
  const negCeById = new Map(negBrep.coedges.map(c => [c.id, c]));
  for (let fi = 0; fi < negBrep.faces.length; fi++) {
    const f = negBrep.faces[fi];
    const faceIdx = faces.length;
    faces.push({
      id: `${id}_f${faceIdx}`,
      name: `${id}.face${faceIdx}`,
      surface: f.surface,
      sense: f.sense === 'forward' ? 'reversed' : 'forward',
      loops: f.loops.map(lid => {
        const lp = negLoopById.get(lid)!;
        return {
          kind: lp.kind,
          uses: [...lp.coedges].reverse().map(cid => {
            const ce = negCeById.get(cid)!;
            const mapped = negEdgeMap.get(ce.edge)!;
            const flipped: 'forward' | 'reversed' = ce.sense === 'forward' ? 'reversed' : 'forward';
            const finalSense: 'forward' | 'reversed' = mapped.flipSense
              ? (flipped === 'forward' ? 'reversed' : 'forward')
              : flipped;
            return { edge: mapped.edgeId, sense: finalSense };
          }),
        };
      }),
    });
  }

  // Partition into edge-connected open shells (normally 1 single connected shell stitched along Z=0).
  const edgeToFaces = new Map<string, number[]>();
  faces.forEach((f, idx) => {
    for (const lp of f.loops) {
      for (const u of lp.uses) {
        const list = edgeToFaces.get(u.edge);
        if (list) list.push(idx);
        else edgeToFaces.set(u.edge, [idx]);
      }
    }
  });
  const visited = new Uint8Array(faces.length);
  const shells: BrepBodyInput['shells'][number][] = [];
  for (let start = 0; start < faces.length; start++) {
    if (visited[start]) continue;
    const comp: BrepFaceInput[] = [];
    const queue = [start];
    visited[start] = 1;
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      comp.push(faces[cur]);
      for (const lp of faces[cur].loops) {
        for (const u of lp.uses) {
          for (const nb of edgeToFaces.get(u.edge) ?? []) {
            if (!visited[nb]) {
              visited[nb] = 1;
              queue.push(nb);
            }
          }
        }
      }
    }
    shells.push({
      id: shells.length === 0 ? `${id}_shell` : `${id}_shell_${shells.length}`,
      closed: false,
      faces: comp,
    });
  }

  const brep = buildBrep({
    source: { family: 'surface-extrude', id },
    vertices,
    edges,
    bodies: [{ id: `${id}_sheet`, kind: 'sheet', shells }],
    tolerance: tol,
  });
  normalizeBrepEdgeNames(brep);

  const strict = checkBrep(brep, { strict: true });
  if (!strict.valid) {
    throw new SurfaceExtrudeError('GEOMETRY', `bi-directional drafted surface extrude failed strict B-rep validation: ${strict.issues[0]}`);
  }
  return brep;
}

/**
 * Extrudes an open or closed chain of 3D curves along `axis` into a strict zero-thickness open sheet B-rep.
 */
export function extrudeSurfaceSheet(options: ExtrudeSurfaceSheetOptions): ExtrudeSurfaceSheetResult {
  const id = options.id ?? 'surface_extrude';
  const distance = options.distance;
  if (!Number.isFinite(distance) || !(distance > 1e-6)) {
    throw new SurfaceExtrudeError('PARAMETER', `distance must be positive (got ${distance})`);
  }
  const direction: SurfaceExtrudeDirection = options.direction ?? 'one';
  if (direction !== 'one' && direction !== 'symmetric' && direction !== 'two') {
    throw new SurfaceExtrudeError('INPUT', `direction must be one, symmetric, or two (got ${String(direction)})`);
  }
  const distance2 = direction === 'two' ? (options.distance2 ?? distance) : direction === 'symmetric' ? distance / 2 : 0;
  if (direction === 'two' && (!Number.isFinite(distance2) || !(distance2 > 1e-6))) {
    throw new SurfaceExtrudeError('PARAMETER', `distance2 must be positive for two-sided surface extrude (got ${distance2})`);
  }
  const draftAngle = options.draftAngle ?? 0;
  if (!Number.isFinite(draftAngle) || Math.abs(draftAngle) > 45) {
    throw new SurfaceExtrudeError('PARAMETER', `draftAngle must lie between -45° and 45° (got ${draftAngle}°)`);
  }
  if (!options.curves.length) {
    throw new SurfaceExtrudeError('INPUT', 'at least one base curve is required');
  }
  if (!(len(options.axis) > 1e-9)) {
    throw new SurfaceExtrudeError('PARAMETER', 'extrusion axis must be non-zero');
  }

  const baseAxis = unit(options.axis);
  const flip = options.flip === true;
  const cosDraft = Math.cos((draftAngle * Math.PI) / 180);

  // For symmetric or two-sided extrusions WITH draft, extrude outward/inward from the anchored
  // sketch plane in BOTH +baseAxis and -baseAxis directions and stitch along the shared sketch (#3749).
  if (Math.abs(draftAngle) > 1e-9 && (direction === 'symmetric' || direction === 'two')) {
    const posDist = direction === 'symmetric' ? distance / 2 : distance;
    const negDist = direction === 'symmetric' ? distance / 2 : distance2;
    try {
      const posOut = ruledSurface({
        id: `${id}_pos`,
        curves: options.curves,
        referenceNormal: baseAxis,
        directionMode: 'direction',
        direction: baseAxis,
        length: posDist / cosDraft,
        draftAngle,
        cornerMode: 'miter',
        tolerance: options.tolerance,
      });
      const negOut = ruledSurface({
        id: `${id}_neg`,
        curves: options.curves,
        referenceNormal: baseAxis,
        directionMode: 'direction',
        direction: scale(baseAxis, -1),
        length: negDist / cosDraft,
        // Negating draftAngle compensates for cross(T, -baseAxis) = -cross(T, baseAxis) so both halves taper identically!
        draftAngle: -draftAngle,
        cornerMode: 'miter',
        tolerance: options.tolerance,
      });
      const tol = options.tolerance ?? Math.max(posOut.brep.vertices[0]?.tolerance ?? 1e-5, negOut.brep.vertices[0]?.tolerance ?? 1e-5);
      const stitched = stitchBiDirectionalDraftSheet(id, posOut.brep, negOut.brep, tol);
      return {
        brep: stitched,
        report: {
          faceCount: stitched.faces.length,
          edgeCount: stitched.edges.length,
          closedLoop: posOut.report.closedLoop,
          direction,
          distance,
          distance2: direction === 'two' ? distance2 : 0,
          draftAngle,
          maxBoundaryGap: Math.max(posOut.report.maxBoundaryGap, negOut.report.maxBoundaryGap),
        },
      };
    } catch (cause) {
      if (cause instanceof RuledSurfaceError) {
        throw new SurfaceExtrudeError(cause.refusal, cause.message.replace(/^ruled surface:\s*/, ''));
      }
      throw cause;
    }
  }

  let sweepDir: Point;
  let startShift: Point;
  let totalLength: number;

  if (direction === 'one') {
    sweepDir = flip ? scale(baseAxis, -1) : baseAxis;
    startShift = [0, 0, 0];
    totalLength = Math.abs(draftAngle) > 1e-9 ? distance / cosDraft : distance;
  } else if (direction === 'symmetric') {
    sweepDir = baseAxis;
    startShift = scale(baseAxis, -distance / 2);
    totalLength = distance;
  } else {
    sweepDir = baseAxis;
    startShift = scale(baseAxis, -distance2);
    totalLength = distance + distance2;
  }

  const shiftedCurves = options.curves.map(c => translateCurve(c, startShift));
  try {
    const out = ruledSurface({
      id,
      curves: shiftedCurves,
      referenceNormal: sweepDir,
      directionMode: 'direction',
      direction: sweepDir,
      length: totalLength,
      draftAngle,
      cornerMode: 'miter',
      tolerance: options.tolerance,
    });
    return {
      brep: out.brep,
      report: {
        faceCount: out.report.faceCount,
        edgeCount: out.report.edgeCount,
        closedLoop: out.report.closedLoop,
        direction,
        distance,
        distance2: direction === 'two' ? distance2 : 0,
        draftAngle,
        maxBoundaryGap: out.report.maxBoundaryGap,
      },
    };
  } catch (cause) {
    if (cause instanceof RuledSurfaceError) {
      throw new SurfaceExtrudeError(cause.refusal, cause.message.replace(/^ruled surface:\s*/, ''));
    }
    throw cause;
  }
}
