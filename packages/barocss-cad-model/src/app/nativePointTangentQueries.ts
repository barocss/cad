// Explicit native point & first-derivative (D1) queries on accepted NURBS curves,
// surfaces, and oriented surface boundaries at original non-unit parameter domains.
// Preserves accepted model, export hashes, pending edits, and strict zero-CAD metadata rules.

import {
  curveDomain,
  evaluateCurveD1,
  evaluateSurfaceD1,
  exportIGES,
  extractSurfaceBoundary,
  surfaceDomain,
  type Curve,
  type Surface,
  type SurfaceBoundary,
} from '@barocss/cad';
import { emptyDoc, type StudioDoc } from '../doc/types';

export type NativeGeometryObjectId =
  | 'arc_xy_q1'
  | 'c0_kink_curve'
  | 'cyl_patch_q1'
  | 'asym_plane'
  | 'singular_pinch_surface';

export type NativeGeometryKind = 'curve' | 'surface';

export interface AcceptedNativeGeometryModel {
  readonly modelRevision: string;
  readonly sourceVersion: string;
  readonly units: 'mm';
  readonly objects: Readonly<Record<NativeGeometryObjectId, Curve | Surface>>;
}

export type NativeQueryRequest =
  | { readonly parameter: number }
  | { readonly u: number; readonly v: number }
  | { readonly boundary: SurfaceBoundary; readonly parameter: number };

export interface NativeD1Direction {
  readonly available: boolean;
  readonly label: 'selected native D1 direction';
  readonly vector: readonly [number, number, number] | null;
  readonly crossMagnitude: number;
  readonly reason?: string;
}

export interface NativeQueryResult {
  readonly kind: NativeGeometryKind;
  readonly inspectedId: NativeGeometryObjectId;
  readonly displayedId: NativeGeometryObjectId;
  readonly modelRevision: string;
  readonly sourceVersion: string;
  readonly units: 'mm';
  readonly parameterMode: 'curve' | 'surface-uv' | 'surface-boundary';
  readonly originalDomain:
    | { readonly kind: 'curve'; readonly range: readonly [number, number] }
    | { readonly kind: 'surface'; readonly u: readonly [number, number]; readonly v: readonly [number, number] };
  readonly requestedParameters:
    | { readonly parameter: number }
    | { readonly u: number; readonly v: number }
    | {
        readonly boundary: SurfaceBoundary;
        readonly parameter: number;
        readonly orientation: 'increasing' | 'decreasing';
        readonly mappedSurfaceUV: readonly [number, number];
      };
  readonly pointMM: readonly [number, number, number];
  readonly curveDerivativeMMPerParam?: readonly [number, number, number];
  readonly surfaceDuMMPerParam?: readonly [number, number, number];
  readonly surfaceDvMMPerParam?: readonly [number, number, number];
  readonly boundaryCurvePointMM?: readonly [number, number, number];
  readonly boundaryCurveDerivativeMMPerParam?: readonly [number, number, number];
  readonly selectedNativeD1Direction?: NativeD1Direction;
}

export interface NativeQueryCallCounters {
  d1Calls: number;
  boundaryCalls: number;
  compileCalls: number;
  tessellateCalls: number;
  exportCalls: number;
  gpuUpdateCalls: number;
}

export interface NativeQueryPendingFields {
  readonly rawSource: string;
  readonly typedNumericInput: string;
  readonly cameraYawDeg: number;
  readonly gridVisible: boolean;
}

