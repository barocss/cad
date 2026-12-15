// Cross-Component Published Elements & Associative Derived Sketch Skeleton Modeling (#3894).
//
// Enables components (external linked parts or sibling assembly instances) to publish stable
// sketches, planes, axes, points, datums, bodies, and parameters via `publishedElements`, and
// lets downstream components derive read-only associative sketches (`deriveSketchFromPublished` /
// `deriveSketchInAssembly`) with exact SE(3)/2D coordinate mapping, 1:1 persistent entity/side ID
// mapping across internal renames & entity reorders, live `updateDerivedSketches` propagation,
// safe `breakDerivedSketchLink` detachment, and upfront cycle/broken-link diagnostics.
import { PUBLISHED_ELEMENT_KINDS, validatePublishedElements } from '../doc/frameIsolation';
import { featureId, nodeIndexOf } from '../doc/ids';
import {
  isConstructionPlaneNode,
  isSketchNode,
  resolveDim,
  type DerivedSketchLinkMeta,
  type DerivedSketchLinkStatus,
  type DerivedSketchLinkTransformMode,
  type DerivedTransform,
  type Dim,
  type DocPlane,
  type LoopSegment,
  type ModelNode,
  type PartInstance,
  type PublishedElement,
  type PublishedElementKind,
  type SketchNode,
  type StudioDoc,
} from '../doc/types';
import { evaluateConstructionPlaneNode } from './constructionPlanes';
import { buildDerivedAffine } from './derivedPart';
import { syncParameterDrivenExpressions } from './parameterUsages';
import { placementOf } from './placement';
import { refusal, type CadModelCode } from './refusal';

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_TAG_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const E_TAG_RE = /^e(\d+)$/;

const XY_DOC_PLANE: DocPlane = Object.freeze({
  origin: [0, 0, 0] as [number, number, number],
  normal: [0, 0, 1] as [number, number, number],
  xAxis: [1, 0, 0] as [number, number, number],
});

const BUILTIN_DATUM_PLANES: Readonly<Record<string, DocPlane>> = Object.freeze({
  'local:xy': XY_DOC_PLANE,
  'origin:xy': XY_DOC_PLANE,
  'local:yz': { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
  'origin:yz': { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
  'local:zx': { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [0, 0, 1] },
  'origin:zx': { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [0, 0, 1] },
  'local:xz': { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [0, 0, 1] },
  'origin:xz': { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [0, 0, 1] },
});

const BUILTIN_DATUM_REFS: ReadonlySet<string> = new Set([
  'local:origin',
  'origin:point',
  'local:x',
  'local:y',
  'local:z',
  'origin:x',
  'origin:y',
  'origin:z',
  ...Object.keys(BUILTIN_DATUM_PLANES),
]);

export interface PublishComponentElementInput {
  /** Stable published element ID (defaults to unique `pub_<kind>_<k>`). */
  readonly id?: string;
  /** Human-readable display label shown in the assembly browser. */
  readonly name: string;
  /** Kind of element exposed across component boundaries. */
  readonly kind: PublishedElementKind;
  /** Target reference inside this component (feature ID like `'n0'`, parameter name, datum ID, or body key). */
  readonly targetRef: string;
  /** Optional explicit sourcePart (defaults to `'self'` for component-level publishing). */
  readonly sourcePart?: string;
  /** Optional persistent elementary sketch region IDs when publishing specific master-sketch regions. */
  readonly regionIds?: readonly string[];
  /** Optional description / semantic tag (e.g. `'mounting-holes'`, `'keepout'`). */
  readonly description?: string;
  /** Allow replacing an existing published element with the same `id` (default `false`). */
  readonly replace?: boolean;
}

export interface PublishedElementBrowserEntry {
  readonly ownerComponentId: string;
  readonly ownerName: string;
  readonly ownerPath: readonly string[];
  readonly isExternal: boolean;
  readonly element: PublishedElement;
  readonly targetExists: boolean;
}

export type ResolvedPublishedTarget =
  | { readonly kind: 'sketch'; readonly nodeIndex: number; readonly nodeId: string; readonly node: SketchNode }
  | { readonly kind: 'plane'; readonly plane: DocPlane; readonly nodeIndex?: number; readonly nodeId?: string }
  | { readonly kind: 'parameter'; readonly name: string; readonly value: number }
  | { readonly kind: 'body'; readonly ref: string }
  | { readonly kind: 'axis' | 'point' | 'datum'; readonly ref: string };

export type ResolvePublishedElementResult =
  | { readonly ok: true; readonly element: PublishedElement; readonly target: ResolvedPublishedTarget }
  | {
    readonly ok: false;
    readonly code: 'DERIVED_SKETCH_MISSING_PUBLISHED' | 'DERIVED_SKETCH_MISSING_SOURCE';
    readonly element?: PublishedElement;
    readonly message: string;
  };

export interface ComponentOccurrencePose {
  readonly position: readonly [number, number, number];
  readonly rotation: readonly [number, number, number];
}

export interface DeriveSketchOptions {
  /** Target component document receiving the derived read-only sketch. */
  readonly targetDoc: StudioDoc;
  /** Source component ID (sibling assembly instance ID or external linked component ID). */
  readonly sourceComponentId: string;
  /** Source component document containing the published sketch. */
  readonly sourceDoc: StudioDoc;
  /** Stable `PublishedElement.id` inside `sourceDoc.publishedElements`. */
  readonly publishedId: string;
  /** Optional target component ID used for upfront cycle checks against `componentGraph`. */
  readonly targetComponentId?: string;
  /** Optional component dependency registry for immediate transitive cycle prevention. */
  readonly componentGraph?: Readonly<Record<string, StudioDoc>>;
  /** Coordinate mapping mode (`'occurrence'`, `'target-plane'`, or `'explicit'`). */
  readonly transformMode?: DerivedSketchLinkTransformMode;
  /** Source occurrence pose in parent assembly coordinates (used in `'occurrence'` or projected `'target-plane'` mode). */
  readonly sourceOccurrence?: ComponentOccurrencePose;
  /** Target occurrence pose in parent assembly coordinates (identity if omitted). */
  readonly targetOccurrence?: ComponentOccurrencePose;
  /** Explicit target plane when `transformMode === 'target-plane'`. */
  readonly targetPlane?: DocPlane;
  /** Construction plane node index inside `targetDoc` when aligning to a local construction plane. */
  readonly targetPlaneRef?: number;
  /** When `true` with `targetPlane`, orthogonally projects the occurrence-transformed source sketch onto `targetPlane`. */
  readonly projectOntoTargetPlane?: boolean;
  /** Optional 2D translation offset `[du, dv]` (mm) in `targetPlane` coordinates. */
  readonly planeOffset2D?: readonly [number, number];
  /** Optional in-plane rotation (degrees) in `targetPlane` coordinates. */
  readonly planeAngleDeg?: number;
  /** Explicit 3D affine transform when `transformMode === 'explicit'`. */
  readonly transform?: DerivedTransform;
  /** Optional parameter overrides applied when reading the source component. */
  readonly sourceParameterOverrides?: Readonly<Record<string, number>>;
  /** Optional display name for the derived sketch feature. */
  readonly name?: string;
}

export interface DeriveSketchResult {
  readonly doc: StudioDoc;
  readonly nodeIndex: number;
  readonly nodeId: string;
  readonly derivedLink: DerivedSketchLinkMeta;
  readonly entityIdMap: Readonly<Record<string, string>>;
  readonly fingerprint: string;
}

export interface DerivedSketchDiagnostic {
  readonly code: CadModelCode;
  readonly componentId?: string;
  readonly nodeId?: string;
  readonly nodeIndex?: number;
  readonly sourceComponentId?: string;
  readonly publishedId?: string;
  readonly cycle?: readonly string[];
  readonly message: string;
}

export interface DerivedSketchLinkInspection {
  readonly nodeIndex: number;
  readonly nodeId: string;
  readonly sourceComponentId: string;
  readonly publishedId: string;
  readonly status: DerivedSketchLinkStatus;
  readonly recordedFingerprint: string;
  readonly currentFingerprint?: string;
  readonly entityIdMap: Readonly<Record<string, string>>;
  readonly diagnostic?: DerivedSketchDiagnostic;
}

export interface UpdateDerivedSketchesOptions {
  /** Optional component ID of `targetDoc` to check cycles against `sourcesById`. */
  readonly targetComponentId?: string;
  /** Optional occurrence poses keyed by component ID (used when `transformMode === 'occurrence'` or projected `'target-plane'`). */
  readonly occurrencesById?: Readonly<Record<string, ComponentOccurrencePose>>;
  /** Optional filter to update only a specific derived sketch node ID. */
  readonly nodeId?: string;
  /** Optional filter to update only links coming from a specific source component ID. */
  readonly sourceComponentId?: string;
}

export interface DerivedSketchNodeUpdateReport {
  readonly nodeIndex: number;
  readonly nodeId: string;
  readonly sourceComponentId: string;
  readonly publishedId: string;
  readonly changed: boolean;
  readonly status: DerivedSketchLinkStatus;
  readonly previousFingerprint: string;
  readonly currentFingerprint?: string;
  readonly entityIdMap: Readonly<Record<string, string>>;
  readonly diagnostic?: DerivedSketchDiagnostic;
}

export interface UpdateDerivedSketchesResult {
  readonly doc: StudioDoc;
  readonly changed: boolean;
  readonly reports: readonly DerivedSketchNodeUpdateReport[];
  readonly diagnostics: readonly DerivedSketchDiagnostic[];
}

export interface DerivedSketchGraphValidationResult {
  readonly ok: boolean;
  readonly cycles: readonly (readonly string[])[];
  readonly diagnostics: readonly DerivedSketchDiagnostic[];
}

export interface UpdateWorkspaceDerivedSketchesResult {
  readonly docs: Readonly<Record<string, StudioDoc>>;
  readonly order: readonly string[];
  readonly changedComponents: readonly string[];
  readonly reports: readonly { readonly componentId: string; readonly report: DerivedSketchNodeUpdateReport }[];
  readonly diagnostics: readonly DerivedSketchDiagnostic[];
  readonly ok: boolean;
}

export interface DeriveSketchInAssemblyOptions {
  /** Source assembly instance ID (or `'base'`, or an external component ID present in `externalSources`). */
  readonly sourceComponentId: string;
  /** Target assembly instance ID (or `'base'`) receiving the derived sketch. */
  readonly targetComponentId: string;
  /** Stable `PublishedElement.id` published by the source component. */
  readonly publishedId: string;
  /** Optional external linked component documents keyed by component ID. */
  readonly externalSources?: Readonly<Record<string, StudioDoc>>;
  /** Optional explicit occurrence pose override for an external source component. */
  readonly sourceOccurrence?: ComponentOccurrencePose;
  /** Coordinate mapping mode (defaults to `'occurrence'` when no `targetPlane`/`targetPlaneRef`/`transform` is given). */
  readonly transformMode?: DerivedSketchLinkTransformMode;
  readonly targetPlane?: DocPlane;
  readonly targetPlaneRef?: number;
  readonly projectOntoTargetPlane?: boolean;
  readonly planeOffset2D?: readonly [number, number];
  readonly planeAngleDeg?: number;
  readonly transform?: DerivedTransform;
  readonly sourceParameterOverrides?: Readonly<Record<string, number>>;
  readonly name?: string;
}

export interface DeriveSketchInAssemblyResult {
  readonly doc: StudioDoc;
  readonly targetComponentId: string;
  readonly nodeIndex: number;
  readonly nodeId: string;
  readonly derivedLink: DerivedSketchLinkMeta;
  readonly entityIdMap: Readonly<Record<string, string>>;
}

export interface BreakDerivedSketchLinkResult {
  readonly doc: StudioDoc;
  readonly broken: boolean;
  readonly nodeIndex: number;
  readonly nodeId: string;
  readonly formerLink?: DerivedSketchLinkMeta;
}

type Mat3 = readonly [number, number, number, number, number, number, number, number, number];
type Vec3 = [number, number, number];

interface Rigid3D {
  readonly m: Mat3;
  readonly t: Vec3;
}

interface Affine2D {
  readonly a00: number;
  readonly a01: number;
  readonly a10: number;
  readonly a11: number;
  readonly tx: number;
  readonly ty: number;
  readonly det: number;
  readonly scale: number;
}

const IDENTITY_MAT3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const IDENTITY_RIGID: Rigid3D = { m: IDENTITY_MAT3, t: [0, 0, 0] };
const IDENTITY_2D: Affine2D = { a00: 1, a01: 0, a10: 0, a11: 1, tx: 0, ty: 0, det: 1, scale: 1 };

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

function cleanZero(v: number): number {
  return Math.abs(v) < 1e-12 ? 0 : v;
}

function dot3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: readonly [number, number, number], b: readonly [number, number, number]): Vec3 {
  return [
    cleanZero(a[1] * b[2] - a[2] * b[1]),
    cleanZero(a[2] * b[0] - a[0] * b[2]),
    cleanZero(a[0] * b[1] - a[1] * b[0]),
  ];
}

function unit3(v: readonly [number, number, number]): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(l) || l <= 1e-12) {
    throw refusal('VALUE', 'Plane direction vector must be finite and non-zero.');
  }
  return [cleanZero(v[0] / l), cleanZero(v[1] / l), cleanZero(v[2] / l)];
}

