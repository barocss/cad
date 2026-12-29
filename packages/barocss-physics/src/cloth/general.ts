// Generalized XPBD cloth simulation: arbitrary triangle meshes, materials, full/partial pins,
// general colliders (sphere, box AABB/OBB, capsule, plane, triangle-mesh proxy), honest metrics,
// and bit-exact deterministic replay (#4936).
import { digest } from '../identity.js';
import { PhysicsError } from '../types.js';
import type { Digest, QuatXYZW, Vec3 } from '../types.js';
import {
  CLOTH_MAX_COLLIDERS,
  CLOTH_MAX_PROXY_TRIANGLES,
  CLOTH_MAX_PROXY_VERTICES,
  compileClothColliders,
  measureClothColliderDiagnostic,
  type ClothColliderDiagnostic,
  type ClothColliderInput,
  type CompiledClothCollider,
} from './colliders.js';
import { CLOTH_ITERATIONS, CLOTH_PROFILE, CLOTH_STEP_SECONDS, CLOTH_SUBSTEPS } from './profile.js';
import { ClothSolver, type ClothSolverConfig } from './solver.js';
import type { ClothConstraint, ClothPinAnchor, ClothSheet } from './types.js';

export const CLOTH_LIMITS = Object.freeze({
  maxVertices: 25_000,
  maxTriangles: 50_000,
  maxConstraints: 250_000,
  maxColliders: CLOTH_MAX_COLLIDERS,
  maxProxyVerticesPerCollider: CLOTH_MAX_PROXY_VERTICES,
  maxProxyTrianglesPerCollider: CLOTH_MAX_PROXY_TRIANGLES,
  maxSteps: 10_000,
  maxSubsteps: 32,
  maxIterations: 32,
  maxPositionMagnitudeM: 1_000,
  maxSpeedMagnitudeMps: 1_000,
});

export interface GeneralClothConstraintInput {
  readonly a: number;
  readonly b: number;
  readonly kind: 'stretch' | 'shear' | 'bend-distance';
  readonly restLengthM?: number;
  readonly complianceMPerN?: number;
}

export interface GeneralClothMeshInput {
  readonly restPositionsM: Float64Array | readonly number[];
  readonly triangles: Uint32Array | Uint16Array | readonly number[];
  readonly initialPositionsM?: Float64Array | readonly number[];
  readonly initialVelocitiesMps?: Float64Array | readonly number[];
  /** Optional explicit constraints. When omitted, stretch + dihedral bend-distance constraints are auto-derived. */
  readonly constraints?: readonly GeneralClothConstraintInput[];
}

export interface GeneralClothMaterial {
  /** Mass per unit area in kg/m^2 (strictly > 0). */
  readonly arealDensityKgM2: number;
  /** XPBD stretch compliance in m/N (>= 0). */
  readonly stretchComplianceMPerN: number;
  /** XPBD shear compliance in m/N (>= 0; defaults to stretchComplianceMPerN). */
  readonly shearComplianceMPerN?: number;
  /** XPBD bend compliance in m/N (>= 0). */
  readonly bendComplianceMPerN: number;
  /** Exponential velocity decay per second (>= 0; default 1.0). */
  readonly velocityDecayPerSecond?: number;
  /** Contact friction damping in [0, 1] (default 0). */
  readonly frictionCoefficient?: number;
}

export interface GeneralClothPin {
  readonly vertexIndex: number;
  /** Pin weight in [0, 1]: 1 = hard fixed pin (inverseMass = 0), (0, 1) = soft XPBD tether, 0 = free. */
  readonly weight?: number;
  /** Target world position in meters (defaults to vertex's initial position). */
  readonly targetM?: Vec3;
  /** Optional explicit tether compliance in m/N for partial-weight pins (0 < weight < 1). */
  readonly complianceMPerN?: number;
}

export interface GeneralClothSimulationOptions {
  readonly fixedStepSeconds?: number;
  readonly substeps?: number;
  readonly iterations?: number;
  readonly gravityMps2?: Vec3;
  readonly settleMaxSpeedMps?: number;
  readonly settleRmsSpeedMps?: number;
}

export interface GeneralClothInput {
  readonly id?: string;
  readonly mesh: GeneralClothMeshInput;
  readonly material: GeneralClothMaterial;
  readonly pins?: readonly GeneralClothPin[];
  readonly colliders?: readonly ClothColliderInput[];
  readonly simulation?: GeneralClothSimulationOptions;
}

export interface GeneralClothDiagnostics {
  readonly stepIndex: number;
  readonly elapsedSeconds: number;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly constraintCount: number;
  readonly totalMassKg: number;
  readonly maxStructuralExtension: number;
  readonly maxStructuralCompression: number;
  readonly maxShearStrain: number;
  readonly minTriangleAreaRatio: number;
  readonly maxPinDriftM: number;
  readonly maxFixedPinDriftM: number;
  readonly maxSpeedMps: number;
  readonly rmsSpeedMps: number;
  readonly settled: boolean;
  readonly colliders: readonly ClothColliderDiagnostic[];
  readonly checkedColliderCount: number;
  readonly uncheckedColliderCount: number;
  readonly uncheckedColliderIds: readonly string[];
  /** Maximum vertex penetration across checked colliders, or null if no collider was checked. */
  readonly maxVertexPenetrationM: number | null;
  /** Maximum triangle/chord penetration across checked colliders, or null if no collider was checked. */
  readonly maxTrianglePenetrationM: number | null;
}

export interface GeneralClothState {
  readonly id: string;
  readonly stepIndex: number;
  readonly elapsedSeconds: number;
  readonly positionsM: Float64Array;
  readonly velocitiesMps: Float64Array;
  readonly triangles: Uint32Array;
  readonly diagnostics: GeneralClothDiagnostics;
}

export interface GeneralClothSimulation {
  readonly id: string;
  readonly fixedStepSeconds: number;
  getState(): GeneralClothState;
  step(count?: number): GeneralClothState;
}

export interface GeneralClothReplayRecording {
  readonly format: 'barocss-physics-cloth-replay';
  readonly version: 1;
  readonly input: GeneralClothInput;
  readonly steps: number;
  readonly inputDigest: Digest;
  readonly stateDigest: Digest;
  readonly finalPositionsM: readonly number[];
  readonly finalVelocitiesMps: readonly number[];
  readonly finalDiagnostics: GeneralClothDiagnostics;
}

