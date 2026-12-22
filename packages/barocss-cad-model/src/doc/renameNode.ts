import type { CentreRef, DimPoint, DrawingDimension } from './drawingTypes';
import { renameFeatureIds, serialOf } from './ids';
import type { ModelNode } from './nodeTypes';

/** A node's names (fillet and chamfer edges, shell openings, draft faces, holes, sigs) with feature ids replaced. */
export function renameNode(node: ModelNode, rename: (id: string) => string): ModelNode {
  const r = (name: string) => renameFeatureIds(name, rename);
  const withExtras = <T extends ModelNode>(out: T): T => {
    const next = { ...out } as T & { sigs?: Record<string, unknown>; rematched?: Record<string, string> };
    if (out.sigs) next.sigs = Object.fromEntries(Object.entries(out.sigs).map(([name, sig]) => [r(name), sig]));
    if (out.rematched) next.rematched = Object.fromEntries(Object.entries(out.rematched).map(([k, v]) => [r(k), r(v)]));
    return next;
  };
  if (node.kind === 'region-extrude') return withExtras({ ...node, sourceFeature: rename(node.sourceFeature) });
  if ((node.kind === 'union' || node.kind === 'difference') && node.made?.command === 'offset-face'
    && typeof node.made.values?.face === 'string') return withExtras({ ...node, made: { ...node.made, values: { ...node.made.values, face: r(node.made.values.face) } } });
  if (node.kind === 'plane-along-path' && node.source.kind === 'edge') return withExtras({
    ...node,
    source: { ...node.source, edge: r(node.source.edge) },
  });
  if (node.kind === 'tangent-plane' || node.kind === 'plane-at-angle' || node.kind === 'three-point-plane' || node.kind === 'midplane' || node.kind === 'offset-plane') {
    const rPlanar = (s: Extract<ModelNode, { kind: 'midplane' }>['a']): typeof s =>
      s.kind === 'face' ? { ...s, faces: s.faces.map(r) } : s;
    const rPt = (p: Extract<ModelNode, { kind: 'three-point-plane' }>['points'][number]): typeof p =>
      p.kind === 'edge-end' ? { ...p, edge: r(p.edge) } : p;
    if (node.kind === 'tangent-plane') {
      return withExtras({
        ...node,
        source: { ...node.source, faces: node.source.faces.map(r) },
        ...(node.referencePoint ? { referencePoint: rPt(node.referencePoint) } : {}),
        ...(node.parallelPlane ? { parallelPlane: rPlanar(node.parallelPlane) } : {}),
      });
    }
    if (node.kind === 'plane-at-angle') {
      return withExtras({
        ...node,
        axis: node.axis.kind === 'edge' ? { ...node.axis, edge: r(node.axis.edge) } : node.axis,
        ...(node.referencePlane ? { referencePlane: rPlanar(node.referencePlane) } : {}),
      });
    }
    if (node.kind === 'three-point-plane') {
      return withExtras({ ...node, points: [rPt(node.points[0]), rPt(node.points[1]), rPt(node.points[2])] });
    }
    if (node.kind === 'offset-plane') {
      return withExtras({ ...node, source: rPlanar(node.source) });
    }
    return withExtras({ ...node, a: rPlanar(node.a), b: rPlanar(node.b) });
  }
  if (node.kind === 'align') return withExtras({
    ...node,
    source: { ...node.source, feature: rename(node.source.feature), face: r(node.source.face) },
    target: 'plane' in node.target ? node.target : { ...node.target, feature: rename(node.target.feature), face: r(node.target.face) },
  });
  if (node.kind === 'revolve' && node.axisRef) return withExtras({
    ...node, axisRef: { ...node.axisRef, sourceFeature: rename(node.axisRef.sourceFeature), edge: r(node.axisRef.edge) },
  });
  if (node.kind === 'sketch' && (node.pocketFloor || node.projectedRefs?.length)) return withExtras({
    ...node,
    ...(node.pocketFloor ? { pocketFloor: { ...node.pocketFloor, sourceFeature: rename(node.pocketFloor.sourceFeature), face: r(node.pocketFloor.face) } } : {}),
    ...(node.projectedRefs?.length ? { projectedRefs: node.projectedRefs.map(pr => ({ ...pr, entityName: r(pr.entityName) })) } : {}),
  });
  if (node.kind === 'thin-extrude' && node.toObject?.kind === 'body' && node.toObject.faces?.length) {
    return withExtras({ ...node, toObject: { ...node.toObject, faces: node.toObject.faces.map(r) } });
  }
  if (node.kind === 'fillet' || node.kind === 'chamfer') return withExtras({ ...node, edges: node.edges.map(r) });
  if (node.kind === 'sheet-flange' || node.kind === 'sheet-hem' || node.kind === 'sheet-jog' || node.kind === 'sheet-bend' || node.kind === 'sheet-corner-relief') return withExtras({ ...node, edges: [r(node.edges[0])] });
  if (node.kind === 'sheet-path-flange' && node.edges) return withExtras({ ...node, edges: node.edges.map(r) });
  if (node.kind === 'tab-and-slot') return withExtras({ ...node, edges: [r(node.edges[0])], faces: [r(node.faces[0])] });
  if (node.kind === 'dogbone') return withExtras({ ...node, ...(node.edges ? { edges: node.edges.map(r) } : {}), ...(node.faces ? { faces: node.faces.map(r) } : {}) });
  if (node.kind === 'shell' || node.kind === 'shell-corner') return withExtras({ ...node, open: node.open.map(r) });
  if (node.kind === 'shell-walls') {
    if ('version' in node && node.version === 2) {
      return withExtras({
        ...node,
        open: node.open.map(r),
        walls: Object.fromEntries(Object.entries(node.walls).map(([name, thickness]) => [r(name), thickness])),
      });
    }
    return withExtras({
      ...node,
      opening: node.opening === null ? null : r(node.opening),
      ...(node.secondOpening !== undefined ? { secondOpening: r(node.secondOpening) } : {}),
      ...(node.thirdOpening !== undefined ? { thirdOpening: r(node.thirdOpening) } : {}),
      ...(node.fourthOpening !== undefined ? { fourthOpening: r(node.fourthOpening) } : {}),
      walls: Object.fromEntries(Object.entries(node.walls).map(([name, thickness]) => [r(name), thickness])),
    });
  }
  if (node.kind === 'delete-face') return withExtras({ ...node, faces: node.faces.map(r) as [string, ...string[]] });
  if (node.kind === 'transform-face') return withExtras({ ...node, faces: node.faces.map(r) });
  if (node.kind === 'replace-face') return withExtras({
    ...node, faces: [r(node.faces[0])],
    target: { ...node.target, feature: rename(node.target.feature), face: r(node.target.face) },
  });
  if (node.kind === 'offset-face') {
    const { target, distance, ...rest } = node;
    const recipe = { ...rest, faces: [r(node.faces[0])] as [string] };
    return withExtras(target
      ? { ...recipe, target: { ...target, feature: rename(target.feature), face: r(target.face) } }
      : { ...recipe, distance });
  }
  if (node.kind === 'draft' && node.hingeEdge !== undefined) return withExtras({ ...node, faces: node.faces.map(r), hingeEdge: r(node.hingeEdge) });
  if (node.kind === 'draft' || node.kind === 'full-round' || node.kind === 'project-curve' || node.kind === 'surface-emboss') return withExtras({ ...node, faces: node.faces.map(r) });
  if (node.kind === 'cylindrical-wrap' || node.kind === 'text-relief' || node.kind === 'profile-relief') return withExtras({ ...node, faces: [r(node.faces[0])] });
  if (node.kind === 'face-fillet') return withExtras({ ...node, faces: [r(node.faces[0]), r(node.faces[1])] });
  if (node.kind === 'band-surface' || node.kind === 'blend-surface') return withExtras({ ...node, a: { ...node.a, edges: node.a.edges.map(r) }, b: { ...node.b, edges: node.b.edges.map(r) } });
  if (node.kind === 'surface-patch') return withExtras({ ...node, ...(node.sides ? { sides: node.sides.map(s => ({ ...s, edges: s.edges.map(r), ...(s.face ? { face: r(s.face) } : {}) })) } : {}) });
  if (node.kind === 'offset-surface') return withExtras({ ...node, faces: node.faces.map(r) });
  if (node.kind === 'ruled-surface') return withExtras({ ...node, ...(node.edges ? { edges: node.edges.map(r) } : {}), ...(node.referenceFace ? { referenceFace: r(node.referenceFace) } : {}) });
  if (node.kind === 'extend-surface') return withExtras({ ...node, ...(node.edges ? { edges: node.edges.map(r) } : {}) });
  if (node.kind === 'hole' && node.face !== undefined) return withExtras({ ...node, face: r(node.face) });
  if (node.kind === 'mirror' && node.planeFace !== undefined) return withExtras({ ...node, planeFace: r(node.planeFace) });
  if (node.kind === 'keyway' || node.kind === 'oring-gland' || node.kind === 'connector-opening' || node.kind === 'face-thread' || node.kind === 'face-dome' || node.kind === 'crush-rib' || node.kind === 'blind-drill-hole' || node.kind === 'split-face' || node.kind === 'sheet-bead' || node.kind === 'sheet-louver' || node.kind === 'sheet-bridge-lance' || node.kind === 'sheet-extruded-hole' || node.kind === 'sheet-knockout' || node.kind === 'sheet-dimple' || node.kind === 'sheet-convert' || node.kind === 'sheet-gusset' || node.kind === 'sheet-perforate' || node.kind === 'vent' || node.kind === 'web' || node.kind === 'plastic-rest' || node.kind === 'living-hinge' || node.kind === 'snap-groove' || node.kind === 'keyhole-slot' || node.kind === 'frame-base-plate' || node.kind === 'frame-lug' || node.kind === 'frame-clamp' || node.kind === 'frame-splice' || node.kind === 'cell-grid') return withExtras({ ...node, face: r(node.face) });
  return withExtras(node);
}
/** The persistent names a node is built on. */
export const named = (n: ModelNode): readonly string[] => n.kind === 'plane-along-path' && n.source.kind === 'edge' ? [n.source.edge]
  : n.kind === 'tangent-plane' ? [...n.source.faces, ...(n.referencePoint?.kind === 'edge-end' ? [n.referencePoint.edge] : []), ...(n.parallelPlane?.kind === 'face' ? n.parallelPlane.faces : [])]
  : n.kind === 'plane-at-angle' ? [...(n.axis.kind === 'edge' ? [n.axis.edge] : []), ...(n.referencePlane?.kind === 'face' ? n.referencePlane.faces : [])]
  : n.kind === 'three-point-plane' ? n.points.flatMap(p => p.kind === 'edge-end' ? [p.edge] : [])
  : n.kind === 'midplane' ? [...(n.a.kind === 'face' ? n.a.faces : []), ...(n.b.kind === 'face' ? n.b.faces : [])]
  : n.kind === 'offset-plane' ? (n.source.kind === 'face' ? n.source.faces : [])
  : n.kind === 'draft' && n.hingeEdge !== undefined ? [...n.faces, n.hingeEdge]
  : n.kind === 'band-surface' || n.kind === 'blend-surface' ? [...n.a.edges, ...n.b.edges] : n.kind === 'surface-patch' ? (n.sides ?? []).flatMap(s => s.edges) : (n.kind === 'ruled-surface' || n.kind === 'extend-surface') && n.edges ? n.edges : n.kind === 'tab-and-slot' ? [...n.edges, ...n.faces] : n.kind === 'dogbone' ? [...(n.edges ?? []), ...(n.faces ?? [])] : n.kind === 'sheet-path-flange' ? (n.edges ?? []) : n.kind === 'fillet' || n.kind === 'chamfer' || n.kind === 'sheet-flange' || n.kind === 'sheet-hem' || n.kind === 'sheet-jog' || n.kind === 'sheet-bend' || n.kind === 'sheet-corner-relief' ? n.edges : n.kind === 'shell' || n.kind === 'shell-corner' ? n.open : n.kind === 'shell-walls' ? ('version' in n && n.version === 2 ? [...n.open, ...Object.keys(n.walls)] : [...[n.opening, n.secondOpening, n.thirdOpening, n.fourthOpening].filter((f): f is string => typeof f === 'string'), ...Object.keys(n.walls)]) : n.kind === 'draft' || n.kind === 'full-round' || n.kind === 'face-fillet' || n.kind === 'offset-face' || n.kind === 'replace-face' || n.kind === 'delete-face' || n.kind === 'transform-face' || n.kind === 'cylindrical-wrap' || n.kind === 'project-curve' || n.kind === 'surface-emboss' || n.kind === 'offset-surface' || n.kind === 'text-relief' || n.kind === 'profile-relief' ? n.faces : n.kind === 'hole' && n.face !== undefined ? [n.face] : n.kind === 'mirror' && n.planeFace !== undefined ? [n.planeFace] : n.kind === 'keyway' || n.kind === 'oring-gland' || n.kind === 'connector-opening' || n.kind === 'face-thread' || n.kind === 'face-dome' || n.kind === 'face-knurl' || n.kind === 'crush-rib' || n.kind === 'blind-drill-hole' || n.kind === 'split-face' || n.kind === 'sheet-bead' || n.kind === 'sheet-louver' || n.kind === 'sheet-bridge-lance' || n.kind === 'sheet-extruded-hole' || n.kind === 'sheet-knockout' || n.kind === 'sheet-dimple' || n.kind === 'sheet-convert' || n.kind === 'sheet-gusset' || n.kind === 'sheet-perforate' || n.kind === 'vent' || n.kind === 'web' || n.kind === 'plastic-rest' || n.kind === 'living-hinge' || n.kind === 'snap-groove' || n.kind === 'keyhole-slot' || n.kind === 'captive-nut-slot' || n.kind === 'panel-cutout' || n.kind === 'cable-grommet' || n.kind === 'frame-base-plate' || n.kind === 'frame-lug' || n.kind === 'frame-clamp' || n.kind === 'frame-splice' || n.kind === 'cell-grid' ? [n.face] : [];

