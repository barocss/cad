// Document feature-graph DAG, rollback bar, body keys, frame geometry, and pure document builders.
import { BarocssError } from '@barocss/cad/api';
import { rotationMatrix } from '../util/rotation';
import { bodyKeyFor, featureId, nextSerial, nodeIndexOf as nodeIndexOfLocal, withIds } from './ids';
import { isBodyRootNode } from './featureNodeRegistry';
import { renumber } from './renumber';
import { splitOutputNodesProblem } from './splitOutput';
import {
  dimNumber, emptyDoc, followsIndex, frameSegmentEnds, isSolidNode, STUDIO_DOC_FIELDS,
  type BodyRef, type Dim, type FrameGeometryCode, type ModelFrameSegment,
  type ModelNode, type PartInstance, type SketchNode, type StudioDoc,
} from './types';

const docRefusal = (code: 'BAD_REFERENCE' | 'VALUE', message: string): BarocssError =>
  new BarocssError(code, `[${code}] ${message}`);

/** The fields a command makes from the model (the rest are the document's own: looks, render, requirements …). */
const MODEL_FIELDS: ReadonlySet<string> = new Set(['nodes', 'outputs']);

/**
 * A command's result `next`, built on the evaluated document `was`, with every field it left as it found there
 * taken from the document `doc` as it is now (the evaluated one follows model edits only): nothing the document
 * holds is dropped because a command rebuilt it from a copy.
 */
export function carryOver(next: StudioDoc, was: StudioDoc, doc: StudioDoc): StudioDoc {
  // A change built on the document itself is its own newest: what it cleared stays cleared. (Told by its model
  // being the document's very nodes, or by a field it holds that only the document has.)
  if (next.nodes === doc.nodes || STUDIO_DOC_FIELDS.some(k => !MODEL_FIELDS.has(k) && doc[k] !== undefined && doc[k] !== was[k] && next[k] === doc[k])) return next;
  const out: Record<string, unknown> = { ...next };
  for (const k of STUDIO_DOC_FIELDS) if (!MODEL_FIELDS.has(k) && next[k] === was[k] && doc[k] !== was[k]) { if (doc[k] === undefined) delete out[k]; else out[k] = doc[k]; }
  return out as unknown as StudioDoc;
}

/**
 * What a node depends on: what it is built on (`parentsOf`), and what it only refers to — a meshing gear's other
 * gear. Deleting and moving features keep to these; a body's own line (its look, its steps) follows `parentsOf`.
 */
export function usesOf(node: ModelNode, nodes?: readonly ModelNode[]): number[] {
  switch (node.kind) {
    case 'oring': return [node.gland];
    case 'connector-body': return [node.opening];
    case 'gusset':
    case 'end-cap': return [node.frame];
    case 'weld-bead': return [node.frame, ...('gusset' in node.on ? [node.on.gusset] : 'cap' in node.on ? [node.on.cap] : [])];
    case 'belt': return [...node.wheels];
    case 'bearing': return [node.shaft, ...(node.housing !== undefined ? [node.housing] : [])];
    case 'key': return [node.shaft, ...(node.hub !== undefined ? [node.hub] : [])];
    case 'retaining-ring':
    case 'pin': return [node.shaft];
    case 'gear':
    case 'rack':
    case 'bevel-gear':
    case 'worm': return node.mesh ? [node.mesh.gear] : parentsOf(node);
    // (A frame refers to the bodies its members are trimmed to, FR3b: not built on them.)
    case 'frame': return node.trims?.some(t => 'body' in t) ? [...parentsOf(node), ...node.trims.flatMap(t => 'body' in t ? [t.body.node] : [])] : parentsOf(node);
    case 'revolve': return node.axisRef
      ? [...new Set([...parentsOf(node), ...(nodes ? nodes.flatMap((_, i) => featureId(nodes, i) === node.axisRef!.sourceFeature ? [i] : []) : [])])]
      : parentsOf(node);
    case 'align': return [node.parent.node, 'plane' in node.target ? node.target.plane : node.target.body.node];
    case 'hole': return parentsOf(node);
    case 'rectangular-feature-pattern':
    case 'linear-feature-pattern':
    case 'circular-feature-pattern':
    case 'fill-feature-pattern':
      return node.source ? [node.parent.node, node.source.node] : parentsOf(node);
    case 'curve-feature-pattern': {
      const deps = node.source ? [node.parent.node, node.source.node] : parentsOf(node);
      return 'sketch' in node.path ? [...deps, node.path.sketch] : deps;
    }
    case 'curve-body-pattern':
      return [node.parent.node, ...('sketch' in node.path ? [node.path.sketch] : 'skeleton' in node.path ? [node.path.skeleton] : 'body' in node.path && node.path.body.node !== node.parent.node ? [node.path.body.node] : [])];
    case 'face-end-extrude': return [node.sketch, node.target.body.node];
    case 'sweep-curve': return node.pathNode !== undefined ? [node.sketch, node.pathNode] : parentsOf(node);
    case 'split': {
      const deps = [node.parent.node];
      if (node.toolSketch !== undefined && !deps.includes(node.toolSketch)) deps.push(node.toolSketch);
      if (node.toolSurface !== undefined && !deps.includes(node.toolSurface.node)) deps.push(node.toolSurface.node);
      return deps;
    }
    case 'split-face': return node.curveNode !== undefined ? [node.parent.node, node.curveNode] : parentsOf(node);
    case 'offset-face': return node.target ? [node.parent.node, node.target.body.node] : parentsOf(node);
    case 'replace-face': return node.target ? [node.parent.node, node.target.body.node] : node.sheet ? [node.parent.node, node.sheet.node] : parentsOf(node);
    case 'trim-surface': return node.tool.kind === 'body' ? [node.parent.node, node.tool.target.node] : parentsOf(node);
    case 'thin-extrude': return parentsOf(node);
    case 'extrude': return node.cutDepth === 'through' ? throughCutSources(node, nodes) : parentsOf(node);
    default: return parentsOf(node);
  }
}

