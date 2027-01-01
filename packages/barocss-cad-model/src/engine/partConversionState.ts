// Shared conversion state and pure lowering helpers for StudioDoc -> CadPartDocument.
import type { BearingRow, ChainRow, ConnectorRow, DriveRow, FitTable, ORingRow } from '@barocss/cad';
import { getBlob } from './blobs';
import { sprocketPitchDiameter, timingPitchDiameter } from '@barocss/cad-parts';
import type { BendTable, CadPartFeature, CadPartFrameOverride, CadPartNameSignature, CadPartSection } from '@barocss/cad';
import type { Sig } from './references';
import { dimNumber, dimParameterNames, formatDim, isDimLinear, resolveDimTree, type DocPlane, type Dim, type BodyRef, type FrameOverride, type InlineSection, type MemberSection, type ModelNode, type PartInstance, type StudioDoc } from '../doc/types';
import { bodyKeyFor, featureId, isAssemblyCut, nodeIndexOf, serialOf } from '../doc/ids';
import { unwrapSolidTransformNodeIndex, unwrapTransformNodeIndex } from '../doc/graph';
import type { StudioRingRow } from './rings';
import { rotationSteps } from './placement';
import { refusal } from './refusal';

// (The nodes being converted: a feature's id and its references' ids are read from them.)
export let current: readonly ModelNode[] = [];
export let curvePathDoc: Pick<StudioDoc, 'direct'> = {};
// (FRc, O117: the document's section library, by id, that a frame's library section resolves from.)
export let library: ReadonlyMap<string, InlineSection> = new Map();
/**
 * A belt's or chain's feature from its two wheels (R12c.6b, D161): each a sprocket or a pulley of the belt's row, their
 * pitch radii (a sprocket p/(2 sin(π/z)); a timing pulley pz/(2π); a V pulley its datum; a flat one its face plus half the
 * belt's thickness, the belt's centre line), the first's centre the band's, turned toward the second; the band across the
 * wheel's width where the belt runs (centred on a sprocket's or a flat face, in a V pulley's first groove).
 */
