// First-class Derived Part & Top-Down Master Modeling (#2173 Part 6).
// Selectively derives bodies, sketches, construction planes, and parameters from a master StudioDoc
// with optional mirror/scale/rotation/translation transforms, live in-place sync preserving downstream
// child node IDs, link status inspection, link breaking, and multi-level workspace DAG propagation.
import { transformBrep, type Brep, type BrepAffine } from '@barocss/cad';
import {
  emptyDoc,
  isConstructionPlaneNode,
  isSketchNode,
  resolveDim,
  type DerivedBodyBinding,
  type DerivedParameterBinding,
  type DerivedPartLink,
  type DerivedPlaneBinding,
  type DerivedSketchBinding,
  type DerivedTransform,
  type Dim,
  type DocPlane,
  type ModelNode,
  type OffsetPlaneNode,
  type StudioDoc,
} from '../doc/types';
import { featureId, nodeIndexOf } from '../doc/ids';
import { bodyKeyOf } from './part';
import { snapshotOf } from './evaluate';
import { syncParameterDrivenExpressions } from './parameterUsages';
import { refusal } from './refusal';

export interface DerivedBodySelection {
  readonly masterOutputKey: string;
  readonly localOutputKey?: string;
  readonly name?: string;
}

export interface DerivedParameterSelection {
  readonly masterName: string;
  readonly localName?: string;
}

export interface DerivePartOptions {
  readonly masterId: string;
  readonly masterDoc: StudioDoc;
  readonly masterLabel?: string;
  /** Existing child document to derive into (defaults to a fresh emptyDoc()). */
  readonly targetDoc?: StudioDoc;
  /** Output keys, body keys (e.g. 'b1'), or node IDs to import as exact B-rep base-feature bodies. */
  readonly bodies?: readonly (string | DerivedBodySelection)[];
  /** Sketch node IDs in the master document to import. */
  readonly sketches?: readonly string[];
  /** Construction plane node IDs in the master document to import. */
  readonly planes?: readonly string[];
  /** Parameters to import ('all' or explicit names / renamed bindings). */
  readonly parameters?: readonly (string | DerivedParameterSelection)[] | 'all';
  /** Optional prefix applied to imported parameter names when localName is omitted. */
  readonly parameterPrefix?: string;
  /** Optional mirror, uniform scale, rotation, and translation transform applied to derived geometry. */
  readonly transform?: DerivedTransform;
  /** Optional parameter overrides applied when evaluating the master document (variant/config). */
  readonly masterParameterOverrides?: Readonly<Record<string, number>>;
  /** Optional explicit link ID (defaults to unique 'derive_1', 'derive_2', ...). */
  readonly linkId?: string;
}

export interface DerivedSyncReport {
  readonly linkId: string;
  readonly masterId: string;
  readonly changed: boolean;
  readonly previousFingerprint?: string;
  readonly masterFingerprint: string;
  readonly updatedParameters: readonly string[];
  readonly updatedBodies: readonly string[];
  readonly updatedSketches: readonly string[];
  readonly updatedPlanes: readonly string[];
  readonly missingRefs: readonly string[];
}

export interface DerivePartResult {
  readonly doc: StudioDoc;
  readonly link: DerivedPartLink;
  readonly report: DerivedSyncReport;
}

export type DerivedLinkStatusKind = 'up-to-date' | 'out-of-date' | 'missing-master' | 'broken-source';

export interface DerivedLinkStatus {
  readonly linkId: string;
  readonly masterId: string;
  readonly status: DerivedLinkStatusKind;
  readonly recordedFingerprint: string;
  readonly currentFingerprint?: string;
  readonly missingRefs: readonly string[];
}

export interface WorkspaceSyncResult {
  readonly docs: Readonly<Record<string, StudioDoc>>;
  readonly order: readonly string[];
  readonly reports: readonly { readonly docId: string; readonly report: DerivedSyncReport }[];
}

/** Deterministic 64-bit FNV-1a hex fingerprint (two 32-bit lanes) for stable change detection. */
function fnvHex(text: string): string {
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x01000193 >>> 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (c + (i & 0xff));
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

function isIdentityTransform(t?: DerivedTransform): boolean {
  if (!t) return true;
  if (t.mirror) return false;
  if (t.scale !== undefined && Math.abs(t.scale - 1) > 1e-12) return false;
  if (t.rotateDeg && t.rotateDeg.some(v => Math.abs(v) > 1e-12)) return false;
  if (t.translate && t.translate.some(v => Math.abs(v) > 1e-12)) return false;
  return true;
}

function mul3(
  a: readonly [number, number, number, number, number, number, number, number, number],
  b: readonly [number, number, number, number, number, number, number, number, number],
): [number, number, number, number, number, number, number, number, number] {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6], a[0] * b[1] + a[1] * b[4] + a[2] * b[7], a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6], a[3] * b[1] + a[4] * b[4] + a[5] * b[7], a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6], a[6] * b[1] + a[7] * b[4] + a[8] * b[7], a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