function throughCutSources(node: Extract<ModelNode, { kind: 'extrude' }>, nodes?: readonly ModelNode[]): number[] {
  const sketch = nodes?.[node.sketch];
  const base = parentsOf(node);
  return sketch?.kind === 'sketch' && sketch.on && !base.includes(sketch.on.node) ? [...base, sketch.on.node] : base;
}

function boundaryDeps(spec: unknown): number[] {
  if (!spec || typeof spec !== 'object') return [];
  const obj = spec as Record<string, unknown>;
  if (typeof obj.planeRef === 'number') return [obj.planeRef];
  if (typeof obj.constructPoint === 'number') return [obj.constructPoint];
  if (obj.constructPoint && typeof obj.constructPoint === 'object' && !Array.isArray(obj.constructPoint)) {
    const cp = obj.constructPoint as { node?: unknown };
    if (typeof cp.node === 'number') return [cp.node];
  }
  if (obj.target && typeof obj.target === 'object') {
    const t = obj.target as { node?: unknown };
    if (typeof t.node === 'number') return [t.node];
  }
  return [];
}

export function parentsOf(node: ModelNode): number[] {
  switch (node.kind) {
    case 'plane-along-path':
      return node.source.kind === 'sketch' ? [node.source.sketch]
        : node.source.kind === 'skeleton' ? [node.source.skeleton]
        : node.source.kind === 'edge' ? [node.source.parent.node]
        : [];
    case 'tangent-plane':
    case 'plane-at-angle':
    case 'three-point-plane':
    case 'midplane':
    case 'offset-plane': {
      const refDep = (x: unknown): number[] => {
        if (!x || typeof x !== 'object') return [];
        const r = x as { parent?: { node: number }; sketch?: number; skeleton?: number; planeRef?: number };
        if (r.parent) return [r.parent.node];
        if (r.sketch !== undefined) return [r.sketch];
        if (r.skeleton !== undefined) return [r.skeleton];
        if (r.planeRef !== undefined) return [r.planeRef];
        return [];
      };
      if (node.kind === 'tangent-plane') return [node.source.parent.node, ...refDep(node.referencePoint), ...refDep(node.parallelPlane)];
      if (node.kind === 'plane-at-angle') return [...refDep(node.axis), ...refDep(node.referencePlane)];
      if (node.kind === 'three-point-plane') return node.points.flatMap(pt => refDep(pt));
      if (node.kind === 'offset-plane') return refDep(node.source);
      return [...refDep(node.a), ...refDep(node.b)];
    }
    case 'driven-sketch': return [];
    case 'rounded-rectangle-inset': return [node.sourceSketch];
    case 'sketch': {
      const planeDeps = node.planeRef !== undefined ? [node.planeRef] : [];
      if (node.derivedLink?.targetPlaneRef !== undefined && !planeDeps.includes(node.derivedLink.targetPlaneRef)) {
        planeDeps.push(node.derivedLink.targetPlaneRef);
      }
      if (node.projectedRefs?.length) {
        for (const pref of node.projectedRefs) {
          if (Number.isInteger(pref.sourceBody?.node) && pref.sourceBody.node >= 0 && !planeDeps.includes(pref.sourceBody.node)) {
            planeDeps.push(pref.sourceBody.node);
          }
        }
      }
      if (node.association === undefined) {
        if (node.pocketFloor && node.on && !planeDeps.includes(node.on.node)) planeDeps.push(node.on.node);
        return planeDeps;
      }
      const a = node.association;
      if (!a || a.kind !== 'planar-face-outline-inset' || a.version !== 1 || !a.source || !Number.isInteger(a.source.node) || a.source.node < 0 || a.source.side !== 'solid' || Object.keys(a.source).some(k => k !== 'node' && k !== 'side') || typeof a.sourceFeature !== 'string' || !a.sourceFeature || typeof a.face !== 'string' || !a.face || a.face.includes('+') || !Number.isFinite(a.insetMM) || a.insetMM <= 0) throw docRefusal('BAD_REFERENCE', 'Associative sketch: the stored recipe is malformed.');
      if (!planeDeps.includes(a.source.node)) planeDeps.push(a.source.node);
      return planeDeps;
    }
    case 'extrude': return [
      node.sketch,
      ...boundaryDeps(node.fromObject),
      ...boundaryDeps(node.to),
      ...(node.target ? [node.target.node] : []),
    ];
    case 'revolve': return [
      node.sketch,
      ...boundaryDeps(node.fromObject),
      ...boundaryDeps(node.to),
      ...(node.target ? [node.target.node] : []),
    ];
    case 'region-extrude': case 'face-end-extrude': case 'sheet-base': return [node.sketch];
    case 'sweep': return node.parentBranch !== undefined ? [node.sketch, node.parentBranch.sweepNode] : [node.sketch];
    case 'thin-extrude': return [
      ...(node.sketch !== undefined ? [node.sketch] : []),
      ...(node.planeRef !== undefined ? [node.planeRef] : []),
      ...(node.toObject?.kind === 'body' ? [node.toObject.target.node] : node.toObject?.kind === 'plane' ? [node.toObject.planeRef] : []),
      ...(node.op && node.op !== 'new' && node.target ? [node.target.node] : []),
    ];
    case 'sweep-curve': return node.pathNode !== undefined ? [node.sketch, node.pathNode] : [node.sketch];
    case 'split': {
      const deps = [node.parent.node];
      if (node.toolSketch !== undefined && !deps.includes(node.toolSketch)) deps.push(node.toolSketch);
      if (node.toolSurface !== undefined && !deps.includes(node.toolSurface.node)) deps.push(node.toolSurface.node);
      return deps;
    }
    case 'split-face': return node.curveNode !== undefined ? [node.parent.node, node.curveNode] : [node.parent.node];
    case 'loft': return [...node.sections.map(s => s.sketch), ...(node.from ?? [])];
    case 'library': return node.addTo ? [node.addTo.node] : [];
    case 'thicken': return node.parent ? [node.parent.node] : [];
    case 'text': case 'import': case 'base-feature': case 'mesh': case 'point-cloud': case 'thread': case 'subd': case 'gear': case 'internal-gear': case 'bevel-gear': case 'worm': case 'worm-wheel': case 'bolt': case 'nut': case 'spring': case 'cam': case 'sprocket': case 'pulley': case 'belt': case 'coupling': case 'connector-body': case 'gusset': case 'end-cap': case 'weld-bead': case 'shaft': case 'key': case 'retaining-ring': case 'pin': case 'bearing': case 'oring': case 'rack': case 'pipe-flange': case 'lobed-knob': case 'ratchet-wheel': case 'geneva-wheel': case 'handwheel': case 'eye-bolt': case 'shaft-collar': case 'bellcrank': case 't-slot-nut': case 'clevis-fork': case 'turnbuckle': case 'jaw-coupling': case 'pillow-block': case 'frame-corner-bracket': case 'wing-nut': case 'rod-end': case 'sheet-contour': case 'skeleton': return [];
    case 'sew': return node.targets?.length ? [...new Set(node.targets.map(r => r.node))] : [];
    case 'profile-relief': return [node.parent.node, ...node.sketches];
    case 'band-surface': case 'blend-surface': return node.a.parent.node === node.b.parent.node ? [node.a.parent.node] : [node.a.parent.node, node.b.parent.node];
    case 'project-curve': return node.sketch !== undefined ? [node.parent.node, node.sketch] : [node.parent.node];
    case 'surface-emboss': {
      const deps: number[] = [node.parent.node];
      if (node.sketch !== undefined) deps.push(node.sketch);
      if (node.sketches?.length) deps.push(...node.sketches);
      return deps;
    }
    case 'network-surface': return [...new Set([...(node.uSides ?? []), ...(node.vSides ?? [])].map(s => s.parent.node))];
    case 'surface-patch': return [...new Set([...(node.sides ?? []).map(s => s.parent.node), ...(node.skeleton !== undefined ? [node.skeleton] : []), ...(node.sketch !== undefined ? [node.sketch] : [])])];
    case 'surface-extrude': return node.sketch !== undefined ? [node.sketch] : node.parent ? [node.parent.node] : [];
    case 'surface-revolve': return [node.sketch];
    case 'rail-revolve': return [node.profile, node.rail];
    case 'surface-loft': return [...node.sections];
    case 'surface-sweep': return [node.profile, node.path];
    case 'ruled-surface': return node.parent ? [node.parent.node] : [];
    case 'offset-surface': return [node.parent.node];
    case 'trim-surface': case 'extend-surface': case 'cap-surface': case 'reverse-surface': case 'unstitch-surface': case 'untrim-surface': return [node.parent.node];
    case 'boundary-fill': return [...new Set(node.tools.filter((t): t is { kind: 'body'; target: BodyRef } => t.kind === 'body').map(t => t.target.node))];
    case 'frame-member': return node.section.kind === 'sketch' ? [node.section.sketch] : [];
    case 'frame': return [...(node.follows && followsIndex(node.follows) !== null ? [followsIndex(node.follows)!] : []), ...[node.section, ...(node.overrides ?? []).map(o => o.section)].flatMap(sec => sec?.kind === 'sketch' ? [sec.sketch] : [])];
    case 'union': case 'intersect': return [node.left.node, node.right.node];
    case 'carve-views': return [...node.views];
    case 'difference': return [node.parent.node, node.tool.node];
    case 'vent': return node.sketch !== undefined ? [node.parent.node, node.sketch] : [node.parent.node];
    case 'cell-grid': {
      const deps: number[] = [node.parent.node];
      if (node.sketch !== undefined && !deps.includes(node.sketch)) deps.push(node.sketch);
      if (node.cellSketch !== undefined && !deps.includes(node.cellSketch)) deps.push(node.cellSketch);
      return deps;
    }
    case 'tab-and-slot': case 'finger-joint': return node.plateA.node === node.plateB.node ? [node.plateA.node] : [node.plateA.node, node.plateB.node];
    case 'sheet-path-flange': return [...(node.parent ? [node.parent.node] : []), ...(node.sketch !== undefined ? [node.sketch] : [])];
    case 'sheet-lofted-flange': return [node.sketchA, node.sketchB];
    case 'sheet-bead': return node.sketch !== undefined ? [node.parent.node, node.sketch] : [node.parent.node];
    case 'sheet-perforate': {
      const sk = node.boundarySketch ?? node.sketch;
      return sk !== undefined ? [node.parent.node, sk] : [node.parent.node];
    }
    case 'hole': return [
      node.parent.node,
      ...(node.planeRef !== undefined ? [node.planeRef] : []),
      ...boundaryDeps(node.fromObject),
      ...boundaryDeps(node.to),
    ];
    case 'mirror': return node.planeRef !== undefined ? [node.parent.node, node.planeRef] : [node.parent.node];
    case 'fit-mesh-section': return node.planeRef !== undefined ? [node.target.node, node.planeRef] : [node.target.node];
    default: {
      const rec = node as unknown as { parent?: BodyRef; sketch?: number };
      const out: number[] = [];
      if (rec.parent && typeof rec.parent.node === 'number') out.push(rec.parent.node);
      if (typeof rec.sketch === 'number') out.push(rec.sketch);
      return out;
    }
  }
}