export function beltFeature(node: Extract<ModelNode, { kind: 'belt' }>, row: DriveRow): Record<string, unknown> {
  const wheel = (i: number) => {
    const w = current[i];
    if (!w || (w.kind !== 'sprocket' && w.kind !== 'pulley')) throw refusal('DRIVE_WHEELS', `a belt runs on two sprockets or pulleys: feature ${i + 1} is ${w ? `a ${w.kind}` : 'missing'}`);
    if (w.row !== row.id) throw refusal('DRIVE_WHEELS', `the ${row.kind} ${row.id} runs on wheels of its row: feature ${i + 1} is for ${w.row}`);
    return w;
  };
  const a = wheel(node.wheels[0]), b = wheel(node.wheels[1]);
  if ((a.from ?? 0) !== (b.from ?? 0)) throw refusal('DRIVE_WHEELS', `the wheels stand at Z ${a.from ?? 0} and ${b.from ?? 0}: a belt runs on wheels in one plane`);
  const R = (w: typeof a): number => w.kind === 'sprocket' ? sprocketPitchDiameter((row as ChainRow).pitch, w.teeth) / 2
    : row.kind === 'timing-belt' ? timingPitchDiameter(row.pitch, w.teeth ?? 0) / 2 : row.kind === 'flat-belt' ? (w.diameter ?? 0) / 2 + row.thickness / 2 : (w.diameter ?? 0) / 2;
  const dx = b.center[0] - a.center[0], dy = b.center[1] - a.center[1], C = Math.hypot(dx, dy);
  const across = a.kind === 'sprocket' ? a.width : a.width ?? 0;
  const width = row.kind === 'chain' ? row.innerWidth ?? Math.min(5, across) : row.kind === 'flat-belt' ? row.width : row.kind === 'v-belt' ? row.datumWidth : across;
  const grooves = row.kind === 'v-belt'
    ? Math.max(1, Math.min(a.kind === 'pulley' ? (a.grooves ?? 1) : 1, b.kind === 'pulley' ? (b.grooves ?? 1) : 1))
    : undefined;
  const tipRadii = row.kind === 'chain' && a.kind === 'sprocket' && b.kind === 'sprocket'
    ? [a.tip / 2, b.tip / 2] as const
    : undefined;
  const z = (a.from ?? 0) + (row.kind === 'v-belt' ? row.edge : Math.max(0, (across - width) / 2));
  return { kind: 'belt', row, pitchRadii: [R(a), R(b)], centerDistance: C, ...(node.rounding ? { rounding: node.rounding } : {}), ...(tipRadii ? { tipRadii } : {}), ...(grooves !== undefined ? { grooves } : {}), width, center: a.center, ...(z ? { from: z } : {}), ...(dx || dy ? { rotation: Math.atan2(dy, dx) * 180 / Math.PI } : {}), generator: node.generator };
}
/** The document's bearing rows and fit tables (R12c.4: a bearing's row and its seats' classes inline in its feature). */
export let bearingRows: ReadonlyMap<string, BearingRow> = new Map();
export let fitTables: readonly FitTable[] = [];
export let fitFaces: readonly { face: string; class: string }[] = [];
export let ringRows: ReadonlyMap<string, StudioRingRow> = new Map();
export let oringRows: ReadonlyMap<string, ORingRow> = new Map();
export let driveRows: ReadonlyMap<string, DriveRow> = new Map();
export let connectorRows: ReadonlyMap<string, ConnectorRow> = new Map();
// (FRf, O121: the parameters' values, for a frame following a sketch — its points lifted as numbers.)
export let params: Readonly<Record<string, number>> = {};
// (FRf2, O125: the assembly's placed parts, for a base frame following a part's sketch.)
export let partsNow: readonly PartInstance[] = [];
export const id = (index: number) => featureId(current, index);
export const ref = (r: BodyRef) => r.side === 'negative' ? `${id(r.node)}/0` : r.side === 'positive' ? `${id(r.node)}/1` : r.side.startsWith('part') ? `${id(r.node)}/${r.side.slice(4)}` : id(r.node);

/** A sheet node's K, as the kernel takes it: its K-factor or its bend table (R12.4). */
export const sheetK = (n: { kFactor?: number; bendTable?: BendTable }) => (n.bendTable ? { bendTable: n.bendTable } : { kFactor: n.kFactor! }) as { kFactor: number } | { bendTable: BendTable };
/** One node as a kernel feature (`nodes`: the document's, for its ids; without them node i is `n<i>`). */
/** A member section for the kernel: a sketch section's node index as its feature id (FR2, D124). */
/** A library section is its row's (FRc): a row the library does not hold (deleted, renamed) is refused, typed — never a fallback. */
export const kernelSection = (s: MemberSection, toId: (i: number) => string): CadPartSection => s.kind === 'sketch' ? { kind: 'sketch', sketch: toId(s.sketch) } : s.kind === 'library' ? libraryRow(s.id) : s;
export function libraryRow(rowId: string): CadPartSection {
  const row = library.get(rowId);
  if (row) return row;
  throw refusal('FRAME_SECTION_UNKNOWN', `a frame's section names the library row "${rowId}", which the document's section library does not hold (rows: ${[...library.keys()].join(', ') || 'none'})`);
}
/** A frame's override for the kernel: its sketch section by feature id. */
export function kernelOverride(o: FrameOverride): CadPartFrameOverride { const { section, ...rest } = o; return { ...rest, ...(section ? { section: kernelSection(section, id) } : {}) }; }

/**
 * O19 (the kernel's D277): what each stored name of a fillet, chamfer, shell or draft looked like when it was picked
 * (`node.sigs`, engine/references.ts), for the kernel to check what the name builds on now: a name that moved to other
 * geometry is refused (REFERENCE_MOVED), never built on another edge or face. Only the names the feature uses go, and
 * only those whose signature is their own: one taken from a display edge or face that carried several of the kernel's
 * names (`n`: a closed rim of several edges, merged faces) describes them together — the kernel's piece is elsewhere
 * on it — so it goes unchecked rather than refuse a good fillet (R10.2a's tee).
 */