/** Compose exact 3D affine transform M = Rz * Ry * Rx * Scale * Mirror and offset = translate. */
export function buildDerivedAffine(transform?: DerivedTransform): BrepAffine {
  let m: [number, number, number, number, number, number, number, number, number] = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  if (transform?.mirror) {
    if (transform.mirror === 'xy') m = [1, 0, 0, 0, 1, 0, 0, 0, -1];
    else if (transform.mirror === 'xz') m = [1, 0, 0, 0, -1, 0, 0, 0, 1];
    else if (transform.mirror === 'yz') m = [-1, 0, 0, 0, 1, 0, 0, 0, 1];
    else throw refusal('VALUE', `Unsupported derived mirror plane: ${String(transform.mirror)}`);
  }
  if (transform?.scale !== undefined) {
    const s = transform.scale;
    if (!Number.isFinite(s) || !(s > 0)) {
      throw refusal('VALUE', `Derived scale factor must be a positive finite number (got ${s}).`);
    }
    m = mul3([s, 0, 0, 0, s, 0, 0, 0, s], m);
  }
  if (transform?.rotateDeg) {
    const [rxDeg, ryDeg, rzDeg] = transform.rotateDeg;
    if (![rxDeg, ryDeg, rzDeg].every(Number.isFinite)) {
      throw refusal('VALUE', 'Derived rotateDeg must contain three finite angles.');
    }
    const rx = (rxDeg * Math.PI) / 180, ry = (ryDeg * Math.PI) / 180, rz = (rzDeg * Math.PI) / 180;
    const cx = Math.cos(rx), sx = Math.sin(rx);
    const cy = Math.cos(ry), sy = Math.sin(ry);
    const cz = Math.cos(rz), sz = Math.sin(rz);
    const Rx: [number, number, number, number, number, number, number, number, number] = [1, 0, 0, 0, cx, -sx, 0, sx, cx];
    const Ry: [number, number, number, number, number, number, number, number, number] = [cy, 0, sy, 0, 1, 0, -sy, 0, cy];
    const Rz: [number, number, number, number, number, number, number, number, number] = [cz, -sz, 0, sz, cz, 0, 0, 0, 1];
    m = mul3(Rz, mul3(Ry, mul3(Rx, m)));
  }
  const offset: [number, number, number] = transform?.translate ? [...transform.translate] : [0, 0, 0];
  if (!offset.every(Number.isFinite)) {
    throw refusal('VALUE', 'Derived translate must contain three finite coordinates.');
  }
  return { matrix: m, offset };
}

function applyMasterOverrides(masterDoc: StudioDoc, overrides?: Readonly<Record<string, number>>): StudioDoc {
  if (!overrides || Object.keys(overrides).length === 0) return masterDoc;
  const nextParams = { ...masterDoc.parameters };
  for (const [k, v] of Object.entries(overrides)) {
    if (!Number.isFinite(v)) throw refusal('VALUE', `Derived master override ${k} must be finite.`);
    nextParams[k] = v;
  }
  const patched: StudioDoc = { ...masterDoc, parameters: nextParams };
  return masterDoc.parameterExpressions && Object.keys(masterDoc.parameterExpressions).length > 0
    ? syncParameterDrivenExpressions(patched)
    : patched;
}

function resolveMasterBodyBrep(
  masterDoc: StudioDoc,
  snapshot: ReturnType<typeof snapshotOf>,
  masterOutputKey: string,
): Brep | null {
  // 1. Check named doc.outputs mapping (BodyRef)
  const outRef = masterDoc.outputs[masterOutputKey];
  if (outRef) {
    const fid = featureId(masterDoc.nodes, outRef.node);
    const exact = snapshot.outputs.find(o => {
      if (outRef.side === 'solid') return o.id === fid || o.feature === fid;
      if (outRef.side === 'positive') return o.id === `${fid}/1` || o.id === `${fid}_positive`;
      if (outRef.side === 'negative') return o.id === `${fid}/0` || o.id === `${fid}_negative`;
      if (typeof outRef.side === 'number') return o.id === `${fid}/${outRef.side}`;
      return false;
    });
    if (exact?.brep) return exact.brep;
  }
  // 2. Match by bodyKeyOf(o.id, masterDoc.nodes) (e.g. 'b1') or direct output/feature id
  const byKey = snapshot.outputs.find(
    o => bodyKeyOf(o.id, masterDoc.nodes) === masterOutputKey || o.id === masterOutputKey || o.feature === masterOutputKey,
  );
  return byKey?.brep ?? null;
}

function nextNodeId(doc: StudioDoc): { readonly id: string; readonly nextId: number } {
  const taken = new Set(doc.nodes.map((n, i) => featureId(doc.nodes, i)));
  let idx = Math.max(doc.nextId ?? doc.nodes.length, doc.nodes.length);
  while (taken.has(`n${idx}`)) idx++;
  return { id: `n${idx}`, nextId: idx + 1 };
}