/** A drawing dimension's edge names, renamed (null when one of them is gone). */
export function renameDimension(d: DrawingDimension, rename: (name: string) => string | null): DrawingDimension | null {
  if ('edge' in d) { const edge = rename(d.edge); return edge === null ? null : { ...d, edge }; }
  // (A pitch circle's members, and a point at its centre: R14.5.)
  const ring = (r: readonly CentreRef[]) => { const out = r.map(m => { const e = rename(m.edge); return e === null ? null : { ...m, edge: e }; }); return out.some(m => m === null) ? null : out as CentreRef[]; };
  if (d.kind === 'pcd') { const r = ring(d.ring); return r ? { ...d, ring: r } : null; }
  if (d.kind === 'arc-length') { const edge = rename(d.arc.edge); return edge === null ? null : { ...d, arc: { ...d.arc, edge } }; }
  if (d.kind === 'chamfer') {
    const c = rename(d.chamfer.edge), a = rename(d.adjacent.edge);
    return c === null || a === null ? null : { ...d, chamfer: { ...d.chamfer, edge: c }, adjacent: { ...d.adjacent, edge: a } };
  }
  if (d.kind === 'radial-thickness' || d.kind === 'circle-separation') {
    const f = rename(d.first.edge), s = rename(d.second.edge);
    return f === null || s === null ? null : { ...d, first: { ...d.first, edge: f }, second: { ...d.second, edge: s } };
  }
  if (d.kind === 'cylinder-diameter') {
    const face = rename(d.cylinder.face);
    return face === null ? null : { ...d, cylinder: { ...d.cylinder, face } };
  }
  const point = (p: DimPoint): DimPoint | null => {
    if (p.at === 'com') return p;
    if (p.at === 'pcd') { const r = ring(p.ring ?? []); return r ? { ...p, edge: r[0].edge, ring: r } : null; }
    if (p.at === 'virtual-sharp' && p.second) {
      const e1 = rename(p.edge), e2 = rename(p.second.edge);
      return e1 === null || e2 === null ? null : { ...p, edge: e1, second: { ...p.second, edge: e2 } };
    }
    const e = rename(p.edge); return e === null ? null : { ...p, edge: e };
  };
  const a = d.kind === 'linear' ? point(d.a) : (() => { const e = rename(d.a.edge); return e === null ? null : { ...d.a, edge: e }; })();
  const b = d.kind === 'linear' ? point(d.b) : (() => { const e = rename(d.b.edge); return e === null ? null : { ...d.b, edge: e }; })();
  return a === null || b === null ? null : { ...d, a, b } as DrawingDimension;
}
/**
 * Records by body key (`b<k>`, `b<k>_<side>`, keyed by the stable id `n<k>` of the feature that made the body):
 * those of features gone dropped, those of `moved` ids put under the id given. Nothing else changes as features
 * are deleted or moved: the keys are not indices.
 */
export function rekey<T>(rec: Record<string, T>, gone: ReadonlySet<string>, moved: ReadonlyMap<string, string> = new Map()): Record<string, T> {
  return Object.fromEntries(Object.entries(rec).flatMap(([k, v]) => {
    const m = /^b(\d+)(_.*)?$/.exec(k); if (!m) return [[k, v]];
    const id = `n${m[1]}`, to = moved.get(id);
    return to !== undefined ? [[`b${serialOf(to)}${m[2] ?? ''}`, v]] : gone.has(id) ? [] : [[k, v]];
  }));
}