function separatePatternPartCount(nodes: readonly ModelNode[], index: number, seen = new Set<number>()): number {
  if (seen.has(index)) return 1;
  const node = nodes[index];
  if (!node) return 1;
  seen.add(index);
  if ((node.kind === 'linear-pattern' || node.kind === 'circular-pattern') && node.result === 'separate') {
    if (!Number.isInteger(node.count) || node.count < 1) return 1;
    const base = node.parent.side === 'solid' ? separatePatternPartCount(nodes, node.parent.node, seen) : 1;
    return base * node.count;
  }
  if (node.kind === 'curve-body-pattern' && node.result === 'separate') {
    const staticCount = node.spacingMode === 'count' ? node.count : node.spacingMode === 'ratios' ? node.ratios?.length : node.count;
    return typeof staticCount === 'number' && Number.isInteger(staticCount) && staticCount > 1 ? staticCount : 1;
  }
  return 1;
}

/** Solid nodes that no later solid node consumes: the visible bodies of a model prefix. */
export function leafBodies(nodes: readonly ModelNode[]): BodyRef[] {
  const splitProblem = splitOutputNodesProblem(nodes);
  if (splitProblem) throw docRefusal('BAD_REFERENCE', splitProblem);
  const consumed = new Set<string>();
  const addConsumed = (r: BodyRef) => consumed.add(r.side === 'solid' ? String(r.node) : `${r.node}_${r.side}`);
  nodes.forEach(node => {
    switch (node.kind) {
      case 'face-end-extrude':
      case 'region-extrude':
        return;
      case 'extrude':
      case 'thin-extrude':
      case 'revolve':
        if (node.op && node.op !== 'new' && node.target) addConsumed(node.target);
        return;
      case 'library':
        if (node.addTo) addConsumed(node.addTo);
        return;
      case 'untrim-surface':
        if (node.keepParent) return;
        addConsumed(node.parent);
        return;
      case 'union':
        addConsumed(node.left);
        addConsumed(node.right);
        return;
      case 'intersect':
        addConsumed(node.left);
        if (!node.keepTool) addConsumed(node.right);
        return;
      case 'difference':
        addConsumed(node.parent);
        if (!node.keepTool) addConsumed(node.tool);
        return;
      case 'tab-and-slot':
      case 'finger-joint':
        addConsumed(node.plateA);
        addConsumed(node.plateB);
        return;
      case 'boundary-fill':
        for (const t of node.tools) if (t.kind === 'body') addConsumed(t.target);
        return;
      case 'sew':
        for (const t of node.targets ?? []) addConsumed(t);
        return;
      case 'sheet-path-flange':
      case 'thicken':
        if (node.parent) addConsumed(node.parent);
        return;
      default: {
        if (isBodyRootNode(node)) return;
        const parent = (node as unknown as { parent?: BodyRef }).parent;
        if (parent) addConsumed(parent);
        return;
      }
    }
  });
  const refs: BodyRef[] = [];
  nodes.forEach((node, index) => {
    if (!isSolidNode(node) || consumed.has(String(index))) return;
    const originIdx = unwrapSolidTransformNodeIndex(nodes, index);
    const origin = nodes[originIdx];
    const sideConsumed = (side: string) =>
      consumed.has(`${index}_${side}`) || (originIdx !== index && consumed.has(`${originIdx}_${side}`));
    switch (origin.kind) {
      case 'split':
        (['negative', 'positive'] as const).forEach(side => { if ((!origin.outputSide || origin.outputSide === side) && !sideConsumed(side)) refs.push({ node: index, side }); });
        return;
      case 'tab-and-slot':
      case 'finger-joint':
        (['part0', 'part1'] as const).forEach(side => { if (!sideConsumed(side)) refs.push({ node: index, side }); });
        return;
      case 'import':
        if ((origin.solids ?? 1) > 1) {
          Array.from({ length: origin.solids! }, (_, k) => `part${k}` as const).forEach(side => { if (!sideConsumed(side)) refs.push({ node: index, side }); });
          return;
        }
        break;
      case 'frame': {
        const indices = frameIndices(nodes, origin);
        if (origin.bends !== undefined || indices.length > 1) {
          indices.forEach(k => { const side = `part${k}` as const; if (!sideConsumed(side)) refs.push({ node: index, side }); });
          return;
        }
        break;
      }
      case 'mesh':
      case 'unstitch-surface':
        if ((origin.pieces ?? 1) > 1) {
          Array.from({ length: origin.pieces! }, (_, k) => `part${k}` as const).forEach(side => { if (!sideConsumed(side)) refs.push({ node: index, side }); });
          return;
        }
        break;
      case 'linear-pattern':
      case 'circular-pattern':
        if (origin.result === 'separate') {
          const total = separatePatternPartCount(nodes, originIdx);
          if (total > 1) {
            Array.from({ length: total }, (_, k) => `part${k}` as const).forEach(side => { if (!sideConsumed(side)) refs.push({ node: index, side }); });
            return;
          }
        }
        break;
      case 'curve-body-pattern':
        if (origin.result === 'separate') {
          const staticCount = origin.spacingMode === 'count' ? origin.count : origin.spacingMode === 'ratios' ? origin.ratios?.length : origin.count;
          if (typeof staticCount === 'number' && Number.isInteger(staticCount) && staticCount > 1) {
            Array.from({ length: staticCount }, (_, k) => `part${k}` as const).forEach(side => { if (!sideConsumed(side)) refs.push({ node: index, side }); });
            return;
          }
        }
        break;
    }
    refs.push({ node: index, side: 'solid' });
  });
  return refs;
}

