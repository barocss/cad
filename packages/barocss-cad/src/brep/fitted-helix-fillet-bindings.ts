import { curveDomain, surfaceDomain } from '../core/math.js';
import { add, dist, len, sub } from '../core/vec3.js';
import { curvePiece, curveReversed } from '../nurbs/curves/curve-segment.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import type { booleanAnalyticTraced } from './analytic-boolean.js';
import { checkBrep, type Brep, type BrepCoedge, type BrepEdge, type BrepFace } from './brep-core.js';
import { affinePlaneInverse } from './affine-plane-binding.js';
import { measureBrepEdgeContinuity } from './edge-continuity.js';
import { finiteRuledContactChart } from './finite-ruled-contact.js';
import { fitNearbyBlendPcurve } from './fitted-helix-blend-pcurve.js';
import { fitFittedHelixWallPcurve } from './fitted-helix-wall-pcurve.js';
import { sameSurfaceChart } from './surface-chart-identity.js';
import { indexById, indexFieldById } from '../core/kernel-ssot-utils.js';

type Trace = ReturnType<typeof booleanAnalyticTraced>;
interface FittedHelixFilletContact { readonly wall: BrepFace; readonly cap: BrepFace }
const unitWeights = (curve: Curve) => curve.weights.length === curve.controlPoints.length && curve.weights.every(w => w === 1);
const equal = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((n, i) => n === b[i]);

/** The selected original rim and its two actual finite stock faces. */
export function planFittedHelixFilletContact(stock: Brep, edge: BrepEdge): FittedHelixFilletContact | undefined {
  if (stock.source.family !== 'sweep-curve' || !stock.edges.includes(edge)) return;
  for (const use of stock.coedges) {
    if (use.edge !== edge.id) continue;
    const loop = stock.loops.find(candidate => candidate.id === use.loop);
    const wall = loop && stock.faces.find(face => face.id === loop.face);
    if (!wall || wall.surface.kind !== 'surface' || wall.surface.degreeV !== 5) continue;
    const rim = finiteRuledContactChart(stock, wall)?.rims.find(candidate => candidate.edge === edge);
    if (rim) return { wall, cap: rim.cap };
  }
}

/** The final edge is the source interval after the stitch's canonical rescaling and endpoint policy. */
function blendBoundary(edge: Curve, source: Curve, t0: number, t1: number, surface: Surface) {
  if (edge.degree !== 3 || source.degree !== 3 || !unitWeights(edge) || !unitWeights(source)
    || surface.degreeU !== 2 || surface.degreeV !== 3 || surface.controlPoints.length !== 3
    || !equal(surface.knotsV, source.knots)) return;
  const domain = surfaceDomain(surface), [a, b] = curveDomain(edge), [lo, hi] = curveDomain(source);
  if (a !== 0 || b !== 1 || t0 === t1 || ![t0, t1].every(t => t >= lo && t <= hi)
    || !equal(surface.knotsU, [domain.u[0], domain.u[0], domain.u[0], domain.u[1], domain.u[1], domain.u[1]])) return;

  const matchingRows = [0, 2].filter(row => equal(surface.weights[row], source.weights)
    && surface.controlPoints[row].length === source.controlPoints.length
    && surface.controlPoints[row].every((p, i) => equal(p, source.controlPoints[i])));
  if (matchingRows.length !== 1) return;
  const extracted = curvePiece(source, Math.min(t0, t1), Math.max(t0, t1), edge.id);
  const piece = t0 < t1 ? extracted : curveReversed(extracted);
  const [start, end] = curveDomain(piece), span = end - start;
  const knots = piece.knots.map((k, i) => i === piece.knots.length - 1 ? 1 : (k - start) / span);
  if (!equal(edge.knots, knots) || edge.controlPoints.length !== piece.controlPoints.length) return;
  if (!edge.controlPoints.slice(1, -1).every((p, i) => equal(p, piece.controlPoints[i + 1]))) return;
  const u = domain.u[matchingRows[0] === 0 ? 0 : 1];
  const pcurve: Curve = { kind: 'curve', id: 'pcurve', degree: 1, knots: [a, a, b, b], controlPoints: [[u, t0, 0], [u, t1, 0]], weights: [1, 1] };
  const last = edge.controlPoints.length - 1;
  const motion = [dist(edge.controlPoints[0], piece.controlPoints[0]), dist(edge.controlPoints[last], piece.controlPoints[last])];
  return { pcurve, u, native: { ...piece, id: edge.id, knots }, motion };
}