export interface GeneralClothReplayVerification {
  readonly matched: boolean;
  readonly inputDigestMatches: boolean;
  readonly stateDigestMatches: boolean;
  readonly maxPositionDiffM: number;
  readonly maxVelocityDiffMps: number;
  readonly firstMismatchIndex: number | null;
  readonly expectedStateDigest: Digest;
  readonly actualStateDigest: Digest;
}

export interface RectClothMeshOptions {
  readonly nx: number;
  readonly nz: number;
  readonly widthM: number;
  readonly depthM: number;
  readonly originM?: Vec3;
  readonly orientationXYZW?: QuatXYZW;
}

export interface RectClothMeshResult {
  readonly restPositionsM: Float64Array;
  readonly triangles: Uint32Array;
  readonly constraints: readonly GeneralClothConstraintInput[];
  /** [minX_minZ, maxX_minZ, minX_maxZ, maxX_maxZ] corner vertex indices. */
  readonly cornerIndices: readonly [number, number, number, number];
}

function failConfig(reason: string, entityIds: readonly string[] = []): never {
  throw new PhysicsError('INVALID_CONFIG', reason, {
    operation: 'create',
    phase: 'admission',
    domain: 'cloth',
    entityIds,
    accepted: null,
  });
}

function failNumeric(reason: string, id: string): never {
  throw new PhysicsError('NUMERIC_LIMIT', reason, {
    operation: 'step',
    phase: 'candidate',
    domain: 'cloth',
    entityIds: [id],
    accepted: null,
  });
}

function assertVec3(v: unknown, label: string, id: string): readonly [number, number, number] {
  if (!Array.isArray(v) || v.length !== 3) failConfig(`${label} must be a 3D vector`, [id]);
  const [x, y, z] = v;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number'
    || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    failConfig(`${label} must contain finite numbers`, [id]);
  }
  return [x, y, z];
}

function assertFiniteNumber(v: unknown, label: string, id: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    failConfig(`${label} must be a finite number`, [id]);
  }
  return v;
}

function assertQuat(q: QuatXYZW | undefined, label: string, id: string): Float64Array {
  const m = new Float64Array(9);
  if (q === undefined) {
    m[0] = 1; m[4] = 1; m[8] = 1;
    return m;
  }
  if (!Array.isArray(q) || q.length !== 4 || !q.every(v => typeof v === 'number' && Number.isFinite(v))) {
    failConfig(`${label} must be a finite 4-element quaternion`, [id]);
  }
  const [x, y, z, w] = q;
  const norm = Math.hypot(x, y, z, w);
  if (!(Math.abs(norm - 1) <= 1e-3)) {
    failConfig(`${label} must be a unit quaternion`, [id]);
  }
  const ix = x / norm, iy = y / norm, iz = z / norm, iw = w / norm;
  const xx = ix * ix, yy = iy * iy, zz = iz * iz;
  const xy = ix * iy, xz = ix * iz, yz = iy * iz;
  const wx = iw * ix, wy = iw * iy, wz = iw * iz;
  m[0] = 1 - 2 * (yy + zz); m[1] = 2 * (xy - wz);     m[2] = 2 * (xz + wy);
  m[3] = 2 * (xy + wz);     m[4] = 1 - 2 * (xx + zz); m[5] = 2 * (yz - wx);
  m[6] = 2 * (xz - wy);     m[7] = 2 * (yz + wx);     m[8] = 1 - 2 * (xx + yy);
  return m;
}

function copyFiniteFloat64(
  arr: Float64Array | readonly number[] | undefined,
  expectedLength: number,
  label: string,
  id: string,
): Float64Array {
  if (!arr || typeof arr.length !== 'number') failConfig(`${label} must be a numeric array`, [id]);
  if (arr.length !== expectedLength) {
    failConfig(`${label} length ${arr.length} must equal ${expectedLength}`, [id]);
  }
  const out = new Float64Array(expectedLength);
  for (let i = 0; i < expectedLength; i++) {
    const v = arr[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      failConfig(`${label}[${i}] is non-finite`, [id]);
    }
    out[i] = v;
  }
  return out;
}

function triangleTwiceArea(p: Float64Array, a: number, b: number, c: number): number {
  const ia = 3 * a, ib = 3 * b, ic = 3 * c;
  const abx = p[ib] - p[ia], aby = p[ib + 1] - p[ia + 1], abz = p[ib + 2] - p[ia + 2];
  const acx = p[ic] - p[ia], acy = p[ic + 1] - p[ia + 1], acz = p[ic + 2] - p[ia + 2];
  return Math.hypot(
    aby * acz - abz * acy,
    abz * acx - abx * acz,
    abx * acy - aby * acx,
  );
}

const edgeKey = (a: number, b: number): string => (a < b ? `${a}_${b}` : `${b}_${a}`);

function deriveConstraintsFromTriangles(
  rest: Float64Array,
  triangles: Uint32Array,
  id: string,
): ClothConstraint[] {
  const constraints: ClothConstraint[] = [];
  const stretchSeen = new Set<string>();
  const edgeOpposite = new Map<string, number[]>();

  const addEdge = (a: number, b: number, opp: number): void => {
    const key = edgeKey(a, b);
    if (!stretchSeen.has(key)) {
      stretchSeen.add(key);
      const ia = 3 * a, ib = 3 * b;
      const dist = Math.hypot(rest[ia] - rest[ib], rest[ia + 1] - rest[ib + 1], rest[ia + 2] - rest[ib + 2]);
      if (dist > 1e-12) {
        constraints.push({ a: Math.min(a, b), b: Math.max(a, b), rest: dist, kind: 'stretch', lambda: 0 });
      }
    }
    const opps = edgeOpposite.get(key);
    if (opps) opps.push(opp);
    else edgeOpposite.set(key, [opp]);
  };

  for (let t = 0; t + 2 < triangles.length; t += 3) {
    const a = triangles[t], b = triangles[t + 1], c = triangles[t + 2];
    addEdge(a, b, c);
    addEdge(b, c, a);
    addEdge(c, a, b);
  }

  const bendSeen = new Set<string>();
  for (const opps of edgeOpposite.values()) {
    if (opps.length !== 2) continue;
    const o1 = opps[0], o2 = opps[1];
    if (o1 === o2) continue;
    const key = edgeKey(o1, o2);
    if (stretchSeen.has(key) || bendSeen.has(key)) continue;
    bendSeen.add(key);
    const i1 = 3 * o1, i2 = 3 * o2;
    const dist = Math.hypot(rest[i1] - rest[i2], rest[i1 + 1] - rest[i2 + 1], rest[i1 + 2] - rest[i2 + 2]);
    if (dist > 1e-12) {
      constraints.push({ a: Math.min(o1, o2), b: Math.max(o1, o2), rest: dist, kind: 'bend-distance', lambda: 0 });
    }
  }

  if (constraints.length > CLOTH_LIMITS.maxConstraints) {
    failConfig(`derived constraint count ${constraints.length} exceeds limit ${CLOTH_LIMITS.maxConstraints}`, [id]);
  }
  return constraints;
}

