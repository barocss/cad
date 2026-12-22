// Renumbers node-index references across ModelNode records when upstream nodes are inserted, deleted, or collapsed.
import type { BodyRef, GearMesh, ModelNode } from './nodeTypes';
import { isObj } from '../util/guards';
import { remapRegisteredNodeRefs } from './featureNodeRegistry';

function remapBoundarySpec(
  spec: unknown,
  map: (i: number) => number,
  ref: (r: BodyRef) => BodyRef,
): unknown {
  if (!isObj(spec)) return spec;
  const s = { ...spec } as Record<string, unknown>;
  if (typeof s.planeRef === 'number') s.planeRef = map(s.planeRef);
  if (typeof s.constructPoint === 'number') {
    s.constructPoint = map(s.constructPoint);
  } else if (isObj(s.constructPoint) && !Array.isArray(s.constructPoint) && typeof s.constructPoint.node === 'number') {
    s.constructPoint = { ...s.constructPoint, node: map(s.constructPoint.node) };
  }
  if (isObj(s.target) && typeof s.target.node === 'number' && typeof s.target.side === 'string') {
    s.target = ref(s.target as unknown as BodyRef);
  }
  return s;
}

/**
 * Rewrites all node-index references inside `node` through `map`.
 * (String feature IDs `n<k>` remain stable across index shifts.)
 */