export function expectOf(node: { sigs?: Record<string, Sig> }, names: readonly string[]): { expect?: Record<string, CadPartNameSignature> } {
  const sigs = node.sigs; if (!sigs) return {};
  let out: Record<string, CadPartNameSignature> | undefined;
  for (const name of names) {
    const s = sigs[name]; if (!s || (s.n ?? 1) > 1) continue;
    (out ??= {})[name] = { kind: s.k as CadPartNameSignature['kind'], at: s.p, dir: s.d ?? null, size: s.s, ...(s.r !== undefined ? { radius: s.r } : {}) };
  }
  return out ? { expect: out } : {};
}
export function lowerTerminationBoundary(spec: unknown, role: string):
  | { readonly plane: 'xy' | 'xz' | 'yz' | DocPlane }
  | { readonly planeRef: string }
  | { readonly constructPoint: [Dim, Dim, Dim] } {
  if (!spec || typeof spec !== 'object') throw refusal('BAD_VALUE', `${role} must be a plane, planeRef, or constructPoint`);
  const obj = spec as Record<string, unknown>;
  if ('planeRef' in obj && typeof obj.planeRef === 'number') {
    return { planeRef: id(obj.planeRef) };
  }
  if ('plane' in obj && obj.plane !== undefined) {
    return { plane: structuredClone(obj.plane) as 'xy' | 'xz' | 'yz' | DocPlane };
  }
  if ('constructPoint' in obj && obj.constructPoint !== undefined) {
    const cp = obj.constructPoint;
    if (Array.isArray(cp)) {
      return { constructPoint: structuredClone(cp) as [Dim, Dim, Dim] };
    }
    const nodeIdx = typeof cp === 'number' ? cp : (cp && typeof cp === 'object' && typeof (cp as { node?: unknown }).node === 'number' ? (cp as { node: number }).node : -1);
    const pointIdx = typeof cp === 'object' && cp !== null && typeof (cp as { point?: unknown }).point === 'number' ? (cp as { point: number }).point : 0;
    const targetNode = current[nodeIdx];
    if (!targetNode || targetNode.kind !== 'skeleton' || !targetNode.points[pointIdx]) {
      throw refusal('BAD_REFERENCE', `${role}.constructPoint: node ${nodeIdx} does not provide construction point ${pointIdx}`);
    }
    return { constructPoint: structuredClone(targetNode.points[pointIdx]) as [Dim, Dim, Dim] };
  }
  throw refusal('BAD_VALUE', `${role} must specify plane, planeRef, or constructPoint`);
}


export function textValue(value: Dim): number { return dimNumber(value, params); }

export function resolveFeatureDims(feature: CadPartFeature): CadPartFeature {
  if (feature.kind === 'mesh') return feature;
  return resolveDimTree(feature, params, {
    keepPlainRefs: true,
    onUnresolved: v => {
      if (isDimLinear(v)) {
        if (!Object.hasOwn(params, v.parameter)) throw refusal('PARAMETER_UNKNOWN', `unknown parameter ${v.parameter}`);
        throw refusal('VALUE', `dimension ${formatDim(v)} does not resolve to a finite length`);
      }
      const missing = dimParameterNames(v).find(name => !Object.hasOwn(params, name));
      if (missing) throw refusal('PARAMETER_UNKNOWN', `unknown parameter ${missing}`);
      throw refusal('VALUE', `expression ${JSON.stringify(v.expr)} does not resolve to a finite length`);
    },
  }) as CadPartFeature;
}

