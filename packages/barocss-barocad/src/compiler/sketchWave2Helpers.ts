import {
  type DocPlane,
  type LoopSegment,
  type ModelNode,
  type SketchNode,
} from '@barocss/cad-model/doc';
import { partBreps } from '@barocss/cad-model/engine';
import {
  applyAnalyticCornerFillet,
  applyCornerSmoothingG2,
  chamferCorner,
  curveRegionsToSketchNode,
  evaluateCurve,
  extractMinimalCurveRegions,
  importSvgToSketchNode,
  locateInRegion,
  mergeCurveRegions,
  project3DFaceToSketch,
  regionInteriorPoint,
  type CurveSegment2,
  type SketchPlane,
  type SketchShape,
} from '@barocss/cad-model/sketch';
import { layoutVectorTextStrokes } from '../glyphs.js';
import {
  assertAllowedKvKeys,
  evalLengthExpr,
  evalScalarExpr,
  parseKvArgs,
  parseQuotedString,
  splitTopLevelCommas,
} from './parseHelpers.js';
import { applyCurveChainCommand, flushCurveChainSketch, isCurveChainSketchCommand } from './sketchCurveChain.js';
import {
  buildHoleLoopFromShape,
  buildOffsetShape,
  shapeToSketchNode,
  sketchNodeToClosedLoopSegments,
  sketchNodeToOffsettableShape,
  validateNewHolesAgainstSketch,
  type Wave1SketchHost,
} from './sketchWave1Shapes.js';
import type { BodyRecord, SketchRecord, SliceEvaluatorContext } from './types.js';

const VALID_SMOOTH_KEYS: ReadonlySet<string> = new Set(['r', 'radius', 'g2', 'continuity']);
const VALID_FILLET_KEYS: ReadonlySet<string> = new Set(['v', 'r', 'radius']);
const VALID_CHAMFER_KEYS: ReadonlySet<string> = new Set(['v', 'd', 'd1', 'd2']);
const VALID_PROJECT_KEYS: ReadonlySet<string> = new Set(['face', 'offset']);
const VALID_TEXT_KEYS: ReadonlySet<string> = new Set(['size', 'cx', 'cy']);
const VALID_SVG_KEYS: ReadonlySet<string> = new Set(['scale', 'cx', 'cy']);

function ensureClosedLoopSketch(
  activeSketch: Wave1SketchHost,
  sketches: Map<string, SketchRecord>,
  failedSketches: Set<string>,
  errors: string[],
  opName: string,
): SketchRecord {
  if (activeSketch.curveChain) {
    const c = activeSketch.curveChain;
    const endsMeet = c.segments.length > 0 && Math.hypot(c.cursor[0] - c.start[0], c.cursor[1] - c.start[1]) <= 1e-5;
    if (!c.closed && !endsMeet) {
      throw new Error(`Close the curve chain with "close" before applying "${opName}"`);
    }
    flushCurveChainSketch(activeSketch, sketches, failedSketches, errors);
  }
  const sk = sketches.get(activeSketch.id);
  if (!sk) {
    throw new Error(`${opName} requires a closed outer sketch profile first`);
  }
  if (
    sk.isPath ||
    (sk.profileNode.profile === 'polygon' && sk.profileNode.closed === false) ||
    (sk.profileNode.profile === 'loop' && sk.profileNode.closed === false)
  ) {
    throw new Error(`${opName} requires a closed sketch profile`);
  }
  return sk;
}

function toSketchPolygon(profileNode: Extract<ModelNode, { kind: 'sketch' }>): Extract<SketchShape, { kind: 'polygon' }> {
  const shape = sketchNodeToOffsettableShape(profileNode);
  if (shape.kind === 'polygon') return shape;
  if (shape.kind === 'rectangle') {
    const x0 = Math.min(shape.a[0], shape.b[0]);
    const y0 = Math.min(shape.a[1], shape.b[1]);
    const x1 = Math.max(shape.a[0], shape.b[0]);
    const y1 = Math.max(shape.a[1], shape.b[1]);
    return { kind: 'polygon', points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], closed: true };
  }
  throw new Error('This corner operation supports rect, ngon, polygon, and line/arc/bezier loops');
}

function parseVertexIndices(raw: string, env: Readonly<Record<string, number>>, count: number): number[] {
  const trimmed = raw.trim();
  const list = trimmed.startsWith('[') && trimmed.endsWith(']')
    ? splitTopLevelCommas(trimmed.slice(1, -1))
    : [trimmed];
  const out: number[] = [];
  const seen = new Set<number>();
  for (const tok of list) {
    const val = evalScalarExpr(tok.trim(), env, 'vertex index');
    const idx = Math.round(val);
    if (!Number.isFinite(val) || Math.abs(val - idx) > 1e-6 || idx < 0 || idx >= count) {
      throw new Error(`Vertex index "${tok.trim()}" out of range (expected integer 0..${count - 1})`);
    }
    if (!seen.has(idx)) {
      seen.add(idx);
      out.push(idx);
    }
  }
  if (out.length === 0) throw new Error('Vertex index list must not be empty');
  return out;
}