/** Build a deterministic rectangular cloth mesh with structural, shear, and bend-distance constraints. */
export function createRectClothMesh(options: RectClothMeshOptions): RectClothMeshResult {
  if (!options || typeof options !== 'object') failConfig('rect cloth options must be an object');
  const { nx, nz, widthM, depthM } = options;
  if (!Number.isInteger(nx) || nx < 2 || !Number.isInteger(nz) || nz < 2) {
    failConfig('rect cloth nx and nz must be integers >= 2');
  }
  if (nx * nz > CLOTH_LIMITS.maxVertices) {
    failConfig(`rect cloth vertex count ${nx * nz} exceeds limit ${CLOTH_LIMITS.maxVertices}`);
  }
  if (!Number.isFinite(widthM) || widthM <= 0 || !Number.isFinite(depthM) || depthM <= 0) {
    failConfig('rect cloth widthM and depthM must be finite and > 0');
  }
  const [ox, oy, oz] = options.originM === undefined ? [0, 0, 0] : assertVec3(options.originM, 'originM', 'rect-mesh');
  const r = assertQuat(options.orientationXYZW, 'orientationXYZW', 'rect-mesh');

  const restPositionsM = new Float64Array(nx * nz * 3);
  const triangles: number[] = [];
  const constraints: GeneralClothConstraintInput[] = [];
  const dx = widthM / (nx - 1);
  const dz = depthM / (nz - 1);

  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) {
      const lx = -widthM / 2 + x * dx;
      const ly = 0;
      const lz = -depthM / 2 + z * dz;
      const wx = ox + r[0] * lx + r[1] * ly + r[2] * lz;
      const wy = oy + r[3] * lx + r[4] * ly + r[5] * lz;
      const wz = oz + r[6] * lx + r[7] * ly + r[8] * lz;
      const idx = 3 * (z * nx + x);
      restPositionsM[idx] = wx;
      restPositionsM[idx + 1] = wy;
      restPositionsM[idx + 2] = wz;
      if (x < nx - 1 && z < nz - 1) {
        const a = z * nx + x;
        triangles.push(a, a + nx, a + 1, a + 1, a + nx, a + nx + 1);
      }
    }
  }

  const pushEdge = (a: number, b: number, kind: 'stretch' | 'shear' | 'bend-distance'): void => {
    const ia = 3 * a, ib = 3 * b;
    const restLengthM = Math.hypot(
      restPositionsM[ia] - restPositionsM[ib],
      restPositionsM[ia + 1] - restPositionsM[ib + 1],
      restPositionsM[ia + 2] - restPositionsM[ib + 2],
    );
    constraints.push({ a, b, kind, restLengthM });
  };

  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) {
      const a = z * nx + x;
      if (x + 1 < nx) pushEdge(a, a + 1, 'stretch');
      if (z + 1 < nz) pushEdge(a, a + nx, 'stretch');
      if (x + 1 < nx && z + 1 < nz) {
        pushEdge(a, a + nx + 1, 'shear');
        pushEdge(a + 1, a + nx, 'shear');
      }
      if (x + 2 < nx) pushEdge(a, a + 2, 'bend-distance');
      if (z + 2 < nz) pushEdge(a, a + 2 * nx, 'bend-distance');
    }
  }

  return {
    restPositionsM,
    triangles: Uint32Array.from(triangles),
    constraints,
    cornerIndices: [0, nx - 1, (nz - 1) * nx, nz * nx - 1],
  };
}

/** Construct the legacy pinned-sheet-sphere-v1 fixture as a GeneralClothInput for regression parity. */
export function createPinnedSheetSphereInput(): GeneralClothInput {
  const rect = createRectClothMesh({
    nx: CLOTH_PROFILE.size,
    nz: CLOTH_PROFILE.size,
    widthM: CLOTH_PROFILE.sideM,
    depthM: CLOTH_PROFILE.sideM,
    originM: [0, CLOTH_PROFILE.heightM, 0],
  });
  return {
    id: 'pinned-sheet-sphere-v1',
    mesh: {
      restPositionsM: rect.restPositionsM,
      triangles: rect.triangles,
      constraints: rect.constraints,
    },
    material: {
      arealDensityKgM2: CLOTH_PROFILE.densityKgM2,
      stretchComplianceMPerN: CLOTH_PROFILE.stretchComplianceMPerN,
      shearComplianceMPerN: CLOTH_PROFILE.stretchComplianceMPerN,
      bendComplianceMPerN: CLOTH_PROFILE.bendComplianceMPerN,
      velocityDecayPerSecond: CLOTH_PROFILE.velocityDecayPerSecond,
      frictionCoefficient: 0,
    },
    pins: [
      { vertexIndex: 0, weight: 1 },
      { vertexIndex: CLOTH_PROFILE.size - 1, weight: 1 },
    ],
    colliders: [
      {
        id: 'pinned-sheet-sphere-v1-sphere',
        kind: 'sphere',
        centerM: [CLOTH_PROFILE.sphereCentreM[0], CLOTH_PROFILE.sphereCentreM[1], CLOTH_PROFILE.sphereCentreM[2]],
        radiusM: CLOTH_PROFILE.sphereRadiusM,
        clearanceM: CLOTH_PROFILE.collisionOffsetM,
      },
    ],
    simulation: {
      fixedStepSeconds: CLOTH_STEP_SECONDS,
      substeps: CLOTH_SUBSTEPS,
      iterations: CLOTH_ITERATIONS,
      gravityMps2: [CLOTH_PROFILE.gravityMps2[0], CLOTH_PROFILE.gravityMps2[1], CLOTH_PROFILE.gravityMps2[2]],
    },
  };
}

interface CompiledPinRecord {
  readonly vertexIndex: number;
  readonly weight: number;
  readonly targetX: number;
  readonly targetY: number;
  readonly targetZ: number;
}