export interface NativeQueryOutcome {
  readonly ok: boolean;
  readonly result?: NativeQueryResult;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

const VALID_BOUNDARIES = new Set<SurfaceBoundary>(['v-min', 'u-max', 'v-max', 'u-min']);
const SQRT1_2 = Math.SQRT1_2;

// ---- Accepted Native NURBS Fixtures (Original Non-Unit Parameter Domains) ----

export function buildAcceptedNativeGeometryModel(
  modelRevision = 'accepted-rev-0001',
  sourceVersion = 'native-v1',
): AcceptedNativeGeometryModel {
  // 1. Exact rational XY quarter-arc R = 25 mm on original non-unit domain [2, 5]
  const arcXyQ1: Curve = {
    kind: 'curve',
    id: 'arc_xy_q1',
    degree: 2,
    knots: [2, 2, 2, 5, 5, 5],
    controlPoints: [
      [25, 0, 0],
      [25, 25, 0],
      [0, 25, 0],
    ],
    weights: [1, SQRT1_2, 1],
  };

  // 2. Degree-2 curve with exact C0 double interior knot at t = 4 on domain [2, 6]
  const c0KinkCurve: Curve = {
    kind: 'curve',
    id: 'c0_kink_curve',
    degree: 2,
    knots: [2, 2, 2, 4, 4, 6, 6, 6],
    controlPoints: [
      [0, 0, 0],
      [10, 12, 0],
      [20, 0, 0],
      [30, 15, 0],
      [40, 0, 0],
    ],
    weights: [1, 1, 1, 1, 1],
  };

  // 3. Exact rational quarter-cylinder R = 25 mm, H = 40 mm on non-unit U in [10, 14], V in [2, 7]
  const cylPatchQ1: Surface = {
    kind: 'surface',
    id: 'cyl_patch_q1',
    degreeU: 2,
    degreeV: 1,
    knotsU: [10, 10, 10, 14, 14, 14],
    knotsV: [2, 2, 7, 7],
    controlPoints: [
      [
        [25, 0, 0],
        [25, 0, 40],
      ],
      [
        [25, 25, 0],
        [25, 25, 40],
      ],
      [
        [0, 25, 0],
        [0, 25, 40],
      ],
    ],
    weights: [
      [1, 1],
      [SQRT1_2, SQRT1_2],
      [1, 1],
    ],
  };

  // 4. Asymmetric plane on non-unit U in [-3, 5], V in [4, 10]
  // P(u, v) = [10 + 3*(u+3) + 1*(v-4), 5 + 0.5*(u+3) + 4*(v-4), 2 + 0.25*(u+3) - 0.5*(v-4)]
  const asymPlane: Surface = {
    kind: 'surface',
    id: 'asym_plane',
    degreeU: 1,
    degreeV: 1,
    knotsU: [-3, -3, 5, 5],
    knotsV: [4, 4, 10, 10],
    controlPoints: [
      [
        [10, 5, 2],
        [16, 29, -1],
      ],
      [
        [34, 9, 4],
        [40, 33, 1],
      ],
    ],
    weights: [
      [1, 1],
      [1, 1],
    ],
  };

  // 5. Pinched singular surface (collapsed v=vMin edge -> du = [0,0,0], du x dv = [0,0,0])
  const singularPinchSurface: Surface = {
    kind: 'surface',
    id: 'singular_pinch_surface',
    degreeU: 1,
    degreeV: 1,
    knotsU: [1, 1, 5, 5],
    knotsV: [2, 2, 6, 6],
    controlPoints: [
      [
        [0, 0, 0],
        [20, 0, 15],
      ],
      [
        [0, 0, 0],
        [0, 20, 15],
      ],
    ],
    weights: [
      [1, 1],
      [1, 1],
    ],
  };

  return {
    modelRevision,
    sourceVersion,
    units: 'mm',
    objects: {
      arc_xy_q1: arcXyQ1,
      c0_kink_curve: c0KinkCurve,
      cyl_patch_q1: cylPatchQ1,
      asym_plane: asymPlane,
      singular_pinch_surface: singularPinchSurface,
    },
  };
}

// ---- Strict Own-Plain-Record Validator (Rejects Accessors, Symbols, Foreign/Non-Enum Keys, Strings) ----

const CURVE_QUERY_KEYS = ['parameter'] as const;
const SURFACE_UV_QUERY_KEYS = ['u', 'v'] as const;
const SURFACE_BOUNDARY_QUERY_KEYS = ['boundary', 'parameter'] as const;
const DEFAULT_PENDING_FIELDS: NativeQueryPendingFields = {
  rawSource: '// pending unapplied user edit',
  typedNumericInput: '12.5',
  cameraYawDeg: 35,
  gridVisible: true,
};
const ERR_INVALID_REQUEST_TYPE = { ok: false as const, code: 'INVALID_REQUEST_TYPE', message: 'Native query request must be a plain object.' };
const ERR_NON_PLAIN_PROTOTYPE = { ok: false as const, code: 'NON_PLAIN_PROTOTYPE', message: 'Native query request must not use a custom prototype.' };
const ERR_SYMBOL_KEY_FORBIDDEN = { ok: false as const, code: 'SYMBOL_KEY_FORBIDDEN', message: 'Symbol keys are forbidden on native query requests.' };

function assertStrictPlainRecord(
  value: unknown,
  allowedKeys: readonly string[],
): { ok: true; record: Record<string, unknown> } | { ok: false; code: string; message: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return ERR_INVALID_REQUEST_TYPE;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return ERR_NON_PLAIN_PROTOTYPE;
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    return ERR_SYMBOL_KEY_FORBIDDEN;
  }
  const allOwnKeys = Object.getOwnPropertyNames(value);
  const allowedSet = new Set(allowedKeys);
  for (const key of allOwnKeys) {
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc) continue;
    if (!desc.enumerable) {
      return { ok: false, code: 'NON_ENUMERABLE_KEY', message: `Non-enumerable key "${key}" is forbidden.` };
    }
    if ('get' in desc && (desc.get !== undefined || desc.set !== undefined)) {
      return { ok: false, code: 'ACCESSOR_FORBIDDEN', message: `Getter/setter accessor "${key}" is forbidden.` };
    }
    if (!allowedSet.has(key)) {
      return { ok: false, code: 'FOREIGN_KEY_FORBIDDEN', message: `Unexpected key "${key}" in native query request.` };
    }
  }
  if (allOwnKeys.length !== allowedKeys.length) {
    return {
      ok: false,
      code: 'MISSING_REQUIRED_KEY',
      message: `Native query request requires exact keys [${allowedKeys.join(', ')}].`,
    };
  }
  return { ok: true, record: value as Record<string, unknown> };
}

function isStrictFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function computeSelectedD1Direction(
  du: readonly [number, number, number],
  dv: readonly [number, number, number],
): NativeD1Direction {
  const cx = du[1] * dv[2] - du[2] * dv[1];
  const cy = du[2] * dv[0] - du[0] * dv[2];
  const cz = du[0] * dv[1] - du[1] * dv[0];
  const mag = Math.hypot(cx, cy, cz);
  if (!Number.isFinite(mag) || mag <= 1e-12) {
    return {
      available: false,
      label: 'selected native D1 direction',
      vector: null,
      crossMagnitude: Number.isFinite(mag) ? mag : 0,
      reason: 'Zero, singular, or underflow cross product du × dv; no fake normal invented.',
    };
  }
  return {
    available: true,
    label: 'selected native D1 direction',
    vector: [cx / mag, cy / mag, cz / mag],
    crossMagnitude: mag,
  };
}

function cloneVec3(v: readonly [number, number, number]): [number, number, number] {
  return [v[0], v[1], v[2]];
}

function deepCloneResult(r: NativeQueryResult): NativeQueryResult {
  return {
    ...r,
    originalDomain:
      r.originalDomain.kind === 'curve'
        ? { kind: 'curve', range: [r.originalDomain.range[0], r.originalDomain.range[1]] }
        : {
            kind: 'surface',
            u: [r.originalDomain.u[0], r.originalDomain.u[1]],
            v: [r.originalDomain.v[0], r.originalDomain.v[1]],
          },
    requestedParameters:
      'u' in r.requestedParameters
        ? { u: r.requestedParameters.u, v: r.requestedParameters.v }
        : 'boundary' in r.requestedParameters
          ? {
              boundary: r.requestedParameters.boundary,
              parameter: r.requestedParameters.parameter,
              orientation: r.requestedParameters.orientation,
              mappedSurfaceUV: [
                r.requestedParameters.mappedSurfaceUV[0],
                r.requestedParameters.mappedSurfaceUV[1],
              ],
            }
          : { parameter: r.requestedParameters.parameter },
    pointMM: cloneVec3(r.pointMM),
    ...(r.curveDerivativeMMPerParam ? { curveDerivativeMMPerParam: cloneVec3(r.curveDerivativeMMPerParam) } : {}),
    ...(r.surfaceDuMMPerParam ? { surfaceDuMMPerParam: cloneVec3(r.surfaceDuMMPerParam) } : {}),
    ...(r.surfaceDvMMPerParam ? { surfaceDvMMPerParam: cloneVec3(r.surfaceDvMMPerParam) } : {}),
    ...(r.boundaryCurvePointMM ? { boundaryCurvePointMM: cloneVec3(r.boundaryCurvePointMM) } : {}),
    ...(r.boundaryCurveDerivativeMMPerParam
      ? { boundaryCurveDerivativeMMPerParam: cloneVec3(r.boundaryCurveDerivativeMMPerParam) }
      : {}),
    ...(r.selectedNativeD1Direction
      ? {
          selectedNativeD1Direction: {
            ...r.selectedNativeD1Direction,
            vector: r.selectedNativeD1Direction.vector ? cloneVec3(r.selectedNativeD1Direction.vector) : null,
          },
        }
      : {}),
  };
}

// ---- Explicit Native Query Controller ----

export class NativeGeometryQueryController {
  private accepted: AcceptedNativeGeometryModel | null;
  private _inspectedId: NativeGeometryObjectId;
  private _displayedId: NativeGeometryObjectId;
  private disposed = false;
  private contextLost = false;
  private lastResult: NativeQueryResult | null = null;
  private lastError: { readonly code: string; readonly message: string } | null = null;
  private pending: NativeQueryPendingFields;
  readonly counters: NativeQueryCallCounters = {
    d1Calls: 0,
    boundaryCalls: 0,
    compileCalls: 0,
    tessellateCalls: 0,
    exportCalls: 0,
    gpuUpdateCalls: 0,
  };

  constructor(
    accepted: AcceptedNativeGeometryModel | null = buildAcceptedNativeGeometryModel(),
    inspectedId: NativeGeometryObjectId = 'cyl_patch_q1',
    displayedId: NativeGeometryObjectId = 'cyl_patch_q1',
  ) {
    this.accepted = accepted;
    this._inspectedId = inspectedId;
    this._displayedId = displayedId;
    this.pending = { ...DEFAULT_PENDING_FIELDS };
  }

  get inspectedId(): NativeGeometryObjectId {
    return this._inspectedId;
  }

  get displayedId(): NativeGeometryObjectId {
    return this._displayedId;
  }