/** The document evaluated at a rollback marker: nodes before it, outputs = its leaf bodies. */
export function prefixDoc(doc: StudioDoc, marker: number): StudioDoc {
  doc = withIds(doc);
  const nodes = doc.nodes.slice(0, marker);
  if (nodes.length < doc.nodes.length && (Object.prototype.hasOwnProperty.call(doc, 'routeBundles') || doc.nodes.some(n => Object.prototype.hasOwnProperty.call(n, 'routeBundleMember')))) {
    throw docRefusal('BAD_REFERENCE', 'Route bundle: rollback to a partial feature history is not supported. Detach the bundle first.');
  }
  const outputs: Record<string, BodyRef> = {};
  leafBodies(nodes).forEach(ref => { outputs[bodyKey(ref, nodes)] = ref; });
  if (doc.drivenDimensions && marker < doc.nodes.length) {
    const entries = Object.entries(doc.drivenDimensions).filter(([, spec]) =>
      spec.kind === 'edge-length'
        ? spec.target.body.node < marker
        : spec.a.body.node < marker && spec.b.body.node < marker);
    if (entries.length !== Object.keys(doc.drivenDimensions).length) {
      const next: StudioDoc = { ...doc, nodes, outputs };
      if (entries.length) next.drivenDimensions = Object.fromEntries(entries);
      else delete next.drivenDimensions;
      return next;
    }
  }
  return { ...doc, nodes, outputs };
}

