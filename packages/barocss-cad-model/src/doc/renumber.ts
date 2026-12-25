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
  const n: Record<string, unknown> = { ...(node as unknown as Record<string, unknown>) };
  if (typeof n.sketch === 'number') n.sketch = map(n.sketch);
  const mapPlanar = (s: Extract<ModelNode, { kind: 'midplane' }>['a']): Extract<ModelNode, { kind: 'midplane' }>['a'] =>
    s.kind === 'face' ? { ...s, parent: ref(s.parent) }
      : s.kind === 'plane-ref' ? { ...s, planeRef: map(s.planeRef) }
        : s;
  const mapPt = (p: Extract<ModelNode, { kind: 'three-point-plane' }>['points'][number]): Extract<ModelNode, { kind: 'three-point-plane' }>['points'][number] =>
    p.kind === 'vertex' || p.kind === 'edge-end' ? { ...p, parent: ref(p.parent) }
      : p.kind === 'sketch-point' ? { ...p, sketch: map(p.sketch) }
        : p.kind === 'skeleton-point' ? { ...p, skeleton: map(p.skeleton) }
          : p;

  switch (node.kind) {
    case 'rounded-rectangle-inset':
      n.sourceSketch = map(node.sourceSketch);
      break;
    case 'carve-views':
      n.views = node.views.map(map);
      break;
    case 'cell-grid':
      if (typeof node.cellSketch === 'number') n.cellSketch = map(node.cellSketch);
      break;
    case 'rail-revolve':
      n.profile = map(node.profile);
      n.rail = map(node.rail);
      break;
    case 'surface-loft':
      n.sections = node.sections.map(map);
      break;
    case 'surface-sweep':
      n.profile = map(node.profile);
      n.path = map(node.path);
      break;
    case 'sheet-perforate':
      if (typeof node.boundarySketch === 'number') n.boundarySketch = map(node.boundarySketch);
      break;
    case 'loft':
      n.sections = node.sections.map(s => ({ ...s, sketch: map(s.sketch) }));
      if (node.from) n.from = node.from.map(map);
      break;
    case 'driven-sketch':
      if (node.on) n.on = ref(node.on);
      break;
    case 'sketch':
      if (node.on) n.on = ref(node.on);
      if (node.association !== undefined) n.association = { ...node.association, source: ref(node.association.source) };
      if (Array.isArray(node.projectedRefs)) n.projectedRefs = node.projectedRefs.map(pr => ({ ...pr, sourceBody: ref(pr.sourceBody) }));
      if (node.planeRef !== undefined) n.planeRef = map(node.planeRef);
      if (isObj(node.derivedLink) && typeof node.derivedLink.targetPlaneRef === 'number') {
        n.derivedLink = { ...node.derivedLink, targetPlaneRef: map(node.derivedLink.targetPlaneRef) };
      }
      break;
    case 'plane-along-path': {
      const src = node.source;
      if (src.kind === 'sketch') n.source = { ...src, sketch: map(src.sketch) };
      else if (src.kind === 'skeleton') n.source = { ...src, skeleton: map(src.skeleton) };
      else if (src.kind === 'edge') n.source = { ...src, parent: ref(src.parent) };
      break;
    }
    case 'tangent-plane':
      n.source = { ...node.source, parent: ref(node.source.parent) };
      if (node.referencePoint) n.referencePoint = mapPt(node.referencePoint);
      if (node.parallelPlane) n.parallelPlane = mapPlanar(node.parallelPlane);
      break;
    case 'plane-at-angle': {
      const ax = node.axis;
      if (ax.kind === 'edge') n.axis = { ...ax, parent: ref(ax.parent) };
      else if (ax.kind === 'sketch') n.axis = { ...ax, sketch: map(ax.sketch) };
      else if (ax.kind === 'skeleton') n.axis = { ...ax, skeleton: map(ax.skeleton) };
      if (node.referencePlane) n.referencePlane = mapPlanar(node.referencePlane);
      break;
    }
    case 'three-point-plane':
      n.points = [mapPt(node.points[0]), mapPt(node.points[1]), mapPt(node.points[2])];
      break;
    case 'offset-plane':
      n.source = mapPlanar(node.source);
      break;
    case 'midplane':
      n.a = mapPlanar(node.a);
      n.b = mapPlanar(node.b);
      break;
    case 'extrude':
      if (node.fromObject !== undefined) n.fromObject = remapBoundarySpec(node.fromObject, map, ref);
      if (node.to !== undefined) n.to = remapBoundarySpec(node.to, map, ref);
      if (node.target !== undefined) n.target = ref(node.target);
      break;
    case 'revolve':
      if (node.fromObject !== undefined) n.fromObject = remapBoundarySpec(node.fromObject, map, ref);
      if (node.to !== undefined) n.to = remapBoundarySpec(node.to, map, ref);
      if (node.target !== undefined) n.target = ref(node.target);
      break;
    case 'mirror':
      if (node.planeRef !== undefined) n.planeRef = map(node.planeRef);
      break;
    case 'hole':
      if (node.fromObject !== undefined) n.fromObject = remapBoundarySpec(node.fromObject, map, ref);
      if (node.to !== undefined) n.to = remapBoundarySpec(node.to, map, ref);
      if (node.planeRef !== undefined) n.planeRef = map(node.planeRef);
      break;
    case 'sweep':
      if (Array.isArray(node.path)) {
        n.path = node.path.map(st =>
          st.kind === 'straight' && st.branch?.childSweepNode !== undefined
            ? { ...st, branch: { ...st.branch, childSweepNode: map(st.branch.childSweepNode) } }
            : st,
        );
      }
      if (node.parentBranch !== undefined) {
        n.parentBranch = { ...node.parentBranch, sweepNode: map(node.parentBranch.sweepNode) };
      }
      break;
    case 'thin-extrude':
      if (typeof n.sketch === 'number') n.sketch = map(n.sketch);
      if (node.planeRef !== undefined) n.planeRef = map(node.planeRef);
      if (node.target !== undefined) n.target = ref(node.target);
      if (node.toObject) {
        if (node.toObject.kind === 'body') n.toObject = { ...node.toObject, target: ref(node.toObject.target) };
        else if (node.toObject.kind === 'plane') n.toObject = { kind: 'plane', planeRef: map(node.toObject.planeRef) };
      }
      return n as ModelNode;
    case 'fit-mesh-section':
      n.target = ref(node.target);
      if (node.planeRef !== undefined) n.planeRef = map(node.planeRef);
      break;
    case 'align':
      n.target = 'plane' in node.target ? { plane: map(node.target.plane) } : { ...node.target, body: ref(node.target.body) };
      break;
    case 'rectangular-feature-pattern':
    case 'linear-feature-pattern':
    case 'circular-feature-pattern':
    case 'fill-feature-pattern':
      if (node.source) n.source = ref(node.source);
      break;
    case 'curve-feature-pattern':
      if (node.source) n.source = ref(node.source);
      if ('sketch' in node.path) n.path = { sketch: map(node.path.sketch) };
      break;
    case 'curve-body-pattern': {
      const p = node.path;
      if (isObj(p)) {
        if ('sketch' in p && typeof p.sketch === 'number') n.path = { ...p, sketch: map(p.sketch) };
        else if ('skeleton' in p && typeof p.skeleton === 'number') n.path = { ...p, skeleton: map(p.skeleton) };
        else if ('body' in p && isObj(p.body)) n.path = { ...p, body: ref(p.body) };
      }
      break;
    }
    case 'replace-face':
      if (node.target) n.target = { ...node.target, body: ref(node.target.body) };
      if (node.sheet) n.sheet = ref(node.sheet);
      break;
    case 'face-end-extrude':
      n.target = { ...node.target, body: ref(node.target.body) };
      break;
    case 'offset-face':
      if (node.target) n.target = { ...node.target, body: ref(node.target.body) };
      break;
    case 'gear':
    case 'rack':
    case 'bevel-gear':
    case 'worm':
      if (node.mesh) n.mesh = { ...node.mesh, gear: map(node.mesh.gear) } as GearMesh;
      break;
    case 'oring':
      n.gland = map(node.gland);
      break;
    case 'belt':
      n.wheels = [map(node.wheels[0]), map(node.wheels[1])];
      break;
    case 'connector-body':
      n.opening = map(node.opening);
      break;
    case 'gusset':
    case 'end-cap':
      n.frame = map(node.frame);
      break;
    case 'weld-bead':
      n.frame = map(node.frame);
      n.on = 'member' in node.on ? node.on : 'gusset' in node.on ? { gusset: map(node.on.gusset) } : { cap: map(node.on.cap) };
      break;
    case 'profile-relief':
      n.sketches = node.sketches.map(map);
      break;
    case 'surface-emboss':
      if (node.sketches?.length) n.sketches = node.sketches.map(map);
      break;
    case 'split':
      if (typeof node.toolSketch === 'number') n.toolSketch = map(node.toolSketch);
      if (node.toolSurface) n.toolSurface = ref(node.toolSurface);
      break;
    case 'split-face':
      if (node.curveNode !== undefined) n.curveNode = map(node.curveNode);
      break;
    case 'sweep-curve':
      if (node.pathNode !== undefined) n.pathNode = map(node.pathNode);
      break;
    case 'sheet-lofted-flange':
      n.sketchA = map(node.sketchA);
      n.sketchB = map(node.sketchB);
      break;
    case 'bearing':
      n.shaft = map(node.shaft);
      if (node.housing !== undefined) n.housing = map(node.housing);
      if (isObj(node.housingRef)) {
        const hr = node.housingRef as unknown as Record<string, unknown>;
        if (isObj(hr.body) && typeof hr.body.node === 'number') {
          n.housingRef = { ...hr, body: ref(hr.body as unknown as BodyRef) };
        }
      }
      break;
    case 'key':
      n.shaft = map(node.shaft);
      if (node.hub !== undefined) n.hub = map(node.hub);
      break;
    case 'retaining-ring':
    case 'pin':
      n.shaft = map(node.shaft);
      break;
    case 'band-surface':
    case 'blend-surface':
      n.a = { ...node.a, parent: ref(node.a.parent) };
      n.b = { ...node.b, parent: ref(node.b.parent) };
      break;
    case 'surface-patch':
      if (node.sides) n.sides = node.sides.map(s => ({ ...s, parent: ref(s.parent) }));
      if (node.skeleton !== undefined) n.skeleton = map(node.skeleton);
      if (node.sketch !== undefined) n.sketch = map(node.sketch);
      break;
    case 'network-surface':
      if (node.uSides) n.uSides = node.uSides.map(s => ({ ...s, parent: ref(s.parent) }));
      if (node.vSides) n.vSides = node.vSides.map(s => ({ ...s, parent: ref(s.parent) }));
      break;
    case 'trim-surface':
      n.parent = ref(node.parent);
      if (node.tool.kind === 'body') n.tool = { ...node.tool, target: ref(node.tool.target) };
      return n as ModelNode;
    case 'boundary-fill':
      n.tools = node.tools.map(t => t.kind === 'body' ? { ...t, target: ref(t.target) } : t);
      return n as ModelNode;
    case 'sew':
      if (node.targets?.length) {
        n.targets = node.targets.map(ref);
        return n as ModelNode;
      }
      break;
    case 'frame-member':
      if (node.section.kind === 'sketch') n.section = { ...node.section, sketch: map(node.section.sketch) };
      break;
    case 'frame':
      if (node.follows && !('part' in node.follows)) {
        n.follows = 'skeleton' in node.follows ? { skeleton: map(node.follows.skeleton) } : { sketch: map(node.follows.sketch) };
      }
      if (node.section.kind === 'sketch') n.section = { ...node.section, sketch: map(node.section.sketch) };
      if (node.overrides?.length) {
        n.overrides = node.overrides.map(o => o.section?.kind === 'sketch'
          ? { ...o, section: { ...o.section, sketch: map(o.section.sketch) } }
          : o);
      }
      if (node.trims?.length) {
        n.trims = node.trims.map(t => 'body' in t ? { ...t, body: ref(t.body) } : t);
      }
      break;
  }
  for (const key of ['parent', 'left', 'right', 'tool', 'addTo', 'plateA', 'plateB'] as const) {
    if (isObj(n[key])) n[key] = ref(n[key] as unknown as BodyRef);
  }
  return n as ModelNode;
}