function computeDiagnostics(
  sheet: ClothSheet,
  positions: Float64Array,
  velocities: Float64Array,
  colliders: readonly CompiledClothCollider[],
  pinRecords: readonly CompiledPinRecord[],
  stepIndex: number,
  fixedStepSeconds: number,
  settleMaxSpeedMps: number,
  settleRmsSpeedMps: number,
): GeneralClothDiagnostics {
  const nv = sheet.inverseMasses.length;
  const nt = sheet.triangles.length / 3;
  let maxStructuralExtension = 0;
  let maxStructuralCompression = 0;
  let maxShearStrain = 0;

  for (const edge of sheet.constraints) {
    if (edge.kind !== 'stretch' && edge.kind !== 'shear') continue;
    const ia = 3 * edge.a, ib = 3 * edge.b;
    const len = Math.hypot(
      positions[ia] - positions[ib],
      positions[ia + 1] - positions[ib + 1],
      positions[ia + 2] - positions[ib + 2],
    );
    const strain = len / edge.rest - 1;
    if (edge.kind === 'stretch') {
      if (strain > maxStructuralExtension) maxStructuralExtension = strain;
      if (-strain > maxStructuralCompression) maxStructuralCompression = -strain;
    } else {
      const absStrain = Math.abs(strain);
      if (absStrain > maxShearStrain) maxShearStrain = absStrain;
    }
  }

  let minTriangleAreaRatio = nt > 0 ? Infinity : 1;
  for (let t = 0; t + 2 < sheet.triangles.length; t += 3) {
    const a = sheet.triangles[t], b = sheet.triangles[t + 1], c = sheet.triangles[t + 2];
    const restArea2 = triangleTwiceArea(sheet.restPositions, a, b, c);
    if (restArea2 > 1e-18) {
      const ratio = triangleTwiceArea(positions, a, b, c) / restArea2;
      if (ratio < minTriangleAreaRatio) minTriangleAreaRatio = ratio;
    }
  }
  if (!Number.isFinite(minTriangleAreaRatio)) minTriangleAreaRatio = 1;

  let maxPinDriftM = 0;
  let maxFixedPinDriftM = 0;
  for (const pin of pinRecords) {
    if (pin.weight <= 0) continue;
    const o = 3 * pin.vertexIndex;
    const drift = Math.hypot(
      positions[o] - pin.targetX,
      positions[o + 1] - pin.targetY,
      positions[o + 2] - pin.targetZ,
    );
    if (drift > maxPinDriftM) maxPinDriftM = drift;
    if (pin.weight >= 1 && drift > maxFixedPinDriftM) maxFixedPinDriftM = drift;
  }

  let maxSpeedMps = 0;
  let sumSpeedSq = 0;
  let freeCount = 0;
  for (let i = 0; i < nv; i++) {
    if (sheet.inverseMasses[i] === 0) continue;
    const o = 3 * i;
    const s2 = velocities[o] * velocities[o] + velocities[o + 1] * velocities[o + 1] + velocities[o + 2] * velocities[o + 2];
    const s = Math.sqrt(s2);
    if (s > maxSpeedMps) maxSpeedMps = s;
    sumSpeedSq += s2;
    freeCount++;
  }
  const rmsSpeedMps = freeCount > 0 ? Math.sqrt(sumSpeedSq / freeCount) : 0;
  const settled = stepIndex > 0 && maxSpeedMps <= settleMaxSpeedMps && rmsSpeedMps <= settleRmsSpeedMps;

  const colliderDiagnostics: ClothColliderDiagnostic[] = [];
  const uncheckedColliderIds: string[] = [];
  let checkedColliderCount = 0;
  let uncheckedColliderCount = 0;
  let maxVertexPenetrationM: number | null = null;
  let maxTrianglePenetrationM: number | null = null;

  for (let i = 0; i < colliders.length; i++) {
    const diag = measureClothColliderDiagnostic(positions, sheet.triangles, colliders[i]);
    colliderDiagnostics.push(diag);
    if (diag.checked) {
      checkedColliderCount++;
      const vp = diag.maxVertexPenetrationM!;
      const tp = diag.maxTrianglePenetrationM!;
      maxVertexPenetrationM = maxVertexPenetrationM === null ? vp : Math.max(maxVertexPenetrationM, vp);
      maxTrianglePenetrationM = maxTrianglePenetrationM === null ? tp : Math.max(maxTrianglePenetrationM, tp);
    } else {
      uncheckedColliderCount++;
      uncheckedColliderIds.push(diag.id);
    }
  }

  return {
    stepIndex,
    elapsedSeconds: stepIndex * fixedStepSeconds,
    vertexCount: nv,
    triangleCount: nt,
    constraintCount: sheet.constraints.length,
    totalMassKg: sheet.totalMassKg,
    maxStructuralExtension,
    maxStructuralCompression,
    maxShearStrain,
    minTriangleAreaRatio,
    maxPinDriftM,
    maxFixedPinDriftM,
    maxSpeedMps,
    rmsSpeedMps,
    settled,
    colliders: colliderDiagnostics,
    checkedColliderCount,
    uncheckedColliderCount,
    uncheckedColliderIds,
    maxVertexPenetrationM,
    maxTrianglePenetrationM,
  };
}

function assertNumericStability(positions: Float64Array, velocities: Float64Array, id: string): void {
  for (let i = 0; i < positions.length; i++) {
    const pv = positions[i], vv = velocities[i];
    if (!Number.isFinite(pv) || Math.abs(pv) > CLOTH_LIMITS.maxPositionMagnitudeM) {
      failNumeric(`cloth "${id}" position exceeded numeric stability bound`, id);
    }
    if (!Number.isFinite(vv) || Math.abs(vv) > CLOTH_LIMITS.maxSpeedMagnitudeMps) {
      failNumeric(`cloth "${id}" velocity exceeded numeric stability bound`, id);
    }
  }
}