function remapDim(
  dim: Dim,
  masterParams: Readonly<Record<string, number>>,
  paramMap: ReadonlyMap<string, string>,
  scaleFactor = 1,
): Dim {
  if (typeof dim === 'number') return dim * scaleFactor;
  if (dim && typeof dim === 'object' && 'parameter' in dim && typeof dim.parameter === 'string') {
    const mapped = paramMap.get(dim.parameter);
    if (mapped) {
      const nextScale = (dim.scale ?? 1) * scaleFactor;
      const nextOffset = (dim.offset ?? 0) * scaleFactor;
      return {
        parameter: mapped,
        ...(Math.abs(nextScale - 1) > 1e-12 ? { scale: nextScale } : {}),
        ...(Math.abs(nextOffset) > 1e-12 ? { offset: nextOffset } : {}),
      };
    }
  }
  const resolved = resolveDim(dim, masterParams);
  if (resolved === null) throw refusal('VALUE', 'Derived dimension could not be resolved against master parameters.');
  return resolved * scaleFactor;
}

const XY_DOC_PLANE: DocPlane = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };

function transformDocPlane(plane: DocPlane, transform?: DerivedTransform): DocPlane {
  if (isIdentityTransform(transform)) return { origin: [...plane.origin], normal: [...plane.normal], xAxis: [...plane.xAxis] };
  const aff = buildDerivedAffine(transform);
  const m = aff.matrix;
  const t = aff.offset ?? [0, 0, 0];
  const mapPt = (p: readonly [number, number, number]): [number, number, number] => [
    m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + t[0],
    m[3] * p[0] + m[4] * p[1] + m[5] * p[2] + t[1],
    m[6] * p[0] + m[7] * p[1] + m[8] * p[2] + t[2],
  ];
  const mapVec = (v: readonly [number, number, number]): [number, number, number] => {
    const r: [number, number, number] = [
      m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
      m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
      m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
    ];
    const l = Math.hypot(r[0], r[1], r[2]);
    return l > 0 ? [r[0] / l, r[1] / l, r[2] / l] : [0, 0, 1];
  };
  return {
    origin: mapPt(plane.origin),
    normal: mapVec(plane.normal),
    xAxis: mapVec(plane.xAxis),
  };
}

function buildDerivedSketchNode(
  masterSketch: ModelNode,
  masterDoc: StudioDoc,
  localNodeId: string,
  paramMap: ReadonlyMap<string, string>,
  planeIndexMap: ReadonlyMap<number, number>,
  transform?: DerivedTransform,
): ModelNode {
  const clone = JSON.parse(JSON.stringify(masterSketch)) as Record<string, unknown>;
  const scaleFactor = transform?.scale ?? 1;
  clone.id = localNodeId;
  const rawName = (masterSketch as { name?: unknown }).name;
  const rawId = (masterSketch as { id?: unknown }).id;
  clone.name = typeof rawName === 'string' ? rawName : `Derived ${typeof rawId === 'string' ? rawId : 'Sketch'}`;
  // Remap construction plane reference if imported; otherwise detach dangling face/body attachment safely
  delete clone.on;
  if (typeof clone.planeRef === 'number') {
    const mapped = planeIndexMap.get(clone.planeRef);
    if (mapped !== undefined) clone.planeRef = mapped;
    else delete clone.planeRef;
  }
  if (clone.plane && typeof clone.plane === 'object' && 'origin' in clone.plane) {
    clone.plane = transformDocPlane(clone.plane as DocPlane, transform);
  }
  // Remap scalar sketch dimensions
  for (const key of ['width', 'height', 'radius', 'diameter', 'rx', 'ry', 'innerRadius', 'outerRadius'] as const) {
    if (clone[key] !== undefined) {
      clone[key] = remapDim(clone[key] as Dim, masterDoc.parameters, paramMap, scaleFactor);
    }
  }
  for (const pairKey of ['min', 'max', 'center'] as const) {
    if (Array.isArray(clone[pairKey]) && clone[pairKey].length === 2) {
      clone[pairKey] = [
        remapDim(clone[pairKey][0] as Dim, masterDoc.parameters, paramMap, scaleFactor),
        remapDim(clone[pairKey][1] as Dim, masterDoc.parameters, paramMap, scaleFactor),
      ];
    }
  }
  if (Array.isArray(clone.points)) {
    clone.points = (clone.points as unknown[]).map(pt =>
      Array.isArray(pt) && pt.length === 2
        ? [
          remapDim(pt[0] as Dim, masterDoc.parameters, paramMap, scaleFactor),
          remapDim(pt[1] as Dim, masterDoc.parameters, paramMap, scaleFactor),
        ]
        : pt,
    );
  }
  return clone as unknown as ModelNode;
}