/**
 * Splices newly inserted rollback-prefix nodes (`insertedPrefix.nodes.slice(marker)`) in front of the
 * rolled-back suffix (`original.nodes.slice(marker)`), renumbering all downstream node-index references
 * and rebinding downstream modifiers that targeted a single prefix body replaced by the inserted step(s).
 */
export function spliceRolledBackSuffix(original: StudioDoc, insertedPrefix: StudioDoc, marker: number): StudioDoc | null {
  if (marker <= 0 || marker >= original.nodes.length || insertedPrefix.nodes.length <= marker) return null;
  const orig = withIds(original);
  const inserted = insertedPrefix.nodes.slice(marker);
  const delta = inserted.length;

  // Ensure inserted nodes never reuse an existing feature ID from `orig`.
  const usedIds = new Set<string>(orig.nodes.map(n => n.id).filter((id): id is string => typeof id === 'string'));
  let serial = Math.max(nextSerial(orig), nextSerial(insertedPrefix));
  const freshInserted = inserted.map(node => {
    if (node.id && !usedIds.has(node.id)) {
      usedIds.add(node.id);
      return node;
    }
    const id = `n${serial++}`;
    usedIds.add(id);
    return ({ ...(node as unknown as Record<string, unknown>), id }) as ModelNode;
  });

  // Detect whether the inserted step(s) modified one existing solid body before `marker` into a single new leaf solid.
  const prefixNodes = insertedPrefix.nodes.slice(0, marker);
  const beforeLeaf = leafBodies(prefixNodes);
  const afterLeaf = leafBodies([...prefixNodes, ...freshInserted]);
  const removed = beforeLeaf.filter(r => !afterLeaf.some(a => a.node === r.node && a.side === r.side));
  const added = afterLeaf.filter(r => !beforeLeaf.some(b => b.node === r.node && b.side === r.side));
  const reboundFrom = removed.length === 1 && added.length === 1 && removed[0].side === 'solid' && added[0].side === 'solid'
    ? removed[0].node
    : -1;
  const reboundTo = reboundFrom >= 0 ? added[0].node : -1;

  const mapIndex = (idx: number): number => (idx >= marker ? idx + delta : (idx === reboundFrom ? reboundTo : idx));
  const remappedSuffix = orig.nodes.slice(marker).map(node => renumber(node, mapIndex));
  const nodes = [...prefixNodes, ...freshInserted, ...remappedSuffix];

  let drivenDimensions = orig.drivenDimensions;
  if (drivenDimensions) {
    drivenDimensions = Object.fromEntries(Object.entries(drivenDimensions).map(([key, spec]) => {
      if (spec.kind === 'edge-length') {
        return [key, { ...spec, target: { ...spec.target, body: { ...spec.target.body, node: mapIndex(spec.target.body.node) } } }];
      }
      return [key, {
        ...spec,
        a: { ...spec.a, body: { ...spec.a.body, node: mapIndex(spec.a.body.node) } },
        b: { ...spec.b, body: { ...spec.b.body, node: mapIndex(spec.b.body.node) } },
      }];
    }));
  }

  const merged: StudioDoc = {
    ...insertedPrefix,
    nodes,
    nextId: serial,
    ...(drivenDimensions ? { drivenDimensions } : {}),
  };
  return prefixDoc(merged, merged.nodes.length);
}

/** A body's key: by the stable id of the node that makes it (doc/ids.ts); without the nodes, by its index. */
export const bodyKey = (ref: BodyRef, nodes?: readonly ModelNode[]) => nodes ? bodyKeyFor(nodes, ref.node, ref.side) : ref.side === 'solid' ? `b${ref.node}` : `b${ref.node}_${ref.side}`;

export function withNode(doc: StudioDoc, node: ModelNode): StudioDoc {
  const k = nextSerial(doc), fresh = node.id === undefined;
  const next = { ...doc, nodes: [...doc.nodes, fresh ? ({ ...(node as unknown as Record<string, unknown>), id: `n${k}` }) as ModelNode : node], nextId: fresh ? k + 1 : doc.nextId };
  return prefixDoc(next, next.nodes.length);
}

