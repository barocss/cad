import { assertRevolveAxisBindings } from './revolveAxis';
import { assertPocketFloorBindings } from './pocketFloor';
import { fillPatternDocumentProblem } from './fillFeaturePattern';
// A sub-assembly as one part: a document's own features, then each visible instance's features placed as
// they stand (their mates were solved when the file was saved), renumbered after them. Inserted into
// another assembly, it is then one instance with several bodies whose faces mate like any part's.
import { directFaceDocumentProblem } from '../doc/validateFaceEdits';
import { placedDoc } from './placedDoc';
import { prefixDoc } from '../doc/graph';
import { isDimObject, resolveDim, type BodyRef, type Dim, type MemberSection, type ModelNode, type StudioDoc } from '../doc/types';
import { nextSerial, renameFeatureIds, withIds } from '../doc/ids';
import { cutsOf } from './assemblyCut';
import { refusal } from './refusal';
import { regionExtrudeProblem } from './regionExtrude';
import { assertRouteBundleDocument } from './routeBundle';
import { curvePatternDocumentProblem } from './curveFeaturePattern';

/** The document with its instances folded in as features (nested sub-assemblies too). */
export function flattenAssembly(doc: StudioDoc): StudioDoc { return flattenPlan(doc).doc; }

/**
 * The folded document, and where each shown instance's ids start in it: that instance's feature `n<d>` is
 * `n<d + serial>` in the folded document (occurrences.ts reads names back through this, so it cannot drift).
 */
export function flattenPlan(doc: StudioDoc): { doc: StudioDoc; placed: { id: string; serial: number }[] } {
  const faceEditProblem = directFaceDocumentProblem(doc);
  if (faceEditProblem) throw refusal('BAD_VALUE', faceEditProblem);
  assertPocketFloorBindings(doc);
  assertRevolveAxisBindings(doc);
  const pathProblem = fillPatternDocumentProblem(doc) ?? curvePatternDocumentProblem({ instances: [{ doc }] });
  if (pathProblem) throw refusal('VALUE', pathProblem);
  if (doc.nodes.some(n => n.kind === 'rounded-rectangle-inset')) throw refusal('BAD_REFERENCE', 'Rounded inset: flattening the stored recipe is not supported.');
  if (doc.nodes.some(n => n.kind === 'driven-sketch')) throw refusal('BAD_REFERENCE', 'Driven sketch: flattening named recipes is not supported.');
  assertRouteBundleDocument(doc);
  if (doc.schema === 4 || Object.prototype.hasOwnProperty.call(doc, 'routeBundles') || doc.nodes.some(n => Object.prototype.hasOwnProperty.call(n, 'routeBundleMember'))) throw refusal('BAD_REFERENCE', 'Route bundle: flattening linked route documents is not supported.');
  if (doc.nodes.some(n => n.kind === 'sketch' && n.association !== undefined)) throw refusal('BAD_REFERENCE', 'Associative sketch: flattening recipes is not supported.');
  if (doc.nodes.some(n => n.kind === 'band-surface')) throw refusal('BAD_REFERENCE', 'Band surface: flattening a document with bands is not supported.');
  const regionProblem = regionExtrudeProblem(doc, true);
  if (regionProblem) throw refusal('BAD_REFERENCE', `Extrude region: ${regionProblem}`);
  const own: StudioDoc = { ...doc, instances: undefined, mates: undefined, instancePatterns: undefined, render: undefined, direct: undefined };
  const shown = (doc.instances ?? []).filter(i => !i.hidden);
  if (!shown.length) return { doc: own, placed: [] };
  let nodes = withIds(own).nodes;
  const placedAt: { id: string; serial: number }[] = [];
  for (const inst of shown) {
    // (placedDoc folds the instance's own instances first. Its features' ids move past every id so far, the
    // document's handed-out ones too: with none deleted, by its node count, as its names always moved.)
    // (Roadmap 10 ⑤: a sub-assembly's own cuts are taken from its parts as they are folded in.)
    const placed = withIds(placedDoc(inst, cutsOf(inst, doc).length ? doc : undefined)), serial = nextSerial({ nodes, nextId: own.nextId });
    nodes = [...nodes, ...placed.nodes.map(n => shiftNode(inlineParameters(n, placed.parameters), nodes.length, serial))];
    placedAt.push({ id: inst.id, serial });
  }
  return { doc: prefixDoc({ ...own, nodes, nextId: nextSerial({ nodes, nextId: own.nextId }) }, nodes.length), placed: placedAt };
}