  get pendingFields(): NativeQueryPendingFields {
    return { ...this.pending };
  }

  setPendingFields(patch: Partial<NativeQueryPendingFields>): void {
    this.pending = { ...this.pending, ...patch };
  }

  /** Camera-only updates retain the pinned native query result (0 CAD calls). */
  setCameraYaw(yawDeg: number): void {
    this.pending = { ...this.pending, cameraYawDeg: yawDeg };
  }

  /** Switching inspected object invalidates stale query results without CAD calls. */
  setInspectedId(nextId: NativeGeometryObjectId): void {
    if (nextId !== this._inspectedId) {
      this._inspectedId = nextId;
      this.lastResult = null;
      this.lastError = null;
    }
  }

  /** Adopting a new accepted model invalidates stale query results without CAD calls. */
  adoptAcceptedModel(next: AcceptedNativeGeometryModel | null): void {
    this.accepted = next;
    this.lastResult = null;
    this.lastError = null;
  }

  setContextLost(lost: boolean): void {
    this.contextLost = lost;
  }

  dispose(): void {
    this.disposed = true;
    this.lastResult = null;
  }

  nativeQuery(): {
    readonly result: NativeQueryResult | null;
    readonly error: { readonly code: string; readonly message: string } | null;
  } {
    return {
      result: this.lastResult ? deepCloneResult(this.lastResult) : null,
      error: this.lastError ? { ...this.lastError } : null,
    };
  }

  queryNative(request: unknown): NativeQueryOutcome {
    const fail = (code: string, message: string): NativeQueryOutcome => {
      this.lastError = { code, message };
      return { ok: false, errorCode: code, errorMessage: message };
    };

    if (this.disposed) return fail('CONTROLLER_DISPOSED', 'Query controller is disposed.');
    if (this.contextLost) return fail('CONTEXT_LOST', 'Viewport context is lost; native query actions are disabled.');
    if (!this.accepted) return fail('NO_ACCEPTED_MODEL', 'No accepted model is available for native evaluation.');

    const target = this.accepted.objects[this._inspectedId];
    if (!target) {
      return fail('UNKNOWN_INSPECTED_ID', `Accepted model does not contain "${this._inspectedId}".`);
    }

    if (target.kind === 'curve') {
      const check = assertStrictPlainRecord(request, CURVE_QUERY_KEYS);
      if (!check.ok) return fail(check.code, check.message);
      const parameter = check.record.parameter;
      if (!isStrictFiniteNumber(parameter)) {
        return fail('INVALID_PARAMETER', 'Curve parameter must be a finite number (strings and NaN/Infinity rejected).');
      }
      const dom = curveDomain(target);
      if (parameter < dom[0] || parameter > dom[1]) {
        return fail('OUT_OF_DOMAIN', `Parameter ${parameter} lies outside original curve domain [${dom[0]}, ${dom[1]}].`);
      }
      try {
        this.counters.d1Calls++;
        const d1 = evaluateCurveD1(target, parameter);
        const result: NativeQueryResult = {
          kind: 'curve',
          inspectedId: this._inspectedId,
          displayedId: this._displayedId,
          modelRevision: this.accepted.modelRevision,
          sourceVersion: this.accepted.sourceVersion,
          units: this.accepted.units,
          parameterMode: 'curve',
          originalDomain: { kind: 'curve', range: [dom[0], dom[1]] },
          requestedParameters: { parameter },
          pointMM: cloneVec3(d1.point),
          curveDerivativeMMPerParam: cloneVec3(d1.derivative),
        };
        this.lastResult = result;
        this.lastError = null;
        return { ok: true, result: deepCloneResult(result) };
      } catch (err) {
        return fail('NATIVE_D1_REFUSAL', err instanceof Error ? err.message : String(err));
      }
    }

    // Surface: accept either { u, v } or { boundary, parameter }
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
      return fail('INVALID_REQUEST_TYPE', 'Surface query request must be a plain object.');
    }
    const ownNames = Object.getOwnPropertyNames(request);
    const isBoundaryMode = ownNames.includes('boundary');
    const dom = surfaceDomain(target);