/** Create a generalized XPBD cloth simulation with fail-closed input validation. */
export function createGeneralClothSimulation(input: GeneralClothInput): GeneralClothSimulation {
  if (!input || typeof input !== 'object') failConfig('cloth input must be an object');
  const id = input.id === undefined ? 'cloth-1' : input.id;
  if (typeof id !== 'string' || id.trim().length === 0) failConfig('cloth id must be a non-empty string');

  const mesh = input.mesh;
  if (!mesh || typeof mesh !== 'object') failConfig('cloth mesh is required', [id]);
  if (!mesh.restPositionsM || typeof mesh.restPositionsM.length !== 'number') {
    failConfig('mesh.restPositionsM is required', [id]);
  }
  const nv = mesh.restPositionsM.length / 3;
  if (!Number.isInteger(nv) || nv < 3) {
    failConfig('mesh.restPositionsM must contain at least 3 vertices (length divisible by 3)', [id]);
  }
  if (nv > CLOTH_LIMITS.maxVertices) {
    failConfig(`mesh vertex count ${nv} exceeds limit ${CLOTH_LIMITS.maxVertices}`, [id]);
  }
  const restPositions = copyFiniteFloat64(mesh.restPositionsM, nv * 3, 'mesh.restPositionsM', id);

  if (!mesh.triangles || typeof mesh.triangles.length !== 'number') {
    failConfig('mesh.triangles is required', [id]);
  }
  const nt = mesh.triangles.length / 3;
  if (!Number.isInteger(nt) || nt < 1) {
    failConfig('mesh.triangles must contain at least 1 triangle (length divisible by 3)', [id]);
  }
  if (nt > CLOTH_LIMITS.maxTriangles) {
    failConfig(`mesh triangle count ${nt} exceeds limit ${CLOTH_LIMITS.maxTriangles}`, [id]);
  }
  const triangles = new Uint32Array(nt * 3);
  for (let i = 0; i < nt * 3; i++) {
    const v = mesh.triangles[i];
    if (!Number.isInteger(v) || v < 0 || v >= nv) {
      failConfig(`mesh.triangles[${i}] = ${String(v)} is out of range [0, ${nv})`, [id]);
    }
    triangles[i] = v;
  }

  const material = input.material;
  if (!material || typeof material !== 'object') failConfig('cloth material is required', [id]);
  const arealDensityKgM2 = assertFiniteNumber(material.arealDensityKgM2, 'material.arealDensityKgM2', id);
  if (!(arealDensityKgM2 > 0)) failConfig('material.arealDensityKgM2 must be > 0', [id]);
  const stretchComplianceMPerN = assertFiniteNumber(material.stretchComplianceMPerN, 'material.stretchComplianceMPerN', id);
  if (stretchComplianceMPerN < 0) failConfig('material.stretchComplianceMPerN must be >= 0', [id]);
  const shearComplianceMPerN = material.shearComplianceMPerN === undefined
    ? stretchComplianceMPerN
    : assertFiniteNumber(material.shearComplianceMPerN, 'material.shearComplianceMPerN', id);
  if (shearComplianceMPerN < 0) failConfig('material.shearComplianceMPerN must be >= 0', [id]);
  const bendComplianceMPerN = assertFiniteNumber(material.bendComplianceMPerN, 'material.bendComplianceMPerN', id);
  if (bendComplianceMPerN < 0) failConfig('material.bendComplianceMPerN must be >= 0', [id]);
  const velocityDecayPerSecond = material.velocityDecayPerSecond === undefined
    ? 1
    : assertFiniteNumber(material.velocityDecayPerSecond, 'material.velocityDecayPerSecond', id);
  if (velocityDecayPerSecond < 0) failConfig('material.velocityDecayPerSecond must be >= 0', [id]);
  const frictionCoefficient = material.frictionCoefficient === undefined
    ? 0
    : assertFiniteNumber(material.frictionCoefficient, 'material.frictionCoefficient', id);
  if (frictionCoefficient < 0 || frictionCoefficient > 1) {
    failConfig('material.frictionCoefficient must be in [0, 1]', [id]);
  }

  // Validate triangles and compute area-weighted lumped vertex masses
  const masses = new Float64Array(nv);
  for (let t = 0; t < nt; t++) {
    const a = triangles[3 * t], b = triangles[3 * t + 1], c = triangles[3 * t + 2];
    if (a === b || b === c || a === c) {
      failConfig(`mesh.triangles[${t}] has repeated vertex indices (${a}, ${b}, ${c})`, [id]);
    }
    const area2 = triangleTwiceArea(restPositions, a, b, c);
    if (!(area2 > 1e-15)) {
      failConfig(`mesh.triangles[${t}] is degenerate (zero area)`, [id]);
    }
    const triVertexMass = (arealDensityKgM2 * area2) / 6;
    masses[a] += triVertexMass;
    masses[b] += triVertexMass;
    masses[c] += triVertexMass;
  }
  let totalMassKg = 0;
  for (let v = 0; v < nv; v++) {
    if (!(masses[v] > 0)) {
      failConfig(`vertex ${v} is unreferenced (loose) in mesh.triangles`, [id]);
    }
    totalMassKg += masses[v];
  }

  const initialPositions = mesh.initialPositionsM === undefined
    ? restPositions.slice()
    : copyFiniteFloat64(mesh.initialPositionsM, nv * 3, 'mesh.initialPositionsM', id);
  const initialVelocities = mesh.initialVelocitiesMps === undefined
    ? new Float64Array(nv * 3)
    : copyFiniteFloat64(mesh.initialVelocitiesMps, nv * 3, 'mesh.initialVelocitiesMps', id);

  // Validate constraints (explicit or auto-derived)
  let constraints: ClothConstraint[];
  if (mesh.constraints === undefined) {
    constraints = deriveConstraintsFromTriangles(restPositions, triangles, id);
  } else {
    if (!Array.isArray(mesh.constraints)) failConfig('mesh.constraints must be an array', [id]);
    if (mesh.constraints.length > CLOTH_LIMITS.maxConstraints) {
      failConfig(`mesh.constraints count ${mesh.constraints.length} exceeds limit ${CLOTH_LIMITS.maxConstraints}`, [id]);
    }
    constraints = [];
    for (let i = 0; i < mesh.constraints.length; i++) {
      const c = mesh.constraints[i];
      if (!c || typeof c !== 'object') failConfig(`mesh.constraints[${i}] must be an object`, [id]);
      if (!Number.isInteger(c.a) || c.a < 0 || c.a >= nv || !Number.isInteger(c.b) || c.b < 0 || c.b >= nv || c.a === c.b) {
        failConfig(`mesh.constraints[${i}] has invalid vertex endpoints (${String(c.a)}, ${String(c.b)})`, [id]);
      }
      if (c.kind !== 'stretch' && c.kind !== 'shear' && c.kind !== 'bend-distance') {
        failConfig(`mesh.constraints[${i}] has unsupported kind "${String(c.kind)}"`, [id]);
      }
      const rest = c.restLengthM === undefined
        ? Math.hypot(
            restPositions[3 * c.a] - restPositions[3 * c.b],
            restPositions[3 * c.a + 1] - restPositions[3 * c.b + 1],
            restPositions[3 * c.a + 2] - restPositions[3 * c.b + 2],
          )
        : assertFiniteNumber(c.restLengthM, `mesh.constraints[${i}].restLengthM`, id);
      if (!(rest > 0)) failConfig(`mesh.constraints[${i}].restLengthM must be > 0`, [id]);
      let complianceMPerN: number | undefined;
      if (c.complianceMPerN !== undefined) {
        complianceMPerN = assertFiniteNumber(c.complianceMPerN, `mesh.constraints[${i}].complianceMPerN`, id);
        if (complianceMPerN < 0) failConfig(`mesh.constraints[${i}].complianceMPerN must be >= 0`, [id]);
      }
      constraints.push({ a: c.a, b: c.b, rest, kind: c.kind, lambda: 0, complianceMPerN });
    }
  }

  // Validate simulation options
  const simOpts = input.simulation;
  if (simOpts !== undefined && (typeof simOpts !== 'object' || simOpts === null)) {
    failConfig('simulation options must be an object', [id]);
  }
  const fixedStepSeconds = simOpts?.fixedStepSeconds === undefined
    ? CLOTH_STEP_SECONDS
    : assertFiniteNumber(simOpts.fixedStepSeconds, 'simulation.fixedStepSeconds', id);
  if (!(fixedStepSeconds > 0 && fixedStepSeconds <= 0.1)) {
    failConfig('simulation.fixedStepSeconds must be in (0, 0.1]', [id]);
  }
  const substeps = simOpts?.substeps === undefined ? CLOTH_SUBSTEPS : simOpts.substeps;
  if (!Number.isInteger(substeps) || substeps < 1 || substeps > CLOTH_LIMITS.maxSubsteps) {
    failConfig(`simulation.substeps must be an integer in [1, ${CLOTH_LIMITS.maxSubsteps}]`, [id]);
  }
  const iterations = simOpts?.iterations === undefined ? CLOTH_ITERATIONS : simOpts.iterations;
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > CLOTH_LIMITS.maxIterations) {
    failConfig(`simulation.iterations must be an integer in [1, ${CLOTH_LIMITS.maxIterations}]`, [id]);
  }
  const gravityMps2 = simOpts?.gravityMps2 === undefined
    ? ([0, -9.81, 0] as const)
    : assertVec3(simOpts.gravityMps2, 'simulation.gravityMps2', id);
  const settleMaxSpeedMps = simOpts?.settleMaxSpeedMps === undefined
    ? 0.02
    : assertFiniteNumber(simOpts.settleMaxSpeedMps, 'simulation.settleMaxSpeedMps', id);
  if (!(settleMaxSpeedMps > 0)) failConfig('simulation.settleMaxSpeedMps must be > 0', [id]);
  const settleRmsSpeedMps = simOpts?.settleRmsSpeedMps === undefined
    ? 0.01
    : assertFiniteNumber(simOpts.settleRmsSpeedMps, 'simulation.settleRmsSpeedMps', id);
  if (!(settleRmsSpeedMps > 0)) failConfig('simulation.settleRmsSpeedMps must be > 0', [id]);

  // Validate pins (hard fixed + soft partial weight)
  const pinInput = input.pins === undefined ? [] : input.pins;
  if (!Array.isArray(pinInput)) failConfig('pins must be an array', [id]);
  const seenPins = new Set<number>();
  const inverseMasses = new Float64Array(nv);
  for (let v = 0; v < nv; v++) inverseMasses[v] = 1 / masses[v];
  const fixedPinIndices: number[] = [];
  const pinAnchors: ClothPinAnchor[] = [];
  const pinRecords: CompiledPinRecord[] = [];

  for (let i = 0; i < pinInput.length; i++) {
    const pin = pinInput[i];
    if (!pin || typeof pin !== 'object') failConfig(`pins[${i}] must be an object`, [id]);
    const vi = pin.vertexIndex;
    if (!Number.isInteger(vi) || vi < 0 || vi >= nv) {
      failConfig(`pins[${i}].vertexIndex = ${String(vi)} is out of range [0, ${nv})`, [id]);
    }
    if (seenPins.has(vi)) failConfig(`duplicate pin for vertexIndex ${vi}`, [id]);
    seenPins.add(vi);

    const weight = pin.weight === undefined ? 1 : assertFiniteNumber(pin.weight, `pins[${i}].weight`, id);
    if (weight < 0 || weight > 1) failConfig(`pins[${i}].weight must be in [0, 1]`, [id]);

    const [tx, ty, tz] = pin.targetM === undefined
      ? [initialPositions[3 * vi], initialPositions[3 * vi + 1], initialPositions[3 * vi + 2]]
      : assertVec3(pin.targetM, `pins[${i}].targetM`, id);

    let explicitPinCompliance: number | undefined;
    if (pin.complianceMPerN !== undefined) {
      explicitPinCompliance = assertFiniteNumber(pin.complianceMPerN, `pins[${i}].complianceMPerN`, id);
      if (explicitPinCompliance < 0) failConfig(`pins[${i}].complianceMPerN must be >= 0`, [id]);
    }

    pinRecords.push({ vertexIndex: vi, weight, targetX: tx, targetY: ty, targetZ: tz });
    if (weight >= 1) {
      inverseMasses[vi] = 0;
      fixedPinIndices.push(vi);
      // Only push an explicit anchor if target differs from initial position (keeps fixed-pin parity bit-exact)
      if (tx !== initialPositions[3 * vi] || ty !== initialPositions[3 * vi + 1] || tz !== initialPositions[3 * vi + 2]) {
        pinAnchors.push({ vertexIndex: vi, weight: 1, targetX: tx, targetY: ty, targetZ: tz, complianceMPerN: 0, lambda: 0 });
      }
    } else if (weight > 0) {
      const complianceMPerN = explicitPinCompliance === undefined
        ? ((1 - weight) / weight) * Math.max(1e-5, stretchComplianceMPerN)
        : explicitPinCompliance;
      pinAnchors.push({ vertexIndex: vi, weight, targetX: tx, targetY: ty, targetZ: tz, complianceMPerN, lambda: 0 });
    }
  }

  // Compile general colliders
  const colliders = compileClothColliders(input.colliders === undefined ? [] : input.colliders);

  assertNumericStability(initialPositions, initialVelocities, id);

  let positions = initialPositions.slice();
  let velocities = initialVelocities.slice();
  let stepIndex = 0;

  const sheet: ClothSheet = {
    positions: positions.slice(),
    restPositions,
    inverseMasses,
    pins: fixedPinIndices,
    pinAnchors: pinAnchors.length > 0 ? pinAnchors : undefined,
    triangles,
    constraints,
    totalMassKg,
  };

  const solverConfig: ClothSolverConfig = {
    dt: fixedStepSeconds / substeps,
    substeps,
    iterations,
    gravityMps2,
    velocityDecayPerSecond,
    stretchComplianceMPerN,
    shearComplianceMPerN,
    bendComplianceMPerN,
    frictionCoefficient,
    colliders,
  };
  const solver = new ClothSolver(solverConfig);

  let diagnostics = computeDiagnostics(
    sheet, positions, velocities, colliders, pinRecords,
    stepIndex, fixedStepSeconds, settleMaxSpeedMps, settleRmsSpeedMps,
  );

  const snapshot = (): GeneralClothState => ({
    id,
    stepIndex,
    elapsedSeconds: stepIndex * fixedStepSeconds,
    positionsM: positions.slice(),
    velocitiesMps: velocities.slice(),
    triangles: triangles.slice(),
    diagnostics: {
      ...diagnostics,
      colliders: diagnostics.colliders.map(c => ({ ...c })),
      uncheckedColliderIds: [...diagnostics.uncheckedColliderIds],
    },
  });

  return {
    id,
    fixedStepSeconds,
    getState: snapshot,
    step(count = 1): GeneralClothState {
      if (!Number.isInteger(count) || count < 0 || count > CLOTH_LIMITS.maxSteps) {
        failConfig(`step count must be an integer in [0, ${CLOTH_LIMITS.maxSteps}]`, [id]);
      }
      if (count === 0) return snapshot();
      if (stepIndex + count > CLOTH_LIMITS.maxSteps) {
        failConfig(`total steps ${stepIndex + count} exceeds limit ${CLOTH_LIMITS.maxSteps}`, [id]);
      }
      const nextPos = positions.slice();
      const nextVel = velocities.slice();
      try {
        for (let s = 0; s < count; s++) {
          solver.step(sheet, nextPos, nextVel);
          assertNumericStability(nextPos, nextVel, id);
        }
      } catch (err) {
        sheet.positions.set(positions);
        throw err;
      }
      positions = nextPos;
      velocities = nextVel;
      sheet.positions.set(positions);
      stepIndex += count;
      diagnostics = computeDiagnostics(
        sheet, positions, velocities, colliders, pinRecords,
        stepIndex, fixedStepSeconds, settleMaxSpeedMps, settleRmsSpeedMps,
      );
      return snapshot();
    },
  };
}

