// Open-sheet interior shared-edge fillet (#5330):
// Fillets straight 2-use interior edges between planar faces on an open sheet B-Rep
// (circular exact rational arc or degree-5 G2 curvature-continuous blend),
// trims adjacent planar faces and orthogonal corner caps, and re-sews into a strict-valid open sheet.
import {
  BrepError, buildBrep, checkBrep, lineCurve, nurbsOf,
  type Brep, type BrepFace,
} from '../brep/brep-core.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import { sewBreps } from '../brep/sew-solid.js';
import { curveDomain, validateCurve, validateSurface } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { curveReversed } from '../nurbs/curves/curve-segment.js';
import { surfaceFrameAt } from '../brep/freeform-surface-utils.js';
import type { Curve, Point, Surface } from '../types.js';
import { isStraightCurve, type EdgeFinishKind } from './edge-finish-reach.js';
import { refuse, type FinishOptions } from './edge-finish-diagnostics.js';

interface LoopSeg {
  readonly p0: Point;
  readonly p1: Point;
  readonly curve: Curve;
}

function faceLoopSegments(body: Brep, face: BrepFace): LoopSeg[] {
  const loopById = new Map(body.loops.map(l => [l.id, l]));
  const ceById = new Map(body.coedges.map(c => [c.id, c]));
  const edgeById = new Map(body.edges.map(e => [e.id, e]));
  const vertById = new Map(body.vertices.map(v => [v.id, v]));
  const outer = loopById.get(face.loops[0]);
  if (!outer) return [];
  const out: LoopSeg[] = [];
  for (const cid of outer.coedges) {
    const ce = ceById.get(cid)!;
    const e = edgeById.get(ce.edge)!;
    const p0 = vertById.get(ce.sense === 'forward' ? e.vertices[0] : e.vertices[1])!.point;
    const p1 = vertById.get(ce.sense === 'forward' ? e.vertices[1] : e.vertices[0])!.point;
    const curve = ce.sense === 'forward' ? e.curve : curveReversed(e.curve);
    out.push({ p0, p1, curve });
  }
  return out;
}

function buildSingleFaceSheet(
  id: string,
  name: string | undefined,
  surface: Surface,
  sense: 'forward' | 'reversed',
  segs: readonly LoopSeg[],
  tol: number,
): Brep {
  const vertices = segs.map((s, i) => ({ id: `${id}_v${i}`, point: s.p0, tolerance: tol }));
  const edges = segs.map((s, i) => ({
    id: `${id}_e${i}`,
    name: `${id}_e${i}`,
    curve: { ...s.curve, id: `${id}_e${i}` },
    vertices: [`${id}_v${i}`, `${id}_v${(i + 1) % segs.length}`] as [string, string],
    tolerance: tol,
  }));
  return buildBrep({
    source: { family: 'fillet', id },
    vertices,
    edges,
    bodies: [{
      id: `${id}_sheet`,
      kind: 'sheet',
      shells: [{
        id: `${id}_shell`,
        closed: false,
        faces: [{
          id: `${id}_f0`,
          name,
          surface: { ...surface, id: `${id}_s0` },
          sense,
          loops: [{ kind: 'outer', uses: edges.map(e => ({ edge: e.id, sense: 'forward' as const })) }],
        }],
      }],
    }],
    tolerance: tol,
  });
}

function makeFilletSectionCurve(
  id: string,
  pCorner: Point,
  u1: Point,
  u2: Point,
  d: number,
  alpha: number,
  isG2: boolean,
): Curve {
  const P1 = add(pCorner, scale(u1, d));
  const P2 = add(pCorner, scale(u2, d));
  const curve: Curve = isG2
    ? {
      kind: 'curve',
      id,
      degree: 5,
      knots: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1],
      controlPoints: [
        P1,
        add(P1, scale(u1, -0.3 * d)),
        add(P1, scale(u1, -0.65 * d)),
        add(P2, scale(u2, -0.65 * d)),
        add(P2, scale(u2, -0.3 * d)),
        P2,
      ],
      weights: [1, 1, 1, 1, 1, 1],
    }
    : {
      kind: 'curve',
      id,
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [P1, pCorner, P2],
      weights: [1, Math.sin(alpha), 1],
    };
  validateCurve(curve);
  return curve;
}

