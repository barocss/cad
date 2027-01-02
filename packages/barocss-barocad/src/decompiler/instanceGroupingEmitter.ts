import { type Mat3 } from '../sharedHelpers.js';
import { bodyKey, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import {
  eulerXYZToMat3,
  mat3ToEulerXYZ,
  mulMat3,
  mulMat3Vec3,
} from '../compiler/parseHelpers.js';
import {
  composeReflectedAffine,
  type MirrorPlane,
} from '../compiler/placeTransforms.js';
import {
  PART_META_MATERIAL_PREFIX,
  formatPartMetaAttrs,
  hasPartManufacturingMeta,
  pickPartManufacturingMeta,
  type PartManufacturingMeta,
} from '../compiler/partMetaHelpers.js';
import type { BarocadInstanceSpec, BarocadFlexPipeSpec } from '../types.js';
import { formatDecompiledPlacements } from './placePatternDetect.js';
import { fmtNum } from './transformFolding.js';

const instancesByDoc = new WeakMap<StudioDoc, readonly BarocadInstanceSpec[]>();
const structuredPlaceDocs = new WeakSet<StudioDoc>();

function readPartMetaFromDoc(doc: StudioDoc, templateName: string): PartManufacturingMeta | undefined {
  const raw = doc.render?.materials?.[`${PART_META_MATERIAL_PREFIX}${templateName}`];
  if (typeof raw !== 'string' || !raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const process = typeof parsed.process === 'string' && parsed.process ? parsed.process : undefined;
    const finishSpec = typeof parsed.finishSpec === 'string' && parsed.finishSpec ? parsed.finishSpec : undefined;
    const tol = typeof parsed.tol === 'string' && parsed.tol ? parsed.tol : undefined;
    return pickPartManufacturingMeta({ process, finishSpec, tol });
  } catch {
    return undefined;
  }
}

/**
 * Records compiled `part`/`subassembly` placement instances against their `StudioDoc`
 * so `decompileStudioDocToBarocad(compiled.doc)` can reconstruct `part`, `subassembly`,
 * and `place` hierarchy losslessly without adding fields to the serialized `StudioDoc` schema (#5656).
 * Also persists BOM manufacturing metadata (`process`, `finishSpec`, `tol`) in
 * `doc.render.materials['barocad:partMeta:<templateName>']` so it survives JSON serialization (#6361).
 */
export function registerCompiledInstances(
  doc: StudioDoc,
  instances: readonly BarocadInstanceSpec[],
  hasStructuredPlace = false,
): void {
  if (instances.length > 0) {
    instancesByDoc.set(doc, instances);
    if (hasStructuredPlace) structuredPlaceDocs.add(doc);
    let metaEntries: Record<string, string> | undefined;
    for (const inst of instances) {
      const meta = pickPartManufacturingMeta(inst);
      if (!meta) continue;
      if (!metaEntries) metaEntries = {};
      metaEntries[`${PART_META_MATERIAL_PREFIX}${inst.templateName}`] = JSON.stringify(meta);
    }
    if (metaEntries) {
      const render = doc.render ?? (doc.render = {
        version: 1,
        appearances: {},
        defaultAppearance: { color: '#94a3b8', metallic: 0.15, roughness: 0.45, opacity: 1 },
        environment: {
          top: '#1e293b',
          bottom: '#0f172a',
          ambient: 0.4,
          exposure: 1,
          toneMapping: 'aces',
          occlusion: true,
          ground: true,
          grid: false,
          edges: false,
        },
        lights: [],
        camera: null,
        materials: { 'barocad:syntheticRender': 'true' },
        scene: 'studio',
        sceneScale: 1,
        animation: { duration: 1, tracks: {}, turntable: false },
      });
      render.materials = {
        ...(render.materials ?? {}),
        ...metaEntries,
      };
    }
  }
}

function transposeMat3(m: Mat3): Mat3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

function relativeTransform(
  parentRot: readonly [number, number, number],
  parentAt: readonly [number, number, number],
  childRot: readonly [number, number, number],
  childAt: readonly [number, number, number],
): { rot: [number, number, number]; at: [number, number, number] } {
  const invR = transposeMat3(eulerXYZToMat3(parentRot));
  const relR = mulMat3(invR, eulerXYZToMat3(childRot));
  const diff: [number, number, number] = [
    childAt[0] - parentAt[0],
    childAt[1] - parentAt[1],
    childAt[2] - parentAt[2],
  ];
  const relAt = mulMat3Vec3(invR, diff);
  const relRot = mat3ToEulerXYZ(relR);
  return {
    rot: relRot.map((v) => (Math.abs(v) < 1e-9 ? 0 : v)) as [number, number, number],
    at: relAt.map((v) => (Math.abs(v) < 1e-9 ? 0 : v)) as [number, number, number],
  };
}

function isBodyRefObj(v: unknown): v is { node: number; side: string } {
  return (
    v !== null &&
    typeof v === 'object' &&
    typeof (v as { node?: unknown }).node === 'number' &&
    typeof (v as { side?: unknown }).side === 'string'
  );
}

const INDEX_FIELDS = new Set([
  'sketch', 'profile', 'path', 'pathNode', 'rail', 'skeleton', 'shaft', 'housing', 'hub', 'frame', 'gusset', 'cap', 'opening', 'gland', 'toolSketch', 'curveNode', 'planeRef',
]);

const TOPOLOGY_REF_FIELDS = new Set([
  'edges', 'open', 'face', 'faces', 'edge', 'targetFace', 'fromFace', 'toFace',
  'seedFace', 'seedEdge', 'referenceFace', 'trimFace', 'splitFace',
  'reliefEdges', 'bendEdges',
]);

function remapTopologyString(raw: string, map: ReadonlyMap<number, number>): string {
  return raw.replace(/\bn(\d+)\./g, (full, digits: string) => {
    const mapped = map.get(Number(digits));
    return mapped !== undefined ? `n${mapped}.` : full;
  });
}

function collectNodeDeps(node: ModelNode, out: Set<number>): void {
  const rec = node as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(rec)) {
    if (k === 'id' || v === undefined || v === null) continue;
    if (isBodyRefObj(v)) {
      out.add(v.node);
    } else if (INDEX_FIELDS.has(k) && typeof v === 'number') {
      out.add(v);
    } else if (k === 'on' && v && typeof v === 'object' && !Array.isArray(v)) {
      const on = v as { gusset?: unknown; cap?: unknown };
      if (typeof on.gusset === 'number') out.add(on.gusset);
      if (typeof on.cap === 'number') out.add(on.cap);
    } else if (k === 'sections' && Array.isArray(v)) {
      for (const s of v) {
        if (typeof s === 'number') out.add(s);
        else if (s && typeof s === 'object' && typeof (s as { sketch?: unknown }).sketch === 'number') {
          out.add((s as { sketch: number }).sketch);
        }
      }
    } else if (k === 'from' && node.kind === 'loft' && Array.isArray(v)) {
      for (const item of v) {
        if (typeof item === 'number') out.add(item);
      }
    } else if (k === 'wheels' && Array.isArray(v)) {
      for (const item of v) {
        if (typeof item === 'number') out.add(item);
      }
    } else if (k === 'sketches' && Array.isArray(v)) {
      for (const item of v) {
        if (typeof item === 'number') out.add(item);
      }
    } else if ((k === 'source' || k === 'path' || k === 'axis' || k === 'referencePlane' || k === 'parallelPlane' || k === 'referencePoint') && v && typeof v === 'object' && !Array.isArray(v)) {
      const sub = v as Record<string, unknown>;
      for (const refKey of ['parent', 'body'] as const) {
        if (isBodyRefObj(sub[refKey])) out.add((sub[refKey] as { node: number }).node);
      }
      for (const idxKey of ['sketch', 'skeleton', 'planeRef'] as const) {
        if (typeof sub[idxKey] === 'number') out.add(sub[idxKey] as number);
      }
    } else if (k === 'points' && Array.isArray(v)) {
      for (const item of v) {
        if (item && typeof item === 'object') {
          const sub = item as Record<string, unknown>;
          if (isBodyRefObj(sub.parent)) out.add(sub.parent.node);
          if (typeof sub.sketch === 'number') out.add(sub.sketch);
          if (typeof sub.skeleton === 'number') out.add(sub.skeleton);
        }
      }
    } else if ((k === 'targets' || k === 'tools' || k === 'sides') && Array.isArray(v)) {
      for (const item of v) {
        if (isBodyRefObj(item)) out.add(item.node);
        else if (item && typeof item === 'object') {
          const t = (item as { target?: unknown; parent?: unknown }).target ?? (item as { parent?: unknown }).parent;
          if (isBodyRefObj(t)) out.add(t.node);
        }
      }
    }
  }
}