function buildDerivedPlaneNode(
  masterPlane: ModelNode,
  masterDoc: StudioDoc,
  localNodeId: string,
  paramMap: ReadonlyMap<string, string>,
  planeIndexMap: ReadonlyMap<number, number>,
  transform?: DerivedTransform,
): ModelNode {
  const scaleFactor = transform?.scale ?? 1;
  if (masterPlane.kind === 'offset-plane') {
    const src = masterPlane.source;
    const offsetDim = remapDim(masterPlane.offset, masterDoc.parameters, paramMap, scaleFactor);
    let nextSource: OffsetPlaneNode['source'];
    if (src.kind === 'plane') {
      nextSource = { kind: 'plane', plane: transformDocPlane(src.plane, transform) };
    } else if (src.kind === 'plane-ref' && planeIndexMap.has(src.planeRef)) {
      nextSource = { kind: 'plane-ref', planeRef: planeIndexMap.get(src.planeRef)! };
    } else {
      nextSource = { kind: 'plane', plane: transformDocPlane(XY_DOC_PLANE, transform) };
    }
    const out: OffsetPlaneNode & { id: string } = {
      kind: 'offset-plane',
      id: localNodeId,
      name: masterPlane.name ?? `Derived ${masterPlane.id ?? 'Plane'}`,
      source: nextSource,
      offset: offsetDim,
      ...(masterPlane.flip !== undefined ? { flip: masterPlane.flip } : {}),
    };
    return out;
  }
  const rawPlaneName = (masterPlane as { name?: unknown }).name;
  const rawPlaneId = (masterPlane as { id?: unknown }).id;
  return {
    kind: 'offset-plane',
    id: localNodeId,
    name: typeof rawPlaneName === 'string' ? rawPlaneName : `Derived ${typeof rawPlaneId === 'string' ? rawPlaneId : 'Plane'}`,
    source: { kind: 'plane', plane: transformDocPlane(XY_DOC_PLANE, transform) },
    offset: 0,
  };
}

function allocateUniqueKey(
  existing: Readonly<Record<string, unknown>>,
  preferred: string,
  linkId: string,
  baseKey: string,
): string {
  if (!Object.hasOwn(existing, preferred)) return preferred;
  const prefixed = `${linkId}_${baseKey}`;
  if (!Object.hasOwn(existing, prefixed)) return prefixed;
  let k = 2;
  while (Object.hasOwn(existing, `${linkId}_${k}_${baseKey}`)) k++;
  return `${linkId}_${k}_${baseKey}`;
}

/**
 * For same-document (`selfMaster`) derived links, return a master-subgraph view of `masterDoc`
 * that suppresses derived `base-feature` body nodes (preserving all array indices) and omits
 * their output keys so fingerprint/re-evaluation always reads the live host master geometry.
 */
function extractMasterSubgraph(
  masterDoc: StudioDoc,
  link: Pick<DerivedPartLink, 'bodies' | 'selfMaster'>,
): StudioDoc {
  const excludedIds = new Set<string>();
  if (link.selfMaster) {
    for (const bb of link.bodies) excludedIds.add(bb.localNodeId);
  }
  for (const existing of masterDoc.derivedLinks ?? []) {
    if (existing.selfMaster) {
      for (const bb of existing.bodies) excludedIds.add(bb.localNodeId);
    }
  }
  if (excludedIds.size === 0) return masterDoc;

  const excludedIndices = new Set<number>();
  const nodes = masterDoc.nodes.map((node, idx) => {
    const id = featureId(masterDoc.nodes, idx);
    if (excludedIds.has(id) && node.kind === 'base-feature') {
      excludedIndices.add(idx);
      return { ...node, suppressed: true as const };
    }
    return node;
  });
  if (excludedIndices.size === 0) return masterDoc;

  const outputs: StudioDoc['outputs'] = {};
  for (const [k, ref] of Object.entries(masterDoc.outputs)) {
    if (!excludedIndices.has(ref.node)) outputs[k] = ref;
  }
  return {
    ...masterDoc,
    nodes,
    outputs,
    derivedLinks: undefined,
  };
}

/**
 * Compute a deterministic fingerprint of the selected master slice (parameters, sketches, planes,
 * evaluated body B-reps, and overrides) so `inspectDerivedLinks` and `syncDerivedPart` detect exact changes.
 */
export function computeDerivedMasterFingerprint(
  masterDoc: StudioDoc,
  link: Pick<DerivedPartLink, 'bodies' | 'sketches' | 'planes' | 'parameters' | 'transform' | 'masterParameterOverrides' | 'selfMaster'>,
): { readonly fingerprint: string; readonly missingRefs: readonly string[] } {
  const masterSubgraph = extractMasterSubgraph(masterDoc, link);
  const evalMaster = applyMasterOverrides(masterSubgraph, link.masterParameterOverrides);
  const missingRefs: string[] = [];
  const payload: Record<string, unknown> = {
    transform: link.transform ?? null,
    overrides: link.masterParameterOverrides ?? null,
    parameters: {} as Record<string, number>,
    sketches: [] as unknown[],
    planes: [] as unknown[],
    bodies: [] as unknown[],
  };

  for (const pb of link.parameters) {
    if (Object.hasOwn(evalMaster.parameters, pb.masterName)) {
      (payload.parameters as Record<string, number>)[pb.masterName] = evalMaster.parameters[pb.masterName];
    } else {
      missingRefs.push(`parameter:${pb.masterName}`);
    }
  }

  for (const sb of link.sketches) {
    const idx = nodeIndexOf(evalMaster.nodes, sb.masterNodeId);
    const node = idx >= 0 ? evalMaster.nodes[idx] : undefined;
    if (node && isSketchNode(node)) {
      (payload.sketches as unknown[]).push({ id: sb.masterNodeId, node });
    } else {
      missingRefs.push(`sketch:${sb.masterNodeId}`);
    }
  }

  for (const plb of link.planes) {
    const idx = nodeIndexOf(evalMaster.nodes, plb.masterNodeId);
    const node = idx >= 0 ? evalMaster.nodes[idx] : undefined;
    if (node && isConstructionPlaneNode(node)) {
      (payload.planes as unknown[]).push({ id: plb.masterNodeId, node });
    } else {
      missingRefs.push(`plane:${plb.masterNodeId}`);
    }
  }

  if (link.bodies.length > 0) {
    const snapshot = snapshotOf(evalMaster);
    for (const bb of link.bodies) {
      const brep = resolveMasterBodyBrep(evalMaster, snapshot, bb.masterOutputKey);
      if (brep) {
        // Hash vertex coordinates + topology counts deterministically
        const vertDigest = brep.vertices.map(v => v.point.map(c => Math.round(c * 1e6)));
        (payload.bodies as unknown[]).push({
          key: bb.masterOutputKey,
          faces: brep.faces.length,
          edges: brep.edges.length,
          verts: vertDigest,
        });
      } else {
        missingRefs.push(`body:${bb.masterOutputKey}`);
      }
    }
  }

  return { fingerprint: fnvHex(JSON.stringify(payload)), missingRefs };
}