function clipPlanarFaceHalfSpace(
  segs: readonly LoopSeg[],
  origin: Point,
  keepDir: Point,
  idPrefix: string,
  tol: number,
): LoopSeg[] | null {
  const signed = (p: Point) => dot(sub(p, origin), keepDir);
  const out: LoopSeg[] = [];
  let seq = 0;
  for (const seg of segs) {
    const s0 = signed(seg.p0);
    const s1 = signed(seg.p1);
    const in0 = s0 >= -tol;
    const in1 = s1 >= -tol;
    if (in0 && in1) {
      out.push(seg);
    } else if (in0 !== in1) {
      if (!isStraightCurve(seg.curve)) return null;
      const frac = s0 / (s0 - s1);
      const hit = add(seg.p0, scale(sub(seg.p1, seg.p0), frac));
      if (in0) {
        if (len(sub(hit, seg.p0)) > tol) out.push({ p0: seg.p0, p1: hit, curve: lineCurve(`${idPrefix}_c${seq++}`, seg.p0, hit) });
      } else {
        if (len(sub(seg.p1, hit)) > tol) out.push({ p0: hit, p1: seg.p1, curve: lineCurve(`${idPrefix}_c${seq++}`, hit, seg.p1) });
      }
    }
  }
  if (out.length < 2) return null;
  // Close any gap created where the half-plane clipped away the edge.
  const closed: LoopSeg[] = [];
  for (let i = 0; i < out.length; i++) {
    const cur = out[i];
    const nxt = out[(i + 1) % out.length];
    closed.push(cur);
    if (len(sub(nxt.p0, cur.p1)) > tol) {
      closed.push({ p0: cur.p1, p1: nxt.p0, curve: lineCurve(`${idPrefix}_cl${seq++}`, cur.p1, nxt.p0) });
    }
  }
  return closed.length >= 3 ? closed : null;
}

function roundCapCorner(
  segs: readonly LoopSeg[],
  corner: Point,
  u1: Point,
  u2: Point,
  d: number,
  alpha: number,
  isG2: boolean,
  idPrefix: string,
  tol: number,
): LoopSeg[] | null {
  const idx = segs.findIndex(s => len(sub(s.p1, corner)) <= tol * 10);
  if (idx < 0) return null;
  const nextIdx = (idx + 1) % segs.length;
  const prevSeg = segs[idx];
  const nextSeg = segs[nextIdx];
  if (!isStraightCurve(prevSeg.curve) || !isStraightCurve(nextSeg.curve)) return null;
  const prevDir = unit(sub(prevSeg.p0, corner));
  const nextDir = unit(sub(nextSeg.p1, corner));
  const prevIsU1 = dot(prevDir, u1) > 1 - 1e-4 && dot(nextDir, u2) > 1 - 1e-4;
  const prevIsU2 = dot(prevDir, u2) > 1 - 1e-4 && dot(nextDir, u1) > 1 - 1e-4;
  if (!prevIsU1 && !prevIsU2) return null;
  if (len(sub(prevSeg.p0, corner)) <= d + tol || len(sub(nextSeg.p1, corner)) <= d + tol) return null;
  const qPrev = add(corner, scale(prevDir, d));
  const qNext = add(corner, scale(nextDir, d));
  const rawArc = makeFilletSectionCurve(`${idPrefix}_arc`, corner, prevIsU1 ? u1 : u2, prevIsU1 ? u2 : u1, d, alpha, isG2);
  const out: LoopSeg[] = [];
  for (let i = 0; i < segs.length; i++) {
    if (i === idx) {
      out.push({ p0: prevSeg.p0, p1: qPrev, curve: lineCurve(`${idPrefix}_p`, prevSeg.p0, qPrev) });
      out.push({ p0: qPrev, p1: qNext, curve: rawArc });
    } else if (i === nextIdx) {
      out.push({ p0: qNext, p1: nextSeg.p1, curve: lineCurve(`${idPrefix}_n`, qNext, nextSeg.p1) });
    } else {
      out.push(segs[i]);
    }
  }
  return out;
}