/** Run a generalized cloth simulation for a fixed number of steps and return the final state. */
export function simulateGeneralCloth(input: GeneralClothInput, steps: number): GeneralClothState {
  if (!Number.isInteger(steps) || steps < 0 || steps > CLOTH_LIMITS.maxSteps) {
    failConfig(`steps must be an integer in [0, ${CLOTH_LIMITS.maxSteps}]`);
  }
  const sim = createGeneralClothSimulation(input);
  return steps === 0 ? sim.getState() : sim.step(steps);
}

const nz = (v: number): number => (v === 0 ? 0 : v);
const nzVec3 = (v: Vec3): Vec3 => [nz(v[0]), nz(v[1]), nz(v[2])];
const nzQuat = (q: QuatXYZW): QuatXYZW => [nz(q[0]), nz(q[1]), nz(q[2]), nz(q[3])];

function toPlainNumberArray(arr: Float64Array | Uint32Array | Uint16Array | readonly number[]): number[] {
  const out = new Array<number>(arr.length);
  for (let i = 0; i < arr.length; i++) out[i] = nz(arr[i]);
  return out;
}

function normalizeInputForReplay(input: GeneralClothInput): GeneralClothInput {
  return {
    ...(input.id !== undefined ? { id: input.id } : {}),
    mesh: {
      restPositionsM: toPlainNumberArray(input.mesh.restPositionsM),
      triangles: toPlainNumberArray(input.mesh.triangles),
      ...(input.mesh.initialPositionsM !== undefined ? { initialPositionsM: toPlainNumberArray(input.mesh.initialPositionsM) } : {}),
      ...(input.mesh.initialVelocitiesMps !== undefined ? { initialVelocitiesMps: toPlainNumberArray(input.mesh.initialVelocitiesMps) } : {}),
      ...(input.mesh.constraints !== undefined
        ? {
            constraints: input.mesh.constraints.map(c => ({
              ...c,
              ...(c.restLengthM !== undefined ? { restLengthM: nz(c.restLengthM) } : {}),
              ...(c.complianceMPerN !== undefined ? { complianceMPerN: nz(c.complianceMPerN) } : {}),
            })),
          }
        : {}),
    },
    material: {
      arealDensityKgM2: nz(input.material.arealDensityKgM2),
      stretchComplianceMPerN: nz(input.material.stretchComplianceMPerN),
      ...(input.material.shearComplianceMPerN !== undefined ? { shearComplianceMPerN: nz(input.material.shearComplianceMPerN) } : {}),
      bendComplianceMPerN: nz(input.material.bendComplianceMPerN),
      ...(input.material.velocityDecayPerSecond !== undefined ? { velocityDecayPerSecond: nz(input.material.velocityDecayPerSecond) } : {}),
      ...(input.material.frictionCoefficient !== undefined ? { frictionCoefficient: nz(input.material.frictionCoefficient) } : {}),
    },
    ...(input.pins !== undefined
      ? {
          pins: input.pins.map(p => ({
            ...p,
            ...(p.weight !== undefined ? { weight: nz(p.weight) } : {}),
            ...(p.complianceMPerN !== undefined ? { complianceMPerN: nz(p.complianceMPerN) } : {}),
            ...(p.targetM !== undefined ? { targetM: nzVec3(p.targetM) } : {}),
          })),
        }
      : {}),
    ...(input.colliders !== undefined
      ? {
          colliders: input.colliders.map(c => {
            const base = c.clearanceM !== undefined ? { ...c, clearanceM: nz(c.clearanceM) } : { ...c };
            if (base.kind === 'triangle-mesh') {
              return {
                ...base,
                positionsM: toPlainNumberArray(base.positionsM),
                indices: toPlainNumberArray(base.indices),
              };
            }
            if (base.kind === 'sphere') return { ...base, centerM: nzVec3(base.centerM), radiusM: nz(base.radiusM) };
            if (base.kind === 'box') {
              return {
                ...base,
                centerM: nzVec3(base.centerM),
                halfExtentsM: nzVec3(base.halfExtentsM),
                ...(base.orientationXYZW !== undefined ? { orientationXYZW: nzQuat(base.orientationXYZW) } : {}),
              };
            }
            if (base.kind === 'capsule') {
              return { ...base, startM: nzVec3(base.startM), endM: nzVec3(base.endM), radiusM: nz(base.radiusM) };
            }
            return { ...base, originM: nzVec3(base.originM), normal: nzVec3(base.normal) };
          }),
        }
      : {}),
    ...(input.simulation !== undefined
      ? {
          simulation: {
            ...input.simulation,
            ...(input.simulation.gravityMps2 !== undefined ? { gravityMps2: nzVec3(input.simulation.gravityMps2) } : {}),
          },
        }
      : {}),
  };
}