/**
 * Create (or append into `targetDoc`) a Derived Part linked to `masterDoc`, selectively importing
 * bodies, sketches, construction planes, and parameters with optional mirror/scale/transform.
 */
export function derivePartFromMaster(options: DerivePartOptions): DerivePartResult {
  const { masterId, masterDoc, masterLabel, transform, masterParameterOverrides } = options;
  if (!masterId.trim()) throw refusal('VALUE', 'masterId must be a non-empty string.');
  const isSelfMaster = options.targetDoc !== undefined && options.targetDoc === masterDoc;
  const masterSubgraph = extractMasterSubgraph(masterDoc, { bodies: [], selfMaster: isSelfMaster });
  const evalMaster = applyMasterOverrides(masterSubgraph, masterParameterOverrides);
  const affine = buildDerivedAffine(transform);
  const applyTransform = !isIdentityTransform(transform);

  let doc: StudioDoc = options.targetDoc
    ? {
      ...options.targetDoc,
      parameters: { ...options.targetDoc.parameters },
      nodes: [...options.targetDoc.nodes],
      outputs: { ...options.targetDoc.outputs },
      derivedLinks: [...(options.targetDoc.derivedLinks ?? [])],
    }
    : emptyDoc();

  const existingLinkIds = new Set((doc.derivedLinks ?? []).map(l => l.id));
  let linkId = options.linkId;
  if (!linkId) {
    let k = 1;
    while (existingLinkIds.has(`derive_${k}`)) k++;
    linkId = `derive_${k}`;
  } else if (existingLinkIds.has(linkId)) {
    throw refusal('VALUE', `Derived link id "${linkId}" already exists in target document.`);
  }

  const hasExplicitPrefix = options.parameterPrefix !== undefined;
  const prefix = options.parameterPrefix ?? '';
  const paramBindings: DerivedParameterBinding[] = [];
  const paramMap = new Map<string, string>();
  const updatedParameters: string[] = [];
  const missingRefs: string[] = [];

  const paramSpecs: DerivedParameterSelection[] = options.parameters === 'all'
    ? Object.keys(evalMaster.parameters).map(masterName => ({ masterName }))
    : (options.parameters ?? []).map(p => (typeof p === 'string' ? { masterName: p } : p));

  for (const ps of paramSpecs) {
    if (!Object.hasOwn(evalMaster.parameters, ps.masterName)) {
      missingRefs.push(`parameter:${ps.masterName}`);
      continue;
    }
    const requestedName = ps.localName ?? `${prefix}${ps.masterName}`;
    const collidesWithHost = Object.hasOwn(doc.parameters, requestedName)
      || (isSelfMaster && Object.hasOwn(masterDoc.parameters, requestedName));
    const shouldAutoNamespace = isSelfMaster
      ? ((!ps.localName && !hasExplicitPrefix) || collidesWithHost)
      : (!ps.localName && !hasExplicitPrefix && collidesWithHost);
    const localName = shouldAutoNamespace
      ? allocateUniqueKey(doc.parameters, `${linkId}_${ps.masterName}`, linkId, ps.masterName)
      : requestedName;
    doc.parameters[localName] = evalMaster.parameters[ps.masterName];
    paramBindings.push({ masterName: ps.masterName, localName });
    paramMap.set(ps.masterName, localName);
    updatedParameters.push(localName);
  }

  // Import construction planes first so sketches can reference them
  const planeBindings: DerivedPlaneBinding[] = [];
  const planeIndexMap = new Map<number, number>();
  const updatedPlanes: string[] = [];
  for (const masterNodeId of options.planes ?? []) {
    const mIdx = nodeIndexOf(evalMaster.nodes, masterNodeId);
    const mNode = mIdx >= 0 ? evalMaster.nodes[mIdx] : undefined;
    if (!mNode || !isConstructionPlaneNode(mNode)) {
      missingRefs.push(`plane:${masterNodeId}`);
      continue;
    }
    const alloc = nextNodeId(doc);
    const localIdx = doc.nodes.length;
    const derivedPlane = buildDerivedPlaneNode(mNode, evalMaster, alloc.id, paramMap, planeIndexMap, transform);
    doc = { ...doc, nodes: [...doc.nodes, derivedPlane], nextId: alloc.nextId };
    planeBindings.push({ masterNodeId, localNodeId: alloc.id });
    planeIndexMap.set(mIdx, localIdx);
    updatedPlanes.push(alloc.id);
  }

  // Import sketches
  const sketchBindings: DerivedSketchBinding[] = [];
  const updatedSketches: string[] = [];
  for (const masterNodeId of options.sketches ?? []) {
    const mIdx = nodeIndexOf(evalMaster.nodes, masterNodeId);
    const mNode = mIdx >= 0 ? evalMaster.nodes[mIdx] : undefined;
    if (!mNode || !isSketchNode(mNode)) {
      missingRefs.push(`sketch:${masterNodeId}`);
      continue;
    }
    const alloc = nextNodeId(doc);
    const derivedSketch = buildDerivedSketchNode(mNode, evalMaster, alloc.id, paramMap, planeIndexMap, transform);
    doc = { ...doc, nodes: [...doc.nodes, derivedSketch], nextId: alloc.nextId };
    sketchBindings.push({ masterNodeId, localNodeId: alloc.id });
    updatedSketches.push(alloc.id);
  }

  // Import evaluated solid/sheet bodies as exact B-rep base-feature nodes
  const bodySpecs: DerivedBodySelection[] = (options.bodies ?? []).map(b =>
    typeof b === 'string' ? { masterOutputKey: b } : b,
  );
  const bodyBindings: DerivedBodyBinding[] = [];
  const updatedBodies: string[] = [];
  if (bodySpecs.length > 0) {
    const snapshot = snapshotOf(evalMaster);
    for (const bs of bodySpecs) {
      const rawBrep = resolveMasterBodyBrep(evalMaster, snapshot, bs.masterOutputKey);
      if (!rawBrep) {
        missingRefs.push(`body:${bs.masterOutputKey}`);
        continue;
      }
      const brep = applyTransform ? transformBrep(rawBrep, affine) : rawBrep;
      const alloc = nextNodeId(doc);
      const localIdx = doc.nodes.length;
      const requestedOutputKey = bs.localOutputKey ?? bs.masterOutputKey;
      const localOutputKey = (isSelfMaster || !bs.localOutputKey) && Object.hasOwn(doc.outputs, requestedOutputKey)
        ? allocateUniqueKey(doc.outputs, `${linkId}_${bs.masterOutputKey}`, linkId, bs.masterOutputKey)
        : requestedOutputKey;
      const name = bs.name ?? `Derived ${bs.masterOutputKey}`;
      const baseNode: ModelNode = {
        kind: 'base-feature',
        id: alloc.id,
        name,
        brep,
        units: 'mm',
      };
      doc = {
        ...doc,
        nodes: [...doc.nodes, baseNode],
        outputs: { ...doc.outputs, [localOutputKey]: { node: localIdx, side: 'solid' } },
        nextId: alloc.nextId,
      };
      bodyBindings.push({
        masterOutputKey: bs.masterOutputKey,
        localNodeId: alloc.id,
        localOutputKey,
        name,
      });
      updatedBodies.push(localOutputKey);
    }
  }

  // Re-evaluate downstream parameter expressions if child already has formula parameters
  if (doc.parameterExpressions && Object.keys(doc.parameterExpressions).length > 0) {
    doc = syncParameterDrivenExpressions(doc);
  }

  const linkCore = {
    bodies: bodyBindings,
    sketches: sketchBindings,
    planes: planeBindings,
    parameters: paramBindings,
    ...(isSelfMaster ? { selfMaster: true as const } : {}),
    ...(transform ? { transform } : {}),
    ...(masterParameterOverrides ? { masterParameterOverrides: { ...masterParameterOverrides } } : {}),
  };
  const fp = computeDerivedMasterFingerprint(masterDoc, linkCore);
  const link: DerivedPartLink = {
    id: linkId,
    masterId,
    ...(masterLabel ? { masterLabel } : {}),
    masterFingerprint: fp.fingerprint,
    ...linkCore,
  };
  doc = { ...doc, derivedLinks: [...(doc.derivedLinks ?? []), link] };

  return {
    doc,
    link,
    report: {
      linkId,
      masterId,
      changed: true,
      masterFingerprint: fp.fingerprint,
      updatedParameters,
      updatedBodies,
      updatedSketches,
      updatedPlanes,
      missingRefs,
    },
  };
}