function filletSingleOpenSheetEdge(
  body: Brep,
  edgeId: string,
  radius: number,
  isG2: boolean,
  stepId: string,
  tol: number,
): Brep {
  const edge = body.edges.find(e => e.id === edgeId)!;
  const loopById = new Map(body.loops.map(l => [l.id, l]));
  const faceById = new Map(body.faces.map(f => [f.id, f]));
  const vertById = new Map(body.vertices.map(v => [v.id, v]));
  const uses = body.coedges
    .filter(c => c.edge === edge.id)
    .map(c => ({ ce: c, face: faceById.get(loopById.get(c.loop)!.face)! }));

  if (uses.length !== 2 || uses[0].face.id === uses[1].face.id) {
    refuse(
      'SELECTION',
      'open-surface fillet requires interior shared edges between two faces (free boundary edges cannot be filleted)',
    );
  }
  if (!isStraightCurve(edge.curve)) {
    refuse(
      'CAPABILITY',
      'open-surface fillet currently supports straight edges between planar faces (use Thicken first for curved sheet edges)',
    );
  }
  const g1 = faceGeometry(uses[0].face);
  const g2 = faceGeometry(uses[1].face);
  if (g1.kind !== 'plane' || g2.kind !== 'plane') {
    return refuse(
      'CAPABILITY',
      'open-surface fillet currently supports straight edges between planar faces (use Thicken first for curved sheet edges)',
    );
  }
  const A = vertById.get(edge.vertices[0])!.point;
  const B = vertById.get(edge.vertices[1])!.point;
  const edgeVec = sub(B, A);
  const edgeLen = len(edgeVec);
  if (edgeLen <= tol * 10) throw new BrepError('GEOMETRY', 'open-surface fillet edge is degenerate');
  const t = scale(edgeVec, 1 / edgeLen);
  const n1 = unit(g1.n);
  const n2 = unit(g2.n);
  if (Math.abs(dot(n1, n2)) >= 1 - 1e-6) {
    throw new BrepError('GEOMETRY', 'open-surface fillet cannot round a smooth/coplanar seam');
  }

  // Coedge traversal around each face has face interior on left: n × ceDir points strictly into the face.
  const dir1 = uses[0].ce.sense === 'forward' ? t : scale(t, -1);
  const dir2 = uses[1].ce.sense === 'forward' ? t : scale(t, -1);
  const u1 = unit(cross(n1, dir1));
  const u2 = unit(cross(n2, dir2));

  const cos2a = Math.max(-1, Math.min(1, dot(u1, u2)));
  const alpha = Math.acos(cos2a) * 0.5;
  if (!(alpha > 1e-4 && alpha < Math.PI * 0.5 - 1e-4)) {
    throw new BrepError('GEOMETRY', 'open-surface fillet requires a non-degenerate corner angle');
  }
  const d = radius / Math.tan(alpha);

  const f1 = uses[0].face;
  const f2 = uses[1].face;
  if (f1.loops.length !== 1 || f2.loops.length !== 1) {
    refuse('CAPABILITY', 'open-surface fillet does not yet support faces with inner holes');
  }
  const segs1 = faceLoopSegments(body, f1);
  const segs2 = faceLoopSegments(body, f2);
  const clipped1 = clipPlanarFaceHalfSpace(segs1, add(A, scale(u1, d)), u1, `${stepId}_f1`, tol);
  const clipped2 = clipPlanarFaceHalfSpace(segs2, add(A, scale(u2, d)), u2, `${stepId}_f2`, tol);
  if (!clipped1 || !clipped2) {
    return refuse('PARAMETER', `fillet radius ${radius} mm is too large for the adjacent open surface face`);
  }

  // Build fillet NURBS surface extruded from A to B.
  const cA = makeFilletSectionCurve(`${stepId}_cA`, A, u1, u2, d, alpha, isG2);
  const cB: Curve = {
    ...cA,
    id: `${stepId}_cB`,
    controlPoints: cA.controlPoints.map(p => add(p, edgeVec)),
  };
  validateCurve(cB);
  const filletSurf: Surface = {
    kind: 'surface',
    id: `${stepId}_fsurf`,
    degreeU: cA.degree,
    degreeV: 1,
    knotsU: [...cA.knots],
    knotsV: [0, 0, 1, 1],
    controlPoints: cA.controlPoints.map((p, i) => [p, cB.controlPoints[i]]),
    weights: cA.weights.map(w => [w, w]),
  };
  validateSurface(filletSurf);

  const [uMin] = curveDomain(cA);
  const rawNormalAtF1 = surfaceFrameAt(filletSurf, uMin + 1e-4, 0.5, 'forward').normal;
  const filletSense: 'forward' | 'reversed' = dot(rawNormalAtF1, n1) >= 0 ? 'forward' : 'reversed';

  const P1A = cA.controlPoints[0];
  const P2A = cA.controlPoints[cA.controlPoints.length - 1];
  const P1B = cB.controlPoints[0];
  const P2B = cB.controlPoints[cB.controlPoints.length - 1];
  const filletSegs: LoopSeg[] = filletSense === 'forward'
    ? [
      { p0: P1A, p1: P2A, curve: cA },
      { p0: P2A, p1: P2B, curve: lineCurve(`${stepId}_fl2`, P2A, P2B) },
      { p0: P2B, p1: P1B, curve: curveReversed(cB) },
      { p0: P1B, p1: P1A, curve: lineCurve(`${stepId}_fl1`, P1B, P1A) },
    ]
    : [
      { p0: P1A, p1: P1B, curve: lineCurve(`${stepId}_fl1`, P1A, P1B) },
      { p0: P1B, p1: P2B, curve: cB },
      { p0: P2B, p1: P2A, curve: lineCurve(`${stepId}_fl2`, P2B, P2A) },
      { p0: P2A, p1: P1A, curve: curveReversed(cA) },
    ];

  const faceBreps: Brep[] = [];
  for (let fi = 0; fi < body.faces.length; fi++) {
    const face = body.faces[fi];
    const surf = nurbsOf(face, 'open-sheet fillet');
    if (face.id === f1.id) {
      faceBreps.push(buildSingleFaceSheet(`${stepId}_p${fi}`, face.name, surf, face.sense, clipped1, tol));
    } else if (face.id === f2.id) {
      faceBreps.push(buildSingleFaceSheet(`${stepId}_p${fi}`, face.name, surf, face.sense, clipped2, tol));
    } else {
      let segs = faceLoopSegments(body, face);
      const fg = faceGeometry(face);
      if (fg.kind === 'plane' && Math.abs(dot(unit(fg.n), t)) > 1 - 1e-4 && face.loops.length === 1) {
        const rA = roundCapCorner(segs, A, u1, u2, d, alpha, isG2, `${stepId}_capA${fi}`, tol);
        if (rA) segs = rA;
        const rB = roundCapCorner(segs, B, u1, u2, d, alpha, isG2, `${stepId}_capB${fi}`, tol);
        if (rB) segs = rB;
      }
      faceBreps.push(buildSingleFaceSheet(`${stepId}_p${fi}`, face.name, surf, face.sense, segs, tol));
    }
  }
  faceBreps.push(buildSingleFaceSheet(`${stepId}_fillet`, `${stepId}.fillet`, filletSurf, filletSense, filletSegs, tol));

  const sewn = sewBreps({ id: stepId, breps: faceBreps, tolerance: Math.max(tol * 20, 1e-4), allowOpenShell: true });
  const strict = checkBrep(sewn, { strict: true });
  if (!strict.valid) {
    throw new BrepError('GEOMETRY', `open-surface fillet produced invalid B-rep: ${strict.issues[0]}`);
  }
  return sewn;
}