function remapNodeIndices(node: ModelNode, map: ReadonlyMap<number, number>, newId: string): ModelNode {
  const clone = JSON.parse(JSON.stringify(node)) as Record<string, unknown>;
  clone.id = newId;
  for (const [k, v] of Object.entries(clone)) {
    if (k === 'id' || v === undefined || v === null) continue;
    if (isBodyRefObj(v)) {
      const m = map.get(v.node);
      if (m !== undefined) v.node = m;
    } else if (INDEX_FIELDS.has(k) && typeof v === 'number') {
      const m = map.get(v);
      if (m !== undefined) clone[k] = m;
    } else if (k === 'on' && v && typeof v === 'object' && !Array.isArray(v)) {
      const on = v as { gusset?: unknown; cap?: unknown };
      if (typeof on.gusset === 'number') {
        const m = map.get(on.gusset);
        if (m !== undefined) on.gusset = m;
      } else if (typeof on.cap === 'number') {
        const m = map.get(on.cap);
        if (m !== undefined) on.cap = m;
      }
    } else if (TOPOLOGY_REF_FIELDS.has(k) || (k === 'names' && clone.kind === 'split-face')) {
      if (typeof v === 'string') {
        clone[k] = remapTopologyString(v, map);
      } else if (Array.isArray(v)) {
        clone[k] = v.map((item) => (typeof item === 'string' ? remapTopologyString(item, map) : item));
      }
    } else if (k === 'sigs' && v && typeof v === 'object' && !Array.isArray(v)) {
      const nextSigs: Record<string, unknown> = {};
      for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) {
        nextSigs[remapTopologyString(sk, map)] = sv;
      }
      clone[k] = nextSigs;
    } else if (k === 'sections' && Array.isArray(v)) {
      for (let idx = 0; idx < v.length; idx++) {
        const s = v[idx];
        if (typeof s === 'number') {
          const m = map.get(s);
          if (m !== undefined) v[idx] = m;
        } else if (s && typeof s === 'object' && typeof (s as { sketch?: unknown }).sketch === 'number') {
          const m = map.get((s as { sketch: number }).sketch);
          if (m !== undefined) (s as { sketch: number }).sketch = m;
        }
      }
    } else if (k === 'from' && clone.kind === 'loft' && Array.isArray(v)) {
      for (let idx = 0; idx < v.length; idx++) {
        const item = v[idx];
        if (typeof item === 'number') {
          const m = map.get(item);
          if (m !== undefined) v[idx] = m;
        }
      }
    } else if (k === 'wheels' && Array.isArray(v)) {
      for (let idx = 0; idx < v.length; idx++) {
        const item = v[idx];
        if (typeof item === 'number') {
          const m = map.get(item);
          if (m !== undefined) v[idx] = m;
        }
      }
    } else if (k === 'sketches' && Array.isArray(v)) {
      for (let idx = 0; idx < v.length; idx++) {
        const item = v[idx];
        if (typeof item === 'number') {
          const m = map.get(item);
          if (m !== undefined) v[idx] = m;
        }
      }
    } else if ((k === 'source' || k === 'path' || k === 'axis' || k === 'referencePlane' || k === 'parallelPlane' || k === 'referencePoint') && v && typeof v === 'object' && !Array.isArray(v)) {
      const sub = v as Record<string, unknown>;
      for (const refKey of ['parent', 'body'] as const) {
        if (isBodyRefObj(sub[refKey])) {
          const m = map.get((sub[refKey] as { node: number }).node);
          if (m !== undefined) (sub[refKey] as { node: number }).node = m;
        }
      }
      for (const idxKey of ['sketch', 'skeleton', 'planeRef'] as const) {
        if (typeof sub[idxKey] === 'number') {
          const m = map.get(sub[idxKey] as number);
          if (m !== undefined) sub[idxKey] = m;
        }
      }
    } else if (k === 'points' && Array.isArray(v)) {
      for (const item of v) {
        if (item && typeof item === 'object') {
          const sub = item as Record<string, unknown>;
          if (isBodyRefObj(sub.parent)) {
            const m = map.get(sub.parent.node);
            if (m !== undefined) sub.parent.node = m;
          }
          if (typeof sub.sketch === 'number') {
            const m = map.get(sub.sketch);
            if (m !== undefined) sub.sketch = m;
          }
          if (typeof sub.skeleton === 'number') {
            const m = map.get(sub.skeleton);
            if (m !== undefined) sub.skeleton = m;
          }
        }
      }
    } else if ((k === 'targets' || k === 'tools' || k === 'sides') && Array.isArray(v)) {
      for (const item of v) {
        if (isBodyRefObj(item)) {
          const m = map.get(item.node);
          if (m !== undefined) item.node = m;
        } else if (item && typeof item === 'object') {
          const obj = item as { target?: unknown; parent?: unknown };
          if (isBodyRefObj(obj.target)) {
            const m = map.get(obj.target.node);
            if (m !== undefined) obj.target.node = m;
          }
          if (isBodyRefObj(obj.parent)) {
            const m = map.get(obj.parent.node);
            if (m !== undefined) obj.parent.node = m;
          }
        }
      }
    }
  }
  return clone as unknown as ModelNode;
}