/**
 * Re-synchronize a derived part's imported bodies, sketches, planes, and parameters IN-PLACE from an
 * updated master document, preserving every local node ID and output key so downstream child features
 * regenerate automatically.
 */
export function syncDerivedPart(
  childDoc: StudioDoc,
  masterDoc: StudioDoc,
  options: { readonly masterId?: string; readonly linkId?: string } = {},
): { readonly doc: StudioDoc; readonly reports: readonly DerivedSyncReport[] } {
  const links = childDoc.derivedLinks ?? [];
  const matching = links.filter(l => {
    if (options.linkId !== undefined) return l.id === options.linkId;
    if (options.masterId !== undefined) return l.masterId === options.masterId;
    return true;
  });
  if (matching.length === 0) return { doc: childDoc, reports: [] };

  let nextDoc: StudioDoc = {
    ...childDoc,
    parameters: { ...childDoc.parameters },
    nodes: [...childDoc.nodes],
    outputs: { ...childDoc.outputs },
    derivedLinks: [...links],
  };
  const reports: DerivedSyncReport[] = [];

  for (const link of matching) {
    const isSelfMasterLink = link.selfMaster === true || childDoc === masterDoc;
    const effectiveLink = isSelfMasterLink && !link.selfMaster ? { ...link, selfMaster: true as const } : link;
    const fp = computeDerivedMasterFingerprint(masterDoc, effectiveLink);
    if (fp.fingerprint === link.masterFingerprint && fp.missingRefs.length === 0) {
      reports.push({
        linkId: link.id,
        masterId: link.masterId,
        changed: false,
        previousFingerprint: link.masterFingerprint,
        masterFingerprint: fp.fingerprint,
        updatedParameters: [],
        updatedBodies: [],
        updatedSketches: [],
        updatedPlanes: [],
        missingRefs: [],
      });
      continue;
    }

    const masterSubgraph = extractMasterSubgraph(masterDoc, effectiveLink);
    const evalMaster = applyMasterOverrides(masterSubgraph, link.masterParameterOverrides);
    const affine = buildDerivedAffine(link.transform);
    const applyTransform = !isIdentityTransform(link.transform);
    const paramMap = new Map<string, string>(link.parameters.map(p => [p.masterName, p.localName]));
    const updatedParameters: string[] = [];
    const updatedPlanes: string[] = [];
    const updatedSketches: string[] = [];
    const updatedBodies: string[] = [];
    const missingRefs: string[] = [];

    for (const pb of link.parameters) {
      if (!Object.hasOwn(evalMaster.parameters, pb.masterName)) {
        missingRefs.push(`parameter:${pb.masterName}`);
        continue;
      }
      // On a selfMaster link, NEVER overwrite an existing host master parameter!
      if (isSelfMasterLink && pb.localName === pb.masterName && Object.hasOwn(childDoc.parameters, pb.localName)) {
        continue;
      }
      if (nextDoc.parameters[pb.localName] !== evalMaster.parameters[pb.masterName]) {
        nextDoc.parameters[pb.localName] = evalMaster.parameters[pb.masterName];
        updatedParameters.push(pb.localName);
      }
    }

    const planeIndexMap = new Map<number, number>();
    for (const plb of link.planes) {
      const mIdx = nodeIndexOf(evalMaster.nodes, plb.masterNodeId);
      const lIdx = nodeIndexOf(nextDoc.nodes, plb.localNodeId);
      const mNode = mIdx >= 0 ? evalMaster.nodes[mIdx] : undefined;
      if (!mNode || !isConstructionPlaneNode(mNode)) {
        missingRefs.push(`plane:${plb.masterNodeId}`);
        continue;
      }
      if (lIdx >= 0) {
        nextDoc.nodes[lIdx] = buildDerivedPlaneNode(mNode, evalMaster, plb.localNodeId, paramMap, planeIndexMap, link.transform);
        planeIndexMap.set(mIdx, lIdx);
        updatedPlanes.push(plb.localNodeId);
      }
    }

    for (const sb of link.sketches) {
      const mIdx = nodeIndexOf(evalMaster.nodes, sb.masterNodeId);
      const lIdx = nodeIndexOf(nextDoc.nodes, sb.localNodeId);
      const mNode = mIdx >= 0 ? evalMaster.nodes[mIdx] : undefined;
      if (!mNode || !isSketchNode(mNode)) {
        missingRefs.push(`sketch:${sb.masterNodeId}`);
        continue;
      }
      if (lIdx >= 0) {
        nextDoc.nodes[lIdx] = buildDerivedSketchNode(mNode, evalMaster, sb.localNodeId, paramMap, planeIndexMap, link.transform);
        updatedSketches.push(sb.localNodeId);
      }
    }

    if (link.bodies.length > 0) {
      const snapshot = snapshotOf(evalMaster);
      for (const bb of link.bodies) {
        const rawBrep = resolveMasterBodyBrep(evalMaster, snapshot, bb.masterOutputKey);
        const lIdx = nodeIndexOf(nextDoc.nodes, bb.localNodeId);
        if (!rawBrep) {
          missingRefs.push(`body:${bb.masterOutputKey}`);
          continue;
        }
        if (lIdx >= 0) {
          const brep = applyTransform ? transformBrep(rawBrep, affine) : rawBrep;
          const prev = nextDoc.nodes[lIdx] as { name?: unknown } | undefined;
          const prevName = typeof prev?.name === 'string' ? prev.name : undefined;
          nextDoc.nodes[lIdx] = {
            kind: 'base-feature',
            id: bb.localNodeId,
            name: bb.name ?? prevName ?? `Derived ${bb.masterOutputKey}`,
            brep,
            units: 'mm',
          };
          updatedBodies.push(bb.localOutputKey ?? bb.masterOutputKey);
        }
      }
    }

    if (nextDoc.parameterExpressions && Object.keys(nextDoc.parameterExpressions).length > 0) {
      nextDoc = syncParameterDrivenExpressions(nextDoc);
    }

    nextDoc = {
      ...nextDoc,
      derivedLinks: (nextDoc.derivedLinks ?? []).map(l =>
        l.id === link.id ? { ...l, masterFingerprint: fp.fingerprint } : l,
      ),
    };

    reports.push({
      linkId: link.id,
      masterId: link.masterId,
      changed: true,
      previousFingerprint: link.masterFingerprint,
      masterFingerprint: fp.fingerprint,
      updatedParameters,
      updatedBodies,
      updatedSketches,
      updatedPlanes,
      missingRefs,
    });
  }

  return { doc: nextDoc, reports };
}

