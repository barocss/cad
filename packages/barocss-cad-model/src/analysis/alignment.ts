// R6b.2 (D66): do the standoffs (or bosses) line up with a board's holes? The board is a reference part — a PCB's STEP
// imported, placed in the assembly or into the base part — its holes read from its exact faces (inner cylinders); the
// standoffs' screw axes from their library interfaces as placed. Each standoff's axis is compared with the board's
// nearest parallel hole axis: the distance between the two axes is its offset.
import type { ModelNode, StudioDoc } from '../doc/types';
import { faceTableOf } from '../assembly/faces';
import { BASE, type Vec3 } from '../assembly/mates';
import { rotationMatrix } from '../engine/placement';
import { featureId } from '../doc/ids';

const PARALLEL_AXIS_RAD = 1e-6;
type LibraryNode = Extract<ModelNode, { kind: 'library' }>;
type ScrewAxis = { feature: string; point: Vec3; axis: Vec3 };
type ScrewAxisCheck =
  | { ok: true; axis: ScrewAxis }
  | { ok: false; reason: 'not-library' | 'suppressed' | 'target-gone' | 'unplaced' | 'no-screw-interface'; reasonText: string };
const apply = (R: readonly number[], p: readonly number[], t: readonly number[] = [0, 0, 0]): Vec3 => [0, 1, 2].map(i => R[3 * i] * p[0] + R[3 * i + 1] * p[1] + R[3 * i + 2] * p[2] + t[i]) as Vec3;
const unit = (v: readonly number[]): Vec3 => { const l = Math.hypot(v[0], v[1], v[2]); return l > 0 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 0]; };
const axesParallel = (a: readonly number[], b: readonly number[]): boolean => {
  const la = Math.hypot(a[0], a[1], a[2]), lb = Math.hypot(b[0], b[1], b[2]);
  if (!Number.isFinite(la) || !Number.isFinite(lb) || la <= 0 || lb <= 0) return false;
  const cx = a[1] * b[2] - a[2] * b[1], cy = a[2] * b[0] - a[0] * b[2], cz = a[0] * b[1] - a[1] * b[0];
  const angle = Math.atan2(Math.hypot(cx, cy, cz), Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  return Number.isFinite(angle) && angle <= PARALLEL_AXIS_RAD;
};
const screwInterfaceOf = (n: LibraryNode) => n.interfaces.find(x => x.id === 'screw' || x.role === 'pcb-mount');

/** Track feature indices whose solid is absent after suppression propagation, matching part lowering. */
function goneNodeIndices(nodes: readonly ModelNode[]): Set<number> {
  const gone = new Set<number>();
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.kind === 'skeleton' || node.kind === 'driven-sketch' || node.kind === 'rounded-rectangle-inset' || node.kind === 'sketch') continue;
    if (node.kind === 'plane-along-path' || node.kind === 'tangent-plane' || node.kind === 'plane-at-angle'
      || node.kind === 'three-point-plane' || node.kind === 'midplane' || node.kind === 'offset-plane' || node.kind === 'region-extrude'
      || node.kind === 'face-end-extrude') {
      if (node.suppressed) gone.add(i);
      continue;
    }
    if (node.kind === 'revolve') {
      if (node.suppressed) gone.add(i);
      continue;
    }
    if (node.kind === 'extrude') {
      const target = node.cutDepth === 'through' ? (nodes[node.sketch] as Extract<ModelNode, { kind: 'sketch' }> | undefined)?.on : undefined;
      if (node.suppressed || (target && gone.has(target.node))) gone.add(i);
      continue;
    }
    if (node.kind === 'align' || node.kind === 'place-on-face') {
      if (gone.has(node.parent.node)) gone.add(i);
      continue;
    }
    if (node.kind === 'project-curve') {
      if (node.suppressed || gone.has(node.parent.node) || (node.sketch !== undefined && gone.has(node.sketch))) gone.add(i);
      continue;
    }
    if (node.kind === 'fit-mesh-section') {
      if (node.suppressed || gone.has(node.target.node) || (node.planeRef !== undefined && gone.has(node.planeRef))) gone.add(i);
      continue;
    }
    if (node.kind === 'surface-emboss') {
      if (node.suppressed) {
        if (gone.has(node.parent.node)) gone.add(i);
      } else if (gone.has(node.parent.node) || (node.sketch !== undefined && gone.has(node.sketch)) || node.sketches?.some(s => gone.has(s))) {
        gone.add(i);
      }
      continue;
    }
    if (node.kind === 'tab-and-slot' || node.kind === 'finger-joint') {
      if (gone.has(node.plateA.node) || gone.has(node.plateB.node)) gone.add(i);
      continue;
    }
    if (node.kind === 'union' || node.kind === 'intersect') {
      const ga = gone.has(node.left.node), gb = gone.has(node.right.node);
      if (node.suppressed) { if (ga) gone.add(i); }
      else if (ga && gb) gone.add(i);
      else if (node.kind === 'intersect' && (ga || gb)) gone.add(i);
      continue;
    }
    if (node.kind === 'difference') {
      if (gone.has(node.parent.node)) gone.add(i);
      continue;
    }
    if (node.kind === 'library') {
      if (node.addTo) {
        if (node.addTo.node < 0 || node.addTo.node >= i || gone.has(node.addTo.node)) gone.add(i);
      } else if (node.suppressed) {
        gone.add(i);
      }
      continue;
    }
    if (node.kind === 'band-surface' || node.kind === 'blend-surface') {
      if (node.suppressed || gone.has(node.a.parent.node) || gone.has(node.b.parent.node)) gone.add(i);
      continue;
    }
    if (node.kind === 'surface-patch') {
      if (node.suppressed || (node.sides ?? []).some(s => gone.has(s.parent.node))) gone.add(i);
      continue;
    }
    if (node.kind === 'surface-extrude') {
      if (node.suppressed || (node.sketch !== undefined ? gone.has(node.sketch) : node.parent ? gone.has(node.parent.node) : true)) gone.add(i);
      continue;
    }
    if (node.kind === 'surface-revolve') {
      if (node.suppressed || gone.has(node.sketch)) gone.add(i);
      continue;
    }
    if (node.kind === 'surface-loft') {
      if (node.suppressed || node.sections.some(s => gone.has(s))) gone.add(i);
      continue;
    }
    if (node.kind === 'surface-sweep') {
      if (node.suppressed || gone.has(node.profile) || gone.has(node.path)) gone.add(i);
      continue;
    }
    if (node.kind === 'offset-surface') {
      if (node.suppressed || gone.has(node.parent.node)) gone.add(i);
      continue;
    }
    if (node.kind === 'ruled-surface') {
      if (node.suppressed || (node.parent && gone.has(node.parent.node))) gone.add(i);
      continue;
    }
    if (node.kind === 'boundary-fill') {
      if (node.suppressed || node.tools.some(t => t.kind === 'body' && gone.has(t.target.node))) gone.add(i);
      continue;
    }
    if (node.kind === 'weld-bead') {
      if (gone.has(node.frame) || ('gusset' in node.on && gone.has(node.on.gusset)) || ('cap' in node.on && gone.has(node.on.cap))) gone.add(i);
      continue;
    }
    if ('parent' in node && node.parent && typeof node.parent === 'object' && 'node' in node.parent) {
      if (gone.has(node.parent.node)) gone.add(i);
      continue;
    }
    if (node.suppressed
      || ('from' in node && Array.isArray(node.from) && node.from.some(p => gone.has(p)))
      || ((node.kind === 'gear' || node.kind === 'rack' || node.kind === 'bevel-gear' || node.kind === 'worm') && node.mesh && gone.has(node.mesh.gear))) {
      gone.add(i);
    }
  }
  return gone;
}