export const associationError = (message: string, details?: Record<string, unknown>) => refusal('BAD_REFERENCE', `Associative sketch: ${message}`, details);
/** Studio body key of a kernel output id (`nodes`: to tell an imported file's solids from a split's halves). */
export const bodyKeyOf = (outputId: string, nodes?: readonly ModelNode[]) => {
  const m = /^([^/]+)(?:\/(\d+))?$/.exec(outputId);
  if (!m) return outputId;
  // (The node whose id the output carries; without the nodes, an id `n<i>` reads as node i.)
  // (Keyed by the id's serial, `b<k>` for `n<k>`, see ids.ts; the node only tells a file's solids from a split's halves.)
  const k = serialOf(m[1]), i = nodes ? nodeIndexOf(nodes, m[1]) : k;
  if (!(k >= 0)) return outputId;
  // (An assembly cut's difference is the body it cuts: the key that body has, engine/ids.ts.)
  if (nodes && m[2] === undefined && isAssemblyCut(nodes[i])) return bodyKeyFor(nodes, i);
  let originIdx = nodes && i >= 0 ? unwrapSolidTransformNodeIndex(nodes, i) : i;
  if (nodes && originIdx >= 0) {
    const seenDiff = new Set<number>();
    while (originIdx >= 0 && originIdx < nodes.length && !seenDiff.has(originIdx)) {
      const curNode = nodes[originIdx];
      if (curNode?.kind !== 'difference' || curNode.parent.side !== 'solid') break;
      seenDiff.add(originIdx);
      originIdx = unwrapSolidTransformNodeIndex(nodes, curNode.parent.node);
    }
  }
  const originKind = nodes && originIdx >= 0 ? nodes[originIdx]?.kind : nodes?.[i]?.kind;
  if (m[2] !== undefined && (originKind === 'import' || originKind === 'separate' || originKind === 'unstitch-surface' || originKind === 'mesh' || originKind === 'frame' || originKind === 'linear-pattern' || originKind === 'circular-pattern' || originKind === 'curve-body-pattern' || originKind === 'tab-and-slot' || originKind === 'finger-joint')) return `b${k}_part${m[2]}`;
  return m[2] === undefined ? `b${k}` : `b${k}_${m[2] === '0' ? 'negative' : 'positive'}`;
};

/**
 * A mesh node's arrays as typed arrays: from the blob store when the node names blobs (M1), else made once per
 * inline node array (R3.2). The kernel takes them without copying, freezing or writing them into its reuse key (it
 * hashes each array object once); a blob or a node's arrays never change.
 */
const typedMeshes = new WeakMap<readonly number[], { positions: Float64Array; indices: Uint32Array }>();
export function meshArrays(node: { positions?: number[]; indices?: number[]; blob?: { positions: string; indices: string } }): { positions: Float64Array | Float32Array; indices: Uint32Array } {
  if (node.blob) {
    // (Single-precision positions as stored: the kernel widens them when it reads them, D45.)
    const p = getBlob(node.blob.positions), i = getBlob(node.blob.indices);
    if ((p instanceof Float64Array || p instanceof Float32Array) && i instanceof Uint32Array) return { positions: p, indices: i };
    if (!(node.positions?.length && node.indices?.length)) {
      throw refusal('MESH_NOT_LOADED', `The mesh's data (${(p ? node.blob.indices : node.blob.positions).slice(0, 12)}…) is not loaded: open the file it was saved in again`);
    }
  }
  const P = node.positions ?? [], I = node.indices ?? [];
  let t = typedMeshes.get(P);
  if (!t || t.indices.length !== I.length) { t = { positions: Float64Array.from(P), indices: Uint32Array.from(I) }; typedMeshes.set(P, t); }
  return t;
}
/** A repair's fill patches (its faces of their own) and, when it could not close the mesh, a sheet said so (D47). */
export function repaired(r: { result: { fill: string }; report: { closed: boolean } }): { groups?: Int32Array; open?: true } {
  const fill = getBlob(r.result.fill);
  return { ...(fill instanceof Int32Array ? { groups: fill } : {}), ...(r.report.closed ? {} : { open: true as const }) };
}