function normalizeDocPlane(plane: DocPlane): DocPlane {
  if (
    !Array.isArray(plane.origin) || plane.origin.length !== 3 || !plane.origin.every(Number.isFinite)
    || !Array.isArray(plane.normal) || plane.normal.length !== 3 || !plane.normal.every(Number.isFinite)
    || !Array.isArray(plane.xAxis) || plane.xAxis.length !== 3 || !plane.xAxis.every(Number.isFinite)
  ) {
    throw refusal('VALUE', 'Target plane must contain finite origin, normal, and xAxis 3D vectors.');
  }
  const n = unit3(plane.normal);
  const rawX = plane.xAxis;
  const proj = dot3(rawX, n);
  const orthoX: Vec3 = [rawX[0] - proj * n[0], rawX[1] - proj * n[1], rawX[2] - proj * n[2]];
  const x = unit3(orthoX);
  return {
    origin: [cleanZero(plane.origin[0]), cleanZero(plane.origin[1]), cleanZero(plane.origin[2])],
    normal: n,
    xAxis: x,
    ...(plane.frame ? { frame: plane.frame } : {}),
  };
}

function transpose3(m: Mat3): Mat3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

function mulMat3(a: Mat3, b: Mat3): Mat3 {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

function mulMat3Vec(m: Mat3, v: readonly [number, number, number]): Vec3 {
  return [
    cleanZero(m[0] * v[0] + m[1] * v[1] + m[2] * v[2]),
    cleanZero(m[3] * v[0] + m[4] * v[1] + m[5] * v[2]),
    cleanZero(m[6] * v[0] + m[7] * v[1] + m[8] * v[2]),
  ];
}

function rigidOfOccurrence(pose?: ComponentOccurrencePose): Rigid3D {
  if (!pose) return IDENTITY_RIGID;
  if (
    !Array.isArray(pose.position) || pose.position.length !== 3 || !pose.position.every(Number.isFinite)
    || !Array.isArray(pose.rotation) || pose.rotation.length !== 3 || !pose.rotation.every(Number.isFinite)
  ) {
    throw refusal('VALUE', 'Occurrence position and rotation must contain finite 3D coordinates.');
  }
  const fakeInst = {
    id: '',
    name: '',
    doc: null as unknown as StudioDoc,
    position: [pose.position[0], pose.position[1], pose.position[2]] as [number, number, number],
    rotation: [pose.rotation[0], pose.rotation[1], pose.rotation[2]] as [number, number, number],
  } as PartInstance;
  const placed = placementOf(fakeInst);
  return {
    m: placed.m as unknown as Mat3,
    t: placed.t,
  };
}

function relativeRigid(source?: ComponentOccurrencePose, target?: ComponentOccurrencePose): Rigid3D {
  const src = rigidOfOccurrence(source);
  const dst = rigidOfOccurrence(target);
  const dstT = transpose3(dst.m);
  const mRel = mulMat3(dstT, src.m);
  const diff: Vec3 = [src.t[0] - dst.t[0], src.t[1] - dst.t[1], src.t[2] - dst.t[2]];
  const tRel = mulMat3Vec(dstT, diff);
  return { m: mRel, t: tRel };
}

function applyRigidToDocPlane(plane: DocPlane, rigid: Rigid3D): DocPlane {
  const norm = normalizeDocPlane(plane);
  const oRot = mulMat3Vec(rigid.m, norm.origin);
  const origin: Vec3 = [
    cleanZero(oRot[0] + rigid.t[0]),
    cleanZero(oRot[1] + rigid.t[1]),
    cleanZero(oRot[2] + rigid.t[2]),
  ];
  const normal = unit3(mulMat3Vec(rigid.m, norm.normal));
  const xRaw = mulMat3Vec(rigid.m, norm.xAxis);
  const proj = dot3(xRaw, normal);
  const xAxis = unit3([xRaw[0] - proj * normal[0], xRaw[1] - proj * normal[1], xRaw[2] - proj * normal[2]]);
  return { origin, normal, xAxis };
}

function applyExplicitAffineToDocPlane(plane: DocPlane, transform?: DerivedTransform): { readonly plane: DocPlane; readonly aff2D: Affine2D } {
  const norm = normalizeDocPlane(plane);
  if (!transform) return { plane: norm, aff2D: IDENTITY_2D };
  const aff = buildDerivedAffine(transform);
  const m = aff.matrix as unknown as Mat3;
  const off = aff.offset ?? [0, 0, 0];
  const srcY = cross3(norm.normal, norm.xAxis);
  const oMap = mulMat3Vec(m, norm.origin);
  const origin: Vec3 = [
    cleanZero(oMap[0] + off[0]),
    cleanZero(oMap[1] + off[1]),
    cleanZero(oMap[2] + off[2]),
  ];
  const xM = mulMat3Vec(m, norm.xAxis);
  const yM = mulMat3Vec(m, srcY);
  const nM = mulMat3Vec(m, norm.normal);
  const normal = unit3(nM);
  const proj = dot3(xM, normal);
  const xAxis = unit3([xM[0] - proj * normal[0], xM[1] - proj * normal[1], xM[2] - proj * normal[2]]);
  const yAxis = cross3(normal, xAxis);
  const a00 = cleanZero(dot3(xM, xAxis));
  const a01 = cleanZero(dot3(yM, xAxis));
  const a10 = cleanZero(dot3(xM, yAxis));
  const a11 = cleanZero(dot3(yM, yAxis));
  const det = a00 * a11 - a01 * a10;
  const scale = Math.hypot(a00, a10);
  return {
    plane: { origin, normal, xAxis },
    aff2D: { a00, a01, a10, a11, tx: 0, ty: 0, det, scale },
  };
}

function compose2DAffine(outer: Affine2D, inner: Affine2D): Affine2D {
  const a00 = cleanZero(outer.a00 * inner.a00 + outer.a01 * inner.a10);
  const a01 = cleanZero(outer.a00 * inner.a01 + outer.a01 * inner.a11);
  const a10 = cleanZero(outer.a10 * inner.a00 + outer.a11 * inner.a10);
  const a11 = cleanZero(outer.a10 * inner.a01 + outer.a11 * inner.a11);
  const tx = cleanZero(outer.a00 * inner.tx + outer.a01 * inner.ty + outer.tx);
  const ty = cleanZero(outer.a10 * inner.tx + outer.a11 * inner.ty + outer.ty);
  const det = a00 * a11 - a01 * a10;
  return { a00, a01, a10, a11, tx, ty, det, scale: Math.hypot(a00, a10) };
}

function planeOffsetRotate2D(offset2D?: readonly [number, number], angleDeg?: number): Affine2D {
  const tx = offset2D ? offset2D[0] : 0;
  const ty = offset2D ? offset2D[1] : 0;
  const deg = angleDeg ?? 0;
  if (!Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(deg)) {
    throw refusal('VALUE', 'planeOffset2D and planeAngleDeg must be finite numbers.');
  }
  const rad = (deg * Math.PI) / 180;
  const c = cleanZero(Math.cos(rad));
  const s = cleanZero(Math.sin(rad));
  return { a00: c, a01: -s, a10: s, a11: c, tx: cleanZero(tx), ty: cleanZero(ty), det: 1, scale: 1 };
}

function parallelPlaneProjection2D(srcPlane: DocPlane, dstPlane: DocPlane): Affine2D {
  const src = normalizeDocPlane(srcPlane);
  const dst = normalizeDocPlane(dstPlane);
  const dotN = dot3(src.normal, dst.normal);
  if (Math.abs(dotN) < 1 - 1e-5) {
    throw refusal(
      'DERIVED_SKETCH_PROJECTION',
      `Cannot analytically project sketch onto non-parallel target plane (|dot(n_src, n_dst)| = ${Math.abs(dotN).toFixed(4)}). Align directly onto targetPlane or use a parallel plane.`,
    );
  }
  const srcY = cross3(src.normal, src.xAxis);
  const dstY = cross3(dst.normal, dst.xAxis);
  const delta: Vec3 = [
    src.origin[0] - dst.origin[0],
    src.origin[1] - dst.origin[1],
    src.origin[2] - dst.origin[2],
  ];
  const a00 = cleanZero(dot3(src.xAxis, dst.xAxis));
  const a01 = cleanZero(dot3(srcY, dst.xAxis));
  const a10 = cleanZero(dot3(src.xAxis, dstY));
  const a11 = cleanZero(dot3(srcY, dstY));
  const tx = cleanZero(dot3(delta, dst.xAxis));
  const ty = cleanZero(dot3(delta, dstY));
  const det = a00 * a11 - a01 * a10;
  return { a00, a01, a10, a11, tx, ty, det, scale: Math.hypot(a00, a10) };
}

function mapPt2(p: readonly [number, number], aff: Affine2D): [number, number] {
  return [
    cleanZero(aff.a00 * p[0] + aff.a01 * p[1] + aff.tx),
    cleanZero(aff.a10 * p[0] + aff.a11 * p[1] + aff.ty),
  ];
}

function resolveDimStrict(d: Dim, params: Readonly<Record<string, number>>): number {
  const v = resolveDim(d, params);
  if (v === null || !Number.isFinite(v)) {
    throw refusal('VALUE', `Derived sketch dimension could not be resolved to a finite number (${JSON.stringify(d)}).`);
  }
  return v;
}

function applySourceOverrides(doc: StudioDoc, overrides?: Readonly<Record<string, number>>): StudioDoc {
  if (!overrides || Object.keys(overrides).length === 0) return doc;
  const nextParams = { ...doc.parameters };
  for (const [k, v] of Object.entries(overrides)) {
    if (!k.trim() || FORBIDDEN_KEYS.has(k)) {
      throw refusal('VALUE', `Source parameter override key ${JSON.stringify(k)} is forbidden.`);
    }
    if (!Number.isFinite(v)) {
      throw refusal('VALUE', `Source parameter override "${k}" must be finite.`);
    }
    nextParams[k] = v;
  }
  const patched: StudioDoc = { ...doc, parameters: nextParams };
  return doc.parameterExpressions && Object.keys(doc.parameterExpressions).length > 0
    ? syncParameterDrivenExpressions(patched)
    : patched;
}

function resolveSourceSketchPlane(doc: StudioDoc, sketch: SketchNode): DocPlane {
  if (sketch.planeRef !== undefined) {
    return normalizeDocPlane(evaluateConstructionPlaneNode(doc, sketch.planeRef).plane);
  }
  if (sketch.plane) {
    return normalizeDocPlane(sketch.plane);
  }
  return XY_DOC_PLANE;
}

function nextNodeId(doc: StudioDoc): { readonly id: string; readonly nextId: number } {
  const taken = new Set(doc.nodes.map((_, i) => featureId(doc.nodes, i)));
  let idx = Math.max(doc.nextId ?? doc.nodes.length, doc.nodes.length);
  while (taken.has(`n${idx}`)) idx++;
  return { id: `n${idx}`, nextId: idx + 1 };
}

function resolveLoopSegments(
  segments: readonly LoopSegment[],
  params: Readonly<Record<string, number>>,
  aff: Affine2D,
): LoopSegment[] {
  const flipArc = aff.det < 0;
  return segments.map((seg): LoopSegment => {
    const start = mapPt2([resolveDimStrict(seg.start[0], params), resolveDimStrict(seg.start[1], params)], aff);
    if (seg.kind === 'line') {
      const end = seg.end
        ? mapPt2([resolveDimStrict(seg.end[0], params), resolveDimStrict(seg.end[1], params)], aff)
        : undefined;
      return end ? { kind: 'line', start, end } : { kind: 'line', start };
    }
    if (seg.kind === 'arc') {
      const center = mapPt2([resolveDimStrict(seg.center[0], params), resolveDimStrict(seg.center[1], params)], aff);
      const end = seg.end
        ? mapPt2([resolveDimStrict(seg.end[0], params), resolveDimStrict(seg.end[1], params)], aff)
        : undefined;
      const direction: 'ccw' | 'cw' = flipArc ? (seg.direction === 'ccw' ? 'cw' : 'ccw') : seg.direction;
      return end ? { kind: 'arc', start, end, center, direction } : { kind: 'arc', start, center, direction };
    }
    // Exact NURBS control-point transform (zero polyline approximation)
    const controlPoints = seg.controlPoints.map(cp =>
      mapPt2([resolveDimStrict(cp[0], params), resolveDimStrict(cp[1], params)], aff),
    );
    return {
      kind: 'nurbs',
      start,
      degree: seg.degree,
      knots: [...seg.knots],
      controlPoints,
      ...(seg.weights ? { weights: [...seg.weights] } : {}),
    };
  });
}

function outerEntityCountOfSketch(sketch: SketchNode): number {
  switch (sketch.profile) {
    case 'rectangle': return 4;
    case 'circle': return 1;
    case 'polygon': return sketch.points.length;
    case 'loop': return sketch.segments.length;
    case 'curve': return sketch.curves.length;
    default: return 1;
  }
}

function buildEntityIdMapAndSideTags(
  sourceSketch: SketchNode,
  existingMap?: Readonly<Record<string, string>>,
): {
  readonly entityIdMap: Record<string, string>;
  readonly sideTags: { outer: string[]; regions?: string[][]; holes?: string[][] };
} {
  const nextMap: Record<string, string> = existingMap ? { ...existingMap } : {};
  const usedDerived = new Set<string>(Object.values(nextMap));

  let maxE = 0;
  for (const tag of usedDerived) {
    const m = E_TAG_RE.exec(tag);
    if (m) maxE = Math.max(maxE, Number(m[1]));
  }

  const allocDerivedTag = (srcId: string): string => {
    if (Object.hasOwn(nextMap, srcId)) return nextMap[srcId];
    if (VALID_TAG_RE.test(srcId) && !FORBIDDEN_KEYS.has(srcId) && !usedDerived.has(srcId)) {
      nextMap[srcId] = srcId;
      usedDerived.add(srcId);
      const m = E_TAG_RE.exec(srcId);
      if (m) maxE = Math.max(maxE, Number(m[1]));
      return srcId;
    }
    let candidate = `e${++maxE}`;
    while (usedDerived.has(candidate)) candidate = `e${++maxE}`;
    nextMap[srcId] = candidate;
    usedDerived.add(candidate);
    return candidate;
  };

  const outerCount = outerEntityCountOfSketch(sourceSketch);
  const srcOuter = sourceSketch.sideTags?.outer && sourceSketch.sideTags.outer.length === outerCount
    ? sourceSketch.sideTags.outer
    : Array.from({ length: outerCount }, (_, i) => `outer:${i}`);
  const outer = srcOuter.map(allocDerivedTag);

  let regions: string[][] | undefined;
  if (sourceSketch.regions?.length) {
    regions = sourceSketch.regions.map((loop, rIdx) => {
      const srcTags = sourceSketch.sideTags?.regions?.[rIdx];
      const tags = srcTags && srcTags.length === loop.length
        ? srcTags
        : Array.from({ length: loop.length }, (_, i) => `region:${rIdx}:${i}`);
      return tags.map(allocDerivedTag);
    });
  }

  let holes: string[][] | undefined;
  if (sourceSketch.holes?.length) {
    holes = sourceSketch.holes.map((loop, hIdx) => {
      const srcTags = sourceSketch.sideTags?.holes?.[hIdx];
      const tags = srcTags && srcTags.length === loop.length
        ? srcTags
        : Array.from({ length: loop.length }, (_, i) => `hole:${hIdx}:${i}`);
      return tags.map(allocDerivedTag);
    });
  }

  return {
    entityIdMap: nextMap,
    sideTags: {
      outer,
      ...(regions ? { regions } : {}),
      ...(holes ? { holes } : {}),
    },
  };
}

function buildProjectedSketchGeometry(
  sourceSketch: SketchNode,
  sourceParams: Readonly<Record<string, number>>,
  aff2D: Affine2D,
  targetPlane: DocPlane,
  sideTags: { outer: string[]; regions?: string[][]; holes?: string[][] },
): SketchNode {
  const holes = sourceSketch.holes?.length
    ? sourceSketch.holes.map(loop => resolveLoopSegments(loop, sourceParams, aff2D))
    : undefined;
  const regions = sourceSketch.regions?.length
    ? sourceSketch.regions.map(loop => resolveLoopSegments(loop, sourceParams, aff2D))
    : undefined;
  const common = {
    plane: targetPlane,
    sideTags,
    ...(regions ? { regions } : {}),
    ...(holes ? { holes } : {}),
  };

  if (sourceSketch.profile === 'rectangle') {
    const x0 = resolveDimStrict(sourceSketch.min[0], sourceParams);
    const y0 = resolveDimStrict(sourceSketch.min[1], sourceParams);
    const x1 = resolveDimStrict(sourceSketch.max[0], sourceParams);
    const y1 = resolveDimStrict(sourceSketch.max[1], sourceParams);
    const positiveAxisAligned =
      Math.abs(aff2D.a01) <= 1e-12
      && Math.abs(aff2D.a10) <= 1e-12
      && aff2D.a00 > 0
      && aff2D.a11 > 0;
    if (positiveAxisAligned) {
      const p0 = mapPt2([x0, y0], aff2D);
      const p1 = mapPt2([x1, y1], aff2D);
      return {
        kind: 'sketch',
        profile: 'rectangle',
        min: [Math.min(p0[0], p1[0]), Math.min(p0[1], p1[1])],
        max: [Math.max(p0[0], p1[0]), Math.max(p0[1], p1[1])],
        ...common,
      };
    }
    // Rotated, 180°-flipped, or mirrored rectangle -> exact 4-segment loop preserving original edge order & sideTags
    // (Do NOT reverse corners: segment i stays C_i -> C_{i+1}, so sideTags.outer[i] stays bound to its exact physical wall.)
    const corners: [number, number][] = [
      mapPt2([x0, y0], aff2D),
      mapPt2([x1, y0], aff2D),
      mapPt2([x1, y1], aff2D),
      mapPt2([x0, y1], aff2D),
    ];
    const segments: LoopSegment[] = corners.map((start, idx) => ({
      kind: 'line',
      start,
      end: corners[(idx + 1) % 4],
    }));
    return {
      kind: 'sketch',
      profile: 'loop',
      segments,
      ...common,
    };
  }

  if (sourceSketch.profile === 'circle') {
    const cx = resolveDimStrict(sourceSketch.center[0], sourceParams);
    const cy = resolveDimStrict(sourceSketch.center[1], sourceParams);
    const r = resolveDimStrict(sourceSketch.radius, sourceParams);
    const scaledR = cleanZero(r * aff2D.scale);
    if (!(scaledR > 0)) {
      throw refusal('VALUE', `Derived circle radius must be positive (got ${scaledR}).`);
    }
    return {
      kind: 'sketch',
      profile: 'circle',
      center: mapPt2([cx, cy], aff2D),
      radius: scaledR,
      ...common,
    };
  }

  if (sourceSketch.profile === 'polygon') {
    const points = sourceSketch.points.map(pt =>
      mapPt2([resolveDimStrict(pt[0], sourceParams), resolveDimStrict(pt[1], sourceParams)], aff2D),
    );
    return {
      kind: 'sketch',
      profile: 'polygon',
      points,
      ...(sourceSketch.closed === false ? { closed: false as const } : {}),
      ...common,
    };
  }

  if (sourceSketch.profile === 'loop') {
    const segments = resolveLoopSegments(sourceSketch.segments, sourceParams, aff2D);
    const end = sourceSketch.end
      ? mapPt2([resolveDimStrict(sourceSketch.end[0], sourceParams), resolveDimStrict(sourceSketch.end[1], sourceParams)], aff2D)
      : undefined;
    return {
      kind: 'sketch',
      profile: 'loop',
      segments,
      ...(end ? { end } : {}),
      ...(sourceSketch.closed === false ? { closed: false as const } : {}),
      ...common,
    };
  }

  throw refusal('DERIVED_SKETCH_PROJECTION', `Sketch profile "${sourceSketch.profile}" is not supported for cross-component derive_sketch.`);
}

function validatePublishedTargetExists(doc: StudioDoc, kind: PublishedElementKind, targetRef: string): boolean {
  if (kind === 'sketch') {
    const idx = nodeIndexOf(doc.nodes, targetRef);
    return idx >= 0 && isSketchNode(doc.nodes[idx]);
  }
  if (kind === 'plane') {
    if (Object.hasOwn(BUILTIN_DATUM_PLANES, targetRef)) return true;
    const idx = nodeIndexOf(doc.nodes, targetRef);
    return idx >= 0 && isConstructionPlaneNode(doc.nodes[idx]);
  }
  if (kind === 'parameter') {
    return Object.hasOwn(doc.parameters, targetRef) && Number.isFinite(doc.parameters[targetRef]);
  }
  if (kind === 'body') {
    if (Object.hasOwn(doc.outputs, targetRef)) return true;
    return nodeIndexOf(doc.nodes, targetRef) >= 0;
  }
  // axis | point | datum
  if (BUILTIN_DATUM_REFS.has(targetRef)) return true;
  if (doc.references?.datums?.some(d => d.id === targetRef)) return true;
  if (doc.mateConnectors?.some(mc => mc.id === targetRef)) return true;
  return nodeIndexOf(doc.nodes, targetRef) >= 0;
}

/**
 * Publishes an element (sketch, plane, axis, point, datum, body, or parameter) on a component document (#3894).
 * Uses the immutable feature ID / parameter name as `targetRef` (`sourceRef`) while exposing a stable `publishedId`,
 * so internal display-name edits never break downstream links.
 */
export function publishComponentElement(
  doc: StudioDoc,
  input: PublishComponentElementInput,
): { readonly doc: StudioDoc; readonly element: PublishedElement } {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const targetRef = typeof input.targetRef === 'string' ? input.targetRef.trim() : '';
  const sourcePart = typeof input.sourcePart === 'string' && input.sourcePart.trim() ? input.sourcePart.trim() : 'self';
  if (!name) throw refusal('PUBLISHED_ELEMENT_INVALID', 'Published element name must be non-empty.');
  if (!PUBLISHED_ELEMENT_KINDS.has(input.kind)) {
    throw refusal('PUBLISHED_ELEMENT_INVALID', `Unsupported published element kind "${String(input.kind)}".`);
  }
  if (!targetRef || FORBIDDEN_KEYS.has(targetRef)) {
    throw refusal('PUBLISHED_ELEMENT_INVALID', `Invalid targetRef "${targetRef}".`);
  }
  if (FORBIDDEN_KEYS.has(sourcePart)) {
    throw refusal('PUBLISHED_ELEMENT_INVALID', `Invalid sourcePart "${sourcePart}".`);
  }
  if (!validatePublishedTargetExists(doc, input.kind, targetRef)) {
    throw refusal(
      'PUBLISHED_ELEMENT_INVALID',
      `Cannot publish ${input.kind} "${name}": targetRef "${targetRef}" does not exist in component document.`,
    );
  }

  const existing = doc.publishedElements ?? [];
  let id = typeof input.id === 'string' ? input.id.trim() : '';
  if (!id) {
    const taken = new Set(existing.map(e => e.id));
    let k = 1;
    while (taken.has(`pub_${input.kind}_${k}`)) k++;
    id = `pub_${input.kind}_${k}`;
  } else if (FORBIDDEN_KEYS.has(id)) {
    throw refusal('PUBLISHED_ELEMENT_INVALID', `Invalid published element id "${id}".`);
  } else if (!input.replace && existing.some(e => e.id === id)) {
    throw refusal('PUBLISHED_ELEMENT_INVALID', `Published element id "${id}" already exists in component document.`);
  }

  const element: PublishedElement = {
    id,
    name,
    kind: input.kind,
    sourcePart,
    sourceRef: targetRef,
    targetRef,
    ...(input.regionIds?.length ? { regionIds: [...input.regionIds] } : {}),
    ...(input.description?.trim() ? { description: input.description.trim() } : {}),
  };

  const nextList = [...existing.filter(e => e.id !== id), element];
  const [finding] = validatePublishedElements(nextList);
  if (finding) throw refusal('PUBLISHED_ELEMENT_INVALID', finding.reason);

  return {
    doc: { ...doc, publishedElements: nextList },
    element,
  };
}

/** Removes a published element by its stable `publishedId` from a component document (#3894). */
export function unpublishComponentElement(doc: StudioDoc, publishedId: string): StudioDoc {
  const existing = doc.publishedElements ?? [];
  if (!existing.some(e => e.id === publishedId)) return doc;
  const remaining = existing.filter(e => e.id !== publishedId);
  if (remaining.length > 0) return { ...doc, publishedElements: remaining };
  const copy = { ...doc };
  delete copy.publishedElements;
  return copy;
}

/**
 * Lists all published elements visible in an assembly tree and optional external linked components
 * without exposing internal un-published features (#3894).
 */
export function listPublishedElements(
  doc: StudioDoc,
  externalComponents?: Readonly<Record<string, StudioDoc>>,
): readonly PublishedElementBrowserEntry[] {
  // Index every owner component doc first so root-declared publishedElements pointing to child/external
  // components validate `targetExists` accurately against the real owner component document.
  const ownerDocsById = new Map<string, StudioDoc>();
  const indexDocs = (cur: StudioDoc, id: string) => {
    if (!ownerDocsById.has(id)) ownerDocsById.set(id, cur);
    for (const inst of cur.instances ?? []) {
      indexDocs(inst.doc, inst.id);
    }
  };
  indexDocs(doc, 'base');
  if (externalComponents) {
    for (const [compId, compDoc] of Object.entries(externalComponents)) {
      if (FORBIDDEN_KEYS.has(compId)) continue;
      indexDocs(compDoc, compId);
    }
  }

  const out: PublishedElementBrowserEntry[] = [];
  const seen = new Set<string>();

  const collectFromDoc = (
    cur: StudioDoc,
    ownerComponentId: string,
    ownerName: string,
    ownerPath: readonly string[],
    isExternal: boolean,
  ) => {
    for (const el of cur.publishedElements ?? []) {
      const targetRef = el.targetRef ?? el.sourceRef;
      const effectiveOwner = el.sourcePart === 'self' ? ownerComponentId : el.sourcePart;
      const key = `${effectiveOwner}::${el.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const ownerDoc = ownerDocsById.get(effectiveOwner);
      const targetExists = ownerDoc ? validatePublishedTargetExists(ownerDoc, el.kind, targetRef) : false;
      out.push({
        ownerComponentId: effectiveOwner,
        ownerName,
        ownerPath,
        isExternal,
        element: el,
        targetExists,
      });
    }
    for (const inst of cur.instances ?? []) {
      collectFromDoc(inst.doc, inst.id, inst.name, [...ownerPath, inst.id], isExternal);
    }
  };

  collectFromDoc(doc, 'base', 'Assembly', [], false);

  if (externalComponents) {
    for (const [compId, compDoc] of Object.entries(externalComponents)) {
      if (FORBIDDEN_KEYS.has(compId)) continue;
      collectFromDoc(compDoc, compId, compId, [compId], true);
    }
  }

  return out;
}

/**
 * Resolves a stable `publishedId` inside a source component document to its live underlying target
 * (sketch node, construction/datum plane, parameter value, body, or datum) with explicit diagnostics (#3894).
 */
export function resolvePublishedElement(
  sourceDoc: StudioDoc,
  publishedId: string,
): ResolvePublishedElementResult {
  const element = (sourceDoc.publishedElements ?? []).find(el => el.id === publishedId);
  if (!element) {
    return {
      ok: false,
      code: 'DERIVED_SKETCH_MISSING_PUBLISHED',
      message: `[DERIVED_SKETCH_MISSING_PUBLISHED] Published element "${publishedId}" was not found (deleted or unpublished).`,
    };
  }
  const ref = element.targetRef ?? element.sourceRef;
  if (element.kind === 'sketch') {
    const idx = nodeIndexOf(sourceDoc.nodes, ref);
    const node = idx >= 0 ? sourceDoc.nodes[idx] : undefined;
    if (!node || !isSketchNode(node) || node.kind !== 'sketch') {
      return {
        ok: false,
        code: 'DERIVED_SKETCH_MISSING_SOURCE',
        element,
        message: `[DERIVED_SKETCH_MISSING_SOURCE] Published sketch "${publishedId}" references missing sketch feature "${ref}".`,
      };
    }
    return { ok: true, element, target: { kind: 'sketch', nodeIndex: idx, nodeId: featureId(sourceDoc.nodes, idx), node } };
  }
  if (element.kind === 'plane') {
    if (Object.hasOwn(BUILTIN_DATUM_PLANES, ref)) {
      return { ok: true, element, target: { kind: 'plane', plane: BUILTIN_DATUM_PLANES[ref] } };
    }
    const idx = nodeIndexOf(sourceDoc.nodes, ref);
    const node = idx >= 0 ? sourceDoc.nodes[idx] : undefined;
    if (!node || !isConstructionPlaneNode(node)) {
      return {
        ok: false,
        code: 'DERIVED_SKETCH_MISSING_SOURCE',
        element,
        message: `[DERIVED_SKETCH_MISSING_SOURCE] Published plane "${publishedId}" references missing construction plane "${ref}".`,
      };
    }
    const plane = normalizeDocPlane(evaluateConstructionPlaneNode(sourceDoc, idx).plane);
    return { ok: true, element, target: { kind: 'plane', plane, nodeIndex: idx, nodeId: featureId(sourceDoc.nodes, idx) } };
  }
  if (element.kind === 'parameter') {
    if (!Object.hasOwn(sourceDoc.parameters, ref) || !Number.isFinite(sourceDoc.parameters[ref])) {
      return {
        ok: false,
        code: 'DERIVED_SKETCH_MISSING_SOURCE',
        element,
        message: `[DERIVED_SKETCH_MISSING_SOURCE] Published parameter "${publishedId}" references missing parameter "${ref}".`,
      };
    }
    return { ok: true, element, target: { kind: 'parameter', name: ref, value: sourceDoc.parameters[ref] } };
  }
  if (element.kind === 'body') {
    if (!validatePublishedTargetExists(sourceDoc, 'body', ref)) {
      return {
        ok: false,
        code: 'DERIVED_SKETCH_MISSING_SOURCE',
        element,
        message: `[DERIVED_SKETCH_MISSING_SOURCE] Published body "${publishedId}" references missing body "${ref}".`,
      };
    }
    return { ok: true, element, target: { kind: 'body', ref } };
  }
  if (!validatePublishedTargetExists(sourceDoc, element.kind, ref)) {
    return {
      ok: false,
      code: 'DERIVED_SKETCH_MISSING_SOURCE',
      element,
      message: `[DERIVED_SKETCH_MISSING_SOURCE] Published ${element.kind} "${publishedId}" references missing datum "${ref}".`,
    };
  }
  return { ok: true, element, target: { kind: element.kind, ref } };
}

function collectComponentDependencies(doc: StudioDoc): string[] {
  const deps = new Set<string>();
  for (const node of doc.nodes ?? []) {
    if (node.kind === 'sketch' && node.derivedLink?.sourceComponentId) {
      deps.add(node.derivedLink.sourceComponentId);
    }
  }
  for (const link of doc.derivedLinks ?? []) {
    if (link.masterId) deps.add(link.masterId);
  }
  return [...deps];
}

function canonicalizeCycle(cycle: readonly string[]): string[] {
  // cycle is [a, b, ..., a]; rotate [a, b, ...] so lexicographically smallest node starts
  const body = cycle.slice(0, -1);
  if (body.length === 0) return [...cycle];
  let best = 0;
  for (let i = 1; i < body.length; i++) {
    if (body[i] < body[best]) best = i;
  }
  const rotated = [...body.slice(best), ...body.slice(0, best)];
  rotated.push(rotated[0]);
  return rotated;
}

/**
 * Detects all circular cross-component derived sketch/part dependencies (`A -> A`, `A -> B -> A`, etc.)
 * across a map of component documents without crashing (#3894).
 */
export function detectDerivedSketchCycles(
  docsById: Readonly<Record<string, StudioDoc>>,
): readonly (readonly string[])[] {
  const adj = new Map<string, string[]>();
  for (const [id, doc] of Object.entries(docsById)) {
    adj.set(id, collectComponentDependencies(doc));
  }

  const state = new Map<string, 0 | 1 | 2>();
  const cycles: string[][] = [];
  const seenKeys = new Set<string>();

  const dfs = (id: string, stack: string[]) => {
    state.set(id, 1);
    const nextStack = [...stack, id];
    for (const dep of adj.get(id) ?? []) {
      if (dep === id) {
        const cyc = [id, id];
        const key = cyc.join('->');
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          cycles.push(cyc);
        }
        continue;
      }
      const st = state.get(dep) ?? 0;
      if (st === 1) {
        const start = nextStack.indexOf(dep);
        if (start >= 0) {
          const cyc = canonicalizeCycle([...nextStack.slice(start), dep]);
          const key = cyc.join('->');
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            cycles.push(cyc);
          }
        }
      } else if (st === 0 && adj.has(dep)) {
        dfs(dep, nextStack);
      }
    }
    state.set(id, 2);
  };

  for (const id of Object.keys(docsById)) {
    if ((state.get(id) ?? 0) === 0) dfs(id, []);
  }
  return cycles;
}

function wouldIntroduceCycle(
  targetComponentId: string,
  sourceComponentId: string,
  componentGraph?: Readonly<Record<string, StudioDoc>>,
): readonly string[] | null {
  if (targetComponentId === sourceComponentId) {
    return [targetComponentId, sourceComponentId];
  }
  if (!componentGraph) return null;
  // BFS/DFS from sourceComponentId following existing outgoing dependencies to see if targetComponentId is reachable
  const visited = new Set<string>();
  const findPath = (cur: string, path: string[]): string[] | null => {
    if (cur === targetComponentId) return path;
    if (visited.has(cur)) return null;
    visited.add(cur);
    const doc = componentGraph[cur];
    if (!doc) return null;
    for (const dep of collectComponentDependencies(doc)) {
      const hit = findPath(dep, [...path, dep]);
      if (hit) return hit;
    }
    return null;
  };
  const backPath = findPath(sourceComponentId, [targetComponentId, sourceComponentId]);
  return backPath;
}

function computeDerivedSketchResultData(
  sourceDocRaw: StudioDoc,
  publishedId: string,
  spec: {
    readonly transformMode: DerivedSketchLinkTransformMode;
    readonly sourceOccurrence?: ComponentOccurrencePose;
    readonly targetOccurrence?: ComponentOccurrencePose;
    readonly targetPlane?: DocPlane;
    readonly projectOntoTargetPlane?: boolean;
    readonly planeOffset2D?: readonly [number, number];
    readonly planeAngleDeg?: number;
    readonly transform?: DerivedTransform;
    readonly sourceParameterOverrides?: Readonly<Record<string, number>>;
    readonly existingEntityIdMap?: Readonly<Record<string, string>>;
  },
): {
  readonly element: PublishedElement;
  readonly sourceFeatureId: string;
  readonly projectedSketch: SketchNode;
  readonly entityIdMap: Record<string, string>;
  readonly fingerprint: string;
  readonly effectiveTargetPlane: DocPlane;
} {
  const sourceDoc = applySourceOverrides(sourceDocRaw, spec.sourceParameterOverrides);
  const resolved = resolvePublishedElement(sourceDoc, publishedId);
  if (!resolved.ok) {
    throw refusal(resolved.code, resolved.message.replace(/^\[[A-Z0-9_]+\]\s*/, ''));
  }
  if (resolved.target.kind !== 'sketch') {
    throw refusal(
      'PUBLISHED_ELEMENT_INVALID',
      `Published element "${publishedId}" has kind "${resolved.element.kind}", expected "sketch".`,
    );
  }
  const sourceSketch = resolved.target.node;
  const sourceFeatureId = resolved.target.nodeId;
  const sourcePlane = resolveSourceSketchPlane(sourceDoc, sourceSketch);

  let effectiveTargetPlane: DocPlane;
  let aff2D: Affine2D = IDENTITY_2D;

  if (spec.transformMode === 'target-plane') {
    if (!spec.targetPlane) {
      throw refusal('VALUE', 'transformMode "target-plane" requires a targetPlane or targetPlaneRef.');
    }
    effectiveTargetPlane = normalizeDocPlane(spec.targetPlane);
    if (spec.projectOntoTargetPlane) {
      const rel = relativeRigid(spec.sourceOccurrence, spec.targetOccurrence);
      const placedSrcPlane = applyRigidToDocPlane(sourcePlane, rel);
      aff2D = parallelPlaneProjection2D(placedSrcPlane, effectiveTargetPlane);
    }
    if (spec.planeOffset2D || spec.planeAngleDeg) {
      aff2D = compose2DAffine(planeOffsetRotate2D(spec.planeOffset2D, spec.planeAngleDeg), aff2D);
    }
  } else if (spec.transformMode === 'explicit') {
    const mapped = applyExplicitAffineToDocPlane(sourcePlane, spec.transform);
    effectiveTargetPlane = mapped.plane;
    aff2D = mapped.aff2D;
  } else {
    // 'occurrence': exact SE(3) relative transform applied to source sketch plane; 2D curves stay untouched!
    const rel = relativeRigid(spec.sourceOccurrence, spec.targetOccurrence);
    effectiveTargetPlane = applyRigidToDocPlane(sourcePlane, rel);
  }

  const { entityIdMap, sideTags } = buildEntityIdMapAndSideTags(sourceSketch, spec.existingEntityIdMap);
  const projectedSketch = buildProjectedSketchGeometry(
    sourceSketch,
    sourceDoc.parameters,
    aff2D,
    effectiveTargetPlane,
    sideTags,
  );

  // Fingerprint captures resolved geometry + entity mapping + plane (immune to internal sourceSketch.name rename!)
  const fpPayload = {
    publishedId,
    sourceFeatureId,
    profile: projectedSketch.profile,
    plane: effectiveTargetPlane,
    sideTags,
    geometry: (() => {
      const copy: Record<string, unknown> = { ...projectedSketch };
      delete copy.name;
      delete copy.id;
      delete copy.derivedLink;
      return copy;
    })(),
  };
  const fingerprint = fnvHex(JSON.stringify(fpPayload));

  return {
    element: resolved.element,
    sourceFeatureId,
    projectedSketch,
    entityIdMap,
    fingerprint,
    effectiveTargetPlane,
  };
}

/**
 * Derives a read-only associative sketch (`derive_sketch`) inside `targetDoc` linked to a published
 * sketch in `sourceDoc` (#3894). Preserves exact analytic curves, coordinate alignment, and 1:1
 * source-to-derived entity IDs so downstream bosses, cutouts, and holes regenerate cleanly.
 */
export function deriveSketchFromPublished(options: DeriveSketchOptions): DeriveSketchResult {
  const sourceComponentId = options.sourceComponentId.trim();
  const publishedId = options.publishedId.trim();
  if (!sourceComponentId || FORBIDDEN_KEYS.has(sourceComponentId)) {
    throw refusal('VALUE', 'sourceComponentId must be a valid non-empty identifier.');
  }
  if (!publishedId || FORBIDDEN_KEYS.has(publishedId)) {
    throw refusal('VALUE', 'publishedId must be a valid non-empty identifier.');
  }

  // Upfront cycle guard
  if (options.targetComponentId) {
    const cycle = wouldIntroduceCycle(options.targetComponentId, sourceComponentId, options.componentGraph);
    if (cycle) {
      throw refusal(
        'DERIVED_SKETCH_CYCLE',
        `Circular derived sketch link refused: ${cycle.join(' -> ')}.`,
        { cycle },
      );
    }
  }

  if (options.targetPlane !== undefined && options.targetPlaneRef !== undefined) {
    throw refusal('VALUE', 'Specify either targetPlane or targetPlaneRef, not both.');
  }

  let resolvedTargetPlane = options.targetPlane ? normalizeDocPlane(options.targetPlane) : undefined;
  if (!resolvedTargetPlane && options.targetPlaneRef !== undefined) {
    resolvedTargetPlane = normalizeDocPlane(evaluateConstructionPlaneNode(options.targetDoc, options.targetPlaneRef).plane);
  }

  const transformMode: DerivedSketchLinkTransformMode = options.transformMode
    ?? (resolvedTargetPlane ? 'target-plane' : options.transform ? 'explicit' : 'occurrence');

  const computed = computeDerivedSketchResultData(options.sourceDoc, publishedId, {
    transformMode,
    sourceOccurrence: options.sourceOccurrence,
    targetOccurrence: options.targetOccurrence,
    targetPlane: resolvedTargetPlane,
    projectOntoTargetPlane: options.projectOntoTargetPlane,
    planeOffset2D: options.planeOffset2D,
    planeAngleDeg: options.planeAngleDeg,
    transform: options.transform,
    sourceParameterOverrides: options.sourceParameterOverrides,
  });

  const persistedSourceOccurrence: ComponentOccurrencePose | undefined = (() => {
    const occ = options.sourceOccurrence;
    if (!occ) return undefined;
    const pos = Array.isArray(occ.position) && occ.position.length === 3 && occ.position.every(Number.isFinite)
      ? [occ.position[0], occ.position[1], occ.position[2]] as const
      : undefined;
    const rot = Array.isArray(occ.rotation) && occ.rotation.length === 3 && occ.rotation.every(Number.isFinite)
      ? [occ.rotation[0], occ.rotation[1], occ.rotation[2]] as const
      : undefined;
    if (!pos && !rot) return undefined;
    return {
      position: pos ?? ([0, 0, 0] as const),
      rotation: rot ?? ([0, 0, 0] as const),
    };
  })();

  const alloc = nextNodeId(options.targetDoc);
  const derivedLink: DerivedSketchLinkMeta = {
    version: 1,
    sourceComponentId,
    publishedId,
    sourceFeatureId: computed.sourceFeatureId,
    sourceFingerprint: computed.fingerprint,
    transformMode,
    ...(options.targetPlaneRef !== undefined ? { targetPlaneRef: options.targetPlaneRef } : {}),
    ...(transformMode === 'target-plane' ? { targetPlane: computed.effectiveTargetPlane } : {}),
    ...(options.projectOntoTargetPlane ? { projectOntoTargetPlane: true } : {}),
    ...(options.planeOffset2D ? { planeOffset2D: [options.planeOffset2D[0], options.planeOffset2D[1]] } : {}),
    ...(options.planeAngleDeg !== undefined ? { planeAngleDeg: options.planeAngleDeg } : {}),
    ...(options.transform ? { transform: { ...options.transform } } : {}),
    ...(persistedSourceOccurrence ? { sourceOccurrence: persistedSourceOccurrence } : {}),
    ...(options.sourceParameterOverrides ? { sourceParameterOverrides: { ...options.sourceParameterOverrides } } : {}),
    entityIdMap: computed.entityIdMap,
    readOnly: true,
    label: options.name ?? `Derived ${computed.element.name}`,
    status: 'up-to-date',
  };

  const derivedNode: ModelNode = {
    ...computed.projectedSketch,
    id: alloc.id,
    derivedLink,
  };

  const nodeIndex = options.targetDoc.nodes.length;
  const nextDoc: StudioDoc = {
    ...options.targetDoc,
    nodes: [...options.targetDoc.nodes, derivedNode],
    nextId: alloc.nextId,
  };

  return {
    doc: nextDoc,
    nodeIndex,
    nodeId: alloc.id,
    derivedLink,
    entityIdMap: computed.entityIdMap,
    fingerprint: computed.fingerprint,
  };
}

function findCycleForEdge(
  cycles: readonly (readonly string[])[],
  fromComp: string | undefined,
  toComp: string,
): readonly string[] | undefined {
  if (!fromComp) return undefined;
  for (const cycle of cycles) {
    for (let k = 0; k + 1 < cycle.length; k++) {
      if (cycle[k] === fromComp && cycle[k + 1] === toComp) return cycle;
    }
  }
  return undefined;
}

function resolveLiveLinkTargetPlane(targetDoc: StudioDoc, link: DerivedSketchLinkMeta): DocPlane | undefined {
  if (link.targetPlaneRef !== undefined) {
    return normalizeDocPlane(evaluateConstructionPlaneNode(targetDoc, link.targetPlaneRef).plane);
  }
  return link.targetPlane;
}

/**
 * Inspects every derived sketch link in `targetDoc` without mutating it, reporting up-to-date,
 * out-of-date, missing-source, broken-published, broken-target, or cycle diagnostics (#3894).
 */
export function inspectDerivedSketchLinks(
  targetDoc: StudioDoc,
  sourcesById: Readonly<Record<string, StudioDoc>>,
  options: Pick<UpdateDerivedSketchesOptions, 'targetComponentId' | 'occurrencesById'> = {},
): readonly DerivedSketchLinkInspection[] {
  const graphForCycle: Record<string, StudioDoc> = { ...sourcesById };
  if (options.targetComponentId) graphForCycle[options.targetComponentId] = targetDoc;
  const cycles = options.targetComponentId ? detectDerivedSketchCycles(graphForCycle) : [];

  const out: DerivedSketchLinkInspection[] = [];
  for (let i = 0; i < targetDoc.nodes.length; i++) {
    const node = targetDoc.nodes[i];
    if (node.kind !== 'sketch' || !node.derivedLink) continue;
    const link = node.derivedLink;
    const nodeId = featureId(targetDoc.nodes, i);

    const edgeCycle = findCycleForEdge(cycles, options.targetComponentId, link.sourceComponentId);
    if (edgeCycle) {
      const msg = `[DERIVED_SKETCH_CYCLE] Circular derived sketch dependency: ${edgeCycle.join(' -> ')}.`;
      out.push({
        nodeIndex: i,
        nodeId,
        sourceComponentId: link.sourceComponentId,
        publishedId: link.publishedId,
        status: 'cycle',
        recordedFingerprint: link.sourceFingerprint,
        entityIdMap: link.entityIdMap,
        diagnostic: {
          code: 'DERIVED_SKETCH_CYCLE',
          componentId: options.targetComponentId,
          nodeId,
          nodeIndex: i,
          sourceComponentId: link.sourceComponentId,
          publishedId: link.publishedId,
          cycle: edgeCycle,
          message: msg,
        },
      });
      continue;
    }

    const sourceDoc = sourcesById[link.sourceComponentId];
    if (!sourceDoc) {
      const msg = `[DERIVED_SKETCH_MISSING_SOURCE] Source component "${link.sourceComponentId}" is missing for derived sketch ${nodeId}.`;
      out.push({
        nodeIndex: i,
        nodeId,
        sourceComponentId: link.sourceComponentId,
        publishedId: link.publishedId,
        status: 'missing-source',
        recordedFingerprint: link.sourceFingerprint,
        entityIdMap: link.entityIdMap,
        diagnostic: {
          code: 'DERIVED_SKETCH_MISSING_SOURCE',
          componentId: options.targetComponentId,
          nodeId,
          nodeIndex: i,
          sourceComponentId: link.sourceComponentId,
          publishedId: link.publishedId,
          message: msg,
        },
      });
      continue;
    }

    const res = resolvePublishedElement(sourceDoc, link.publishedId);
    if (!res.ok) {
      const status: DerivedSketchLinkStatus = res.code === 'DERIVED_SKETCH_MISSING_PUBLISHED' ? 'broken-published' : 'broken-target';
      out.push({
        nodeIndex: i,
        nodeId,
        sourceComponentId: link.sourceComponentId,
        publishedId: link.publishedId,
        status,
        recordedFingerprint: link.sourceFingerprint,
        entityIdMap: link.entityIdMap,
        diagnostic: {
          code: res.code,
          componentId: options.targetComponentId,
          nodeId,
          nodeIndex: i,
          sourceComponentId: link.sourceComponentId,
          publishedId: link.publishedId,
          message: res.message,
        },
      });
      continue;
    }

    try {
      const liveTargetPlane = resolveLiveLinkTargetPlane(targetDoc, link);
      const computed = computeDerivedSketchResultData(sourceDoc, link.publishedId, {
        transformMode: link.transformMode,
        sourceOccurrence: options.occurrencesById?.[link.sourceComponentId] ?? link.sourceOccurrence,
        targetOccurrence: options.targetComponentId ? options.occurrencesById?.[options.targetComponentId] : undefined,
        targetPlane: liveTargetPlane,
        projectOntoTargetPlane: link.projectOntoTargetPlane,
        planeOffset2D: link.planeOffset2D,
        planeAngleDeg: link.planeAngleDeg,
        transform: link.transform as DerivedTransform | undefined,
        sourceParameterOverrides: link.sourceParameterOverrides,
        existingEntityIdMap: link.entityIdMap,
      });
      const upToDate = computed.fingerprint === link.sourceFingerprint;
      out.push({
        nodeIndex: i,
        nodeId,
        sourceComponentId: link.sourceComponentId,
        publishedId: link.publishedId,
        status: upToDate ? 'up-to-date' : 'out-of-date',
        recordedFingerprint: link.sourceFingerprint,
        currentFingerprint: computed.fingerprint,
        entityIdMap: computed.entityIdMap,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      out.push({
        nodeIndex: i,
        nodeId,
        sourceComponentId: link.sourceComponentId,
        publishedId: link.publishedId,
        status: 'broken-target',
        recordedFingerprint: link.sourceFingerprint,
        entityIdMap: link.entityIdMap,
        diagnostic: {
          code: 'DERIVED_SKETCH_PROJECTION',
          componentId: options.targetComponentId,
          nodeId,
          nodeIndex: i,
          sourceComponentId: link.sourceComponentId,
          publishedId: link.publishedId,
          message,
        },
      });
    }
  }

  return out;
}

/**
 * Synchronizes derived sketches in `targetDoc` IN PLACE against updated source components (`update_links`, #3894).
 * Preserves node indices, feature IDs, and 1:1 `entityIdMap` / `sideTags` across source renames and entity reorders.
 * Missing/deleted published elements or cycles never crash: cached geometry is preserved and clear diagnostics are returned.
 */
export function updateDerivedSketches(
  targetDoc: StudioDoc,
  sourcesById: Readonly<Record<string, StudioDoc>>,
  options: UpdateDerivedSketchesOptions = {},
): UpdateDerivedSketchesResult {
  const graphForCycle: Record<string, StudioDoc> = { ...sourcesById };
  if (options.targetComponentId) graphForCycle[options.targetComponentId] = targetDoc;
  const cycles = options.targetComponentId ? detectDerivedSketchCycles(graphForCycle) : [];

  const nextNodes = [...targetDoc.nodes];
  const reports: DerivedSketchNodeUpdateReport[] = [];
  const diagnostics: DerivedSketchDiagnostic[] = [];
  let anyChanged = false;

  for (let i = 0; i < nextNodes.length; i++) {
    const node = nextNodes[i];
    if (node.kind !== 'sketch' || !node.derivedLink) continue;
    const link = node.derivedLink;
    const nodeId = featureId(nextNodes, i);
    if (options.nodeId !== undefined && nodeId !== options.nodeId) continue;
    if (options.sourceComponentId !== undefined && link.sourceComponentId !== options.sourceComponentId) continue;

    const edgeCycle = findCycleForEdge(cycles, options.targetComponentId, link.sourceComponentId);
    if (edgeCycle) {
      const diag: DerivedSketchDiagnostic = {
        code: 'DERIVED_SKETCH_CYCLE',
        componentId: options.targetComponentId,
        nodeId,
        nodeIndex: i,
        sourceComponentId: link.sourceComponentId,
        publishedId: link.publishedId,
        cycle: edgeCycle,
        message: `[DERIVED_SKETCH_CYCLE] Circular derived sketch dependency: ${edgeCycle.join(' -> ')}.`,
      };
      diagnostics.push(diag);
      nextNodes[i] = { ...node, derivedLink: { ...link, status: 'cycle' } };
      reports.push({
        nodeIndex: i,
        nodeId,
        sourceComponentId: link.sourceComponentId,
        publishedId: link.publishedId,
        changed: false,
        status: 'cycle',
        previousFingerprint: link.sourceFingerprint,
        entityIdMap: link.entityIdMap,
        diagnostic: diag,
      });
      continue;
    }

    const sourceDoc = sourcesById[link.sourceComponentId];
    if (!sourceDoc) {
      const diag: DerivedSketchDiagnostic = {
        code: 'DERIVED_SKETCH_MISSING_SOURCE',
        componentId: options.targetComponentId,
        nodeId,
        nodeIndex: i,
        sourceComponentId: link.sourceComponentId,
        publishedId: link.publishedId,
        message: `[DERIVED_SKETCH_MISSING_SOURCE] Source component "${link.sourceComponentId}" is missing for derived sketch ${nodeId}.`,
      };
      diagnostics.push(diag);
      nextNodes[i] = { ...node, derivedLink: { ...link, status: 'missing-source' } };
      reports.push({
        nodeIndex: i,
        nodeId,
        sourceComponentId: link.sourceComponentId,
        publishedId: link.publishedId,
        changed: false,
        status: 'missing-source',
        previousFingerprint: link.sourceFingerprint,
        entityIdMap: link.entityIdMap,
        diagnostic: diag,
      });
      continue;
    }

    const resolved = resolvePublishedElement(sourceDoc, link.publishedId);
    if (!resolved.ok) {
      const status: DerivedSketchLinkStatus = resolved.code === 'DERIVED_SKETCH_MISSING_PUBLISHED' ? 'broken-published' : 'broken-target';
      const diag: DerivedSketchDiagnostic = {
        code: resolved.code,
        componentId: options.targetComponentId,
        nodeId,
        nodeIndex: i,
        sourceComponentId: link.sourceComponentId,
        publishedId: link.publishedId,
        message: resolved.message,
      };
      diagnostics.push(diag);
      nextNodes[i] = { ...node, derivedLink: { ...link, status } };
      reports.push({
        nodeIndex: i,
        nodeId,
        sourceComponentId: link.sourceComponentId,
        publishedId: link.publishedId,
        changed: false,
        status,
        previousFingerprint: link.sourceFingerprint,
        entityIdMap: link.entityIdMap,
        diagnostic: diag,
      });
      continue;
    }

    try {
      const liveTargetPlane = resolveLiveLinkTargetPlane(targetDoc, link);
      const computed = computeDerivedSketchResultData(sourceDoc, link.publishedId, {
        transformMode: link.transformMode,
        sourceOccurrence: options.occurrencesById?.[link.sourceComponentId] ?? link.sourceOccurrence,
        targetOccurrence: options.targetComponentId ? options.occurrencesById?.[options.targetComponentId] : undefined,
        targetPlane: liveTargetPlane,
        projectOntoTargetPlane: link.projectOntoTargetPlane,
        planeOffset2D: link.planeOffset2D,
        planeAngleDeg: link.planeAngleDeg,
        transform: link.transform as DerivedTransform | undefined,
        sourceParameterOverrides: link.sourceParameterOverrides,
        existingEntityIdMap: link.entityIdMap,
      });

      const changed = computed.fingerprint !== link.sourceFingerprint || link.status !== 'up-to-date';
      const nextLink: DerivedSketchLinkMeta = {
        ...link,
        sourceFeatureId: computed.sourceFeatureId,
        sourceFingerprint: computed.fingerprint,
        ...(link.transformMode === 'target-plane' ? { targetPlane: computed.effectiveTargetPlane } : {}),
        entityIdMap: computed.entityIdMap,
        status: 'up-to-date',
      };
      if (changed) {
        anyChanged = true;
        const existingName = (node as { name?: unknown }).name;
        nextNodes[i] = {
          ...computed.projectedSketch,
          ...(node.id !== undefined ? { id: node.id } : {}),
          ...(typeof existingName === 'string' ? { name: existingName } : {}),
          ...(node.suppressed ? { suppressed: true } : {}),
          derivedLink: nextLink,
        } as ModelNode;
      }
      reports.push({
        nodeIndex: i,
        nodeId,
        sourceComponentId: link.sourceComponentId,
        publishedId: link.publishedId,
        changed,
        status: 'up-to-date',
        previousFingerprint: link.sourceFingerprint,
        currentFingerprint: computed.fingerprint,
        entityIdMap: computed.entityIdMap,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const diag: DerivedSketchDiagnostic = {
        code: 'DERIVED_SKETCH_PROJECTION',
        componentId: options.targetComponentId,
        nodeId,
        nodeIndex: i,
        sourceComponentId: link.sourceComponentId,
        publishedId: link.publishedId,
        message,
      };
      diagnostics.push(diag);
      nextNodes[i] = { ...node, derivedLink: { ...link, status: 'broken-target' } };
      reports.push({
        nodeIndex: i,
        nodeId,
        sourceComponentId: link.sourceComponentId,
        publishedId: link.publishedId,
        changed: false,
        status: 'broken-target',
        previousFingerprint: link.sourceFingerprint,
        entityIdMap: link.entityIdMap,
        diagnostic: diag,
      });
    }
  }

  const nextDoc: StudioDoc = anyChanged || diagnostics.length > 0
    ? { ...targetDoc, nodes: nextNodes }
    : targetDoc;

  return {
    doc: nextDoc,
    changed: anyChanged,
    reports,
    diagnostics,
  };
}

/** Validates an entire multi-component graph for cycles, missing source components, and broken published references (#3894). */
export function validateDerivedSketchGraph(
  docsById: Readonly<Record<string, StudioDoc>>,
  occurrencesById?: Readonly<Record<string, ComponentOccurrencePose>>,
): DerivedSketchGraphValidationResult {
  const cycles = detectDerivedSketchCycles(docsById);
  const diagnostics: DerivedSketchDiagnostic[] = cycles.map(cycle => ({
    code: 'DERIVED_SKETCH_CYCLE',
    cycle,
    message: `[DERIVED_SKETCH_CYCLE] Circular derived sketch dependency detected: ${cycle.join(' -> ')}.`,
  }));

  for (const [compId, doc] of Object.entries(docsById)) {
    const inspections = inspectDerivedSketchLinks(doc, docsById, {
      targetComponentId: compId,
      occurrencesById,
    });
    for (const insp of inspections) {
      if (insp.diagnostic && insp.status !== 'cycle') {
        diagnostics.push(insp.diagnostic);
      }
    }
  }

  return {
    ok: cycles.length === 0 && diagnostics.length === 0,
    cycles,
    diagnostics,
  };
}

/**
 * Topologically updates all derived sketches across a multi-component workspace (`A -> B -> C`) (#3894).
 * Refuses cycles cleanly via structured `DERIVED_SKETCH_CYCLE` diagnostics without crashing.
 */
export function updateWorkspaceDerivedSketches(
  docsById: Readonly<Record<string, StudioDoc>>,
  options: { readonly occurrencesById?: Readonly<Record<string, ComponentOccurrencePose>> } = {},
): UpdateWorkspaceDerivedSketchesResult {
  const cycles = detectDerivedSketchCycles(docsById);
  if (cycles.length > 0) {
    const diagnostics: DerivedSketchDiagnostic[] = cycles.map(cycle => ({
      code: 'DERIVED_SKETCH_CYCLE',
      cycle,
      message: `[DERIVED_SKETCH_CYCLE] Circular derived sketch dependency detected: ${cycle.join(' -> ')}.`,
    }));
    return {
      docs: { ...docsById },
      order: [],
      changedComponents: [],
      reports: [],
      diagnostics,
      ok: false,
    };
  }

  // Topological sort (sources first, consumers after)
  const visited = new Set<string>();
  const order: string[] = [];
  const visit = (id: string) => {
    if (visited.has(id)) return;
    visited.add(id);
    const doc = docsById[id];
    if (doc) {
      for (const dep of collectComponentDependencies(doc)) {
        if (Object.hasOwn(docsById, dep)) visit(dep);
      }
    }
    order.push(id);
  };
  for (const id of Object.keys(docsById)) visit(id);

  const updated: Record<string, StudioDoc> = { ...docsById };
  const changedComponents: string[] = [];
  const allReports: { readonly componentId: string; readonly report: DerivedSketchNodeUpdateReport }[] = [];
  const allDiagnostics: DerivedSketchDiagnostic[] = [];

  for (const compId of order) {
    const res = updateDerivedSketches(updated[compId], updated, {
      targetComponentId: compId,
      occurrencesById: options.occurrencesById,
    });
    updated[compId] = res.doc;
    if (res.changed) changedComponents.push(compId);
    for (const r of res.reports) allReports.push({ componentId: compId, report: r });
    for (const d of res.diagnostics) allDiagnostics.push(d);
  }

  return {
    docs: updated,
    order,
    changedComponents,
    reports: allReports,
    diagnostics: allDiagnostics,
    ok: allDiagnostics.length === 0,
  };
}

function buildAssemblyComponentMap(
  assemblyDoc: StudioDoc,
  externalSources?: Readonly<Record<string, StudioDoc>>,
): {
  readonly docsById: Record<string, StudioDoc>;
  readonly occurrencesById: Record<string, ComponentOccurrencePose>;
} {
  const docsById: Record<string, StudioDoc> = Object.create(null) as Record<string, StudioDoc>;
  docsById.base = assemblyDoc;
  const occurrencesById: Record<string, ComponentOccurrencePose> = Object.create(null) as Record<string, ComponentOccurrencePose>;
  occurrencesById.base = { position: [0, 0, 0], rotation: [0, 0, 0] };
  for (const inst of assemblyDoc.instances ?? []) {
    if (!inst.id || FORBIDDEN_KEYS.has(inst.id)) continue;
    docsById[inst.id] = inst.doc;
    occurrencesById[inst.id] = { position: inst.position, rotation: inst.rotation };
  }
  if (externalSources) {
    for (const [id, doc] of Object.entries(externalSources)) {
      if (!id || FORBIDDEN_KEYS.has(id)) continue;
      if (!Object.hasOwn(docsById, id)) docsById[id] = doc;
    }
  }
  return { docsById, occurrencesById };
}

/**
 * Derives a published sketch directly inside a single-file assembly (sibling instance -> sibling instance,
 * external linked component -> instance, or instance -> root `'base'`), automatically computing the exact
 * relative occurrence transform and preventing cycles (#3894).
 */
export function deriveSketchInAssembly(
  assemblyDoc: StudioDoc,
  options: DeriveSketchInAssemblyOptions,
): DeriveSketchInAssemblyResult {
  const { docsById, occurrencesById } = buildAssemblyComponentMap(assemblyDoc, options.externalSources);
  const sourceDoc = Object.hasOwn(docsById, options.sourceComponentId) ? docsById[options.sourceComponentId] : undefined;
  if (!sourceDoc) {
    throw refusal('DERIVED_SKETCH_MISSING_SOURCE', `Source component "${options.sourceComponentId}" was not found in assembly or externalSources.`);
  }
  const targetIsInternal =
    options.targetComponentId === 'base'
    || (assemblyDoc.instances ?? []).some(inst => inst.id === options.targetComponentId);
  const targetDoc = targetIsInternal && Object.hasOwn(docsById, options.targetComponentId)
    ? docsById[options.targetComponentId]
    : undefined;
  if (!targetDoc) {
    throw refusal('NO_PART', `Target component "${options.targetComponentId}" must be "base" or a placed instance in the assembly.`);
  }

  const derived = deriveSketchFromPublished({
    targetDoc,
    sourceComponentId: options.sourceComponentId,
    sourceDoc,
    publishedId: options.publishedId,
    targetComponentId: options.targetComponentId,
    componentGraph: docsById,
    transformMode: options.transformMode,
    sourceOccurrence: options.sourceOccurrence ?? occurrencesById[options.sourceComponentId],
    targetOccurrence: occurrencesById[options.targetComponentId],
    targetPlane: options.targetPlane,
    targetPlaneRef: options.targetPlaneRef,
    projectOntoTargetPlane: options.projectOntoTargetPlane,
    planeOffset2D: options.planeOffset2D,
    planeAngleDeg: options.planeAngleDeg,
    transform: options.transform,
    sourceParameterOverrides: options.sourceParameterOverrides,
    name: options.name,
  });

  if (options.targetComponentId === 'base') {
    return {
      doc: derived.doc,
      targetComponentId: 'base',
      nodeIndex: derived.nodeIndex,
      nodeId: derived.nodeId,
      derivedLink: derived.derivedLink,
      entityIdMap: derived.entityIdMap,
    };
  }

  const nextInstances = (assemblyDoc.instances ?? []).map(inst =>
    inst.id === options.targetComponentId ? { ...inst, doc: derived.doc } : inst,
  );
  return {
    doc: { ...assemblyDoc, instances: nextInstances },
    targetComponentId: options.targetComponentId,
    nodeIndex: derived.nodeIndex,
    nodeId: derived.nodeId,
    derivedLink: derived.derivedLink,
    entityIdMap: derived.entityIdMap,
  };
}

/**
 * Updates all derived sketches across an assembly (`'base'` and all placed `instances[]`) against
 * live sibling instances and optional external linked component documents (`update_links`, #3894).
 */
export function updateAssemblyDerivedSketches(
  assemblyDoc: StudioDoc,
  externalSources?: Readonly<Record<string, StudioDoc>>,
): {
  readonly doc: StudioDoc;
  readonly changedComponents: readonly string[];
  readonly reports: readonly { readonly componentId: string; readonly report: DerivedSketchNodeUpdateReport }[];
  readonly diagnostics: readonly DerivedSketchDiagnostic[];
  readonly ok: boolean;
} {
  const { docsById, occurrencesById } = buildAssemblyComponentMap(assemblyDoc, externalSources);
  const ws = updateWorkspaceDerivedSketches(docsById, { occurrencesById });

  const nextBase = ws.docs.base ?? assemblyDoc;
  const nextInstances = (assemblyDoc.instances ?? []).map(inst => ({
    ...inst,
    doc: ws.docs[inst.id] ?? inst.doc,
  }));
  const nextDoc: StudioDoc = {
    ...nextBase,
    ...(assemblyDoc.instances ? { instances: nextInstances } : {}),
  };

  return {
    doc: nextDoc,
    changedComponents: ws.changedComponents,
    reports: ws.reports,
    diagnostics: ws.diagnostics,
    ok: ws.ok,
  };
}

/** Whether a model node is a read-only linked derived sketch (#3894). */
export function isReadOnlyDerivedSketch(node: ModelNode | undefined): boolean {
  return Boolean(node && node.kind === 'sketch' && node.derivedLink?.readOnly === true);
}

/** Throws `DERIVED_SKETCH_READONLY` if the targeted sketch is still associatively linked (#3894). */
export function assertSketchEditable(doc: StudioDoc, nodeIdOrIndex: string | number): void {
  const idx = typeof nodeIdOrIndex === 'number' ? nodeIdOrIndex : nodeIndexOf(doc.nodes, nodeIdOrIndex);
  const node = idx >= 0 ? doc.nodes[idx] : undefined;
  if (!node || !isSketchNode(node)) {
    throw refusal('NO_FEATURE', `Sketch "${String(nodeIdOrIndex)}" does not exist.`);
  }
  if (isReadOnlyDerivedSketch(node)) {
    const link = (node as SketchNode).derivedLink!;
    throw refusal(
      'DERIVED_SKETCH_READONLY',
      `Sketch ${featureId(doc.nodes, idx)} is read-only (derived from ${link.sourceComponentId}/${link.publishedId}). Call breakDerivedSketchLink to convert it into an independent editable local sketch.`,
    );
  }
}

/**
 * Breaks the associative link on a derived sketch (`break_link`, #3894), safely converting it into
 * an independent editable local sketch while keeping its exact feature ID, geometry, plane, and
 * persistent `sideTags` so all downstream features remain intact.
 */
export function breakDerivedSketchLink(
  doc: StudioDoc,
  nodeIdOrIndex: string | number,
): BreakDerivedSketchLinkResult {
  const idx = typeof nodeIdOrIndex === 'number' ? nodeIdOrIndex : nodeIndexOf(doc.nodes, nodeIdOrIndex);
  const node = idx >= 0 ? doc.nodes[idx] : undefined;
  if (!node || node.kind !== 'sketch') {
    throw refusal('NO_FEATURE', `Sketch "${String(nodeIdOrIndex)}" does not exist.`);
  }
  const nodeId = featureId(doc.nodes, idx);
  if (!node.derivedLink) {
    return { doc, broken: false, nodeIndex: idx, nodeId };
  }
  const formerLink = node.derivedLink;
  const detached = { ...node };
  delete detached.derivedLink;

  const nextNodes = doc.nodes.map((n, i) => (i === idx ? detached : n));
  return {
    doc: { ...doc, nodes: nextNodes },
    broken: true,
    nodeIndex: idx,
    nodeId,
    formerLink,
  };
}