export function filletOpenSheetEdges(
  body: Brep,
  names: readonly string[],
  size: number,
  kind: EdgeFinishKind,
  id: string,
  options: FinishOptions = {},
): Brep {
  if (kind !== 'fillet') {
    refuse('CAPABILITY', 'open-surface chamfer is not supported yet (use Thicken first)');
  }
  if (!Number.isFinite(size) || size <= 0) {
    refuse('PARAMETER', 'fillet radius must be a positive finite number');
  }
  if (!names.length) {
    refuse('SELECTION', 'select at least one interior shared edge on the open surface');
  }
  const isG2 = options.shape?.kind === 'g2' || options.continuity === 'g2' || options.continuity === 'curvature';
  const tol = 1e-6;

  // Record target edge endpoint pairs up front so multi-edge sequential fillets resolve stably after re-sewing.
  const byName = new Map<string, Brep['edges'][number]>();
  for (const e of body.edges) { byName.set(e.id, e); if (e.name) byName.set(e.name, e); }
  const vertById = new Map(body.vertices.map(v => [v.id, v]));
  const targets: { a: Point; b: Point; name: string }[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    const e = byName.get(name);
    if (!e) refuse('SELECTION', `no edge named ${name}`);
    if (seen.has(e!.id)) continue;
    seen.add(e!.id);
    targets.push({ a: vertById.get(e!.vertices[0])!.point, b: vertById.get(e!.vertices[1])!.point, name });
  }

  let current = body;
  for (let i = 0; i < targets.length; i++) {
    const tgt = targets[i];
    const vMap = new Map(current.vertices.map(v => [v.id, v]));
    const match = current.edges.find(e => {
      const p0 = vMap.get(e.vertices[0])!.point;
      const p1 = vMap.get(e.vertices[1])!.point;
      return (len(sub(p0, tgt.a)) <= 1e-4 && len(sub(p1, tgt.b)) <= 1e-4)
        || (len(sub(p0, tgt.b)) <= 1e-4 && len(sub(p1, tgt.a)) <= 1e-4);
    });
    if (!match) refuse('SELECTION', `edge ${tgt.name} could not be resolved on the open surface`);
    current = filletSingleOpenSheetEdge(current, match!.id, size, isG2, targets.length === 1 ? id : `${id}_e${i}`, tol);
  }
  return current;
}