function loopSegmentsToCurveSegments(segs: readonly LoopSegment[], tagPrefix: string): CurveSegment2[] {
  const out: CurveSegment2[] = [];
  const n = segs.length;
  for (let i = 0; i < n; i++) {
    const s = segs[i];
    const next = segs[(i + 1) % n];
    const tag = `${tagPrefix}${i}`;
    if (s.kind === 'line') {
      const end = s.end ?? next.start;
      const a: [number, number] = [Number(s.start[0]), Number(s.start[1])];
      const b: [number, number] = [Number(end[0]), Number(end[1])];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-9) {
        out.push({ kind: 'line', a, b, tag });
      }
    } else if (s.kind === 'arc') {
      const cx = Number(s.center[0]);
      const cy = Number(s.center[1]);
      const sx = Number(s.start[0]);
      const sy = Number(s.start[1]);
      const r = Math.hypot(sx - cx, sy - cy);
      if (!(r > 1e-9)) continue;
      if (n === 1) {
        out.push({ kind: 'arc', c: [cx, cy], r, t0: 0, sweep: Math.PI, tag: `${tag}_a` });
        out.push({ kind: 'arc', c: [cx, cy], r, t0: Math.PI, sweep: Math.PI, tag: `${tag}_b` });
      } else {
        const end = s.end ?? next.start;
        const t0 = Math.atan2(sy - cy, sx - cx);
        const t1 = Math.atan2(Number(end[1]) - cy, Number(end[0]) - cx);
        const twoPi = Math.PI * 2;
        const sweep = s.direction === 'cw'
          ? -(((t0 - t1) % twoPi + twoPi) % twoPi)
          : (((t1 - t0) % twoPi + twoPi) % twoPi);
        if (Math.abs(sweep) > 1e-9) {
          out.push({ kind: 'arc', c: [cx, cy], r, t0, sweep, tag });
        }
      }
    } else if (s.kind === 'nurbs') {
      const cps = s.controlPoints.map((p) => [Number(p[0]), Number(p[1])] as const);
      const weights = s.weights ? [...s.weights] : cps.map(() => 1);
      const nurbs = { degree: s.degree, knots: [...s.knots], controlPoints: cps, weights };
      const uMin = s.knots[s.degree] ?? 0;
      const uMax = s.knots[s.controlPoints.length] ?? 1;
      out.push({
        kind: 'curve',
        f: (t: number) => {
          const u = uMin + (uMax - uMin) * t;
          const ev = evaluateCurve(
            { kind: 'curve', id: tag, degree: s.degree, knots: nurbs.knots, controlPoints: cps.map(([x, y]) => [x, y, 0]), weights },
            u,
          );
          return [ev[0], ev[1]];
        },
        t0: 0,
        t1: 1,
        nurbs,
        tag,
      });
    }
  }
  return out;
}

function booleanLoopPair(
  segsA: readonly LoopSegment[],
  holesA: readonly (readonly LoopSegment[])[],
  segsB: readonly LoopSegment[],
  op: 'union' | 'subtract',
  plane: DocPlane,
): Extract<ModelNode, { kind: 'sketch' }> {
  const cA: CurveSegment2[] = [
    ...loopSegmentsToCurveSegments(segsA, 'a'),
    ...holesA.flatMap((h, i) => loopSegmentsToCurveSegments(h, `ah${i}_`)),
  ];
  const cB: CurveSegment2[] = loopSegmentsToCurveSegments(segsB, 'b');
  const regsA = extractMinimalCurveRegions(cA);
  const regsB = extractMinimalCurveRegions(cB);
  if (regsA.length === 0 || regsB.length === 0) {
    throw new Error(`${op}_2d requires two valid closed regions with positive area`);
  }
  const allRegs = extractMinimalCurveRegions([...cA, ...cB]);
  const kept = allRegs.filter((r) => {
    const pt = regionInteriorPoint(r);
    if (!pt) return false;
    const inA = regsA.some((ra) => locateInRegion(pt, ra, 1e-5) === 'in');
    const inB = regsB.some((rb) => locateInRegion(pt, rb, 1e-5) === 'in');
    return op === 'union' ? (inA || inB) : (inA && !inB);
  });
  if (kept.length === 0) {
    throw new Error(`${op}_2d produced an empty sketch region`);
  }
  const merged = mergeCurveRegions(kept);
  const node = curveRegionsToSketchNode(merged);
  if (!node) throw new Error(`${op}_2d failed to build output sketch loop`);
  return { ...node, plane } as Extract<ModelNode, { kind: 'sketch' }>;
}