function capPcurve(edge: Curve, surface: Surface, tolerance: number): Curve | undefined {
  if (surface.weights.some(row => row.some(w => w !== 1))) return;
  const inverse = affinePlaneInverse(surface, tolerance / 4);
  if (!inverse) return;
  const [[o, v], [u, corner]] = surface.controlPoints;
  // Pole projection bounds the whole positive-weight edge in the affine chart. Include the bilinear residue.
  if (len(add(sub(corner, v), sub(o, u))) > tolerance / 4) return;
  const controlPoints = edge.controlPoints.map(inverse);
  return controlPoints.every((point): point is Point => point !== undefined)
    ? { ...edge, id: 'pcurve', controlPoints } : undefined;
}

function sourceFace(trace: Trace, face: BrepFace, operand: 0 | 1): string | undefined {
  const receipt = trace.faceSources.get(face.id);
  const only = receipt?.sources[0];
  return receipt?.complete && receipt.sources.length === 1 && only?.operand === operand ? only.faceId : undefined;
}

function edgeUses(brep: Brep) {
  const byEdge = new Map<string, BrepCoedge[]>(), owner = indexFieldById(brep.loops, 'face');
  for (const use of brep.coedges) {
    const list = byEdge.get(use.edge);
    if (list) list.push(use); else byEdge.set(use.edge, [use]);
  }
  return { byEdge, owner, faces: indexById(brep.faces) };
}

function twins(uses: readonly BrepCoedge[] | undefined): uses is readonly [BrepCoedge, BrepCoedge] {
  return !!uses && uses.length === 2 && uses[0].twin === uses[1].id && uses[1].twin === uses[0].id && uses[0].sense !== uses[1].sense;
}

function applyBindings(brep: Brep, staged: ReadonlyMap<string, Curve>, native: ReadonlyMap<string, Curve>): Brep {
  return {
    ...brep,
    edges: native.size ? brep.edges.map(edge => {
      const curve = native.get(edge.id);
      return curve ? Object.assign({}, edge, { curve }) : edge;
    }) : brep.edges,
    coedges: brep.coedges.map(use => {
      const pcurve = staged.get(use.id);
      return pcurve ? Object.assign({}, use, { pcurve }) : use;
    }),
  };
}

