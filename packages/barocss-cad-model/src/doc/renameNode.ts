import type { CentreRef, DimPoint, DrawingDimension } from './drawingTypes';
import { renameFeatureIds, serialOf } from './ids';
import type { ModelNode } from './nodeTypes';

type PlanarSource = Extract<ModelNode, { kind: 'midplane' }>['a'];
type PlanePoint = Extract<ModelNode, { kind: 'three-point-plane' }>['points'][number];

/** A node's names (fillet and chamfer edges, shell openings, draft faces, holes, sigs) with feature ids replaced. */
export function renameNode(node: ModelNode, rename: (id: string) => string): ModelNode {
  const r = (name: string) => renameFeatureIds(name, rename);
  const withExtras = (out: ModelNode): ModelNode => {
    const next = { ...(out as unknown as Record<string, unknown>) };
    if (out.sigs) next.sigs = Object.fromEntries(Object.entries(out.sigs).map(([name, sig]) => [r(name), sig]));
    if (out.rematched) next.rematched = Object.fromEntries(Object.entries(out.rematched).map(([k, v]) => [r(k), r(v)]));
    return next as ModelNode;
  };
  const patch = (fields: Record<string, unknown>): ModelNode =>
    withExtras({ ...(node as unknown as Record<string, unknown>), ...fields } as ModelNode);
  const rPlanar = (s: PlanarSource): PlanarSource =>
    s.kind === 'face' ? { ...s, faces: s.faces.map(r) } : s;
  const rPt = (p: PlanePoint): PlanePoint =>
    p.kind === 'edge-end' ? { ...p, edge: r(p.edge) } : p;

  switch (node.kind) {
    case 'region-extrude':
      return patch({ sourceFeature: rename(node.sourceFeature) });
    case 'union':
    case 'difference':
      if (node.made?.command === 'offset-face' && typeof node.made.values?.face === 'string') {
        return patch({ made: { ...node.made, values: { ...node.made.values, face: r(node.made.values.face) } } });
      }
      return withExtras(node);
    case 'plane-along-path':
      if (node.source.kind === 'edge') {
        return patch({ source: { ...node.source, edge: r(node.source.edge) } });
      }
      return withExtras(node);
    case 'tangent-plane':
      return patch({
        source: { ...node.source, faces: node.source.faces.map(r) },
        ...(node.referencePoint ? { referencePoint: rPt(node.referencePoint) } : {}),
        ...(node.parallelPlane ? { parallelPlane: rPlanar(node.parallelPlane) } : {}),
      });
    case 'plane-at-angle':
      return patch({
        axis: node.axis.kind === 'edge' ? { ...node.axis, edge: r(node.axis.edge) } : node.axis,
        ...(node.referencePlane ? { referencePlane: rPlanar(node.referencePlane) } : {}),
      });
    case 'three-point-plane':
      return patch({ points: [rPt(node.points[0]), rPt(node.points[1]), rPt(node.points[2])] });
    case 'offset-plane':
      return patch({ source: rPlanar(node.source) });
    case 'midplane':
      return patch({ a: rPlanar(node.a), b: rPlanar(node.b) });
    case 'align':
      return patch({
        source: { ...node.source, feature: rename(node.source.feature), face: r(node.source.face) },
        target: 'plane' in node.target ? node.target : { ...node.target, feature: rename(node.target.feature), face: r(node.target.face) },
      });
    case 'revolve':
      if (node.axisRef) {
        return patch({ axisRef: { ...node.axisRef, sourceFeature: rename(node.axisRef.sourceFeature), edge: r(node.axisRef.edge) } });
      }
      return withExtras(node);
    case 'sketch':
      if (node.pocketFloor || node.projectedRefs?.length) {
        return patch({
          ...(node.pocketFloor ? { pocketFloor: { ...node.pocketFloor, sourceFeature: rename(node.pocketFloor.sourceFeature), face: r(node.pocketFloor.face) } } : {}),
          ...(node.projectedRefs?.length ? { projectedRefs: node.projectedRefs.map(pr => ({ ...pr, entityName: r(pr.entityName) })) } : {}),
        });
      }
      return withExtras(node);
    case 'thin-extrude':
      if (node.toObject?.kind === 'body' && node.toObject.faces?.length) {
        return patch({ toObject: { ...node.toObject, faces: node.toObject.faces.map(r) } });
      }
      return withExtras(node);
    case 'fillet':
    case 'chamfer':
      return patch({ edges: node.edges.map(r) });
    case 'sheet-flange':
    case 'sheet-hem':
    case 'sheet-jog':
    case 'sheet-bend':
    case 'sheet-corner-relief':
      return patch({ edges: [r(node.edges[0])] });
    case 'sheet-path-flange':
      if (node.edges) return patch({ edges: node.edges.map(r) });
      return withExtras(node);
    case 'tab-and-slot':
      return patch({ edges: [r(node.edges[0])], faces: [r(node.faces[0])] });
    case 'dogbone':
      return patch({
        ...(node.edges ? { edges: node.edges.map(r) } : {}),
        ...(node.faces ? { faces: node.faces.map(r) } : {}),
      });
    case 'shell':
    case 'shell-corner':
      return patch({ open: node.open.map(r) });
    case 'shell-walls':
      if ('version' in node && node.version === 2) {
        return patch({
          open: node.open.map(r),
          walls: Object.fromEntries(Object.entries(node.walls).map(([name, thickness]) => [r(name), thickness])),
        });
      }
      return patch({
        opening: node.opening === null ? null : r(node.opening),
        ...(node.secondOpening !== undefined ? { secondOpening: r(node.secondOpening) } : {}),
        ...(node.thirdOpening !== undefined ? { thirdOpening: r(node.thirdOpening) } : {}),
        ...(node.fourthOpening !== undefined ? { fourthOpening: r(node.fourthOpening) } : {}),
        walls: Object.fromEntries(Object.entries(node.walls).map(([name, thickness]) => [r(name), thickness])),
      });
    case 'delete-face':
      return patch({ faces: node.faces.map(r) as [string, ...string[]] });
    case 'transform-face':
      return patch({ faces: node.faces.map(r) });
    case 'replace-face':
      if (node.sheet) {
        return patch({ faces: [r(node.faces[0])], sheet: node.sheet });
      }
      return patch({
        faces: [r(node.faces[0])],
        target: { ...node.target, feature: rename(node.target.feature), face: r(node.target.face) },
      });
    case 'offset-face': {
      const { target, distance, ...rest } = node;
      const recipe = { ...rest, faces: [r(node.faces[0])] as [string] };
      return withExtras(target
        ? { ...recipe, target: { ...target, feature: rename(target.feature), face: r(target.face) } }
        : { ...recipe, distance });
    }
    case 'draft':
      return node.hingeEdge !== undefined
        ? patch({ faces: node.faces.map(r), hingeEdge: r(node.hingeEdge) })
        : patch({ faces: node.faces.map(r) });
    case 'full-round':
    case 'project-curve':
    case 'surface-emboss':
    case 'offset-surface':
      return patch({ faces: node.faces.map(r) });
    case 'cylindrical-wrap':
    case 'text-relief':
    case 'profile-relief':
      return patch({ faces: [r(node.faces[0])] });
    case 'face-fillet':
      return patch({ faces: [r(node.faces[0]), r(node.faces[1])] });
    case 'band-surface':
    case 'blend-surface':
      return patch({ a: { ...node.a, edges: node.a.edges.map(r) }, b: { ...node.b, edges: node.b.edges.map(r) } });
    case 'surface-patch':
      return patch({
        ...(node.sides ? { sides: node.sides.map(s => ({ ...s, edges: s.edges.map(r), ...(s.face ? { face: r(s.face) } : {}) })) } : {}),
      });
    case 'ruled-surface':
      return patch({
        ...(node.edges ? { edges: node.edges.map(r) } : {}),
        ...(node.referenceFace ? { referenceFace: r(node.referenceFace) } : {}),
      });
    case 'extend-surface':
      return patch({ ...(node.edges ? { edges: node.edges.map(r) } : {}) });
    case 'hole':
      if (node.face !== undefined) return patch({ face: r(node.face) });
      return withExtras(node);
    case 'mirror':
      if (node.planeFace !== undefined) return patch({ planeFace: r(node.planeFace) });
      return withExtras(node);
    case 'keyway':
    case 'oring-gland':
    case 'connector-opening':
    case 'face-thread':
    case 'face-dome':
    case 'crush-rib':
    case 'blind-drill-hole':
    case 'split-face':
    case 'sheet-bead':
    case 'sheet-louver':
    case 'sheet-bridge-lance':
    case 'sheet-extruded-hole':
    case 'sheet-knockout':
    case 'sheet-dimple':
    case 'sheet-convert':
    case 'sheet-gusset':
    case 'sheet-perforate':
    case 'vent':
    case 'web':
    case 'plastic-rest':
    case 'living-hinge':
    case 'snap-groove':
    case 'keyhole-slot':
    case 'frame-base-plate':
    case 'frame-lug':
    case 'frame-clamp':
    case 'frame-splice':
    case 'cell-grid':
      return patch({ face: r(node.face) });
    default:
      return withExtras(node);
  }
}