function makeClosedLoopFromPoints(pts: readonly (readonly [number, number])[]): LoopSegment[] {
  const out: LoopSegment[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-7) {
      out.push({ kind: 'line', start: [a[0], a[1]], end: [b[0], b[1]] });
    }
  }
  return out;
}

function pointInSimplePoly2D(
  pt: readonly [number, number],
  poly: readonly (readonly [number, number])[],
): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    if ((yi > pt[1]) !== (yj > pt[1])) {
      const xHit = xi + ((pt[1] - yi) * (xj - xi)) / (yj - yi);
      if (pt[0] < xHit) inside = !inside;
    }
  }
  return inside;
}

function buildTextSketchNode(
  label: string,
  size: number,
  cx: number,
  cy: number,
  plane: DocPlane,
): Extract<ModelNode, { kind: 'sketch' }> {
  const strokes = layoutVectorTextStrokes(label, size, [cx, cy]);
  if (strokes.length === 0) throw new Error(`text "${label}" produced no vector glyph contours`);
  const segs: CurveSegment2[] = [];
  const strokePolys: {
    outer: readonly (readonly [number, number])[];
    holes?: readonly (readonly (readonly [number, number])[])[];
  }[] = [];
  for (let i = 0; i < strokes.length; i++) {
    const st = strokes[i];
    const pts: readonly (readonly [number, number])[] = st.kind === 'rect'
      ? [
          [st.min[0], st.min[1]],
          [st.max[0], st.min[1]],
          [st.max[0], st.max[1]],
          [st.min[0], st.max[1]],
        ]
      : st.points;
    const holes = st.kind === 'poly' ? st.holes : undefined;
    strokePolys.push({ outer: pts, holes });
    segs.push(...loopSegmentsToCurveSegments(makeClosedLoopFromPoints(pts), `g${i}_`));
    if (holes) {
      for (let hi = 0; hi < holes.length; hi++) {
        segs.push(...loopSegmentsToCurveSegments(makeClosedLoopFromPoints(holes[hi]), `g${i}h${hi}_`));
      }
    }
  }
  const allRegions = extractMinimalCurveRegions(segs);
  // Keep only minimal regions covered by at least one glyph stroke so enclosed counter holes (O, 8, A, B, D, P, Q, R, 0, 4, 6, 9, ...) stay open.
  const regions = allRegions.filter((r) => {
    const pt = regionInteriorPoint(r);
    return pt !== null && strokePolys.some(
      (poly) => pointInSimplePoly2D(pt, poly.outer) && !(poly.holes?.some((h) => pointInSimplePoly2D(pt, h))),
    );
  });
  if (regions.length === 0) throw new Error(`text "${label}" failed to extract closed glyph regions`);
  const merged = mergeCurveRegions(regions);
  const node = curveRegionsToSketchNode(merged);
  if (!node) throw new Error(`text "${label}" produced empty sketch geometry`);
  return { ...node, plane } as Extract<ModelNode, { kind: 'sketch' }>;
}

function transformLoopSegment2D(seg: LoopSegment, scale: number, dx: number, dy: number): LoopSegment {
  const tx = (p: readonly [unknown, unknown]): [number, number] => [Number(p[0]) * scale + dx, Number(p[1]) * scale + dy];
  if (seg.kind === 'line') {
    return { kind: 'line', start: tx(seg.start), ...(seg.end ? { end: tx(seg.end) } : {}) };
  }
  if (seg.kind === 'arc') {
    return { kind: 'arc', start: tx(seg.start), ...(seg.end ? { end: tx(seg.end) } : {}), center: tx(seg.center), direction: seg.direction };
  }
  return {
    kind: 'nurbs',
    start: tx(seg.start),
    degree: seg.degree,
    knots: [...seg.knots],
    controlPoints: seg.controlPoints.map((cp) => tx(cp)),
    ...(seg.weights ? { weights: [...seg.weights] } : {}),
  };
}