export function renumber(node: ModelNode, map: (i: number) => number): ModelNode {
  const registered = remapRegisteredNodeRefs(node, map);
  if (registered) return registered;
  const ref = (r: BodyRef): BodyRef => ({ ...r, node: map(r.node) });
  const n = { ...node } as Record<string, unknown> & ModelNode;
  if ('sketch' in n && typeof n.sketch === 'number') n.sketch = map(n.sketch);
  if (n.kind === 'rounded-rectangle-inset') n.sourceSketch = map(n.sourceSketch);
  if (n.kind === 'carve-views') {
    (n as Extract<ModelNode, { kind: 'carve-views' }>).views = n.views.map(map);
  }
  if (n.kind === 'cell-grid' && typeof n.cellSketch === 'number') {
    (n as Extract<ModelNode, { kind: 'cell-grid' }>).cellSketch = map(n.cellSketch);
  }
  if (n.kind === 'rail-revolve') {
    (n as Extract<ModelNode, { kind: 'rail-revolve' }>).profile = map(n.profile);
    (n as Extract<ModelNode, { kind: 'rail-revolve' }>).rail = map(n.rail);
  }
  if (n.kind === 'surface-loft') {
    (n as Extract<ModelNode, { kind: 'surface-loft' }>).sections = n.sections.map(map);
  }
  if (n.kind === 'surface-sweep') {
    (n as Extract<ModelNode, { kind: 'surface-sweep' }>).profile = map(n.profile);
    (n as Extract<ModelNode, { kind: 'surface-sweep' }>).path = map(n.path);
  }
  if (n.kind === 'sheet-perforate' && typeof n.boundarySketch === 'number') {
    (n as Extract<ModelNode, { kind: 'sheet-perforate' }>).boundarySketch = map(n.boundarySketch);
  }
  if (n.kind === 'loft') {
    (n as Extract<ModelNode, { kind: 'loft' }>).sections = n.sections.map(s => ({ ...s, sketch: map(s.sketch) }));
    if (n.from) (n as { from: number[] }).from = n.from.map(map);
  }
  if ((n.kind === 'sketch' || n.kind === 'driven-sketch') && n.on) (n as { on: BodyRef }).on = ref(n.on);
  if (n.kind === 'sketch' && n.association !== undefined) n.association = { ...n.association, source: ref(n.association.source) };
  if (n.kind === 'sketch' && Array.isArray(n.projectedRefs)) {
    n.projectedRefs = n.projectedRefs.map(pr => ({ ...pr, sourceBody: ref(pr.sourceBody) }));
  }
  if (n.kind === 'plane-along-path') {
    const src = n.source;
    if (src.kind === 'sketch') n.source = { ...src, sketch: map(src.sketch) };
    else if (src.kind === 'skeleton') n.source = { ...src, skeleton: map(src.skeleton) };
    else if (src.kind === 'edge') n.source = { ...src, parent: ref(src.parent) };
  }
  if (n.kind === 'tangent-plane' || n.kind === 'plane-at-angle' || n.kind === 'three-point-plane' || n.kind === 'midplane' || n.kind === 'offset-plane') {
    const mapPlanar = (s: Extract<ModelNode, { kind: 'midplane' }>['a']): typeof s =>
      s.kind === 'face' ? { ...s, parent: ref(s.parent) }
        : s.kind === 'plane-ref' ? { ...s, planeRef: map(s.planeRef) }
          : s;
    const mapPt = (p: Extract<ModelNode, { kind: 'three-point-plane' }>['points'][number]): typeof p =>
      p.kind === 'vertex' || p.kind === 'edge-end' ? { ...p, parent: ref(p.parent) }
        : p.kind === 'sketch-point' ? { ...p, sketch: map(p.sketch) }
          : p.kind === 'skeleton-point' ? { ...p, skeleton: map(p.skeleton) }
            : p;
    if (n.kind === 'tangent-plane') {
      n.source = { ...n.source, parent: ref(n.source.parent) };
      if (n.referencePoint) n.referencePoint = mapPt(n.referencePoint);
      if (n.parallelPlane) n.parallelPlane = mapPlanar(n.parallelPlane);
    } else if (n.kind === 'plane-at-angle') {
      const ax = n.axis;
      if (ax.kind === 'edge') n.axis = { ...ax, parent: ref(ax.parent) };
      else if (ax.kind === 'sketch') n.axis = { ...ax, sketch: map(ax.sketch) };
      else if (ax.kind === 'skeleton') n.axis = { ...ax, skeleton: map(ax.skeleton) };
      if (n.referencePlane) n.referencePlane = mapPlanar(n.referencePlane);
    } else if (n.kind === 'three-point-plane') {
      n.points = [mapPt(n.points[0]), mapPt(n.points[1]), mapPt(n.points[2])];
    } else if (n.kind === 'offset-plane') {
      n.source = mapPlanar(n.source);
    } else {
      n.a = mapPlanar(n.a);
      n.b = mapPlanar(n.b);
    }
  }
  if (n.kind === 'sketch' && n.planeRef !== undefined) n.planeRef = map(n.planeRef);
  if (n.kind === 'sketch' && isObj(n.derivedLink) && typeof n.derivedLink.targetPlaneRef === 'number') {
    n.derivedLink = { ...n.derivedLink, targetPlaneRef: map(n.derivedLink.targetPlaneRef) };
  }
  if (n.kind === 'extrude' || n.kind === 'revolve' || n.kind === 'hole') {
    if (n.fromObject !== undefined) (n as { fromObject: unknown }).fromObject = remapBoundarySpec(n.fromObject, map, ref);
    if (n.to !== undefined) (n as { to: unknown }).to = remapBoundarySpec(n.to, map, ref);
    if (n.kind === 'extrude' && n.target !== undefined) (n as { target: BodyRef }).target = ref(n.target);
  }
  if (n.kind === 'sweep') {
    if (Array.isArray(n.path)) {
      n.path = n.path.map(st =>
        st.kind === 'straight' && st.branch?.childSweepNode !== undefined
          ? { ...st, branch: { ...st.branch, childSweepNode: map(st.branch.childSweepNode) } }
          : st,
      );
    }
    if (n.parentBranch !== undefined) {
      n.parentBranch = { ...n.parentBranch, sweepNode: map(n.parentBranch.sweepNode) };
    }
  }
  if (n.kind === 'thin-extrude') {
    if (n.sketch !== undefined) (n as { sketch: number }).sketch = map(n.sketch);
    if (n.planeRef !== undefined) (n as { planeRef: number }).planeRef = map(n.planeRef);
    if (n.target !== undefined) (n as { target: BodyRef }).target = ref(n.target);
    if (n.toObject) {
      if (n.toObject.kind === 'body') n.toObject = { ...n.toObject, target: ref(n.toObject.target) };
      else if (n.toObject.kind === 'plane') n.toObject = { kind: 'plane', planeRef: map(n.toObject.planeRef) };
    }
    return n;
  }
  if (n.kind === 'hole' && n.planeRef !== undefined) n.planeRef = map(n.planeRef);
  if (n.kind === 'fit-mesh-section') {
    (n as { target: BodyRef }).target = ref(n.target);
    if (n.planeRef !== undefined) n.planeRef = map(n.planeRef);
  }
  if (n.kind === 'align') n.target = 'plane' in n.target ? { plane: map(n.target.plane) } : { ...n.target, body: ref(n.target.body) };
  if ((n.kind === 'rectangular-feature-pattern' || n.kind === 'linear-feature-pattern' || n.kind === 'circular-feature-pattern' || n.kind === 'fill-feature-pattern' || n.kind === 'curve-feature-pattern') && n.source) {
    n.source = ref(n.source);
  }
  if (n.kind === 'replace-face' || n.kind === 'face-end-extrude' || (n.kind === 'offset-face' && n.target)) {
    n.target = { ...n.target, body: ref(n.target.body) };
  }
  if ((n.kind === 'gear' || n.kind === 'rack' || n.kind === 'bevel-gear' || n.kind === 'worm') && n.mesh) {
    (n as { mesh: GearMesh }).mesh = { ...n.mesh, gear: map(n.mesh.gear) };
  }
  if (n.kind === 'oring') (n as { gland: number }).gland = map(n.gland);
  if (n.kind === 'belt') (n as { wheels: [number, number] }).wheels = [map(n.wheels[0]), map(n.wheels[1])];
  if (n.kind === 'connector-body') (n as { opening: number }).opening = map(n.opening);
  if (n.kind === 'gusset' || n.kind === 'end-cap') (n as { frame: number }).frame = map(n.frame);
  if (n.kind === 'weld-bead') {
    (n as { frame: number }).frame = map(n.frame);
    n.on = 'member' in n.on ? n.on : 'gusset' in n.on ? { gusset: map(n.on.gusset) } : { cap: map(n.on.cap) };
  }
  if (n.kind === 'profile-relief') (n as { sketches: number[] }).sketches = n.sketches.map(map);
  if (n.kind === 'surface-emboss' && n.sketches?.length) n.sketches = n.sketches.map(map);
  if (n.kind === 'split-face' && n.curveNode !== undefined) n.curveNode = map(n.curveNode);
  if (n.kind === 'sweep-curve' && n.pathNode !== undefined) n.pathNode = map(n.pathNode);
  if (n.kind === 'sheet-lofted-flange') {
    (n as { sketchA: number }).sketchA = map(n.sketchA);
    (n as { sketchB: number }).sketchB = map(n.sketchB);
  }
  if (n.kind === 'bearing') {
    (n as { shaft: number }).shaft = map(n.shaft);
    if (n.housing !== undefined) (n as { housing: number }).housing = map(n.housing);
  }
  if (n.kind === 'key' || n.kind === 'retaining-ring' || n.kind === 'pin') {
    (n as { shaft: number }).shaft = map(n.shaft);
    if (n.kind === 'key' && n.hub !== undefined) (n as { hub: number }).hub = map(n.hub);
  }
  if (n.kind === 'band-surface' || n.kind === 'blend-surface') {
    (n as { a: unknown }).a = { ...n.a, parent: ref(n.a.parent) };
    (n as { b: unknown }).b = { ...n.b, parent: ref(n.b.parent) };
  }
  if (n.kind === 'surface-patch' && n.sides) n.sides = n.sides.map(s => ({ ...s, parent: ref(s.parent) }));
  if (n.kind === 'network-surface') {
    if (n.uSides) n.uSides = n.uSides.map(s => ({ ...s, parent: ref(s.parent) }));
    if (n.vSides) n.vSides = n.vSides.map(s => ({ ...s, parent: ref(s.parent) }));
  }
  if (n.kind === 'trim-surface') {
    n.parent = ref(n.parent);
    if (n.tool.kind === 'body') n.tool = { ...n.tool, target: ref(n.tool.target) };
    return n;
  }
  if (n.kind === 'boundary-fill') {
    n.tools = n.tools.map(t => t.kind === 'body' ? { ...t, target: ref(t.target) } : t);
    return n;
  }
  if (n.kind === 'sew' && n.targets?.length) {
    n.targets = n.targets.map(ref);
    return n;
  }
  for (const key of ['parent', 'left', 'right', 'tool', 'addTo', 'plateA', 'plateB'] as const) {
    if (isObj(n[key])) (n as Record<string, unknown>)[key] = ref(n[key] as unknown as BodyRef);
  }
  if (n.kind === 'frame-member' && n.section.kind === 'sketch') {
    n.section = { ...n.section, sketch: map(n.section.sketch) };
  }
  if (n.kind === 'frame') {
    if (n.follows && !('part' in n.follows)) {
      (n as { follows: unknown }).follows = 'skeleton' in n.follows ? { skeleton: map(n.follows.skeleton) } : { sketch: map(n.follows.sketch) };
    }
    if (n.section.kind === 'sketch') n.section = { ...n.section, sketch: map(n.section.sketch) };
    if (n.overrides?.length) {
      n.overrides = n.overrides.map(o => o.section?.kind === 'sketch'
        ? { ...o, section: { ...o.section, sketch: map(o.section.sketch) } }
        : o);
    }
    if (n.trims?.length) {
      n.trims = n.trims.map(t => 'body' in t ? { ...t, body: ref(t.body) } : t);
    }
  }
  return n;
}