/** Store paired pcurves only for source-owned boundaries of the original cap and selected ruled wall. */
export function bindFittedHelixFilletContacts(trace: Trace, tool: Brep, plan: FittedHelixFilletContact): Brep {
  const { brep } = trace;
  if (!trace.complete || tool.source.family !== 'rolling-ball-tool' || brep.bodies.length !== 1 || !brep.shells[0]?.closed) return brep;
  const resultUses = edgeUses(brep), toolUses = edgeUses(tool);
  const staged = new Map<string, Curve>(), native = new Map<string, Curve>();
  const vertices = indexById(brep.vertices);
  for (const edge of brep.edges) {
    const source = trace.edgeSources.get(edge.id), owner = source?.owners[0];
    if (!source || source.owners.length !== 1 || owner?.operand !== 1) continue;
    if (!tool.edges.some(original => original.id === owner.edgeId && original.curve === source.curve)) continue;
    const oldUses = toolUses.byEdge.get(owner.edgeId), uses = resultUses.byEdge.get(edge.id);
    if (!twins(oldUses) || !twins(uses) || uses[0].pcurve || uses[1].pcurve) continue;
    const toolFaces = oldUses.map(use => toolUses.faces.get(toolUses.owner.get(use.loop) ?? ''));
    const oldBlend = toolFaces.find(face => face?.name === `${tool.source.id}.face`);
    if (!oldBlend || !toolFaces.some(face => face?.name === `${tool.source.id}.wall`)) continue;
    const faces = uses.map(use => resultUses.faces.get(resultUses.owner.get(use.loop) ?? ''));
    const blendIndex = faces.findIndex(face => face && sourceFace(trace, face, 1) === oldBlend.id);
    if (blendIndex < 0) continue;
    const blend = faces[blendIndex], stock = faces[1 - blendIndex];
    if (blend?.surface.kind !== 'surface' || oldBlend.surface.kind !== 'surface' || blend.sense === oldBlend.sense
      || !sameSurfaceChart(blend.surface, oldBlend.surface) || stock?.surface.kind !== 'surface') continue;
    const support = sourceFace(trace, stock, 0);
    if (support !== plan.wall.id && support !== plan.cap.id) continue;
    if (support === plan.wall.id && (plan.wall.surface.kind !== 'surface' || stock.sense !== plan.wall.sense
      || !sameSurfaceChart(stock.surface, plan.wall.surface))) continue;
    const tolerance = Math.min(edge.tolerance, linearToleranceMM(geometryScaleMM(edge.curve.controlPoints)));
    if (!(tolerance > 0 && Number.isFinite(tolerance))) continue;
    const boundary = blendBoundary(edge.curve, source.curve, source.t0, source.t1, blend.surface);
    if (!boundary) continue;
    const blendUse = uses[blendIndex], stockUse = uses[1 - blendIndex];
    const stockSurface = stock.surface;
    const onStock = (curve: Curve) => support === plan.cap.id ? capPcurve(curve, stockSurface, tolerance)
      : fitFittedHelixWallPcurve(curve, stockSurface, tolerance / 2);
    const tryPair = (blendCurve: Curve, stockCurve: Curve, restored?: Curve) => {
      const trial = new Map([[blendUse.id, blendCurve], [stockUse.id, stockCurve]]);
      const replacement = restored ? new Map([[edge.id, restored]]) : new Map<string, Curve>();
      if (measureBrepEdgeContinuity(applyBindings(brep, trial, replacement), edge.id).status !== 'measured') return false;
      staged.set(blendUse.id, blendCurve); staged.set(stockUse.id, stockCurve);
      if (restored) native.set(edge.id, restored);
      return true;
    };

    const supportCurve = onStock(edge.curve);
    if (supportCurve) {
      // A retained source interval has this full positional bound by its original interior and moved end poles.
      if (boundary.motion.every(d => d <= tolerance / 4) && tryPair(boundary.pcurve, supportCurve)) continue;
      const nearby = fitNearbyBlendPcurve(edge.curve, blend.surface, boundary.u, source.t0, source.t1, tolerance / 2);
      if (nearby && tryPair(nearby, supportCurve)) continue;
    }

    // Stitching can move the ends enough to corrupt the derivative of a short segment.
    // Restore only the traced original coefficients within both existing vertex and edge tolerances.
    const ends = [boundary.native.controlPoints[0], boundary.native.controlPoints.at(-1)!];
    if (!edge.vertices.every((id, i) => {
      const vertex = vertices.get(id);
      const limit = vertex ? Math.min(vertex.tolerance, edge.tolerance) : 0;
      return vertex && limit > 0 && Number.isFinite(limit) && boundary.motion[i] <= limit && dist(ends[i], vertex.point) <= limit;
    })) continue;
    const restoredSupport = onStock(boundary.native);
    if (restoredSupport) tryPair(boundary.pcurve, restoredSupport, boundary.native);
  }
  if (!staged.size) return brep;
  const result = applyBindings(brep, staged, native);
  return checkBrep(result, { strict: true }).valid ? result : brep;
}