interface BodyLookupEntry {
  readonly nodeIdx: number;
  readonly side: 'solid' | `part${number}`;
  readonly key: string;
  readonly name: string;
}

const MULTI_BODY_NODE_KINDS: ReadonlySet<ModelNode['kind']> = new Set([
  'frame', 'linear-pattern', 'circular-pattern', 'curve-body-pattern', 'import', 'separate',
  'unstitch-surface', 'mesh', 'tab-and-slot', 'finger-joint',
]);

function unwrapSolidOriginKind(nodes: readonly ModelNode[], index: number): ModelNode['kind'] | undefined {
  let cur = index;
  const seen = new Set<number>();
  while (cur >= 0 && cur < nodes.length && !seen.has(cur)) {
    const n = nodes[cur];
    if ((n.kind !== 'translate' && n.kind !== 'rotate') || n.parent.side !== 'solid') break;
    seen.add(cur);
    cur = n.parent.node;
  }
  return nodes[cur]?.kind;
}

function buildBodyEntriesByName(doc: StudioDoc): Map<string, BodyLookupEntry[]> {
  const map = new Map<string, BodyLookupEntry[]>();
  const nodes = doc.nodes ?? [];
  const bodies = doc.bodies ?? {};
  const push = (name: string, entry: BodyLookupEntry): void => {
    const list = map.get(name);
    if (!list) map.set(name, [entry]);
    else list.push(entry);
  };
  for (let i = 0; i < nodes.length; i++) {
    const solidKey = bodyKey({ node: i, side: 'solid' }, nodes);
    const solidMeta = bodies[solidKey];
    if (solidMeta?.name) {
      map.set(solidMeta.name, [{ nodeIdx: i, side: 'solid', key: solidKey, name: solidMeta.name }]);
    }
    const originKind = unwrapSolidOriginKind(nodes, i);
    if (originKind && MULTI_BODY_NODE_KINDS.has(originKind)) {
      const grouped = new Map<string, BodyLookupEntry[]>();
      for (let k = 0; ; k++) {
        const side = `part${k}` as const;
        const partKey = bodyKey({ node: i, side }, nodes);
        const partMeta = bodies[partKey];
        if (!partMeta) break;
        if (!partMeta.name) continue;
        const entry: BodyLookupEntry = { nodeIdx: i, side, key: partKey, name: partMeta.name };
        map.set(partMeta.name, [entry]);
        const suffix = `_${k + 1}`;
        if (partMeta.name.endsWith(suffix) && partMeta.name.length > suffix.length) {
          const base = partMeta.name.slice(0, -suffix.length);
          const list = grouped.get(base) ?? [];
          list.push(entry);
          grouped.set(base, list);
        }
      }
      for (const [base, entries] of grouped) {
        if (!map.has(base)) {
          for (const e of entries) push(base, e);
        }
      }
    }
  }
  return map;
}

