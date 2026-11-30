import type { Curve, Point, Surface } from '../types.js';
import type { Brep, BrepCoedge, BrepEdge, BrepFace } from './brep-core.js';
import { prepareFittedVolumeIntervals } from './fitted-stock-volume-interval.js';

const same = (a: readonly number[], b: readonly number[]) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]);
const samePoints = (a: readonly Point[], b: readonly Point[]) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((p, i) => same(p, b[i]));
const lineKnots = [0, 0, 1, 1];
function sameCurve(a: Curve, b: Curve): boolean {
  return a?.kind === 'curve' && b?.kind === 'curve' && a.degree === b.degree && same(a.knots, b.knots) && same(a.weights, b.weights) && samePoints(a.controlPoints, b.controlPoints);
}
function row(surface: Surface, i: number): Curve {
  return { kind: 'curve', id: 'bound-source-track', degree: 5, knots: surface.knotsV,
    controlPoints: surface.controlPoints[i], weights: surface.weights[i] };
}
function line(a: Point, b: Point, lo = 0, hi = 1): Curve {
  return { kind: 'curve', id: 'bound-source-line', degree: 1, knots: [lo, lo, hi, hi], controlPoints: [a, b], weights: [1, 1] };
}
function surfaceOf(face: BrepFace): Surface | undefined {
  if (face.surface?.kind === 'surface') return face.surface;
}
function validTrack(c: Curve): boolean {
  if (!Array.isArray(c.controlPoints) || !Array.isArray(c.knots) || !Array.isArray(c.weights)) return false;
  const n = c.controlPoints.length, knots = c.knots, lo = knots[5], hi = knots[n];
  return c.degree === 5 && n >= 6 && n <= 16 && knots.length === n + 6
    && knots.every((k, i) => Number.isFinite(k) && (i === 0 || k >= knots[i - 1])) && lo < hi
    && knots.slice(0, 6).every(k => k === lo) && knots.slice(n).every(k => k === hi)
    && [...new Set(knots)].slice(1, -1).every(k => knots.filter(v => v === k).length <= 4)
    && c.weights.length === n && c.weights.every(w => w === 1)
    && c.controlPoints.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite));
}
function validWall(face: BrepFace): boolean {
  const s = surfaceOf(face);
  return !!s && s.degreeU === 1 && s.degreeV === 5 && same(s.knotsU, lineKnots)
    && Array.isArray(s.controlPoints) && s.controlPoints.length === 2 && Array.isArray(s.weights) && s.weights.length === 2
    && validTrack(row(s, 0)) && validTrack(row(s, 1));
}
interface Binding {
  tracks: Curve[];
  walls: BrepFace[];
  caps: BrepFace[];
  trackEdges: BrepEdge[];
  rims: BrepEdge[][];
}
function bindGeometry(stock: Brep): Binding | undefined {
  const wallCandidates = stock.faces.filter(validWall);
  if (wallCandidates.length !== 4) return;
  const walls = [wallCandidates[0]], first = surfaceOf(walls[0])!;
  const tracks = [row(first, 0)], remaining = new Set(wallCandidates.slice(1));
  let next = row(first, 1);
  while (remaining.size) {
    const expected = next;
    const matches = Array.from(remaining).filter(f => sameCurve(row(surfaceOf(f)!, 0), expected));
    if (matches.length !== 1) return;
    tracks.push(next); walls.push(matches[0]); remaining.delete(matches[0]);
    next = row(surfaceOf(matches[0])!, 1);
  }
  if (!sameCurve(next, tracks[0]) || !tracks.every(validTrack)) return;
  const knots = tracks[0].knots, count = tracks[0].controlPoints.length, lo = knots[5], hi = knots[count];
  if (tracks.some(c => !same(c.knots, knots))) return;
  for (const face of walls) {
    const s = surfaceOf(face)!;
    if (face.sense !== 'forward' || !same(s.knotsU, lineKnots) || !same(s.knotsV, knots)
      || s.controlPoints.length !== 2 || s.weights.length !== 2 || !validTrack(row(s, 0)) || !validTrack(row(s, 1))) return;
  }
  const caps: BrepFace[] = [];
  for (const end of [0, 1]) {
    const corners = tracks.map(c => c.controlPoints[end ? count - 1 : 0]);
    const matches = stock.faces.filter(f => {
      const s = surfaceOf(f);
      return s && s.degreeU === 1 && s.degreeV === 1 && same(s.knotsU, lineKnots) && same(s.knotsV, lineKnots)
        && Array.isArray(s.weights) && s.weights.length === 2 && s.weights.every(r => same(r, [1, 1]))
        && Array.isArray(s.controlPoints) && s.controlPoints.length === 2
        && samePoints(s.controlPoints[0], [corners[0], corners[3]]) && samePoints(s.controlPoints[1], [corners[1], corners[2]])
        && f.sense === (end ? 'forward' : 'reversed');
    });
    if (matches.length !== 1) return;
    caps.push(matches[0]);
  }
  if (caps[0] === caps[1]) return;
  const findEdge = (curve: Curve) => {
    const matches = stock.edges.filter(e => sameCurve(e.curve, curve));
    return matches.length === 1 ? matches[0] : undefined;
  };
  const trackEdges: BrepEdge[] = [], rims: BrepEdge[][] = [[], []];
  for (const track of tracks) { const edge = findEdge(track); if (!edge) return; trackEdges.push(edge); }
  for (const end of [0, 1]) for (let i = 0; i < 4; i++) {
    const at = (j: number) => tracks[j].controlPoints[end ? count - 1 : 0];
    const edge = findEdge(line(at(i), at((i + 1) % 4)));
    if (!edge) return;
    rims[end].push(edge);
  }
  const edges = [...trackEdges, ...rims.flat()];
  if (new Set(edges).size !== 12 || edges.some(e => e.vertices.some((id, end) => {
    const v = stock.vertices.find(v => v.id === id), c = e.curve.controlPoints;
    return !v || !same(v.point, c[end ? c.length - 1 : 0]);
  }))) return;
  if (!(lo < hi)) return;
  return { tracks, walls, caps, trackEdges, rims };
}
interface ExpectedUse { edge: BrepEdge; sense: BrepCoedge['sense']; pcurve: Curve }
function bindTopology(stock: Brep, bound: Binding): boolean {
  const { tracks, walls, caps, trackEdges, rims } = bound;
  const lo = tracks[0].knots[5], hi = tracks[0].knots[tracks[0].controlPoints.length];
  const expected = new Map<BrepFace, ExpectedUse[]>();
  walls.forEach((face, i) => {
    expected.set(face, [
      { edge: rims[0][i], sense: 'forward', pcurve: line([0, lo, 0], [1, lo, 0]) },
      { edge: trackEdges[(i + 1) % 4], sense: 'forward', pcurve: line([1, lo, 0], [1, hi, 0], lo, hi) },
      { edge: rims[1][i], sense: 'reversed', pcurve: line([0, hi, 0], [1, hi, 0]) },
      { edge: trackEdges[i], sense: 'reversed', pcurve: line([0, lo, 0], [0, hi, 0], lo, hi) },
    ]);
  });
  const corners: Point[] = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]];
  caps.forEach((cap, end) => {
    const uses: ExpectedUse[] = rims[end].map((edge, i) => ({ edge, sense: end ? 'forward' : 'reversed',
      pcurve: line(corners[i], corners[(i + 1) % 4]) }));
    expected.set(cap, end ? uses : uses.reverse());
  });
  for (const [face, uses] of expected) {
    const loop = stock.loops.find(l => l.id === face.loops[0]);
    if (face.loops.length !== 1 || !loop || loop.face !== face.id || loop.kind !== 'outer' || loop.coedges.length !== 4) return false;
    const actual = loop.coedges.map(id => stock.coedges.find(c => c.id === id));
    if (actual.some(c => !c || c.loop !== loop.id)) return false;
    const offset = actual.findIndex(c => c!.edge === uses[0].edge.id);
    if (offset < 0) return false;
    for (let i = 0; i < 4; i++) {
      const use = actual[(i + offset) % 4]!, want = uses[i];
      if (use.edge !== want.edge.id || use.sense !== want.sense || !use.pcurve || !sameCurve(use.pcurve, want.pcurve)
        || use.next !== actual[(i + offset + 1) % 4]!.id || use.prev !== actual[(i + offset + 3) % 4]!.id) return false;
      const peer = stock.coedges.find(c => c.id === use.twin);
      if (!peer || peer.twin !== use.id || peer.edge !== use.edge || peer.sense === use.sense) return false;
    }
  }
  return true;
}