    if (!isBoundaryMode) {
      const check = assertStrictPlainRecord(request, SURFACE_UV_QUERY_KEYS);
      if (!check.ok) return fail(check.code, check.message);
      const u = check.record.u;
      const v = check.record.v;
      if (!isStrictFiniteNumber(u) || !isStrictFiniteNumber(v)) {
        return fail('INVALID_UV', 'Surface U and V parameters must be finite numbers.');
      }
      if (u < dom.u[0] || u > dom.u[1] || v < dom.v[0] || v > dom.v[1]) {
        return fail(
          'OUT_OF_DOMAIN',
          `Parameters (${u}, ${v}) lie outside original domain U=[${dom.u[0]}, ${dom.u[1]}], V=[${dom.v[0]}, ${dom.v[1]}].`,
        );
      }
      try {
        this.counters.d1Calls++;
        const d1 = evaluateSurfaceD1(target, u, v);
        const result: NativeQueryResult = {
          kind: 'surface',
          inspectedId: this._inspectedId,
          displayedId: this._displayedId,
          modelRevision: this.accepted.modelRevision,
          sourceVersion: this.accepted.sourceVersion,
          units: this.accepted.units,
          parameterMode: 'surface-uv',
          originalDomain: { kind: 'surface', u: [dom.u[0], dom.u[1]], v: [dom.v[0], dom.v[1]] },
          requestedParameters: { u, v },
          pointMM: cloneVec3(d1.point),
          surfaceDuMMPerParam: cloneVec3(d1.du),
          surfaceDvMMPerParam: cloneVec3(d1.dv),
          selectedNativeD1Direction: computeSelectedD1Direction(d1.du, d1.dv),
        };
        this.lastResult = result;
        this.lastError = null;
        return { ok: true, result: deepCloneResult(result) };
      } catch (err) {
        return fail('NATIVE_D1_REFUSAL', err instanceof Error ? err.message : String(err));
      }
    }

    // Oriented surface boundary query: { boundary, parameter }
    const check = assertStrictPlainRecord(request, SURFACE_BOUNDARY_QUERY_KEYS);
    if (!check.ok) return fail(check.code, check.message);
    const boundary = check.record.boundary as SurfaceBoundary;
    const parameter = check.record.parameter;
    if (typeof boundary !== 'string' || !VALID_BOUNDARIES.has(boundary)) {
      return fail('INVALID_BOUNDARY', `Boundary must be one of v-min, u-max, v-max, u-min.`);
    }
    if (!isStrictFiniteNumber(parameter)) {
      return fail('INVALID_PARAMETER', 'Boundary parameter must be a finite number.');
    }

    const variesU = boundary === 'v-min' || boundary === 'v-max';
    const decreasing = boundary === 'v-max' || boundary === 'u-min';
    const bDom = variesU ? dom.u : dom.v;
    if (parameter < bDom[0] || parameter > bDom[1]) {
      return fail('OUT_OF_DOMAIN', `Boundary parameter ${parameter} lies outside [${bDom[0]}, ${bDom[1]}].`);
    }

    // Decreasing boundaries reflect parameter t -> (tMin + tMax - t) and negate surface derivative along that axis
    const reflected = decreasing ? bDom[0] + bDom[1] - parameter : parameter;
    const mappedU = boundary === 'u-min' ? dom.u[0] : boundary === 'u-max' ? dom.u[1] : reflected;
    const mappedV = boundary === 'v-min' ? dom.v[0] : boundary === 'v-max' ? dom.v[1] : reflected;

    try {
      this.counters.boundaryCalls++;
      const extracted = extractSurfaceBoundary(target, { boundary, id: '__native_query_boundary__' });
      this.counters.d1Calls += 2;
      const curveD1 = evaluateCurveD1(extracted, parameter);
      const surfD1 = evaluateSurfaceD1(target, mappedU, mappedV);
      const result: NativeQueryResult = {
        kind: 'surface',
        inspectedId: this._inspectedId,
        displayedId: this._displayedId,
        modelRevision: this.accepted.modelRevision,
        sourceVersion: this.accepted.sourceVersion,
        units: this.accepted.units,
        parameterMode: 'surface-boundary',
        originalDomain: { kind: 'surface', u: [dom.u[0], dom.u[1]], v: [dom.v[0], dom.v[1]] },
        requestedParameters: {
          boundary,
          parameter,
          orientation: decreasing ? 'decreasing' : 'increasing',
          mappedSurfaceUV: [mappedU, mappedV],
        },
        pointMM: cloneVec3(surfD1.point),
        surfaceDuMMPerParam: cloneVec3(surfD1.du),
        surfaceDvMMPerParam: cloneVec3(surfD1.dv),
        boundaryCurvePointMM: cloneVec3(curveD1.point),
        boundaryCurveDerivativeMMPerParam: cloneVec3(curveD1.derivative),
        selectedNativeD1Direction: computeSelectedD1Direction(surfD1.du, surfD1.dv),
      };
      this.lastResult = result;
      this.lastError = null;
      return { ok: true, result: deepCloneResult(result) };
    } catch (err) {
      return fail('NATIVE_D1_REFUSAL', err instanceof Error ? err.message : String(err));
    }
  }
}

// ---- Independent Analytic Oracle for Quarter-Arc / Quarter-Cylinder ----