/**
 * A loft's top section from a drawn (numeric) sketch: the same shape, a circle or a rectangle, sized
 * `scale` times the sketch about the centre of its outline's box.
 */
export function loftTop(sketch: SketchNode, shape: 'scaled' | 'circle' | 'rectangle', scale: number): SketchNode {
  if (sketch.profile === 'band' || sketch.profile === 'text') throw docRefusal('VALUE', 'A loft top needs a plain sketch: resolve or explode the sketch first.');
  if (sketch.profile === 'equation-curve') throw docRefusal('VALUE', 'A loft top needs a plain rectangle, circle, polygon, or line/arc loop sketch.');
  if (/"(parameter|expr)":/.test(JSON.stringify(sketch))) throw docRefusal('VALUE', 'A loft top needs a sketch with plain sizes: resolve its parameters first.');
  const pts: [number, number][] = sketch.profile === 'rectangle' ? [sketch.min, sketch.max].map(p => p.map(Number) as [number, number])
    : sketch.profile === 'circle' ? [[Number(sketch.center[0]) - Number(sketch.radius), Number(sketch.center[1]) - Number(sketch.radius)], [Number(sketch.center[0]) + Number(sketch.radius), Number(sketch.center[1]) + Number(sketch.radius)]]
      : sketch.profile === 'polygon' ? sketch.points.map(p => p.map(Number) as [number, number])
        : sketch.profile === 'curve' ? sketch.curves.flatMap(cur => cur.controlPoints.map(([x, y]) => [Number(x), Number(y)] as [number, number]))
          : sketch.segments.map(g => g.start.map(Number) as [number, number]);
  const lo = [Math.min(...pts.map(p => p[0])), Math.min(...pts.map(p => p[1]))], hi = [Math.max(...pts.map(p => p[0])), Math.max(...pts.map(p => p[1]))];
  const c: [number, number] = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2], at = (p: readonly Dim[]): [number, number] => [c[0] + (Number(p[0]) - c[0]) * scale, c[1] + (Number(p[1]) - c[1]) * scale];
  const on = sketch.plane ? { plane: sketch.plane } : {};
  if (shape === 'circle') return { kind: 'sketch', profile: 'circle', center: c, radius: Math.min(hi[0] - lo[0], hi[1] - lo[1]) / 2 * scale, ...on };
  if (shape === 'rectangle') return { kind: 'sketch', profile: 'rectangle', min: at(lo), max: at(hi), ...on };
  switch (sketch.profile) {
    case 'rectangle': return { ...sketch, min: at(sketch.min), max: at(sketch.max) };
    case 'circle': return { ...sketch, center: at(sketch.center), radius: Number(sketch.radius) * scale };
    case 'polygon': return { ...sketch, points: sketch.points.map(at) };
    case 'loop': return {
      ...sketch,
      segments: sketch.segments.map(g => g.kind === 'line'
        ? { ...g, start: at(g.start) }
        : g.kind === 'arc'
          ? { ...g, start: at(g.start), center: at(g.center) }
          : { ...g, start: at(g.start), controlPoints: g.controlPoints.map(at) }),
    };
    case 'curve': return { ...sketch, curves: sketch.curves.map(cur => ({ ...cur, controlPoints: cur.controlPoints.map(([x, y, z]) => [...at([x, y]), Number(z)] as [number, number, number]) })) };
  }
}

/** Keep a Cylinder command's height in step with its extrusion. */
export function withExtrusionHeight(node: Extract<ModelNode, { kind: 'extrude' }>, sketch: ModelNode | undefined, height: number): typeof node {
  const { made } = node;
  if (sketch?.kind === 'sketch' && sketch.profile === 'circle' && made?.command === 'cylinder')
    return { ...node, height, made: { ...made, values: { ...made.values, h: height } } };
  return { ...node, height };
}

/**
 * Nodes edited by hand (the feature editor, a feature's own fields): a shape's solid whose sketch or
 * itself changed is no longer what its shape values make, so it stops remembering them.
 */
export function dropStaleMade(before: readonly ModelNode[], after: ModelNode[]): ModelNode[] {
  const same = (i: number) => JSON.stringify(before[i]) === JSON.stringify(after[i]);
  const stale = (n: ModelNode, i: number) => {
    if (!('made' in n) || !n.made) return false;
    const from = i - (n.made.nodes ?? 2) + 1;
    for (let k = Math.max(0, from); k <= i; k++) if (!same(k)) return true;
    return n.kind !== 'union' && 'sketch' in n && typeof n.sketch === 'number' && !same(n.sketch);
  };
  return after.map((n, i) => {
    if (!('made' in n) || !stale(n, i)) return n;
    const copy = { ...(n as unknown as Record<string, unknown>) };
    delete copy.made;
    return copy as ModelNode;
  });
}

/** The internal sketch and extrusion of an explicitly authored Offset History group. */
export function offsetFaceGroup(nodes: readonly ModelNode[], index: number) {
  const operation = nodes[index], sketch = nodes[index - 2], tool = nodes[index - 1];
  if ((operation?.kind !== 'union' && operation?.kind !== 'difference') || operation.made?.command !== 'offset-face'
    || operation.made.nodes !== 3 || sketch?.kind !== 'sketch' || sketch.profile !== 'loop' || !sketch.on
    || tool?.kind !== 'extrude' || tool.sketch !== index - 2) return;
  const { d, face } = operation.made.values ?? {};
  if (typeof d !== 'number' || !Number.isFinite(d) || d === 0 || typeof face !== 'string' || !face || face.includes('+')
    || (operation.kind === 'union') !== (d > 0) || tool.height !== Math.abs(d)
    || (d > 0 ? tool.from !== undefined : tool.from !== d)) return;
  const target = operation.kind === 'union' ? operation.left : operation.parent;
  const operand = operation.kind === 'union' ? operation.right : operation.tool;
  if (target?.side !== 'solid' || target.node < 0 || target.node >= index - 2 || sketch.on.node !== target.node
    || sketch.on.side !== target.side || operand?.node !== index - 1 || operand.side !== 'solid') return;
  return { d, face, target, operation, sketch, tool, start: index - 2 };
}

