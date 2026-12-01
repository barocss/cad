import { faceGeometry, type Brep } from '@barocss/cad';
import { prefixDoc } from '../doc/graph';
import type { StudioDoc } from '../doc/types';
import { partSnapshot } from '../engine/part';
import { sameDatumTargetSourceSig, toSig } from '../engine/references';
import { canonical } from '../util/revision';

const validAngle = (angle: number) => Number.isFinite(angle) && angle !== 0 && Math.abs(angle) < 45;

function topology(brep: Brep) {
  return canonical({
    bodies: brep.bodies, shells: brep.shells, loops: brep.loops,
    faces: brep.faces.map(face => [face.id, face.name, face.shell, face.sense, face.surface.id, face.loops]),
    coedges: brep.coedges.map(({ pcurve, ...use }) => [use, pcurve?.id]),
    edges: brep.edges.map(edge => [edge.id, edge.name, edge.vertices, edge.curve.id]),
    vertices: brep.vertices.map(vertex => vertex.id),
  });
}

function corner(brep: Brep, name: string, faces: readonly string[]) {
  const edges = brep.edges.filter(edge => edge.name === name);
  if (edges.length !== 1) return;
  const [edge] = edges;
  if (edge.curve.degree !== 1 || edge.curve.controlPoints.length !== 2) return;
  const uses = brep.coedges.filter(use => use.edge === edge.id);
  if (uses.length !== 2 || uses.some(use => !use.pcurve)) return;
  const owners = uses.map(use => {
    const loop = brep.loops.find(loop => loop.id === use.loop);
    return brep.faces.find(face => face.id === loop?.face);
  });
  if (owners[0] === owners[1] || !owners.every(face => face?.name && faces.includes(face.name) && faceGeometry(face).kind === 'plane')) return;
  const a = brep.vertices.find(vertex => vertex.id === edge.vertices[0])?.point;
  const b = brep.vertices.find(vertex => vertex.id === edge.vertices[1])?.point;
  if (!a || !b || a[2] === b[2]) return;
  const delta: [number, number, number] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const size = Math.hypot(...delta);
  return {
    levels: [a[2], b[2]],
    sig: toSig({ kind: 'line', at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2],
      dir: [delta[0] / size, delta[1] / size, delta[2] / size], size }),
  };
}

function nativeBody(doc: StudioDoc, length: number) {
  const { outputs } = partSnapshot(prefixDoc(doc, length));
  if (outputs.length !== 1 || outputs[0].id !== doc.nodes[length - 1].id) return;
  const { brep } = outputs[0];
  if (brep.bodies.length === 1 && brep.bodies[0].kind === 'solid' &&
    brep.shells.length === 1 && brep.shells[0].closed) return brep;
}

/** Refresh the one signed common edge after a proven angle-only edit of the original multi-wall hexagon Draft. */
export function followDraftCornerFillet(before: StudioDoc, next: StudioDoc, index: number): StudioDoc {
  if (index !== 2 || before.nodes.length !== 4 || next.nodes.length !== 4 || before.direct || before.instances?.length) return next;
  const [sketch, stock, old, fillet] = before.nodes, draft = next.nodes[index];
  if (sketch.kind !== 'sketch' || sketch.profile !== 'polygon' || sketch.points.length !== 6 ||
    stock.kind !== 'extrude' || stock.sketch !== 0 || !stock.id ||
    old.kind !== 'draft' || draft.kind !== 'draft' || old.hingeEdge !== undefined ||
    (old.pull !== undefined && old.pull !== 'z' && old.pull !== '-z') ||
    typeof old.neutral !== 'number' || !Number.isFinite(old.neutral) || old.faces.length < 2 || old.faces.length > sketch.points.length ||
    !validAngle(old.angle) || !validAngle(draft.angle) || old.angle === draft.angle ||
    fillet.kind !== 'fillet' || fillet.radii !== undefined || fillet.section !== undefined ||
    fillet.edges.length !== 1 || fillet.parent.node !== index || fillet.parent.side !== 'solid' ||
    before.nodes.some(node => node.held || node.suppressed || node.rematched)) return next;
  const [name] = fillet.edges, signature = fillet.sigs?.[name];
  const owners = name.split('|');
  const stockWalls = new Set(Array.from({ length: 6 }, (_, side) => `${stock.id}.side${side}`));
  if (!signature || signature.n !== undefined || owners.length !== 2 || owners[0] === owners[1] ||
    !owners.every(owner => stockWalls.has(owner) && old.faces.includes(owner))) return next;
  if (canonical(before) !== canonical({ ...next, nodes: next.nodes.map((node, i) => i === index ? { ...draft, angle: old.angle } : node) })) return next;

  // The native prism constructors keep the original topology and chart IDs through this fixed-size edit.
  // Check all three bodies because names alone cannot prove that the original corner survived.
  try {
    const original = nativeBody(before, 2), previous = nativeBody(before, 3), current = nativeBody(next, 3);
    if (!original || original.source.family !== 'prismatic-solid' || original.faces.length !== 8 ||
      previous?.source.family !== 'draft' || current?.source.family !== 'draft') return next;
    const identity = topology(original);
    if (topology(previous) !== identity || topology(current) !== identity) return next;
    const input = corner(original, name, owners), was = corner(previous, name, owners), now = corner(current, name, owners);
    if (!input || !was || !now || !sameDatumTargetSourceSig(signature, was.sig) ||
      !input.levels.every((level, i) => level === was.levels[i] && level === now.levels[i]) ||
      !(Math.min(...input.levels) < old.neutral && old.neutral < Math.max(...input.levels))) return next;
    return { ...next, nodes: [...next.nodes.slice(0, 3), { ...fillet, sigs: { ...fillet.sigs, [name]: now.sig } }] };
  } catch {
    // Full evaluation reports the original typed geometry or reference error.
    return next;
  }
}