function inspectScrewAxis(n: ModelNode, index: number, id: string, gone: ReadonlySet<number>): ScrewAxisCheck {
  if (n.kind !== 'library') return { ok: false, reason: 'not-library', reasonText: `not a library part (${n.kind})` };
  if (n.suppressed) return { ok: false, reason: 'suppressed', reasonText: 'suppressed' };
  if (n.addTo && (n.addTo.node < 0 || n.addTo.node >= index || gone.has(n.addTo.node))) {
    return { ok: false, reason: 'target-gone', reasonText: 'target body suppressed or missing' };
  }
  if (!n.placement) return { ok: false, reason: 'unplaced', reasonText: 'not placed' };
  const itf = screwInterfaceOf(n);
  if (!itf) return { ok: false, reason: 'no-screw-interface', reasonText: 'no screw or pcb-mount interface' };
  const R = rotationMatrix(n.placement.rotation);
  return { ok: true, axis: { feature: id, point: apply(R, itf.frame.origin as number[], n.placement.position), axis: unit(apply(R, itf.frame.z as number[])) } };
}

export interface HoleAxis { readonly point: Vec3; readonly axis: Vec3; readonly radius: number; readonly face: string }
/** A part's holes (inner cylinders up to `maxRadius`) in the assembly's coordinates: the base part's as they are, an instance's moved into place. */
export function holesOf(doc: StudioDoc, part: string, maxRadius = 4): HoleAxis[] | string {
  const inst = part === BASE ? null : doc.instances?.find(i => i.id === part);
  if (part !== BASE && !inst) return `no part ${part}`;
  const table = faceTableOf(inst ? inst.doc : doc), R = inst ? rotationMatrix(inst.rotation) : [1, 0, 0, 0, 1, 0, 0, 0, 1], t = inst ? inst.position : [0, 0, 0];
  const out: HoleAxis[] = [];
  for (const [face, f] of Object.entries(table)) if (f.kind === 'cylinder' && !f.outer && f.radius <= maxRadius) out.push({ point: apply(R, f.point, t), axis: unit(apply(R, f.axis)), radius: f.radius, face });
  return out;
}
/** The screw axes of the active library parts added to the base part that have one (an interface `screw` or role `pcb-mount`). */
export function screwAxesOf(doc: StudioDoc, features?: readonly string[]): { feature: string; point: Vec3; axis: Vec3 }[] {
  const filter = features ? new Set(features) : null;
  const gone = goneNodeIndices(doc.nodes);
  const out: ScrewAxis[] = [];
  doc.nodes.forEach((n, i) => {
    const id = featureId(doc.nodes, i);
    if (filter && !filter.has(id)) return;
    const res = inspectScrewAxis(n, i, id, gone);
    if (res.ok) out.push(res.axis);
  });
  return out;
}
export interface AlignmentReport { readonly pairs: { feature: string; hole: string | null; offset: number | null }[]; readonly maxOffset: number | null; readonly holes: number; readonly unmatched: string[] }
/**
 * Each standoff against the board's nearest parallel hole (within 1e-6 rad): the distance between the axes. A standoff
 * with no parallel hole is unmatched (said); the largest offset over the matched is the report's.
 */