function stripTrailingInstanceTransform(
  nodes: readonly ModelNode[],
  terminalIdx: number,
  instRot: readonly [number, number, number],
  instAt: readonly [number, number, number],
  consumersByNode: ReadonlyMap<number, ReadonlySet<number>>,
  sharedFrameChildren?: ReadonlySet<number>,
  instMirror?: MirrorPlane,
): { localRootIdx: number; residualRot: [number, number, number]; residualAt: [number, number, number]; strippedMirrorIdx?: number; unwrappedSide?: 'solid' | `part${number}` } {
  let cur = terminalIdx;
  let rot: [number, number, number] = [0, 0, 0];
  let at: [number, number, number] = [0, 0, 0];
  const canUnwrapFrom = (consumerIdx: number, parentIdx: number): boolean => {
    const consumers = consumersByNode.get(parentIdx);
    if (!consumers || consumers.size === 0) return false;
    if (consumers.size === 1 && consumers.has(consumerIdx)) return true;
    if (!sharedFrameChildren) return false;
    const consumerNode = nodes[consumerIdx];
    const parentNode = nodes[parentIdx];
    // Never unwrap part-local translate/rotate wrappers whose parent is shared with a frame-base-plate
    // or other sibling feature; only unwrap shared parents when stripping an outer mirror wrapper
    // or a frame root whose sibling consumers are all attached frame children inside this instance.
    if (consumerNode?.kind !== 'mirror' && parentNode?.kind !== 'frame') return false;
    for (const cIdx of consumers) {
      if (cIdx === consumerIdx) continue;
      const cn = nodes[cIdx];
      const isPlaneChild =
        Boolean(cn) &&
        consumerNode?.kind === 'mirror' &&
        (cn.kind === 'offset-plane' || cn.kind === 'tangent-plane' || cn.kind === 'plane-along-path' || cn.kind === 'plane-at-angle' || cn.kind === 'three-point-plane');
      const isAttachedSibling =
        cn &&
        (isPlaneChild ||
          ((cn.kind === 'gusset' || cn.kind === 'end-cap' || cn.kind === 'weld-bead') && cn.frame === parentIdx) ||
          (cn.kind === 'weld-bead' && 'gusset' in cn.on && cn.on.gusset === parentIdx) ||
          (cn.kind === 'frame-base-plate' && cn.parent.node === parentIdx) ||
          (parentNode && MULTI_BODY_NODE_KINDS.has(parentNode.kind) && cn.kind === 'mirror' && cn.parent.node === parentIdx && /^part\d+$/.test(cn.parent.side)));
      if (!isAttachedSibling || (!isPlaneChild && !sharedFrameChildren.has(cIdx))) {
        return false;
      }
    }
    return true;
  };
  let accumR: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  let prevCur: number | undefined;
  while (true) {
    const n = nodes[cur];
    if (!n) break;
    const curConsumers = consumersByNode.get(cur);
    const hasOtherConsumer = prevCur !== undefined
      ? Boolean(curConsumers && [...curConsumers].some((c) => c !== prevCur))
      : Boolean(curConsumers && curConsumers.size > 0);
    if (hasOtherConsumer) break;
    if (n.kind === 'translate' && n.parent.side === 'solid' && canUnwrapFrom(cur, n.parent.node)) {
      const ox = typeof n.offset[0] === 'number' ? n.offset[0] : 0;
      const oy = typeof n.offset[1] === 'number' ? n.offset[1] : 0;
      const oz = typeof n.offset[2] === 'number' ? n.offset[2] : 0;
      const delta = mulMat3Vec3(accumR, [ox, oy, oz]);
      at = [at[0] + delta[0], at[1] + delta[1], at[2] + delta[2]];
      prevCur = cur;
      cur = n.parent.node;
      continue;
    }
    if (n.kind === 'rotate' && n.parent.side === 'solid' && !n.axisVector && (!n.pivot || n.pivot.every((v) => typeof v === 'number' && Math.abs(v) < 1e-6)) && canUnwrapFrom(cur, n.parent.node)) {
      const stepR = eulerXYZToMat3(n.axis === 'x' ? [n.angle, 0, 0] : n.axis === 'y' ? [0, n.angle, 0] : [0, 0, n.angle]);
      accumR = mulMat3(accumR, stepR);
      rot = mat3ToEulerXYZ(accumR);
      prevCur = cur;
      cur = n.parent.node;
      continue;
    }
    break;
  }
  let strippedMirrorIdx: number | undefined;
  let unwrappedSide: 'solid' | `part${number}` | undefined;
  if (instMirror) {
    const mn = nodes[cur];
    const sideMatch = mn && mn.kind === 'mirror' && (mn.parent.side === 'solid' || /^part\d+$/.test(mn.parent.side));
    if (
      mn &&
      mn.kind === 'mirror' &&
      mn.plane === instMirror &&
      mn.keep === false &&
      sideMatch &&
      canUnwrapFrom(cur, mn.parent.node)
    ) {
      strippedMirrorIdx = cur;
      unwrappedSide = mn.parent.side as 'solid' | `part${number}`;
      cur = mn.parent.node;
    }
  }
  const rel = relativeTransform(instRot, instAt, rot, at);
  return {
    localRootIdx: cur,
    residualRot: rel.rot,
    residualAt: rel.at,
    ...(strippedMirrorIdx !== undefined ? { strippedMirrorIdx } : {}),
    ...(unwrappedSide !== undefined ? { unwrappedSide } : {}),
  };
}

