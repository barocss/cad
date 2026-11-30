import type { Curve, Point } from '../types.js';
import { buildBrep, type Brep, type BrepFaceInput } from './brep-core.js';

type Refuse = (code: 'GEOMETRY', message: string) => never;

/** Clamp the two carriers at their shared degree-multiplicity knot without rounding any pole. */
export function splitFittedSweepTrack(curve: Curve, knot: number): readonly [Curve, Curve] {
  const first = curve.knots.indexOf(knot), shared = first - 1;
  return [
    { ...curve, knots: [...curve.knots.slice(0, first + curve.degree), knot],
      controlPoints: curve.controlPoints.slice(0, shared + 1), weights: curve.weights.slice(0, shared + 1) },
    { ...curve, knots: [knot, ...curve.knots.slice(first)],
      controlPoints: curve.controlPoints.slice(shared), weights: curve.weights.slice(shared) },
  ];
}

const equalNumbers = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((value, i) => value === b[i]);
const equalPoints = (a: readonly Point[], b: readonly Point[]) => a.length === b.length && a.every((value, i) => equalNumbers(value, b[i]));

function joinReferences(first: Brep, second: Brep, refuse: Refuse) {
  const end = first.source.id + '_end', start = second.source.id + '_start';
  const mismatch = () => refuse('GEOMETRY', '[OPEN_SWEEP_BREP] The two fitted walls do not share an exact section at the rail knot.');
  const vertices = new Map<string, string>(), edges = new Map<string, string>();
  const endVertices = first.vertices.filter(vertex => vertex.id.startsWith(end + 'v'));
  const startVertices = second.vertices.filter(vertex => vertex.id.startsWith(start + 'v'));
  if (endVertices.length < 3 || endVertices.length !== startVertices.length) return mismatch();
  for (const from of startVertices) {
    const to = endVertices.find(vertex => vertex.id === end + from.id.slice(start.length));
    if (!to || !equalNumbers(to.point, from.point)) return mismatch();
    vertices.set(from.id, to.id);
  }
  const endEdges = first.edges.filter(edge => edge.id.startsWith(end + 'e'));
  const startEdges = second.edges.filter(edge => edge.id.startsWith(start + 'e'));
  if (endEdges.length !== vertices.size || startEdges.length !== vertices.size) return mismatch();
  for (const from of startEdges) {
    const to = endEdges.find(edge => edge.id === end + from.id.slice(start.length));
    if (!to || !from.vertices.every((vertex, i) => vertices.get(vertex) === to.vertices[i])
      || from.curve.degree !== to.curve.degree || !equalNumbers(from.curve.knots, to.curve.knots)
      || !equalNumbers(from.curve.weights, to.curve.weights) || !equalPoints(from.curve.controlPoints, to.curve.controlPoints)) return mismatch();
    edges.set(from.id, to.id);
  }
  return { vertices, edges };
}

function outerFaces(id: string, half: Brep, removedCap: string, part: number, replaceEdges: ReadonlyMap<string, string>): BrepFaceInput[] {
  const loops = new Map(half.loops.map(loop => [loop.id, loop]));
  const coedges = new Map(half.coedges.map(coedge => [coedge.id, coedge]));
  return half.faces.filter(face => face.id !== face.shell + '/' + removedCap).map(face => {
    const suffix = face.name?.slice(half.source.id.length);
    const name = suffix && id + suffix + (suffix.startsWith('.side') ? '#' + part : '');
    return {
      id: face.id.slice(face.shell.length + 1), name, surface: face.surface, sense: face.sense,
      loops: face.loops.map(id => {
        const loop = loops.get(id)!;
        return { kind: loop.kind, uses: loop.coedges.map(use => {
          const coedge = coedges.get(use)!;
          return { edge: replaceEdges.get(coedge.edge) ?? coedge.edge, sense: coedge.sense, pcurve: coedge.pcurve };
        }) };
      }),
    };
  });
}

/** Sew the two known sweep halves by their exact shared section and keep both boundary charts. */
export function joinFittedSweepHalves(id: string, first: Brep, second: Brep, refuse: Refuse): Brep {
  const join = joinReferences(first, second, refuse);
  const vertices = [...first.vertices, ...second.vertices.filter(vertex => !join.vertices.has(vertex.id))];
  const edges = [...first.edges, ...second.edges.filter(edge => !join.edges.has(edge.id)).map(edge => ({
    id: edge.id, curve: edge.curve, name: edge.name, tolerance: edge.tolerance,
    vertices: [join.vertices.get(edge.vertices[0]) ?? edge.vertices[0], join.vertices.get(edge.vertices[1]) ?? edge.vertices[1]] as const,
  }))];
  const faces = [...outerFaces(id, first, first.source.id + '_end', 1, new Map()),
    ...outerFaces(id, second, second.source.id + '_start', 2, join.edges)];
  return buildBrep({ source: { family: 'sweep-curve', id }, vertices, edges,
    bodies: [{ id, kind: 'solid', shells: [{ id: id + '_shell', faces, closed: true }] }] });
}