/** Inspect sync status of every derived link on a child StudioDoc against a registry of master documents. */
export function inspectDerivedLinks(
  childDoc: StudioDoc,
  mastersById: Readonly<Record<string, StudioDoc>>,
): readonly DerivedLinkStatus[] {
  return (childDoc.derivedLinks ?? []).map(link => {
    const masterDoc = mastersById[link.masterId] ?? (link.selfMaster ? childDoc : undefined);
    if (!masterDoc) {
      return {
        linkId: link.id,
        masterId: link.masterId,
        status: 'missing-master',
        recordedFingerprint: link.masterFingerprint,
        missingRefs: [],
      };
    }
    const effectiveLink = !link.selfMaster && masterDoc === childDoc
      ? { ...link, selfMaster: true as const }
      : link;
    const fp = computeDerivedMasterFingerprint(masterDoc, effectiveLink);
    if (fp.missingRefs.length > 0) {
      return {
        linkId: link.id,
        masterId: link.masterId,
        status: 'broken-source',
        recordedFingerprint: link.masterFingerprint,
        currentFingerprint: fp.fingerprint,
        missingRefs: fp.missingRefs,
      };
    }
    return {
      linkId: link.id,
      masterId: link.masterId,
      status: fp.fingerprint === link.masterFingerprint ? 'up-to-date' : 'out-of-date',
      recordedFingerprint: link.masterFingerprint,
      currentFingerprint: fp.fingerprint,
      missingRefs: [],
    };
  });
}