function buildPartSubDoc(
  doc: StudioDoc,
  leaf: BarocadInstanceSpec,
  bodyEntriesByName: ReadonlyMap<string, readonly BodyLookupEntry[]>,
  consumersByNode: ReadonlyMap<number, ReadonlySet<number>>,
  materialByKey: ReadonlyMap<string, string>,
  forcedMaterials: Map<string, string>,
): {
  subDoc: StudioDoc;
  usedOrigIndices: Set<number>;
  bodyCount: number;
  resolvedSig: string;
  forcedFaceMaterials: Map<string, Map<string, string>>;
} | null {
  const nodes = doc.nodes ?? [];
  const leafEntries: BodyLookupEntry[] = [];
  for (const bid of leaf.bodyIds) {
    const entries = bodyEntriesByName.get(bid);
    if (!entries || entries.length === 0) return null;
    leafEntries.push(...entries);
  }
  // Pass 1: unwrap unique terminals first so sibling gusset/end-cap roots inside this instance are known.
  const strippedByTerminal = new Map<number, ReturnType<typeof stripTrailingInstanceTransform>>();
  const leafCoreRoots = new Set<number>();
  for (const entry of leafEntries) {
    if (strippedByTerminal.has(entry.nodeIdx)) continue;
    const stripped = stripTrailingInstanceTransform(nodes, entry.nodeIdx, leaf.rot, leaf.at, consumersByNode, undefined, leaf.mirrored);
    strippedByTerminal.set(entry.nodeIdx, stripped);
    leafCoreRoots.add(stripped.localRootIdx);
  }
  // Pass 2: fixed-point unwrap of frame/gusset mirrors and frame parents whose other consumers are all
  // attached children/mirrors inside this same instance (e.g. unwrapping m_g -> gusset unlocks m0/m1 -> frame).
  let pass2Changed = true;
  while (pass2Changed) {
    pass2Changed = false;
    for (const [termIdx, prev] of strippedByTerminal) {
      const curNode = nodes[prev.localRootIdx];
      const canRetrySide =
        curNode &&
        (curNode.kind === 'translate' || curNode.kind === 'rotate' || curNode.kind === 'mirror') &&
        (curNode.parent.side === 'solid' || (curNode.kind === 'mirror' && /^part\d+$/.test(curNode.parent.side)));
      if (canRetrySide) {
        const retry = stripTrailingInstanceTransform(nodes, termIdx, leaf.rot, leaf.at, consumersByNode, leafCoreRoots, leaf.mirrored);
        if (retry.localRootIdx !== prev.localRootIdx) {
          strippedByTerminal.set(termIdx, retry);
          leafCoreRoots.add(retry.localRootIdx);
          pass2Changed = true;
        }
      }
    }
  }

  const usedOrigIndices = new Set<number>();
  const bodySpecs: {
    origTerminal: number;
    side: 'solid' | `part${number}`;
    localRoot: number;
    localName: string;
    residualRot: [number, number, number];
    residualAt: [number, number, number];
    origKey: string;
  }[] = [];
  const queue: number[] = [];
  const prefix = `${leaf.instanceName}.`;

  for (const entry of leafEntries) {
    const stripped = strippedByTerminal.get(entry.nodeIdx)!;
    const localName = entry.name.startsWith(prefix) ? entry.name.slice(prefix.length) : entry.name;
    bodySpecs.push({
      origTerminal: entry.nodeIdx,
      side: stripped.unwrappedSide ?? entry.side,
      localRoot: stripped.localRootIdx,
      localName,
      residualRot: stripped.residualRot,
      residualAt: stripped.residualAt,
      origKey: entry.key,
    });
    if (!usedOrigIndices.has(stripped.localRootIdx)) {
      usedOrigIndices.add(stripped.localRootIdx);
      queue.push(stripped.localRootIdx);
    }
  }
  // Collect all ancestor nodes reachable from local roots (plus outer wrapper nodes for claiming).
  while (queue.length > 0) {
    const cur = queue.pop()!;
    const n = nodes[cur];
    if (!n) continue;
    const deps = new Set<number>();
    collectNodeDeps(n, deps);
    for (const d of deps) {
      if (Number.isInteger(d) && d >= 0 && d < nodes.length && nodes[d] && !usedOrigIndices.has(d)) {
        usedOrigIndices.add(d);
        queue.push(d);
      }
    }
  }
  const ordered = [...usedOrigIndices].sort((a, b) => a - b);
  const remap = new Map<number, number>();
  ordered.forEach((orig, idx) => remap.set(orig, idx));
  const subNodes: ModelNode[] = ordered.map((orig, idx) => remapNodeIndices(nodes[orig], remap, `n${idx}`));
  const subBodies: Record<string, { name?: string; color?: string; faces?: Record<string, string> }> = {};
  const subFaceMaterials = new Map<string, Map<string, string>>();
  const matMeta = doc.render?.materials ?? {};
  const finalIdxByTerminal = new Map<number, number>();
  for (const spec of bodySpecs) {
    let finalIdx = finalIdxByTerminal.get(spec.origTerminal);
    if (finalIdx === undefined) {
      finalIdx = remap.get(spec.localRoot)!;
      const hasResidual = spec.residualRot.some((v) => Math.abs(v) > 1e-7) || spec.residualAt.some((v) => Math.abs(v) > 1e-7);
      if (hasResidual) {
        const [rx, ry, rz] = spec.residualRot;
        for (const [axis, angle] of [['x', rx], ['y', ry], ['z', rz]] as const) {
          if (Math.abs(angle) > 1e-7) {
            subNodes.push({ kind: 'rotate', parent: { node: finalIdx, side: 'solid' }, axis, angle, pivot: [0, 0, 0], id: `n${subNodes.length}` });
            finalIdx = subNodes.length - 1;
          }
        }
        if (spec.residualAt.some((v) => Math.abs(v) > 1e-7)) {
          subNodes.push({ kind: 'translate', parent: { node: finalIdx, side: 'solid' }, offset: [...spec.residualAt], id: `n${subNodes.length}` });
          finalIdx = subNodes.length - 1;
        }
      }
      finalIdxByTerminal.set(spec.origTerminal, finalIdx);
    }
    const origMeta = doc.bodies?.[spec.origKey];
    const newKey = bodyKey({ node: finalIdx, side: spec.side }, subNodes);
    const matName = materialByKey.get(spec.origKey);
    if (matName) forcedMaterials.set(newKey, matName);
    let remappedFaces: Record<string, string> | undefined;
    if (origMeta?.faces && Object.keys(origMeta.faces).length > 0) {
      remappedFaces = {};
      const faceMatMap = new Map<string, string>();
      for (const [origFace, hex] of Object.entries(origMeta.faces)) {
        const mappedFace = remapTopologyString(origFace, remap);
        remappedFaces[mappedFace] = hex;
        const fm = matMeta[`barocad:faceMaterial:${spec.origKey}:${origFace}`];
        if (typeof fm === 'string' && fm.length > 0) {
          faceMatMap.set(mappedFace, fm);
        }
      }
      if (faceMatMap.size > 0) subFaceMaterials.set(newKey, faceMatMap);
    }
    subBodies[newKey] = {
      ...(origMeta?.color ? { color: origMeta.color } : {}),
      ...(remappedFaces ? { faces: remappedFaces } : {}),
      name: spec.localName,
    };
  }
  const resolvedSig = bodySpecs
    .map((spec) => {
      const matName = materialByKey.get(spec.origKey);
      const origMeta = doc.bodies?.[spec.origKey];
      const col = origMeta?.color;
      const facesSig = origMeta?.faces
        ? Object.entries(origMeta.faces)
          .map(([fn, hx]) => {
            const fm = matMeta[`barocad:faceMaterial:${spec.origKey}:${fn}`] ?? '';
            return `${remapTopologyString(fn, remap)}=${fm || hx.toLowerCase()}`;
          })
          .sort()
          .join(',')
        : '';
      return `${spec.localName}|${spec.side}|${matName ?? ''}|${col ?? ''}|${facesSig}`;
    })
    .sort()
    .join(';');
  // Claim trailing outer transform/mirror nodes too so flat loop skips them.
  for (const spec of bodySpecs) {
    let cur = spec.origTerminal;
    while (cur !== spec.localRoot && nodes[cur]) {
      usedOrigIndices.add(cur);
      const n = nodes[cur];
      if (n.kind === 'translate' || n.kind === 'rotate' || n.kind === 'mirror') cur = n.parent.node;
      else break;
    }
  }
  return {
    subDoc: {
      format: doc.format,
      schema: doc.schema,
      nextId: subNodes.length,
      units: doc.units,
      parameters: {},
      outputs: {},
      nodes: subNodes,
      bodies: subBodies,
      ...(doc.bearings ? { bearings: doc.bearings } : {}),
      ...(doc.drives ? { drives: doc.drives } : {}),
      ...(doc.orings ? { orings: doc.orings } : {}),
      ...(doc.rings ? { rings: doc.rings } : {}),
      ...(doc.connectors ? { connectors: doc.connectors } : {}),
    },
    usedOrigIndices,
    bodyCount: bodySpecs.length,
    resolvedSig,
    forcedFaceMaterials: subFaceMaterials,
  };
}