function buildProjectedFaceSketch(
  faceRef: string,
  offsetDist: number | undefined,
  plane: DocPlane,
  sliceCtx: SliceEvaluatorContext,
  localBodies: ReadonlyMap<string, BodyRecord>,
  emittedBodies: ReadonlyMap<string, BodyRecord>,
): Extract<ModelNode, { kind: 'sketch' }> {
  let bodyId = '';
  let faceSel = '';
  let rec: BodyRecord | undefined;
  let searchFrom = faceRef.length - 1;
  while (searchFrom > 0) {
    const dotIdx = faceRef.lastIndexOf('.', searchFrom);
    if (dotIdx <= 0) break;
    if (dotIdx < faceRef.length - 1) {
      const candBody = faceRef.slice(0, dotIdx);
      const candRec = localBodies.get(candBody) ?? emittedBodies.get(candBody);
      if (candRec) {
        bodyId = candBody;
        faceSel = faceRef.slice(dotIdx + 1);
        rec = candRec;
        break;
      }
      if (!bodyId) {
        bodyId = candBody;
        faceSel = faceRef.slice(dotIdx + 1);
      }
    }
    searchFrom = dotIdx - 1;
  }
  if (!bodyId || !faceSel) {
    throw new Error(`Invalid project face="${faceRef}" (expected <bodyId>.<top|bottom|front|back|left|right|faceName>)`);
  }
  if (!rec) throw new Error(`project: unknown body "${bodyId}"`);

  let brep = sliceCtx.getTargetBrep?.(rec.nodeIdx, (rec.side ?? 'solid') as 'solid');
  if (!brep) {
    const { subDoc, targetKey } = sliceCtx.buildNodeSliceDoc([rec.nodeIdx]);
    const breps = partBreps(subDoc);
    const entry = breps.find((e) => e.key === targetKey) ?? breps.at(-1);
    if (!entry) throw new Error(`project: body "${bodyId}" has no evaluated B-Rep`);
    brep = entry.brep;
  }
  const loopById = new Map(brep.loops.map((l) => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map((c) => [c.id, c]));
  const edgeById = new Map(brep.edges.map((e) => [e.id, e]));
  const vertexById = new Map(brep.vertices.map((v) => [v.id, v]));

  const dirMap: Readonly<Record<string, readonly [number, number, number]>> = {
    top: [0, 0, 1], bottom: [0, 0, -1], front: [1, 0, 0], back: [-1, 0, 0], left: [0, 1, 0], right: [0, -1, 0],
  };
  let face = brep.faces.find((f) => f.name === faceSel);
  if (!face && dirMap[faceSel.toLowerCase()]) {
    const targetDir = dirMap[faceSel.toLowerCase()];
    let bestScore = -Infinity;
    for (const f of brep.faces) {
      if (f.analytic?.kind !== 'plane') continue;
      const s = f.sense === 'reversed' ? -1 : 1;
      const fn = [f.analytic.normal[0] * s, f.analytic.normal[1] * s, f.analytic.normal[2] * s];
      const align = fn[0] * targetDir[0] + fn[1] * targetDir[1] + fn[2] * targetDir[2];
      if (align < 0.99) continue;
      const org = f.analytic.origin;
      const score = org[0] * targetDir[0] + org[1] * targetDir[1] + org[2] * targetDir[2];
      if (score > bestScore) { bestScore = score; face = f; }
    }
  }
  if (!face) throw new Error(`project: face "${faceSel}" not found on body "${bodyId}"`);
  if (face.analytic?.kind !== 'plane') {
    throw new Error(`project: face "${faceRef}" is not planar (kind=${face.analytic?.kind ?? 'nurbs'})`);
  }

  const faceSense = face.sense === 'reversed' ? -1 : 1;
  const fNormal: [number, number, number] = [
    face.analytic.normal[0] * faceSense,
    face.analytic.normal[1] * faceSense,
    face.analytic.normal[2] * faceSense,
  ];
  const loops3d: [number, number, number][][] = [];
  for (const lid of face.loops) {
    const loop = loopById.get(lid);
    if (!loop) continue;
    const pts: [number, number, number][] = [];
    for (const cid of loop.coedges) {
      const ce = coedgeById.get(cid);
      const edge = ce ? edgeById.get(ce.edge) : undefined;
      if (!edge) continue;
      const isRev = ce!.sense === 'reversed';
      const v0 = vertexById.get(isRev ? edge.vertices[1] : edge.vertices[0]);
      if (edge.curve && edge.curve.degree >= 2) {
        const steps = 16;
        const u0 = edge.curve.knots[edge.curve.degree] ?? 0;
        const u1 = edge.curve.knots[edge.curve.controlPoints.length] ?? 1;
        for (let k = 0; k < steps; k++) {
          const frac = isRev ? 1 - k / steps : k / steps;
          const p = evaluateCurve(edge.curve, u0 + (u1 - u0) * frac);
          pts.push([p[0], p[1], p[2]]);
        }
      } else if (v0) {
        pts.push([v0.point[0], v0.point[1], v0.point[2]]);
      }
    }
    if (pts.length >= 3) loops3d.push(pts);
  }
  if (loops3d.length === 0) throw new Error(`project: face "${faceRef}" produced no valid closed boundary loops`);

  const sketchPlane: SketchPlane = {
    origin: [Number(plane.origin[0]), Number(plane.origin[1]), Number(plane.origin[2])],
    normal: [Number(plane.normal[0]), Number(plane.normal[1]), Number(plane.normal[2])],
    xAxis: [Number(plane.xAxis[0]), Number(plane.xAxis[1]), Number(plane.xAxis[2])],
  };
  const proj = project3DFaceToSketch(
    { outerLoop: loops3d[0], innerLoops: loops3d.slice(1), normal: fNormal },
    sketchPlane,
  );
  if (proj.shapes.length === 0) {
    throw new Error(`project: face "${faceRef}" projects degenerately onto sketch plane`);
  }
  let outerNode = shapeToSketchNode(proj.shapes[0], plane);
  if (offsetDist !== undefined && Math.abs(offsetDist) > 1e-9) {
    outerNode = shapeToSketchNode(buildOffsetShape(outerNode, offsetDist, 'round', 'project offset'), plane);
  }
  const holeLoops: LoopSegment[][] = [];
  for (const hs of proj.shapes.slice(1)) {
    holeLoops.push(sketchNodeToClosedLoopSegments(shapeToSketchNode(hs, plane)));
  }
  // Ensure projected plane matches caller sketch plane verbatim.
  if (holeLoops.length === 0) return outerNode;
  const outerSegs = sketchNodeToClosedLoopSegments(outerNode);
  return { kind: 'sketch', profile: 'loop', segments: outerSegs, holes: holeLoops, plane };
}

export function flushPendingRegionChain(
  activeSketch: Wave1SketchHost | null,
  sketches: Map<string, SketchRecord>,
  failedSketches: Set<string>,
  errors: string[],
): void {
  if (!activeSketch?.regionChain) return;
  const rc = activeSketch.regionChain;
  activeSketch.regionChain = undefined;
  if (failedSketches.has(activeSketch.id)) return;
  const chain = rc.host.curveChain;
  rc.host.curveChain = undefined;
  if (!chain || chain.segments.length === 0) {
    errors.push(`Sketch "${activeSketch.id}" region: block requires at least one segment after move`);
    failedSketches.add(activeSketch.id);
    return;
  }
  const sk = sketches.get(activeSketch.id);
  const isClosed = chain.closed || Math.hypot(chain.cursor[0] - chain.start[0], chain.cursor[1] - chain.start[1]) <= 1e-5;
  if (!isClosed) {
    errors.push(`Sketch "${activeSketch.id}" region: block must be closed`);
    failedSketches.add(activeSketch.id);
    return;
  }
  if (!sk) {
    sketches.set(activeSketch.id, {
      planeName: activeSketch.planeName,
      origin: activeSketch.origin,
      rot: activeSketch.rot,
      tilt: activeSketch.tilt,
      plane: activeSketch.plane,
      ...(activeSketch.planeRef !== undefined ? { planeRef: activeSketch.planeRef } : {}),
      profileNode: { kind: 'sketch', profile: 'loop', segments: chain.segments, plane: activeSketch.plane },
    });
    return;
  }
  const existingSegs = sketchNodeToClosedLoopSegments(sk.profileNode);
  const existingRegions = sk.profileNode.profile === 'loop' ? (sk.profileNode.regions ?? []) : [];
  const existingHoles = sk.profileNode.profile === 'curve' || sk.profileNode.profile === 'band' || sk.profileNode.profile === 'text' || sk.profileNode.profile === 'equation-curve'
    ? []
    : (sk.profileNode.holes ?? []);
  sk.profileNode = {
    kind: 'sketch',
    profile: 'loop',
    segments: existingSegs,
    regions: [...existingRegions, chain.segments],
    ...(existingHoles.length > 0 ? { holes: existingHoles } : {}),
    plane: activeSketch.plane,
  };
  sk.analyticSpec = undefined;
}

export function tryHandleWave2SketchStatement(
  text: string,
  indent: number,
  env: Readonly<Record<string, number>>,
  activeSketch: Wave1SketchHost,
  sketches: Map<string, SketchRecord>,
  failedSketches: Set<string>,
  errors: string[],
  sliceCtx: SliceEvaluatorContext,
  localBodies: ReadonlyMap<string, BodyRecord>,
  emittedBodies: ReadonlyMap<string, BodyRecord>,
): boolean {
  if (activeSketch.regionChain) {
    if (indent > activeSketch.regionChain.indent) {
      if (!isCurveChainSketchCommand(text)) {
        throw new Error(`Invalid region: statement "${text}" (expected move/line/arc/bezier/conic/close)`);
      }
      applyCurveChainCommand(text, env, activeSketch.regionChain.host, new Map());
      return true;
    }
    flushPendingRegionChain(activeSketch, sketches, failedSketches, errors);
  }

  if (/^region\s*:\s*$/i.test(text)) {
    activeSketch.cornerVertexMap = undefined;
    if (activeSketch.curveChain || sketches.has(activeSketch.id)) {
      ensureClosedLoopSketch(activeSketch, sketches, failedSketches, errors, 'region:');
    }
    activeSketch.regionChain = {
      indent,
      host: {
        id: `${activeSketch.id}__region`,
        planeName: activeSketch.planeName,
        origin: activeSketch.origin,
        rot: activeSketch.rot,
        tilt: activeSketch.tilt,
        plane: activeSketch.plane,
      },
    };
    return true;
  }

  if (/^smooth_corners\b/i.test(text)) {
    const sk = ensureClosedLoopSketch(activeSketch, sketches, failedSketches, errors, 'smooth_corners');
    const kv = parseKvArgs(text.replace(/^smooth_corners\b/i, ''));
    assertAllowedKvKeys(kv, VALID_SMOOTH_KEYS, 'smooth_corners');
    const rRaw = kv.r ?? kv.radius;
    if (!rRaw) throw new Error('smooth_corners requires r=<mm>');
    const r = evalLengthExpr(rRaw, env, 'smooth_corners r');
    if (!Number.isFinite(r) || !(r > 0)) throw new Error(`smooth_corners r must be positive, got "${rRaw}"`);
    let pct = 100;
    if (kv.g2 !== undefined) {
      pct = evalScalarExpr(kv.g2, env, 'smooth_corners g2');
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
        throw new Error(`smooth_corners g2 must be in [0, 100], got "${kv.g2}"`);
      }
    } else if (kv.continuity !== undefined) {
      const c = kv.continuity.replace(/^["']|["']$/g, '').trim().toLowerCase();
      if (c === 'g1') pct = 0;
      else if (c === 'g2') pct = 100;
      else throw new Error(`Invalid smooth_corners continuity "${kv.continuity}" (expected g1 | g2)`);
    }
    const baseShape = sketchNodeToOffsettableShape(sk.profileNode);
    const out = applyCornerSmoothingG2(baseShape, r, pct);
    if (!out.ok) throw new Error(`smooth_corners failed: ${out.reason}`);
    const existingHoles = sk.profileNode.profile === 'loop' || sk.profileNode.profile === 'polygon' || sk.profileNode.profile === 'rectangle' || sk.profileNode.profile === 'circle'
      ? sk.profileNode.holes
      : undefined;
    const nextNode = shapeToSketchNode(out.shape, activeSketch.plane);
    if (existingHoles?.length) {
      validateNewHolesAgainstSketch(nextNode, [], existingHoles);
    }
    sk.profileNode = existingHoles?.length ? { ...nextNode, holes: existingHoles } : nextNode;
    sk.analyticSpec = undefined;
    activeSketch.cornerVertexMap = undefined;
    return true;
  }

  if (/^fillet\b/i.test(text)) {
    const sk = ensureClosedLoopSketch(activeSketch, sketches, failedSketches, errors, 'fillet');
    const kv = parseKvArgs(text.replace(/^fillet\b/i, ''));
    assertAllowedKvKeys(kv, VALID_FILLET_KEYS, 'fillet');
    if (!kv.v) throw new Error('sketch fillet requires v=<idx|[i, j]>');
    const rRaw = kv.r ?? kv.radius;
    if (!rRaw) throw new Error('sketch fillet requires r=<mm>');
    const r = evalLengthExpr(rRaw, env, 'sketch fillet r');
    if (!Number.isFinite(r) || !(r > 0)) throw new Error(`sketch fillet r must be positive, got "${rRaw}"`);
    let poly = toSketchPolygon(sk.profileNode);
    const vMap = activeSketch.cornerVertexMap ?? Array.from({ length: poly.points.length }, (_, i) => i);
    const origIdxs = parseVertexIndices(kv.v, env, vMap.length);
    const resolved = origIdxs.map((origIdx) => {
      const curIdx = vMap[origIdx];
      if (curIdx === null) {
        throw new Error(`sketch fillet v=${origIdx} failed: vertex ${origIdx} was already filleted or chamfered`);
      }
      return { origIdx, curIdx };
    }).sort((a, b) => b.curIdx - a.curIdx);
    const nextMap = [...vMap];
    for (const { origIdx, curIdx } of resolved) {
      const res = applyAnalyticCornerFillet(poly, curIdx, r, { clampToMax: false });
      if (!res.ok) throw new Error(`sketch fillet v=${origIdx} failed: ${res.reason}`);
      poly = res.shape;
      nextMap[origIdx] = null;
      for (let k = 0; k < nextMap.length; k++) {
        if (nextMap[k] !== null && nextMap[k]! > curIdx) nextMap[k] = nextMap[k]! + 1;
      }
    }
    const existingHoles = sk.profileNode.profile === 'loop' || sk.profileNode.profile === 'polygon' || sk.profileNode.profile === 'rectangle'
      ? sk.profileNode.holes
      : undefined;
    const nextNode = shapeToSketchNode(poly, activeSketch.plane);
    if (existingHoles?.length) {
      validateNewHolesAgainstSketch(nextNode, [], existingHoles);
    }
    sk.profileNode = existingHoles?.length ? { ...nextNode, holes: existingHoles } : nextNode;
    sk.analyticSpec = undefined;
    activeSketch.cornerVertexMap = nextMap;
    return true;
  }

  if (/^chamfer\b/i.test(text)) {
    const sk = ensureClosedLoopSketch(activeSketch, sketches, failedSketches, errors, 'chamfer');
    const kv = parseKvArgs(text.replace(/^chamfer\b/i, ''));
    assertAllowedKvKeys(kv, VALID_CHAMFER_KEYS, 'chamfer');
    if (!kv.v) throw new Error('sketch chamfer requires v=<idx>');
    const d1Raw = kv.d1 ?? kv.d;
    if (!d1Raw) throw new Error('sketch chamfer requires d=<mm> or d1=<mm> [d2=<mm>]');
    const d1 = evalLengthExpr(d1Raw, env, 'sketch chamfer d1');
    const d2 = kv.d2 !== undefined ? evalLengthExpr(kv.d2, env, 'sketch chamfer d2') : undefined;
    if (!Number.isFinite(d1) || !(d1 > 0)) throw new Error(`sketch chamfer d1 must be positive, got "${d1Raw}"`);
    if (d2 !== undefined && (!Number.isFinite(d2) || !(d2 > 0))) {
      throw new Error(`sketch chamfer d2 must be positive, got "${kv.d2}"`);
    }
    const poly = toSketchPolygon(sk.profileNode);
    const vMap = activeSketch.cornerVertexMap ?? Array.from({ length: poly.points.length }, (_, i) => i);
    const origIdxs = parseVertexIndices(kv.v, env, vMap.length);
    if (origIdxs.length !== 1) throw new Error('sketch chamfer accepts a single vertex index v=<idx>');
    const origIdx = origIdxs[0];
    const curIdx = vMap[origIdx];
    if (curIdx === null) {
      throw new Error(`sketch chamfer v=${origIdx} failed: vertex ${origIdx} was already filleted or chamfered`);
    }
    const res = chamferCorner(poly, curIdx, d1, d2);
    if ('error' in res) throw new Error(`sketch chamfer v=${origIdx} failed: ${res.error}`);
    const nextMap = [...vMap];
    nextMap[origIdx] = null;
    for (let k = 0; k < nextMap.length; k++) {
      if (nextMap[k] !== null && nextMap[k]! > curIdx) nextMap[k] = nextMap[k]! + 1;
    }
    const existingHoles = sk.profileNode.profile === 'loop' || sk.profileNode.profile === 'polygon' || sk.profileNode.profile === 'rectangle'
      ? sk.profileNode.holes
      : undefined;
    const nextNode = shapeToSketchNode(res.shape, activeSketch.plane);
    if (existingHoles?.length) {
      validateNewHolesAgainstSketch(nextNode, [], existingHoles);
    }
    sk.profileNode = existingHoles?.length ? { ...nextNode, holes: existingHoles } : nextNode;
    sk.analyticSpec = undefined;
    activeSketch.cornerVertexMap = nextMap;
    return true;
  }

  if (/^project\b/i.test(text)) {
    if (activeSketch.curveChain || sketches.has(activeSketch.id)) {
      throw new Error('project must be the first profile statement inside a sketch block');
    }
    const kv = parseKvArgs(text.replace(/^project\b/i, ''));
    assertAllowedKvKeys(kv, VALID_PROJECT_KEYS, 'project');
    if (!kv.face) throw new Error('project requires face=<bodyId>.<faceSel>');
    const faceRef = kv.face.replace(/^["']|["']$/g, '').trim();
    const offsetDist = kv.offset !== undefined ? evalLengthExpr(kv.offset, env, 'project offset') : undefined;
    if (offsetDist !== undefined && !Number.isFinite(offsetDist)) {
      throw new Error(`project offset must be finite, got "${kv.offset}"`);
    }
    const profileNode = buildProjectedFaceSketch(faceRef, offsetDist, activeSketch.plane, sliceCtx, localBodies, emittedBodies);
    sketches.set(activeSketch.id, {
      planeName: activeSketch.planeName,
      origin: activeSketch.origin,
      rot: activeSketch.rot,
      tilt: activeSketch.tilt,
      plane: activeSketch.plane,
      profileNode,
    });
    return true;
  }

  if (/^(union_2d|subtract_2d)\b/i.test(text)) {
    const sk = ensureClosedLoopSketch(activeSketch, sketches, failedSketches, errors, text.split(/\s+/)[0]);
    const opM = text.match(/^(union_2d|subtract_2d)\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
    if (!opM) throw new Error('union_2d / subtract_2d requires a shape (circle | rect | slot | ellipse | ngon | polygon)');
    const op = opM[1].toLowerCase() === 'union_2d' ? 'union' : 'subtract';
    const segsA = sketchNodeToClosedLoopSegments(sk.profileNode);
    const holesA = sk.profileNode.profile === 'loop' || sk.profileNode.profile === 'polygon' || sk.profileNode.profile === 'rectangle' || sk.profileNode.profile === 'circle'
      ? (sk.profileNode.holes ?? [])
      : [];
    const segsB = buildHoleLoopFromShape(opM[2], opM[3].trim(), env, activeSketch.plane);
    sk.profileNode = booleanLoopPair(segsA, holesA, segsB, op, activeSketch.plane);
    sk.analyticSpec = undefined;
    activeSketch.cornerVertexMap = undefined;
    return true;
  }

  if (/^text\b/i.test(text)) {
    if (activeSketch.curveChain || sketches.has(activeSketch.id)) {
      throw new Error('text must be the first profile statement inside a sketch block');
    }
    const rest = text.replace(/^text\b/i, '').trim();
    const qm = rest.match(/^("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')([\s\S]*)$/);
    if (!qm) throw new Error('text requires a quoted string, e.g. text "BARO" size=12');
    const label = (parseQuotedString(qm[1]) ?? '').trim();
    if (!label) throw new Error('text string must not be empty');
    const kv = parseKvArgs(qm[2]);
    assertAllowedKvKeys(kv, VALID_TEXT_KEYS, 'text');
    if (!kv.size) throw new Error('text requires size=<mm>');
    const size = evalLengthExpr(kv.size, env, 'text size');
    const cx = kv.cx !== undefined ? evalLengthExpr(kv.cx, env, 'text cx') : 0;
    const cy = kv.cy !== undefined ? evalLengthExpr(kv.cy, env, 'text cy') : 0;
    if (!Number.isFinite(size) || !(size > 0)) throw new Error(`text size must be positive, got "${kv.size}"`);
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) throw new Error('text cx and cy must be finite');
    sketches.set(activeSketch.id, {
      planeName: activeSketch.planeName,
      origin: activeSketch.origin,
      rot: activeSketch.rot,
      tilt: activeSketch.tilt,
      plane: activeSketch.plane,
      profileNode: buildTextSketchNode(label, size, cx, cy, activeSketch.plane),
    });
    return true;
  }

  if (/^svg_path\b/i.test(text)) {
    if (activeSketch.curveChain || sketches.has(activeSketch.id)) {
      throw new Error('svg_path must be the first profile statement inside a sketch block');
    }
    const rest = text.replace(/^svg_path\b/i, '').trim();
    const qm = rest.match(/^("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')([\s\S]*)$/);
    if (!qm) throw new Error('svg_path requires a quoted SVG path string, e.g. svg_path "M 0 0 L 20 0 L 20 10 Z"');
    const rawSvg = (parseQuotedString(qm[1]) ?? '').trim();
    if (!rawSvg) throw new Error('svg_path string must not be empty');
    const kv = parseKvArgs(qm[2]);
    assertAllowedKvKeys(kv, VALID_SVG_KEYS, 'svg_path');
    const scale = kv.scale !== undefined ? evalScalarExpr(kv.scale, env, 'svg_path scale') : 1;
    const cx = kv.cx !== undefined ? evalLengthExpr(kv.cx, env, 'svg_path cx') : 0;
    const cy = kv.cy !== undefined ? evalLengthExpr(kv.cy, env, 'svg_path cy') : 0;
    if (!Number.isFinite(scale) || !(scale > 0)) throw new Error(`svg_path scale must be positive, got "${kv.scale}"`);
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) throw new Error('svg_path cx and cy must be finite');
    const svgXml = rawSvg.startsWith('<') ? rawSvg : `<svg xmlns="http://www.w3.org/2000/svg"><path d="${rawSvg.replace(/"/g, '&quot;')}"/></svg>`;
    const imported = importSvgToSketchNode(svgXml, {
      combineRegions: true,
      ...(rawSvg.startsWith('<') ? {} : { defaultUnit: 'mm' as const, origin: 'raw' as const }),
    });
    if (!imported.node || imported.node.profile !== 'loop') {
      throw new Error(`svg_path failed to parse a valid closed profile (${imported.warnings.map((w) => w.code).join('; ') || 'empty path'})`);
    }
    if (imported.node.closed === false) {
      throw new Error('svg_path requires a closed SVG path (end with Z)');
    }
    const xformLoop = (l: readonly LoopSegment[]): LoopSegment[] => l.map((s) => transformLoopSegment2D(s, scale, cx, cy));
    const profileNode: SketchNode = {
      kind: 'sketch',
      profile: 'loop',
      segments: xformLoop(imported.node.segments),
      ...(imported.node.regions?.length ? { regions: imported.node.regions.map(xformLoop) } : {}),
      ...(imported.node.holes?.length ? { holes: imported.node.holes.map(xformLoop) } : {}),
      plane: activeSketch.plane,
    };
    sketches.set(activeSketch.id, {
      planeName: activeSketch.planeName,
      origin: activeSketch.origin,
      rot: activeSketch.rot,
      tilt: activeSketch.tilt,
      plane: activeSketch.plane,
      profileNode,
    });
    return true;
  }

  return false;
}