function computeStateDigest(
  stepIndex: number,
  positions: readonly number[],
  velocities: readonly number[],
  diagnostics: GeneralClothDiagnostics,
): Digest {
  return digest({ stepIndex, positions, velocities, diagnostics });
}

/** Record a deterministic general cloth simulation run with canonical input & state SHA-256 digests. */
export function recordGeneralClothReplay(input: GeneralClothInput, steps: number): GeneralClothReplayRecording {
  const finalState = simulateGeneralCloth(input, steps);
  const normalizedInput = normalizeInputForReplay(input);
  const finalPositionsM = toPlainNumberArray(finalState.positionsM);
  const finalVelocitiesMps = toPlainNumberArray(finalState.velocitiesMps);
  const inputDigest = digest({ input: normalizedInput, steps });
  const stateDigest = computeStateDigest(finalState.stepIndex, finalPositionsM, finalVelocitiesMps, finalState.diagnostics);
  return {
    format: 'barocss-physics-cloth-replay',
    version: 1,
    input: normalizedInput,
    steps,
    inputDigest,
    stateDigest,
    finalPositionsM,
    finalVelocitiesMps,
    finalDiagnostics: finalState.diagnostics,
  };
}

/** Replay a recorded general cloth simulation from scratch and verify bit-exact trajectory & digest parity. */
export function verifyGeneralClothReplay(recording: GeneralClothReplayRecording): GeneralClothReplayVerification {
  if (!recording || typeof recording !== 'object'
    || recording.format !== 'barocss-physics-cloth-replay'
    || recording.version !== 1
    || !Number.isInteger(recording.steps)
    || recording.steps < 0
    || recording.steps > CLOTH_LIMITS.maxSteps
    || typeof recording.inputDigest !== 'string'
    || typeof recording.stateDigest !== 'string'
    || !recording.input || typeof recording.input !== 'object'
    || !recording.finalDiagnostics || typeof recording.finalDiagnostics !== 'object'
    || !Array.isArray(recording.finalPositionsM)
    || !Array.isArray(recording.finalVelocitiesMps)
    || !recording.finalPositionsM.every(v => typeof v === 'number' && Number.isFinite(v))
    || !recording.finalVelocitiesMps.every(v => typeof v === 'number' && Number.isFinite(v))) {
    throw new PhysicsError('INVALID_SNAPSHOT', 'invalid general cloth replay recording', {
      operation: 'restore',
      phase: 'validation',
      domain: 'cloth',
      entityIds: [],
      accepted: null,
    });
  }
  const normalizedInput = normalizeInputForReplay(recording.input);
  const actualInputDigest = digest({ input: normalizedInput, steps: recording.steps });
  const inputDigestMatches = actualInputDigest === recording.inputDigest;

  const replayed = simulateGeneralCloth(recording.input, recording.steps);
  const actualPositions = toPlainNumberArray(replayed.positionsM);
  const actualVelocities = toPlainNumberArray(replayed.velocitiesMps);
  const recordedStateDigest = computeStateDigest(
    recording.finalDiagnostics.stepIndex,
    recording.finalPositionsM,
    recording.finalVelocitiesMps,
    recording.finalDiagnostics,
  );
  const actualStateDigest = computeStateDigest(
    replayed.stepIndex,
    actualPositions,
    actualVelocities,
    replayed.diagnostics,
  );
  const stateDigestMatches = recordedStateDigest === recording.stateDigest
    && actualStateDigest === recording.stateDigest;

  let maxPositionDiffM = 0;
  let maxVelocityDiffMps = 0;
  let firstMismatchIndex: number | null = null;
  const lenMatch = actualPositions.length === recording.finalPositionsM.length
    && actualVelocities.length === recording.finalVelocitiesMps.length;

  if (!lenMatch) {
    firstMismatchIndex = 0;
    maxPositionDiffM = Infinity;
    maxVelocityDiffMps = Infinity;
  } else {
    for (let i = 0; i < actualPositions.length; i++) {
      const a = actualPositions[i], b = recording.finalPositionsM[i];
      if (!Object.is(a, b)) {
        if (firstMismatchIndex === null) firstMismatchIndex = i;
        const diff = Math.abs(a - b);
        if (diff > maxPositionDiffM || !Number.isFinite(diff)) maxPositionDiffM = diff;
      }
    }
    for (let i = 0; i < actualVelocities.length; i++) {
      const a = actualVelocities[i], b = recording.finalVelocitiesMps[i];
      if (!Object.is(a, b)) {
        if (firstMismatchIndex === null) firstMismatchIndex = i;
        const diff = Math.abs(a - b);
        if (diff > maxVelocityDiffMps || !Number.isFinite(diff)) maxVelocityDiffMps = diff;
      }
    }
  }

  return {
    matched: inputDigestMatches && stateDigestMatches && firstMismatchIndex === null && lenMatch,
    inputDigestMatches,
    stateDigestMatches,
    maxPositionDiffM,
    maxVelocityDiffMps,
    firstMismatchIndex,
    expectedStateDigest: recording.stateDigest,
    actualStateDigest,
  };
}