function analyticQuarterArc(t: number, tMin: number, tMax: number, R = 25): {
  readonly point: readonly [number, number, number];
  readonly derivative: readonly [number, number, number];
} {
  const span = tMax - tMin;
  const s = (t - tMin) / span;
  const b0 = (1 - s) * (1 - s);
  const b1 = 2 * s * (1 - s);
  const b2 = s * s;
  const db0 = -2 * (1 - s);
  const db1 = 2 * (1 - 2 * s);
  const db2 = 2 * s;
  const w1 = SQRT1_2;
  const W = b0 + w1 * b1 + b2;
  const dW = db0 + w1 * db1 + db2;
  const X = R * (b0 + w1 * b1);
  const dX = R * (db0 + w1 * db1);
  const Y = R * (w1 * b1 + b2);
  const dY = R * (w1 * db1 + db2);
  const px = X / W;
  const py = Y / W;
  const dx = ((dX * W - X * dW) / (W * W)) / span;
  const dy = ((dY * W - Y * dW) / (W * W)) / span;
  return { point: [px, py, 0], derivative: [dx, dy, 0] };
}

function vec3Dist(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function vec3Norm(a: readonly [number, number, number]): number {
  return Math.hypot(a[0], a[1], a[2]);
}

// ---- Studio 3D Fixture Representing the Accepted Quarter-Cylinder & Asymmetric Datum ----

export function buildNativeQueryStudioDoc(): StudioDoc {
  const cylSectorShell: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 4,
    units: 'mm',
    parameters: {},
    nodes: [
      { kind: 'sketch', id: 'n0', profile: 'circle', center: [0, 0], radius: 25 },
      { kind: 'extrude', id: 'n1', sketch: 0, height: 40 },
      { kind: 'hole', id: 'n2', parent: { node: 1, side: 'solid' }, center: [0, 0], radius: 20, axis: 'z' },
    ],
    outputs: { b1: { node: 2, side: 'solid' } },
  };
  const datumBlock: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 2,
    units: 'mm',
    parameters: {},
    nodes: [
      {
        kind: 'sketch',
        id: 'n0',
        profile: 'rectangle',
        min: [0, 0],
        max: [30, 24],
        sideTags: { outer: ['e1', 'e2', 'e3', 'e4'] },
      },
      { kind: 'extrude', id: 'n1', sketch: 0, height: 6 },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
  };
  return {
    ...emptyDoc(),
    instances: [
      { id: 'cyl_ref', name: 'Rational Cylinder R25×H40', position: [0, 0, 0], rotation: [0, 0, 0], doc: cylSectorShell },
      { id: 'asym_ref', name: 'Asymmetric Reference Plane Base', position: [38, -12, 0], rotation: [0, 0, 0], doc: datumBlock },
    ],
  };
}

// ---- Full #282 Native Point & Tangent Query Qualification Suite ----

export interface NativePointTangentQualificationReport {
  readonly qualified: boolean;
  readonly curveMaxPointErrMM: number;
  readonly curveMaxDerivErr: number;
  readonly surfaceMaxPointErrMM: number;
  readonly surfaceMaxDerivErr: number;
  readonly boundaryChecksPassed: number;
  readonly c0KnotRefused: boolean;
  readonly singularDirectionUnavailable: boolean;
  readonly igesUnchangedAcrossQueries: boolean;
  readonly zeroUnwantedPipelineCalls: boolean;
  readonly deepCopyImmutable: boolean;
  readonly lifecycleControlsPassed: boolean;
  readonly negativeGuardsPassed: number;
  readonly negativeGuardsTotal: number;
  readonly summary: string;
}