/** Break a live derived link, freezing all imported geometry and parameters as independent local features. */
export function breakDerivedLink(childDoc: StudioDoc, linkId: string): StudioDoc {
  const links = childDoc.derivedLinks ?? [];
  const next = links.filter(l => l.id !== linkId);
  if (next.length === links.length) return childDoc;
  return {
    ...childDoc,
    ...(next.length > 0 ? { derivedLinks: next } : { derivedLinks: undefined }),
  };
}

/**
 * Top-down DAG sync across an entire workspace of linked master and derived documents.
 * Detects circular dependencies (`[DERIVED_CYCLE]`), computes topological evaluation order,
 * and propagates upstream edits through arbitrary multi-level derivation chains in one pass.
 */
export function syncMasterWorkspace(docsById: Readonly<Record<string, StudioDoc>>): WorkspaceSyncResult {
  const ids = Object.keys(docsById);
  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const order: string[] = [];

  const visit = (id: string, stack: string[]) => {
    const st = state.get(id) ?? 0;
    if (st === 2) return;
    if (st === 1) {
      const cycleStart = stack.indexOf(id);
      const cycle = [...stack.slice(cycleStart), id].join(' -> ');
      throw refusal('VALUE', `[DERIVED_CYCLE] Circular derived-part dependency detected: ${cycle}`);
    }
    state.set(id, 1);
    const doc = docsById[id];
    if (doc?.derivedLinks) {
      for (const link of doc.derivedLinks) {
        if (link.selfMaster && link.masterId === id) continue;
        if (Object.hasOwn(docsById, link.masterId)) {
          visit(link.masterId, [...stack, id]);
        }
      }
    }
    state.set(id, 2);
    order.push(id);
  };

  for (const id of ids) visit(id, []);

  const updated: Record<string, StudioDoc> = { ...docsById };
  const reports: { readonly docId: string; readonly report: DerivedSyncReport }[] = [];

  for (const id of order) {
    let cur = updated[id];
    for (const link of cur.derivedLinks ?? []) {
      const master = updated[link.masterId];
      if (!master) continue;
      const synced = syncDerivedPart(cur, master, { linkId: link.id });
      cur = synced.doc;
      for (const r of synced.reports) reports.push({ docId: id, report: r });
    }
    updated[id] = cur;
  }

  return { docs: updated, order, reports };
}