/** Bind the complete original fitted stock, not a face label or a Boolean result fragment. */
export function prepareFittedStockInteriorProof(stock: Brep): ((point: Point) => boolean) | undefined {
  if (!stock || ![stock.bodies, stock.shells, stock.faces, stock.loops, stock.coedges, stock.edges, stock.vertices].every(Array.isArray)
    || stock.source?.family !== 'sweep-curve' || stock.bodies.length !== 1 || stock.bodies[0].kind !== 'solid'
    || stock.shells.length !== 1 || stock.faces.length !== 6 || stock.loops.length !== 6 || stock.coedges.length !== 24
    || stock.edges.length !== 12 || stock.vertices.length !== 8) return;
  for (const records of [stock.bodies, stock.shells, stock.faces, stock.loops, stock.coedges, stock.edges, stock.vertices])
    if (records.some(r => !r || typeof r.id !== 'string') || new Set(records.map(r => r.id)).size !== records.length) return;
  if (!Array.isArray(stock.bodies[0].shells) || !Array.isArray(stock.shells[0].faces)
    || stock.faces.some(f => !Array.isArray(f.loops)) || stock.loops.some(l => !Array.isArray(l.coedges))
    || stock.edges.some(e => !Array.isArray(e.vertices) || e.vertices.length !== 2)) return;
  const body = stock.bodies[0], shell = stock.shells[0];
  if (body.shells.length !== 1 || body.shells[0] !== shell.id || shell.body !== body.id || !shell.closed
    || shell.faces.length !== 6 || new Set(shell.faces).size !== 6
    || stock.faces.some(f => f.shell !== shell.id || !shell.faces.includes(f.id))) return;
  const bound = bindGeometry(stock);
  if (!bound || !bindTopology(stock, bound)) return;
  // The immutable interval nets capture the admitted coefficients. No later mutation of stock can
  // redirect this proof to a changed body, changed trim, or a different original chart.
  return prepareFittedVolumeIntervals(bound.tracks);
}
