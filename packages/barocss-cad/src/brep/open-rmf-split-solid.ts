import type { Curve, Point } from '../types.js';
import { buildBrep, type Brep, type BrepFaceInput } from './brep-core.js';

type Refuse = (code: 'GEOMETRY', message: string) => never;

/** Clamp the two carriers at their shared degree-multiplicity knot without rounding any pole. */
function splitFittedSweepTrack(curve: Curve, knot: number): readonly [Curve, Curve] {
  const first = curve.knots.indexOf(knot), shared = first - 1;
  return [
    { ...curve, knots: [...curve.knots.slice(0, first + curve.degree), knot],
      controlPoints: curve.controlPoints.slice(0, shared + 1), weights: curve.weights.slice(0, shared + 1) },
    { ...curve, knots: [knot, ...curve.knots.slice(first)],
      controlPoints: curve.controlPoints.slice(shared), weights: curve.weights.slice(shared) },
  ];
}

export function splitFittedSweepTrackAtKnots(curve: Curve, knots: readonly number[]): Curve[] {
  const sections: Curve[] = [];
  let remaining = curve;
  for (const knot of knots) {
    const [section, rest] = splitFittedSweepTrack(remaining, knot);
    sections.push(section);
    remaining = rest;
  }
  return [...sections, remaining];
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

function outerFaces(id: string, section: Brep, part: number, hasPrevious: boolean, hasNext: boolean, replaceEdges: ReadonlyMap<string, string>): BrepFaceInput[] {
  const loops = new Map(section.loops.map(loop => [loop.id, loop]));
  const coedges = new Map(section.coedges.map(coedge => [coedge.id, coedge]));
  const prefix = section.source.id;
  return section.faces.filter(face => {
    const sourceId = face.id.slice(face.shell.length + 1);
    return !(hasPrevious && sourceId === prefix + '_start') && !(hasNext && sourceId === prefix + '_end');
  }).map(face => {
    const suffix = face.name?.slice(prefix.length);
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

function fittedSweepShell(id: string, sections: readonly Brep[], refuse: Refuse, closed: boolean, name = id) {
  const joints = sections.map((section, i) => i > 0 || closed
    ? joinReferences(sections[(i + sections.length - 1) % sections.length], section, refuse) : undefined);
  const vertices = sections.flatMap((section, i) => {
    const joint = joints[i];
    return joint ? section.vertices.filter(vertex => !joint.vertices.has(vertex.id)) : section.vertices;
  });
  const edges = sections.flatMap((section, i) => {
    const joint = joints[i];
    return joint ? section.edges.filter(edge => !joint.edges.has(edge.id)).map(edge => ({
      id: edge.id, curve: edge.curve, name: edge.name, tolerance: edge.tolerance,
      vertices: [joint.vertices.get(edge.vertices[0]) ?? edge.vertices[0],
        joint.vertices.get(edge.vertices[1]) ?? edge.vertices[1]] as const,
    })) : section.edges;
  });
  const faces = sections.flatMap((section, i) =>
    outerFaces(name, section, i + 1, i > 0 || closed, i + 1 < sections.length || closed, joints[i]?.edges ?? new Map()));
  return { vertices, edges, shell: { id: id + '_shell', faces, closed: true } };
}

/** Sew exact section joints. On a closed hollow Sweep the void is a separate inward shell. */
export function joinFittedSweepSections(id: string, sections: readonly Brep[], refuse: Refuse, closed = false, cavitySections?: readonly Brep[]): Brep {
  const outer = fittedSweepShell(id, sections, refuse, closed);
  const openings = cavitySections ? [outer, fittedSweepShell(id + '_void', cavitySections, refuse, true, id + '.hole0')] : [outer];
  return buildBrep({ source: { family: 'sweep-curve', id },
    vertices: openings.flatMap(opening => opening.vertices), edges: openings.flatMap(opening => opening.edges),
    bodies: [{ id, kind: 'solid', shells: openings.map(opening => opening.shell) }] });
}