export function rectanglePart(width: number, depth: number, thickness: number): StudioDoc {
  const doc = emptyDoc();
  doc.nodes = [{ kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [width, depth] }, { kind: 'extrude', sketch: 0, height: thickness }];
  return prefixDoc(doc, 2);
}

export function cylinderPart(radius: number, height: number): StudioDoc {
  const doc = emptyDoc();
  doc.nodes = [{ kind: 'sketch', profile: 'circle', center: [0, 0], radius }, { kind: 'extrude', sketch: 0, height }];
  return prefixDoc(doc, 2);
}

/** A starter part: a 64 × 32 × 8 mm plate with one hole — values the kernel admits today. */
export function starterDoc(): StudioDoc {
  const doc = rectanglePart(64, 32, 8);
  return withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [32, 16], radius: 4 });
}

/** Follow rigid `translate`/`rotate` wrappers (cycle-safe) to locate the underlying feature node index. */
export function unwrapTransformNodeIndex(nodes: readonly ModelNode[] | undefined, index: number): number {
  if (!nodes) return index;
  let cur = index;
  const seen = new Set<number>();
  while (cur >= 0 && cur < nodes.length && !seen.has(cur)) {
    const n = nodes[cur];
    if (n.kind !== 'translate' && n.kind !== 'rotate') break;
    seen.add(cur);
    cur = n.parent.node;
  }
  return cur;
}

/** Follow rigid `translate`/`rotate` wrappers whose `parent.side === 'solid'` (cycle-safe) to find the multi-body origin node. */
export function unwrapSolidTransformNodeIndex(nodes: readonly ModelNode[] | undefined, index: number): number {
  if (!nodes) return index;
  let cur = index;
  const seen = new Set<number>();
  while (cur >= 0 && cur < nodes.length && !seen.has(cur)) {
    const n = nodes[cur];
    if ((n.kind !== 'translate' && n.kind !== 'rotate') || n.parent.side !== 'solid') break;
    seen.add(cur);
    cur = n.parent.node;
  }
  return cur;
}

/** A bevel gear's teeth and its mate's: its own, or — meshing — its driver's the other way round (R12b.3). */
export function bevelTeeth(node: Extract<ModelNode, { kind: 'bevel-gear' }>, nodes?: readonly ModelNode[]): { teeth: number; mateTeeth: number } {
  const d = node.mesh && nodes ? nodes[unwrapTransformNodeIndex(nodes, node.mesh.gear)] : undefined;
  return d?.kind === 'bevel-gear' && d !== node ? { teeth: d.mateTeeth, mateTeeth: d.teeth } : { teeth: node.teeth, mateTeeth: node.mateTeeth };
}

/** A worm's axial module, diameter and hand: its own when standalone, or from its wheel (R12b.5: m_x = m_n / cos β, d1 = z1 m_x / tan β). */
export function wormOf(node: Extract<ModelNode, { kind: 'worm' }>, nodes?: readonly ModelNode[]): { mx: number; d1: number; hand: 'right' | 'left' } | null {
  if (!node.mesh) {
    return typeof node.module === 'number' && typeof node.diameter === 'number' && node.hand
      ? { mx: node.module, d1: node.diameter, hand: node.hand }
      : null;
  }
  const g = nodes?.[unwrapTransformNodeIndex(nodes, node.mesh.gear)];
  if (g?.kind === 'worm-wheel') return typeof g.module === 'number' && typeof g.diameter === 'number' ? { mx: g.module, d1: g.diameter, hand: g.hand } : null;
  if (g?.kind !== 'gear' || !g.helixAngle || typeof g.module !== 'number') return null;
  const b = g.helixAngle * Math.PI / 180, mx = g.module / Math.cos(b);
  return { mx, d1: node.starts * mx / Math.tan(b), hand: g.hand ?? 'right' };
}

/** A bevel gear's spiral (R12b.4): its own, or — meshing — its driver's of the other hand. None: straight. */
export function bevelSpiral(node: Extract<ModelNode, { kind: 'bevel-gear' }>, nodes?: readonly ModelNode[]): Extract<ModelNode, { kind: 'bevel-gear' }>['spiral'] {
  const d = node.mesh && nodes ? nodes[unwrapTransformNodeIndex(nodes, node.mesh.gear)] : undefined;
  if (d?.kind === 'bevel-gear' && d !== node) return d.spiral ? { ...d.spiral, hand: d.spiral.hand === 'right' ? 'left' : 'right' } : undefined;
  return node.spiral;
}

type FrameNode = Extract<ModelNode, { kind: 'frame' }>;

/**
 * FRf (O121): a frame's points and segments — its own, or those it follows: a skeleton's, or a sketch's straight edges
 * (a rectangle's four, a polygon's, an outline of lines) lifted by the sketch's plane, its parameters' values read now.
 */