/** A gear node's helix: its own, or — meshing — the other gear's angle with the opposite hand; inside a ring, the ring's own (one hand, R12b.2a). None: spur. */
export function helixOf(node: Extract<ModelNode, { kind: 'gear' }>, nodes: readonly ModelNode[]): { angle: number; hand: 'right' | 'left' } | null {
  if (node.mesh) {
    const other = nodes[unwrapTransformNodeIndex(nodes, node.mesh.gear)];
    if (other?.kind === 'internal-gear') return other.helixAngle ? { angle: other.helixAngle, hand: other.hand ?? 'right' } : null;
    const h = other?.kind === 'gear' && other !== node ? helixOf(other, nodes) : null;
    return h ? { angle: h.angle, hand: h.hand === 'right' ? 'left' : 'right' } : null;
  }
  return node.helixAngle ? { angle: node.helixAngle, hand: node.hand ?? 'right' } : null;
}

/** A gear or rack node's pressure angle in degrees, inheriting along mesh chains (cycle-safe). */
export function pressureAngleOf(
  node: Extract<ModelNode, { kind: 'gear' | 'internal-gear' | 'bevel-gear' | 'rack' }>,
  nodes: readonly ModelNode[],
  seen?: Set<ModelNode>,
): number | undefined {
  if (node.kind !== 'internal-gear' && node.mesh) {
    const visited = seen ?? new Set<ModelNode>();
    if (visited.has(node)) return node.pressureAngle;
    visited.add(node);
    const other = nodes[unwrapTransformNodeIndex(nodes, node.mesh.gear)];
    if (other) {
      if (node.kind === 'bevel-gear' && other.kind === 'bevel-gear') return pressureAngleOf(other, nodes, visited);
      if (node.kind === 'gear' && (other.kind === 'gear' || other.kind === 'internal-gear')) return pressureAngleOf(other, nodes, visited);
      if (node.kind === 'rack' && other.kind === 'gear') return pressureAngleOf(other, nodes, visited);
    }
  }
  return node.pressureAngle;
}

/** A placed library part's turns (about X, then Y, then Z, through the origin) and move, ending at `<prefix>_placed`. */
export function placementOf(node: Extract<ModelNode, { kind: 'library' }>): CadPartFeature[] {
  if (!node.placement) return [];
  const steps = rotationSteps(node.placement.rotation), out: CadPartFeature[] = [];
  let target = node.outputs[0];
  steps.forEach((s, k) => { const id = `${node.prefix}_turn${k}`; out.push({ id, kind: 'rotate', target, axis: s.axis, angle: s.angle } as CadPartFeature); target = id; });
  out.push({ id: `${node.prefix}_placed`, kind: 'translate', target, offset: node.placement.position } as CadPartFeature);
  return out;
}


export function setCurrentNodes(nodes: readonly ModelNode[]): void {
  current = nodes;
}
export function setCurvePathDoc(doc: Pick<StudioDoc, 'direct'>): void {
  curvePathDoc = doc;
}
export function setPartConversionState(next: {
  current: readonly ModelNode[];
  library: ReadonlyMap<string, InlineSection>;
  bearingRows: ReadonlyMap<string, BearingRow>;
  oringRows: ReadonlyMap<string, ORingRow>;
  driveRows: ReadonlyMap<string, DriveRow>;
  connectorRows: ReadonlyMap<string, ConnectorRow>;
  fitTables: readonly FitTable[];
  fitFaces: readonly { face: string; class: string }[];
  ringRows: ReadonlyMap<string, StudioRingRow>;
  params: Readonly<Record<string, number>>;
  partsNow: readonly PartInstance[];
}): void {
  current = next.current;
  library = next.library;
  bearingRows = next.bearingRows;
  oringRows = next.oringRows;
  driveRows = next.driveRows;
  connectorRows = next.connectorRows;
  fitTables = next.fitTables;
  fitFaces = next.fitFaces;
  ringRows = next.ringRows;
  params = next.params;
  partsNow = next.partsNow;
}