export function holeAlignment(doc: StudioDoc, board: string, features?: readonly string[]): AlignmentReport | string {
  const holes = holesOf(doc, board);
  if (typeof holes === 'string') return holes;
  if (!holes.length) return `${board} has no holes (inner round faces) to align with`;
  const gone = goneNodeIndices(doc.nodes);
  let axes: ScrewAxis[];
  if (features !== undefined) {
    if (!features.length) return 'no feature IDs requested for hole_alignment';
    const byId = new Map<string, { node: ModelNode; index: number }[]>();
    doc.nodes.forEach((n, i) => {
      const id = featureId(doc.nodes, i);
      const list = byId.get(id);
      if (list) list.push({ node: n, index: i });
      else byId.set(id, [{ node: n, index: i }]);
    });
    const problems: string[] = [];
    const seen = new Set<string>();
    const resolved: { index: number; axis: ScrewAxis }[] = [];
    for (const reqId of features) {
      if (seen.has(reqId)) continue;
      seen.add(reqId);
      const matches = byId.get(reqId);
      if (!matches?.length) {
        problems.push(`${reqId} (missing)`);
        continue;
      }
      if (matches.length > 1) {
        problems.push(`${reqId} (ambiguous: ${matches.length} nodes share this ID)`);
        continue;
      }
      const res = inspectScrewAxis(matches[0].node, matches[0].index, reqId, gone);
      if (!res.ok) {
        problems.push(`${reqId} (${res.reasonText})`);
        continue;
      }
      resolved.push({ index: matches[0].index, axis: res.axis });
    }
    if (problems.length) {
      return `unresolved requested feature${problems.length === 1 ? '' : 's'} for hole_alignment: ${problems.join(', ')}`;
    }
    axes = resolved.sort((a, b) => a.index - b.index).map(x => x.axis);
  } else {
    axes = [];
    const excluded: string[] = [];
    doc.nodes.forEach((n, i) => {
      const id = featureId(doc.nodes, i);
      const res = inspectScrewAxis(n, i, id, gone);
      if (res.ok) axes.push(res.axis);
      else if (n.kind === 'library' && (res.reason === 'suppressed' || res.reason === 'target-gone') && screwInterfaceOf(n)) {
        excluded.push(`${id} (${res.reasonText})`);
      }
    });
    if (!axes.length) {
      return excluded.length
        ? `no active placed library part with a screw axis (excluded: ${excluded.join(', ')})`
        : 'no placed library part with a screw axis (a standoff, a boss)';
    }
  }
  const pairs = axes.map(s => {
    let best: { hole: string; d: number } | null = null;
    for (const h of holes) {
      if (!axesParallel(h.axis, s.axis)) continue;
      const w = [h.point[0] - s.point[0], h.point[1] - s.point[1], h.point[2] - s.point[2]], along = w[0] * s.axis[0] + w[1] * s.axis[1] + w[2] * s.axis[2];
      const d = Math.hypot(w[0] - along * s.axis[0], w[1] - along * s.axis[1], w[2] - along * s.axis[2]);
      if (Number.isFinite(d) && (!best || d < best.d)) best = { hole: h.face, d };
    }
    return { feature: s.feature, hole: best?.hole ?? null, offset: best ? best.d : null };
  });
  const matched = pairs.filter(p => p.offset !== null);
  return { pairs, maxOffset: matched.length ? Math.max(...matched.map(p => p.offset!)) : null, holes: holes.length, unmatched: pairs.filter(p => p.offset === null).map(p => p.feature) };
}