export function frameGeometry(nodes: readonly ModelNode[], node: FrameNode, parameters: Readonly<Record<string, number>> = {}, parts?: readonly PartInstance[] | null): { points: [Dim, Dim, Dim][]; segments: ModelFrameSegment[] } | { code: FrameGeometryCode; error: string } {
  if (!node.follows) return { points: node.points, segments: node.segments };
  if ('part' in node.follows) return partSketchGeometry(node.follows, parts);
  const at = followsIndex(node.follows)!, src = nodes[at];
  if ('skeleton' in node.follows) {
    if (src?.kind !== 'skeleton') return { code: 'FRAME_SKELETON_UNKNOWN', error: `the frame follows feature ${at}, which is ${src ? `a ${src.kind}` : 'not there'}, not a skeleton` };
    const bad = src.segments.findIndex(g => !(g[0] >= 0 && g[0] < src.points.length && g[1] >= 0 && g[1] < src.points.length));
    if (bad >= 0) return { code: 'FRAME_SKELETON_POINT', error: `skeleton ${at}'s segment ${bad} names point ${src.segments[bad].find(p => !(p >= 0 && p < src.points.length))}, which it does not have (${src.points.length} points)` };
    return { points: src.points, segments: src.segments };
  }
  if (src?.kind !== 'sketch') return { code: 'FRAME_SKETCH_UNKNOWN', error: `the frame follows feature ${at}, which is ${src ? `a ${src.kind}` : 'not there'}, not a sketch` };
  return sketchEdges(src, at, parameters);
}

function partSketchGeometry(f: { part: string; sketch: string }, parts: readonly PartInstance[] | null | undefined): { points: [Dim, Dim, Dim][]; segments: [number, number][] } | { code: FrameGeometryCode; error: string } {
  if (parts === null) return { code: 'FRAME_PART_SCOPE', error: `a placed part's frame follows only its own part's features, not ${f.part}'s sketch (that needs each part evaluated with its siblings)` };
  const inst = (parts ?? []).find(i => i.id === f.part);
  if (!inst) return { code: 'FRAME_PART_UNKNOWN', error: `the frame follows a sketch of part ${f.part}, which the assembly does not hold (parts: ${(parts ?? []).map(i => i.id).join(', ') || 'none'})` };
  const k = nodeIndexOfLocal(inst.doc.nodes, f.sketch), src = inst.doc.nodes[k];
  if (k < 0) return { code: 'FRAME_PART_FEATURE_GONE', error: `part ${f.part} has no feature ${f.sketch} now (the frame's sketch was deleted or renamed)` };
  if (src.kind !== 'sketch') return { code: 'FRAME_SKETCH_UNKNOWN', error: `part ${f.part}'s feature ${f.sketch} is a ${src.kind}, not a sketch` };
  const g = sketchEdges(src, k, inst.doc.parameters ?? {}); if ('code' in g) return g;
  const R = rotationMatrix(inst.rotation), t = inst.position;
  const points = g.points.map(p => { const q = p as [number, number, number]; return [0, 1, 2].map(r => R[3 * r] * q[0] + R[3 * r + 1] * q[1] + R[3 * r + 2] * q[2] + t[r]) as [number, number, number]; });
  return { points, segments: g.segments };
}

function sketchEdges(src: Extract<ModelNode, { kind: 'sketch' }>, at: number, parameters: Readonly<Record<string, number>>): { points: [Dim, Dim, Dim][]; segments: [number, number][] } | { code: FrameGeometryCode; error: string } {
  const v = (d: Dim) => dimNumber(d, parameters);
  let uv: [number, number][];
  if (src.profile === 'rectangle') { const [a, b] = [src.min.map(v), src.max.map(v)]; uv = [[a[0], a[1]], [b[0], a[1]], [b[0], b[1]], [a[0], b[1]]]; }
  else if (src.profile === 'polygon') uv = src.points.map(p => [v(p[0]), v(p[1])]);
  else if (src.profile === 'loop' && src.segments.every(g => g.kind === 'line')) uv = src.segments.map(g => [v(g.start[0]), v(g.start[1])]);
  else return { code: 'FRAME_SKETCH_CURVED', error: `sketch ${at} (${src.profile}) has curved edges: a frame follows straight ones only (a rectangle, a polygon, an outline of lines)` };
  if (uv.some(p => !p.every(Number.isFinite))) return { code: 'FRAME_SKETCH_UNKNOWN', error: `sketch ${at} names a parameter that is not set` };
  const pl = src.plane ?? { origin: [0, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };
  const n = pl.normal, x = pl.xAxis, y: [number, number, number] = [n[1] * x[2] - n[2] * x[1], n[2] * x[0] - n[0] * x[2], n[0] * x[1] - n[1] * x[0]];
  const points = uv.map(([a, b]) => [0, 1, 2].map(k => pl.origin[k] + a * x[k] + b * y[k]) as [number, number, number]);
  return { points, segments: points.map((_, k) => [k, (k + 1) % points.length] as [number, number]) };
}

/** How many members a frame has (its geometry's segments; refused, its own copy's). */
export function frameMemberIndices(node: FrameNode, segments: readonly ModelFrameSegment[] = node.segments): number[] {
  const used = new Set<number>(), retained = new Set(segments.map((_, i) => i));
  for (const bend of node.bends ?? []) {
    const incident = segments.flatMap((g, i) => frameSegmentEnds(g).includes(bend.point) ? [i] : []);
    if (incident.length !== 2 || incident.some(i => used.has(i) || !Array.isArray(segments[i]))) return segments.map((_, i) => i);
    incident.forEach(i => used.add(i)); retained.delete(incident[1]);
  }
  return [...retained].sort((a, b) => a - b);
}

function frameIndices(nodes: readonly ModelNode[], node: FrameNode): number[] { const g = frameGeometry(nodes, node); return frameMemberIndices(node, 'segments' in g ? g.segments : node.segments); }
export function frameSegmentCount(nodes: readonly ModelNode[], node: FrameNode): number { return frameIndices(nodes, node).length; }