/** The persistent names a node is built on. */
export function named(n: ModelNode): readonly string[] {
  switch (n.kind) {
    case 'plane-along-path':
      return n.source.kind === 'edge' ? [n.source.edge] : [];
    case 'tangent-plane':
      return [...n.source.faces, ...(n.referencePoint?.kind === 'edge-end' ? [n.referencePoint.edge] : []), ...(n.parallelPlane?.kind === 'face' ? n.parallelPlane.faces : [])];
    case 'plane-at-angle':
      return [...(n.axis.kind === 'edge' ? [n.axis.edge] : []), ...(n.referencePlane?.kind === 'face' ? n.referencePlane.faces : [])];
    case 'three-point-plane':
      return n.points.flatMap(p => p.kind === 'edge-end' ? [p.edge] : []);
    case 'midplane':
      return [...(n.a.kind === 'face' ? n.a.faces : []), ...(n.b.kind === 'face' ? n.b.faces : [])];
    case 'offset-plane':
      return n.source.kind === 'face' ? n.source.faces : [];
    case 'draft':
      return n.hingeEdge !== undefined ? [...n.faces, n.hingeEdge] : n.faces;
    case 'band-surface':
    case 'blend-surface':
      return [...n.a.edges, ...n.b.edges];
    case 'surface-patch':
      return (n.sides ?? []).flatMap(s => s.edges);
    case 'ruled-surface':
    case 'extend-surface':
      return n.edges ?? [];
    case 'tab-and-slot':
      return [...n.edges, ...n.faces];
    case 'dogbone':
      return [...(n.edges ?? []), ...(n.faces ?? [])];
    case 'sheet-path-flange':
      return n.edges ?? [];
    case 'fillet':
    case 'chamfer':
    case 'sheet-flange':
    case 'sheet-hem':
    case 'sheet-jog':
    case 'sheet-bend':
    case 'sheet-corner-relief':
      return n.edges;
    case 'shell':
    case 'shell-corner':
      return n.open;
    case 'shell-walls':
      return 'version' in n && n.version === 2
        ? [...n.open, ...Object.keys(n.walls)]
        : [...[n.opening, n.secondOpening, n.thirdOpening, n.fourthOpening].filter((f): f is string => typeof f === 'string'), ...Object.keys(n.walls)];
    case 'full-round':
    case 'face-fillet':
    case 'offset-face':
    case 'replace-face':
    case 'delete-face':
    case 'transform-face':
    case 'cylindrical-wrap':
    case 'project-curve':
    case 'surface-emboss':
    case 'offset-surface':
    case 'text-relief':
    case 'profile-relief':
      return n.faces;
    case 'hole':
      return n.face !== undefined ? [n.face] : [];
    case 'mirror':
      return n.planeFace !== undefined ? [n.planeFace] : [];
    case 'keyway':
    case 'oring-gland':
    case 'connector-opening':
    case 'face-thread':
    case 'face-dome':
    case 'face-knurl':
    case 'crush-rib':
    case 'blind-drill-hole':
    case 'split-face':
    case 'sheet-bead':
    case 'sheet-louver':
    case 'sheet-bridge-lance':
    case 'sheet-extruded-hole':
    case 'sheet-knockout':
    case 'sheet-dimple':
    case 'sheet-convert':
    case 'sheet-gusset':
    case 'sheet-perforate':
    case 'vent':
    case 'web':
    case 'plastic-rest':
    case 'living-hinge':
    case 'snap-groove':
    case 'keyhole-slot':
    case 'captive-nut-slot':
    case 'panel-cutout':
    case 'cable-grommet':
    case 'frame-base-plate':
    case 'frame-lug':
    case 'frame-clamp':
    case 'frame-splice':
    case 'cell-grid':
      return [n.face];
    default:
      return [];
  }
}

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