function shiftBoundary<T>(spec: T, k: number): T {
  if (!spec || typeof spec !== 'object') return spec;
  const obj = spec as Record<string, unknown>;
  if (typeof obj.planeRef === 'number') return { ...obj, planeRef: obj.planeRef + k } as T;
  if (typeof obj.constructPoint === 'number') return { ...obj, constructPoint: obj.constructPoint + k } as T;
  if (obj.constructPoint && typeof obj.constructPoint === 'object' && !Array.isArray(obj.constructPoint)) {
    const cp = obj.constructPoint as { node?: unknown; point?: unknown };
    if (typeof cp.node === 'number') return { ...obj, constructPoint: { ...cp, node: cp.node + k } } as T;
  }
  return spec;
}

/**
 * A node's references to earlier nodes moved `k` on (indices), and its feature ids, its own and those inside
 * face and edge names, `s` on (serials).
 */
function shiftNode(node: ModelNode, k: number, s: number): ModelNode {
  const ref = (r: BodyRef): BodyRef => ({ ...r, node: r.node + k });
  const id = (x: string) => x.replace(/^n(\d+)/, (_, d: string) => `n${Number(d) + s}`), name = (x: string) => renameFeatureIds(x, id);
  if (node.id !== undefined) node = { ...node, id: id(node.id) };
  if ((node.kind === 'union' || node.kind === 'difference') && node.made?.command === 'offset-face'
    && typeof node.made.values?.face === 'string') node = { ...node, made: { ...node.made, values: { ...node.made.values, face: name(node.made.values.face) } } };
  // (What the studio keeps by name — references' signatures, re-match marks — renamed alike.)
  if (node.sigs) node = { ...node, sigs: Object.fromEntries(Object.entries(node.sigs).map(([n, v]) => [name(n), v])) };
  if (node.rematched) node = { ...node, rematched: Object.fromEntries(Object.entries(node.rematched).map(([n, v]) => [name(n), name(v)])) };
  switch (node.kind) {
    case 'rounded-rectangle-inset': throw refusal('BAD_REFERENCE', 'Rounded inset: flattening the stored recipe is not supported.');
    case 'driven-sketch': throw refusal('BAD_REFERENCE', 'Driven sketch: flattening named recipes is not supported.');
    case 'face-end-extrude': throw refusal('BAD_REFERENCE', 'Extrude to face: flattening a placed recipe is not supported.');
    case 'plane-along-path': {
      const src = node.source;
      if (src.kind === 'direct') throw refusal('BAD_REFERENCE', 'Plane along path: flattening a direct-curve plane is not supported.');
      if (src.kind === 'sketch') return { ...node, source: { ...src, sketch: src.sketch + k } };
      if (src.kind === 'skeleton') return { ...node, source: { ...src, skeleton: src.skeleton + k } };
      if (src.kind === 'edge') return { ...node, source: { ...src, parent: ref(src.parent), edge: name(src.edge) } };
      return node;
    }
    case 'tangent-plane':
    case 'plane-at-angle':
    case 'three-point-plane':
    case 'midplane':
    case 'offset-plane': {
      const shiftPlanar = (s: Extract<typeof node, { kind: 'midplane' }>['a']): typeof s =>
        s.kind === 'face' ? { ...s, parent: ref(s.parent), faces: s.faces.map(name) }
          : s.kind === 'plane-ref' ? { ...s, planeRef: s.planeRef + k }
            : s;
      const shiftPt = (p: Extract<typeof node, { kind: 'three-point-plane' }>['points'][number]): typeof p =>
        p.kind === 'vertex' ? { ...p, parent: ref(p.parent) }
          : p.kind === 'edge-end' ? { ...p, parent: ref(p.parent), edge: name(p.edge) }
            : p.kind === 'sketch-point' ? { ...p, sketch: p.sketch + k }
              : p.kind === 'skeleton-point' ? { ...p, skeleton: p.skeleton + k }
                : p;
      if (node.kind === 'tangent-plane') {
        return {
          ...node,
          source: { parent: ref(node.source.parent), faces: node.source.faces.map(name) },
          ...(node.referencePoint ? { referencePoint: shiftPt(node.referencePoint) } : {}),
          ...(node.parallelPlane ? { parallelPlane: shiftPlanar(node.parallelPlane) } : {}),
        };
      }
      if (node.kind === 'plane-at-angle') {
        const ax = node.axis;
        const axis = ax.kind === 'edge' ? { ...ax, parent: ref(ax.parent), edge: name(ax.edge) }
          : ax.kind === 'sketch' ? { ...ax, sketch: ax.sketch + k }
            : ax.kind === 'skeleton' ? { ...ax, skeleton: ax.skeleton + k }
              : ax;
        return {
          ...node,
          axis,
          ...(node.referencePlane ? { referencePlane: shiftPlanar(node.referencePlane) } : {}),
        };
      }
      if (node.kind === 'three-point-plane') {
        return { ...node, points: [shiftPt(node.points[0]), shiftPt(node.points[1]), shiftPt(node.points[2])] };
      }
      if (node.kind === 'offset-plane') {
        return { ...node, source: shiftPlanar(node.source) };
      }
      return { ...node, a: shiftPlanar(node.a), b: shiftPlanar(node.b) };
    }
    case 'sketch': return {
      ...node, ...(node.on ? { on: ref(node.on) } : {}),
      ...(node.planeRef !== undefined ? { planeRef: node.planeRef + k } : {}),
      ...(node.pocketFloor ? { pocketFloor: { ...node.pocketFloor, sourceFeature: id(node.pocketFloor.sourceFeature), face: name(node.pocketFloor.face) } } : {}),
    };
    case 'thicken': return node.parent ? { ...node, parent: ref(node.parent) } : node;
    case 'text': case 'import': case 'base-feature': case 'mesh': case 'point-cloud': case 'thread': case 'subd': case 'gear': case 'internal-gear': case 'bevel-gear': case 'worm': case 'worm-wheel': case 'spring': case 'cam': case 'pipe-flange': case 'lobed-knob': case 'ratchet-wheel': case 'geneva-wheel': case 'handwheel': case 'eye-bolt': case 'shaft-collar': case 'bellcrank': case 't-slot-nut': case 'clevis-fork': case 'turnbuckle': case 'jaw-coupling': case 'pillow-block': case 'frame-corner-bracket': case 'wing-nut': case 'rod-end': case 'sprocket': case 'pulley': case 'coupling': case 'shaft': case 'key': case 'retaining-ring': case 'pin': case 'bearing': case 'oring': case 'rack': case 'library': case 'sheet-contour': return node;
    case 'sew': return node.targets?.length ? { ...node, targets: node.targets.map(ref) } : node;
    case 'region-extrude': return { ...node, sketch: node.sketch + k, sourceFeature: id(node.sourceFeature) };
    case 'revolve': return {
      ...node,
      sketch: node.sketch + k,
      ...(node.target ? { target: ref(node.target) } : {}),
      ...(node.axisRef ? { axisRef: { ...node.axisRef, sourceFeature: id(node.axisRef.sourceFeature), edge: name(node.axisRef.edge) } } : {}),
      ...(node.fromObject ? { fromObject: shiftBoundary(node.fromObject, k) } : {}),
      ...(node.to ? { to: shiftBoundary(node.to, k) } : {}),
    };
    case 'extrude': return {
      ...node,
      sketch: node.sketch + k,
      ...(node.target ? { target: ref(node.target) } : {}),
      ...(node.fromObject ? { fromObject: shiftBoundary(node.fromObject, k) } : {}),
      ...(node.to !== undefined ? {
        to: node.to === 'next'
          ? 'next'
          : 'target' in node.to
            ? { ...node.to, target: ref(node.to.target), ...(node.to.faces ? { faces: node.to.faces.map(name) } : {}) }
            : shiftBoundary(node.to, k),
      } : {}),
    };
    case 'sweep': return {
      ...node,
      sketch: node.sketch + k,
      path: node.path.map(st => st.kind === 'straight' && st.branch?.childSweepNode !== undefined
        ? { ...st, branch: { ...st.branch, childSweepNode: st.branch.childSweepNode + k } }
        : st),
      ...(node.parentBranch ? { parentBranch: { ...node.parentBranch, sweepNode: node.parentBranch.sweepNode + k } } : {}),
    };
    case 'sheet-base': return { ...node, sketch: node.sketch + k };
    case 'thin-extrude': return {
      ...node,
      ...(node.sketch !== undefined ? { sketch: node.sketch + k } : {}),
      ...(node.planeRef !== undefined ? { planeRef: node.planeRef + k } : {}),
      ...(node.target !== undefined ? { target: ref(node.target) } : {}),
      ...(node.toObject ? {
        toObject: node.toObject.kind === 'body'
          ? { ...node.toObject, target: ref(node.toObject.target), ...(node.toObject.faces ? { faces: node.toObject.faces.map(name) } : {}) }
          : node.toObject.kind === 'plane'
            ? { kind: 'plane', planeRef: node.toObject.planeRef + k }
            : node.toObject,
      } : {}),
    };
    case 'sweep-curve': return { ...node, sketch: node.sketch + k, ...(node.pathNode !== undefined ? { pathNode: node.pathNode + k } : {}) };
    case 'project-curve': return { ...node, parent: ref(node.parent), faces: node.faces.map(name), ...(node.sketch !== undefined ? { sketch: node.sketch + k } : {}) };
    case 'surface-emboss': return {
      ...node,
      parent: ref(node.parent),
      faces: node.faces.map(name),
      ...(node.sketch !== undefined ? { sketch: node.sketch + k } : {}),
      ...(node.sketches !== undefined ? { sketches: node.sketches.map(s => s + k) } : {}),
    };
    case 'frame-member': return node.section.kind === 'sketch' ? { ...node, section: { kind: 'sketch', sketch: node.section.sketch + k } } : node;
    case 'skeleton': return node;
    case 'band-surface': throw refusal('BAD_REFERENCE', 'Band surface: a part with a band cannot be placed in an assembly yet.');
    case 'blend-surface': return { ...node, a: { parent: ref(node.a.parent), edges: node.a.edges.map(name) }, b: { parent: ref(node.b.parent), edges: node.b.edges.map(name) } };
    case 'surface-patch': return { ...node, ...(node.sides ? { sides: node.sides.map(s => ({ ...s, parent: ref(s.parent), edges: s.edges.map(name), ...(s.face ? { face: name(s.face) } : {}) })) } : {}) };
    case 'network-surface': return {
      ...node,
      ...(node.uSides ? { uSides: node.uSides.map(s => ({ ...s, parent: ref(s.parent), edges: s.edges.map(name) })) } : {}),
      ...(node.vSides ? { vSides: node.vSides.map(s => ({ ...s, parent: ref(s.parent), edges: s.edges.map(name) })) } : {}),
    };
    case 'surface-extrude': return {
      ...node,
      ...(node.sketch !== undefined ? { sketch: node.sketch + k } : {}),
      ...(node.parent ? { parent: ref(node.parent) } : {}),
      ...(node.edges ? { edges: node.edges.map(name) } : {}),
      ...(node.referenceFace ? { referenceFace: name(node.referenceFace) } : {}),
    };
    case 'surface-revolve': return { ...node, sketch: node.sketch + k };
    case 'rail-revolve': return { ...node, profile: node.profile + k, rail: node.rail + k };
    case 'surface-loft': return { ...node, sections: node.sections.map(s => s + k) };
    case 'surface-sweep': return { ...node, profile: node.profile + k, path: node.path + k };
    case 'offset-surface': return { ...node, parent: ref(node.parent), faces: node.faces.map(name) };
    case 'ruled-surface': return { ...node, ...(node.parent ? { parent: ref(node.parent) } : {}), ...(node.edges ? { edges: node.edges.map(name) } : {}), ...(node.referenceFace ? { referenceFace: name(node.referenceFace) } : {}) };
    case 'trim-surface': return { ...node, parent: ref(node.parent), tool: node.tool.kind === 'body' ? { ...node.tool, target: ref(node.tool.target) } : node.tool };
    case 'extend-surface': return { ...node, parent: ref(node.parent), ...(node.edges ? { edges: node.edges.map(name) } : {}) };
    case 'cap-surface': return { ...node, parent: ref(node.parent) };
    case 'reverse-surface': return { ...node, parent: ref(node.parent) };
    case 'unstitch-surface': return { ...node, parent: ref(node.parent), ...(node.faces ? { faces: node.faces.map(name) } : {}) };
    case 'untrim-surface': return { ...node, parent: ref(node.parent), ...(node.faces ? { faces: node.faces.map(name) } : {}) };
    case 'boundary-fill': return { ...node, tools: node.tools.map(t => t.kind === 'body' ? { ...t, target: ref(t.target) } : t) };
    // (R12c.6b, D161: the wheels a belt runs on.)
    case 'belt': return { ...node, wheels: [node.wheels[0] + k, node.wheels[1] + k] };
    case 'connector-body': return { ...node, opening: node.opening + k };
    case 'gusset': case 'end-cap': return { ...node, frame: node.frame + k };
    case 'weld-bead': return {
      ...node,
      frame: node.frame + k,
      on: 'member' in node.on ? node.on : 'gusset' in node.on ? { gusset: node.on.gusset + k } : { cap: node.on.cap + k },
    };
    case 'frame': {
      const shift = (sec: MemberSection): MemberSection => sec.kind === 'sketch' ? { kind: 'sketch', sketch: sec.sketch + k } : sec;
      return { ...node, ...(node.follows && !('part' in node.follows) ? { follows: 'skeleton' in node.follows ? { skeleton: node.follows.skeleton + k } : { sketch: node.follows.sketch + k } } : {}), section: shift(node.section), ...(node.overrides ? { overrides: node.overrides.map(o => o.section ? { ...o, section: shift(o.section) } : o) } : {}), ...(node.trims ? { trims: node.trims.map(t => 'body' in t ? { ...t, body: ref(t.body) } : t) } : {}) };
    }
    case 'loft': return { ...node, sections: node.sections.map(s => ({ ...s, sketch: s.sketch + k })), ...(node.from ? { from: node.from.map(i => i + k) } : {}) };
    case 'union': case 'intersect': return { ...node, left: ref(node.left), right: ref(node.right) };
    case 'difference': return { ...node, parent: ref(node.parent), tool: ref(node.tool) };
    case 'linear-feature-pattern': case 'circular-feature-pattern': case 'rectangular-feature-pattern': case 'fill-feature-pattern': case 'curve-feature-pattern':
      return { ...node, parent: ref(node.parent), ...(node.source ? { source: ref(node.source) } : {}) };
    case 'curve-body-pattern': {
      const path = 'sketch' in node.path ? { sketch: node.path.sketch + k }
        : 'skeleton' in node.path ? { skeleton: node.path.skeleton + k }
        : 'body' in node.path ? { body: ref(node.path.body), edges: node.path.edges.map(name), ...(node.path.face ? { face: name(node.path.face) } : {}) }
        : node.path;
      return { ...node, parent: ref(node.parent), path };
    }
    case 'chamfer': case 'fillet': return { ...node, parent: ref(node.parent), edges: node.edges.map(name) };
    case 'sheet-flange': case 'sheet-hem': case 'sheet-jog': case 'sheet-bend': case 'sheet-corner-relief': return { ...node, parent: ref(node.parent), edges: [name(node.edges[0])] };
    case 'sheet-path-flange': return {
      ...node,
      ...(node.parent ? { parent: ref(node.parent) } : {}),
      ...(node.edges ? { edges: node.edges.map(name) } : {}),
      ...(node.sketch !== undefined ? { sketch: node.sketch + k } : {}),
    };
    case 'sheet-bead': return {
      ...node,
      parent: ref(node.parent),
      face: name(node.face),
      ...(node.sketch !== undefined ? { sketch: node.sketch + k } : {}),
    };
    case 'sheet-louver': return {
      ...node,
      parent: ref(node.parent),
      face: name(node.face),
    };
    case 'sheet-extruded-hole': return {
      ...node,
      parent: ref(node.parent),
      face: name(node.face),
    };
    case 'sheet-bridge-lance': return {
      ...node,
      parent: ref(node.parent),
      face: name(node.face),
    };
    case 'sheet-knockout': return {
      ...node,
      parent: ref(node.parent),
      face: name(node.face),
    };
    case 'sheet-card-guide': return {
      ...node,
      parent: ref(node.parent),
      face: name(node.face),
    };
    case 'sheet-half-shear': return {
      ...node,
      parent: ref(node.parent),
      face: name(node.face),
    };
    case 'sheet-lance-tab': return {
      ...node,
      parent: ref(node.parent),
      face: name(node.face),
    };
    case 'sheet-flat-cut': return {
      ...node,
      parent: ref(node.parent),
    };
    case 'sheet-dimple': return {
      ...node,
      parent: ref(node.parent),
      face: name(node.face),
    };
    case 'sheet-convert': return {
      ...node,
      parent: ref(node.parent),
      face: name(node.face),
    };
    case 'sheet-gusset': return {
      ...node,
      parent: ref(node.parent),
      face: name(node.face),
    };
    case 'sheet-lofted-flange': return {
      ...node,
      sketchA: node.sketchA + k,
      sketchB: node.sketchB + k,
    };
    case 'sheet-perforate': return {
      ...node,
      parent: ref(node.parent),
      face: name(node.face),
      ...(node.boundarySketch !== undefined ? { boundarySketch: node.boundarySketch + k } : {}),
      ...(node.sketch !== undefined ? { sketch: node.sketch + k } : {}),
    };
    case 'cell-grid': return {
      ...node,
      parent: ref(node.parent),
      face: name(node.face),
      ...(node.sketch !== undefined ? { sketch: node.sketch + k } : {}),
      ...(node.cellSketch !== undefined ? { cellSketch: node.cellSketch + k } : {}),
    };
    case 'tab-and-slot': return { ...node, plateA: ref(node.plateA), edges: [name(node.edges[0])], plateB: ref(node.plateB), faces: [name(node.faces[0])] };
    case 'finger-joint': return { ...node, plateA: ref(node.plateA), plateB: ref(node.plateB) };
    case 'dogbone': return { ...node, parent: ref(node.parent), ...(node.edges ? { edges: node.edges.map(name) } : {}), ...(node.faces ? { faces: node.faces.map(name) } : {}) };
    case 'draft': return { ...node, parent: ref(node.parent), faces: node.faces.map(name),
      ...(node.hingeEdge !== undefined ? { hingeEdge: name(node.hingeEdge) } : {}) };
    case 'full-round': return { ...node, parent: ref(node.parent), faces: node.faces.map(name) };
    case 'replace-face': return { ...node, parent: ref(node.parent), faces: [name(node.faces[0])],
      target: { ...node.target, body: ref(node.target.body), feature: id(node.target.feature), face: name(node.target.face) } };
    case 'offset-face':
      return node.target
        ? { ...node, parent: ref(node.parent), faces: [name(node.faces[0])], target: { ...node.target, body: ref(node.target.body), feature: id(node.target.feature), face: name(node.target.face) } }
        : { ...node, parent: ref(node.parent), faces: [name(node.faces[0])] };
    case 'cylindrical-wrap': case 'text-relief': return { ...node, parent: ref(node.parent), faces: [name(node.faces[0])] };
    case 'delete-face': return { ...node, parent: ref(node.parent), faces: node.faces.map(name) as [string, ...string[]] };
    case 'defeature': return {
      ...node,
      parent: ref(node.parent),
      ...(node.keepFaces?.length ? { keepFaces: node.keepFaces.map(name) } : {}),
    };
    case 'split-line': return {
      ...node,
      parent: ref(node.parent),
      faces: node.faces.map(name),
      ...(node.sketch !== undefined ? { sketch: node.sketch } : {}),
    };
    case 'profile-relief': return { ...node, parent: ref(node.parent), faces: [name(node.faces[0])], sketches: node.sketches.map(s => s + k) };
    case 'transform-face': return { ...node, parent: ref(node.parent), faces: node.faces.map(name) };
    case 'direct-move-edge': return { ...node, parent: ref(node.parent), edges: node.edges.map(name), ...(node.targetFace ? { targetFace: name(node.targetFace) } : {}) };
    case 'face-fillet': return { ...node, parent: ref(node.parent), faces: [name(node.faces[0]), name(node.faces[1])] };
    case 'face-thread': case 'face-dome': case 'crush-rib': case 'face-knurl': case 'blind-drill-hole': return { ...node, parent: ref(node.parent), face: name(node.face) };
    case 'split-face': return {
      ...node,
      parent: ref(node.parent),
      face: name(node.face),
      ...(node.names !== undefined ? { names: node.names.map(name) } : {}),
      ...(node.curveNode !== undefined ? { curveNode: node.curveNode + k } : {}),
    };
    case 'shell': case 'shell-corner': return { ...node, parent: ref(node.parent), open: node.open.map(name) };
    case 'shell-walls':
      if ('version' in node && node.version === 2) {
        return {
          ...node,
          parent: ref(node.parent),
          open: node.open.map(name),
          walls: Object.fromEntries(Object.entries(node.walls).map(([face, thickness]) => [name(face), thickness])),
        };
      }
      return { ...node, parent: ref(node.parent), opening: node.opening === null ? null : name(node.opening),
        ...(node.secondOpening === undefined ? {} : { secondOpening: name(node.secondOpening) }),
        ...(node.thirdOpening === undefined ? {} : { thirdOpening: name(node.thirdOpening) }),
        ...(node.fourthOpening === undefined ? {} : { fourthOpening: name(node.fourthOpening) }),
        walls: Object.fromEntries(Object.entries(node.walls).map(([face, thickness]) => [name(face), thickness])) };
    case 'align': return {
      ...node,
      parent: ref(node.parent),
      source: { ...node.source, feature: id(node.source.feature), face: name(node.source.face) },
      target: 'plane' in node.target
        ? { plane: node.target.plane + k }
        : { ...node.target, body: ref(node.target.body), feature: id(node.target.feature), face: name(node.target.face) },
    };
    case 'hole': return {
      ...node,
      parent: ref(node.parent),
      ...(node.face ? { face: name(node.face) } : {}),
      ...(node.planeRef !== undefined ? { planeRef: node.planeRef + k } : {}),
      ...(node.fromObject ? { fromObject: shiftBoundary(node.fromObject, k) } : {}),
      ...(node.to !== undefined ? { to: node.to === 'through' ? 'through' : shiftBoundary(node.to, k) } : {}),
    };
    case 'carve-views': return {
      ...node,
      views: node.views.map(v => v + k),
    };
    case 'mirror': return {
      ...node,
      parent: ref(node.parent),
      ...(node.planeFace ? { planeFace: name(node.planeFace) } : {}),
      ...(node.planeRef !== undefined ? { planeRef: node.planeRef + k } : {}),
    };
    case 'fit-mesh-section': return {
      ...node,
      target: ref(node.target),
      ...(node.planeRef !== undefined ? { planeRef: node.planeRef + k } : {}),
    };
    default: return { ...node, parent: ref(node.parent) };
  }
}

/** Parameter references replaced by their values (the parts' parameters may share names). */
function inlineParameters(node: ModelNode, parameters: Record<string, number>): ModelNode {
  if (node.kind === 'mesh') return node;
  const font = node.kind === 'text' || node.kind === 'text-relief' ? node.font : node.kind === 'surface-emboss' ? node.text?.font : undefined;
  const walk = (v: unknown): unknown => {
    if (font && v === font) return v;
    if (ArrayBuffer.isView(v)) return v;
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      if (isDimObject(v)) return (resolveDim(v, parameters) ?? 0) as Dim;
      return Object.fromEntries(Object.entries(v).map(([key, x]) => [key, walk(x)]));
    }
    return v;
  };
  return walk(node) as ModelNode;
}