/**
 * Reconstructs `part`, `subassembly`, and `place` blocks from registered compiled `instances`
 * so `decompile -> recompile` preserves `res.instances` metadata (#5656).
 * Returns null if no instances are registered or if any instance no longer matches `doc.bodies`.
 */
export function tryDecompileInstancesSection(
  doc: StudioDoc,
  decompileSubDoc: (
    subDoc: StudioDoc,
    forcedMaterials: ReadonlyMap<string, string>,
    forcedFaceMaterials?: ReadonlyMap<string, ReadonlyMap<string, string>>,
  ) => string,
  usedIds: Set<string>,
  partPrefixToBodyId: Map<string, string>,
  partPrefixToBodyIds: Map<string, string[]>,
  materialByKey: ReadonlyMap<string, string>,
  flexPipeByNode: ReadonlyMap<number, BarocadFlexPipeSpec>,
): { lines: string[]; claimedNodes: Set<number> } | null {
  const instances = instancesByDoc.get(doc);
  if (!instances || instances.length === 0 || !doc.nodes || !doc.bodies) return null;
  // Require every instance bodyId to exist in doc.bodies (protects against post-compile doc mutation).
  const bodyEntriesByName = buildBodyEntriesByName(doc);
  for (const inst of instances) {
    if (inst.bodyIds.length === 0) return null;
    for (const bid of inst.bodyIds) {
      if (!bodyEntriesByName.has(bid)) return null;
    }
  }

  const consumersByNode = new Map<number, Set<number>>();
  for (let i = 0; i < doc.nodes.length; i++) {
    const n = doc.nodes[i];
    if (!n) continue;
    const deps = new Set<number>();
    collectNodeDeps(n, deps);
    for (const d of deps) {
      let set = consumersByNode.get(d);
      if (!set) {
        set = new Set<number>();
        consumersByNode.set(d, set);
      }
      set.add(i);
    }
  }

  const byName = new Map<string, BarocadInstanceSpec>();
  for (const inst of instances) byName.set(inst.instanceName, inst);
  const directChildren = new Map<string, BarocadInstanceSpec[]>();
  const roots: BarocadInstanceSpec[] = [];
  for (const inst of instances) {
    let parentName: string | undefined;
    for (const cand of instances) {
      if (cand.instanceName === inst.instanceName) continue;
      if (inst.instanceName.startsWith(`${cand.instanceName}.`)) {
        if (!parentName || cand.instanceName.length > parentName.length) parentName = cand.instanceName;
      }
    }
    if (parentName) {
      const list = directChildren.get(parentName) ?? [];
      list.push(inst);
      directChildren.set(parentName, list);
    } else {
      roots.push(inst);
    }
  }

  const subTemplates = new Map<string, { sample: BarocadInstanceSpec; children: BarocadInstanceSpec[] }>();
  for (const inst of instances) {
    const kids = directChildren.get(inst.instanceName);
    if (kids && kids.length > 0 && !inst.mirrored && !subTemplates.has(inst.templateName)) {
      subTemplates.set(inst.templateName, { sample: inst, children: kids });
    }
  }
  for (const inst of instances) {
    const kids = directChildren.get(inst.instanceName);
    if (kids && kids.length > 0 && !subTemplates.has(inst.templateName)) {
      subTemplates.set(inst.templateName, { sample: inst, children: kids });
    }
  }
  const hasMirroredInst = instances.some((x) => x.mirrored !== undefined);
  const hasStructuredPlace = structuredPlaceDocs.has(doc);
  const hasPartBomMeta = instances.some((x) => hasPartManufacturingMeta(x) || hasPartManufacturingMeta(readPartMetaFromDoc(doc, x.templateName)));
  if (subTemplates.size === 0 && !hasMirroredInst && !hasStructuredPlace && !hasPartBomMeta) return null;

  const partBodyLines = new Map<string, string[]>();
  const partBodyCount = new Map<string, number>();
  const partAppearanceSig = new Map<string, string>();
  const partMetaByTemplate = new Map<string, PartManufacturingMeta>();
  const claimedNodes = new Set<number>();

  for (const inst of instances) {
    const kids = directChildren.get(inst.instanceName);
    if (kids && kids.length > 0) {
      continue;
    }
    const instMeta = pickPartManufacturingMeta(inst) ?? readPartMetaFromDoc(doc, inst.templateName);
    if (instMeta && !partMetaByTemplate.has(inst.templateName)) {
      partMetaByTemplate.set(inst.templateName, instMeta);
    }
    const forcedMaterials = new Map<string, string>();
    for (const bid of inst.bodyIds) {
      const entries = bodyEntriesByName.get(bid);
      if (!entries || entries.length === 0) return null;
      for (const entry of entries) {
        if (flexPipeByNode.has(entry.nodeIdx)) return null;
      }
    }
    const built = buildPartSubDoc(doc, inst, bodyEntriesByName, consumersByNode, materialByKey, forcedMaterials);
    if (!built) return null;
    for (const idx of built.usedOrigIndices) {
      if (flexPipeByNode.has(idx)) return null;
      claimedNodes.add(idx);
    }
    if (!partBodyLines.has(inst.templateName)) {
      const text = decompileSubDoc(built.subDoc, forcedMaterials, built.forcedFaceMaterials).trim();
      if (!text) return null;
      partBodyLines.set(inst.templateName, text.split('\n').map((l) => `  ${l}`));
      partBodyCount.set(inst.templateName, built.bodyCount);
      partAppearanceSig.set(inst.templateName, built.resolvedSig);
    } else if (
      partBodyCount.get(inst.templateName) !== built.bodyCount ||
      partAppearanceSig.get(inst.templateName) !== built.resolvedSig
    ) {
      return null;
    }
  }

  const sanitizePlaceAlias = (raw: string, used: Set<string>): string => {
    const base = raw.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'inst';
    if (!used.has(base)) {
      used.add(base);
      return base;
    }
    let k = 2;
    while (used.has(`${base}_${k}`)) k++;
    const next = `${base}_${k}`;
    used.add(next);
    return next;
  };

  const out: string[] = [];
  for (const [tpl, bodyLines] of partBodyLines) {
    const metaSuffix = formatPartMetaAttrs(partMetaByTemplate.get(tpl));
    out.push(`part ${tpl}${metaSuffix}:`);
    out.push(...bodyLines);
    out.push('');
  }
  for (const [subTpl, { sample, children }] of subTemplates) {
    out.push(`subassembly ${subTpl}:`);
    const usedSubAliases = new Set<string>();
    const childItems = children.map((child) => {
      const alias = sanitizePlaceAlias(child.instanceName.slice(sample.instanceName.length + 1), usedSubAliases);
      const rawRel = relativeTransform(sample.rot, sample.at, child.rot, child.at);
      const rel = sample.mirrored
        ? composeReflectedAffine([0, 0, 0], [0, 0, 0], sample.mirrored, rawRel.rot, rawRel.at, child.mirrored)
        : { rot: rawRel.rot, at: rawRel.at, mirror: child.mirrored };
      return {
        templateName: child.templateName,
        alias,
        at: rel.at,
        rot: rel.rot,
        ...(rel.mirror ? { mirrored: rel.mirror } : {}),
      };
    });
    for (const line of formatDecompiledPlacements(childItems)) {
      out.push(`  ${line}`);
    }
    out.push('');
  }
  const usedRootAliases = new Set<string>();
  const rootAliasByOrig = new Map<string, string>();
  const rootItems = roots.map((root) => {
    const rootAlias = sanitizePlaceAlias(root.instanceName, usedRootAliases);
    rootAliasByOrig.set(root.instanceName, rootAlias);
    return {
      templateName: root.templateName,
      alias: rootAlias,
      at: root.at,
      rot: root.rot,
      ...(root.mirrored ? { mirrored: root.mirrored } : {}),
    };
  });
  out.push(...formatDecompiledPlacements(rootItems));

  for (const inst of instances) {
    let remappedInstPrefix = inst.instanceName;
    for (const [origRoot, rootAlias] of rootAliasByOrig) {
      if (inst.instanceName === origRoot) {
        remappedInstPrefix = rootAlias;
        break;
      }
      if (inst.instanceName.startsWith(`${origRoot}.`)) {
        remappedInstPrefix = `${rootAlias}${inst.instanceName.slice(origRoot.length)}`;
        break;
      }
    }
    // #6702: Map emitted placed instance prefixes so assembly mates preserve part-level targets
    // (e.g. `mate m_pod fastened hub_1 pod_1`) instead of binding to a renamed internal body alias,
    // without adding the prefix to `usedIds` so multi-body `check clearance(sub_1, ...)` still expands.
    if (!partPrefixToBodyId.has(inst.instanceName)) {
      partPrefixToBodyId.set(inst.instanceName, remappedInstPrefix);
    }
    for (const bid of inst.bodyIds) {
      const remappedBid = bid === inst.instanceName
        ? remappedInstPrefix
        : bid.startsWith(`${inst.instanceName}.`)
          ? `${remappedInstPrefix}${bid.slice(inst.instanceName.length)}`
          : bid;
      const sanitized = remappedBid.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
      usedIds.add(remappedBid);
      if (sanitized) usedIds.add(sanitized);
      const segs = inst.instanceName.split('.');
      for (let s = 1; s <= segs.length; s++) {
        const prefix = segs.slice(0, s).join('.');
        if (!partPrefixToBodyId.has(prefix)) partPrefixToBodyId.set(prefix, remappedBid);
        const list = partPrefixToBodyIds.get(prefix) ?? [];
        if (!list.includes(remappedBid)) list.push(remappedBid);
        partPrefixToBodyIds.set(prefix, list);
      }
    }
  }
  return { lines: out, claimedNodes };
}

export { fmtNum };