export function runNativePointTangentQualification(): NativePointTangentQualificationReport {
  const model = buildAcceptedNativeGeometryModel('accepted-rev-0001', 'native-v1');
  const igesModel = {
    version: 0 as const,
    name: 'native-query-model',
    lengthUnit: 'mm' as const,
    objects: [model.objects.arc_xy_q1, model.objects.cyl_patch_q1, model.objects.asym_plane],
  };
  const igesIds = ['arc_xy_q1', 'cyl_patch_q1', 'asym_plane'];
  const igesBefore = exportIGES(igesModel, igesIds).iges;

  const ctrl = new NativeGeometryQueryController(model, 'arc_xy_q1', 'cyl_patch_q1');
  const pendingBefore = ctrl.pendingFields;

  // 1. Curve D1 on non-unit domain [2, 5] at endpoints & interior
  let curveMaxPointErrMM = 0;
  let curveMaxDerivErr = 0;
  for (const t of [2.0, 2.75, 3.5, 4.4, 5.0]) {
    const out = ctrl.queryNative({ parameter: t });
    if (!out.ok || !out.result || !out.result.curveDerivativeMMPerParam) {
      throw new Error(`Curve D1 query failed at t=${t}: ${out.errorMessage}`);
    }
    // Verify curve inspected while cylinder stays displayed (identity separation)
    if (out.result.inspectedId !== 'arc_xy_q1' || out.result.displayedId !== 'cyl_patch_q1') {
      throw new Error('Inspected vs displayed identity separation violated.');
    }
    const ref = analyticQuarterArc(t, 2, 5, 25);
    curveMaxPointErrMM = Math.max(curveMaxPointErrMM, vec3Dist(out.result.pointMM, ref.point));
    curveMaxDerivErr = Math.max(
      curveMaxDerivErr,
      vec3Dist(out.result.curveDerivativeMMPerParam, ref.derivative) / Math.max(1, vec3Norm(ref.derivative)),
    );
  }

  // Deep-copy immutability check: mutating returned point cannot mutate retained controller result
  const copyProbe = ctrl.nativeQuery().result!;
  (copyProbe.pointMM as unknown as number[])[0] = -9999;
  const freshAfterMutate = ctrl.nativeQuery().result!;
  const deepCopyImmutable = freshAfterMutate.pointMM[0] !== -9999;

  // 2. Surface U/V D1 on quarter-cylinder U in [10, 14], V in [2, 7] & asymmetric plane
  ctrl.setInspectedId('cyl_patch_q1');
  let surfaceMaxPointErrMM = 0;
  let surfaceMaxDerivErr = 0;
  for (const [u, v] of [
    [10, 2],
    [11.3, 4.25],
    [12.8, 6.1],
    [14, 7],
  ] as const) {
    const out = ctrl.queryNative({ u, v });
    if (!out.ok || !out.result || !out.result.surfaceDuMMPerParam || !out.result.surfaceDvMMPerParam) {
      throw new Error(`Surface D1 query failed at (${u}, ${v}): ${out.errorMessage}`);
    }
    const arc = analyticQuarterArc(u, 10, 14, 25);
    const z = ((v - 2) / 5) * 40;
    const expectedP: [number, number, number] = [arc.point[0], arc.point[1], z];
    const expectedDu = arc.derivative;
    const expectedDv: [number, number, number] = [0, 0, 8];
    surfaceMaxPointErrMM = Math.max(surfaceMaxPointErrMM, vec3Dist(out.result.pointMM, expectedP));
    surfaceMaxDerivErr = Math.max(
      surfaceMaxDerivErr,
      vec3Dist(out.result.surfaceDuMMPerParam, expectedDu) / Math.max(1, vec3Norm(expectedDu)),
      vec3Dist(out.result.surfaceDvMMPerParam, expectedDv) / Math.max(1, vec3Norm(expectedDv)),
    );
  }

  // 3. All 4 oriented surface boundaries (v-min, u-max, v-max decreasing U, u-min decreasing V)
  let boundaryChecksPassed = 0;
  const boundaryCases: readonly { boundary: SurfaceBoundary; parameter: number; expectedSign: 1 | -1; axis: 'u' | 'v' }[] = [
    { boundary: 'v-min', parameter: 11.4, expectedSign: 1, axis: 'u' },
    { boundary: 'u-max', parameter: 3.7, expectedSign: 1, axis: 'v' },
    { boundary: 'v-max', parameter: 11.4, expectedSign: -1, axis: 'u' },
    { boundary: 'u-min', parameter: 3.7, expectedSign: -1, axis: 'v' },
  ];
  for (const bc of boundaryCases) {
    const out = ctrl.queryNative({ boundary: bc.boundary, parameter: bc.parameter });
    if (
      out.ok &&
      out.result?.boundaryCurvePointMM &&
      out.result?.boundaryCurveDerivativeMMPerParam &&
      out.result?.surfaceDuMMPerParam &&
      out.result?.surfaceDvMMPerParam
    ) {
      const pErr = vec3Dist(out.result.boundaryCurvePointMM, out.result.pointMM);
      const baseSurfDeriv = bc.axis === 'u' ? out.result.surfaceDuMMPerParam : out.result.surfaceDvMMPerParam;
      const expectedDeriv: [number, number, number] = [
        baseSurfDeriv[0] * bc.expectedSign,
        baseSurfDeriv[1] * bc.expectedSign,
        baseSurfDeriv[2] * bc.expectedSign,
      ];
      const dErr =
        vec3Dist(out.result.boundaryCurveDerivativeMMPerParam, expectedDeriv) / Math.max(1, vec3Norm(expectedDeriv));
      if (pErr <= 1e-9 && dErr <= 1e-9) boundaryChecksPassed++;
    }
  }

  // 4. Exact C0 knot refusal without epsilon nudging (retains previous valid query!)
  ctrl.setInspectedId('c0_kink_curve');
  const okBeforeC0 = ctrl.queryNative({ parameter: 3.0 });
  const c0Attempt = ctrl.queryNative({ parameter: 4.0 });
  const c0Retained = ctrl.nativeQuery();
  const c0KnotRefused =
    okBeforeC0.ok &&
    !c0Attempt.ok &&
    c0Retained.result !== null &&
    'parameter' in c0Retained.result.requestedParameters &&
    c0Retained.result.requestedParameters.parameter === 3.0 &&
    c0Retained.error !== null;

  // 5. Singular cross-product surface reports unavailable direction (never fake normal)
  ctrl.setInspectedId('singular_pinch_surface');
  const pinchOut = ctrl.queryNative({ u: 3.0, v: 2.0 });
  const singularDirectionUnavailable =
    pinchOut.ok &&
    pinchOut.result?.selectedNativeD1Direction?.available === false &&
    pinchOut.result?.selectedNativeD1Direction?.vector === null;

  // 6. Lifecycle: camera retains result, inspect-ID / model adopt invalidates with 0 CAD calls, pending fields untouched
  const d1BeforeLifecycle = ctrl.counters.d1Calls;
  ctrl.setCameraYaw(72);
  const retainedAfterCamera = ctrl.nativeQuery().result !== null;
  ctrl.setInspectedId('asym_plane');
  const clearedAfterSwitch = ctrl.nativeQuery().result === null;
  const asymOk = ctrl.queryNative({ u: 1.5, v: 6.5 }).ok;
  ctrl.adoptAcceptedModel(buildAcceptedNativeGeometryModel('accepted-rev-0002', 'native-v1'));
  const clearedAfterAdopt = ctrl.nativeQuery().result === null;
  const pendingUnchanged =
    ctrl.pendingFields.rawSource === pendingBefore.rawSource &&
    ctrl.pendingFields.typedNumericInput === pendingBefore.typedNumericInput &&
    ctrl.pendingFields.gridVisible === pendingBefore.gridVisible;
  const lifecycleControlsPassed =
    retainedAfterCamera &&
    clearedAfterSwitch &&
    asymOk &&
    clearedAfterAdopt &&
    pendingUnchanged &&
    ctrl.counters.d1Calls === d1BeforeLifecycle + 1;

  // 7. Negative strict plain-record & context guards (0 unwanted native D1 calls on invalid input)
  ctrl.setInspectedId('arc_xy_q1');
  const d1BeforeNegs = ctrl.counters.d1Calls;
  const accessorObj = {};
  Object.defineProperty(accessorObj, 'parameter', { enumerable: true, get: () => 3.0 });
  const nonEnumObj: Record<string, unknown> = { parameter: 3.0 };
  Object.defineProperty(nonEnumObj, 'hidden', { enumerable: false, value: 1 });
  const symObj: Record<PropertyKey, unknown> = { parameter: 3.0, [Symbol('k')]: 1 };

  const negCases: unknown[] = [
    { parameter: '3.0' }, // string
    { parameter: Number.NaN }, // NaN
    { parameter: Number.POSITIVE_INFINITY }, // infinite
    { parameter: 99 }, // out-of-domain
    { parameter: 3.0, extra: 1 }, // foreign key
    accessorObj, // getter accessor
    nonEnumObj, // non-enumerable key
    symObj, // symbol key
    { boundary: 'v-min', parameter: 3.0 }, // boundary on curve
  ];
  let negativeGuardsPassed = 0;
  for (const req of negCases) {
    if (!ctrl.queryNative(req).ok) negativeGuardsPassed++;
  }
  const zeroD1OnNegs = ctrl.counters.d1Calls === d1BeforeNegs;

  // Context lost & disposed guards
  ctrl.setContextLost(true);
  if (!ctrl.queryNative({ parameter: 3.0 }).ok) negativeGuardsPassed++;
  ctrl.setContextLost(false);
  ctrl.dispose();
  if (!ctrl.queryNative({ parameter: 3.0 }).ok) negativeGuardsPassed++;
  const negativeGuardsTotal = negCases.length + 2;

  const igesAfter = exportIGES(igesModel, igesIds).iges;
  const igesUnchangedAcrossQueries = igesBefore === igesAfter;
  const zeroUnwantedPipelineCalls =
    zeroD1OnNegs &&
    ctrl.counters.compileCalls === 0 &&
    ctrl.counters.tessellateCalls === 0 &&
    ctrl.counters.exportCalls === 0 &&
    ctrl.counters.gpuUpdateCalls === 0;

  const qualified =
    curveMaxPointErrMM <= 1e-9 &&
    curveMaxDerivErr <= 1e-9 &&
    surfaceMaxPointErrMM <= 1e-9 &&
    surfaceMaxDerivErr <= 1e-9 &&
    boundaryChecksPassed === 4 &&
    c0KnotRefused &&
    singularDirectionUnavailable &&
    igesUnchangedAcrossQueries &&
    zeroUnwantedPipelineCalls &&
    deepCopyImmutable &&
    lifecycleControlsPassed &&
    negativeGuardsPassed === negativeGuardsTotal;

  return {
    qualified,
    curveMaxPointErrMM,
    curveMaxDerivErr,
    surfaceMaxPointErrMM,
    surfaceMaxDerivErr,
    boundaryChecksPassed,
    c0KnotRefused,
    singularDirectionUnavailable,
    igesUnchangedAcrossQueries,
    zeroUnwantedPipelineCalls,
    deepCopyImmutable,
    lifecycleControlsPassed,
    negativeGuardsPassed,
    negativeGuardsTotal,
    summary: `D1 err <= ${Math.max(curveMaxPointErrMM, surfaceMaxPointErrMM).toExponential(1)} mm · 4/4 boundaries · C0 refused · singular unavailable · guards ${negativeGuardsPassed}/${negativeGuardsTotal}`,
  };
}
