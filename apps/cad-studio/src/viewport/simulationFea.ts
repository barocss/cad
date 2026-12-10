import {
  pointTriangleDistance2,
  rayHit,
  triangleBvh,
  type TriangleBvh,
} from '@barocss/cad';
import {
  FEA_MATERIALS,
  solveStructuralFea3D,
  type FeaFixedConstraint,
  type FeaMaterialSpec,
  type FeaMesh3D,
  type FeaNodalLoad,
  type FeaSolveResult,
} from '@barocss/cad-cae';
import type {
  SimulationDisplayField,
  SimulationFaceTarget,
  SimulationForceLoad,
  SimulationLoadDirection,
  SimulationStudyDoc,
} from '@barocss/cad-model/doc';
import type { BodyResult, DisplayFace, DisplayMesh, Vec3 } from '@barocss/cad-model/engine';
import type { ScalarMap } from './scalarMaps';
import type { AnalysisTriangleMesh } from './thicknessAnalysis';

export interface StudioSimulationResult {
  readonly ok: true;
  readonly bodyKey: string;
  readonly material: FeaMaterialSpec;
  readonly elementCount: number;
  readonly nodeCount: number;
  readonly solveTimeMs: number;
  readonly fea: FeaSolveResult;
  readonly reactionBalanceErrN: number;
  readonly targetSafetyFactor: number;
  readonly passesTargetSf: boolean;
  readonly fixedNodeCount: number;
  readonly loadedNodeCount: number;
  readonly scalarMaps: ScalarMap[];
  readonly resolvedFaces: {
    readonly fixed: readonly { readonly target: SimulationFaceTarget; readonly face: DisplayFace }[];
    readonly loads: readonly { readonly load: SimulationForceLoad; readonly face: DisplayFace; readonly vectorN: Vec3 }[];
  };
}

export interface StudioSimulationError {
  readonly ok: false;
  readonly message: string;
}

export type StudioSimulationOutcome = StudioSimulationResult | StudioSimulationError;

const PROBE_DIR = new Float64Array([0.813733471206735, 0.488240082724041, 0.315493388482694]);
const RAY_ORIGIN = new Float64Array(3);
const AXIS_LOAD_VECTOR: Readonly<Record<Exclude<SimulationLoadDirection, 'normal'>, Vec3>> = {
  '+x': [1, 0, 0],
  '-x': [-1, 0, 0],
  '+y': [0, 1, 0],
  '-y': [0, -1, 0],
  '+z': [0, 0, 1],
  '-z': [0, 0, -1],
};
const VOXEL_SUB_OFFSETS: readonly [number, number, number][] = [
  [0, 0, 0],
  [-0.28, -0.28, -0.28],
  [0.28, 0.28, -0.28],
  [-0.28, 0.28, 0.28],
  [0.28, -0.28, 0.28],
];
const GRAVITY_Z_M_PER_S2: [number, number, number] = [0, 0, -9.80665];

const ERR_NO_SOLID_BODY: StudioSimulationError = { ok: false, message: 'No solid body is available to simulate.' };
const ERR_NO_FIXED_SUPPORT: StudioSimulationError = { ok: false, message: 'Select at least one B-Rep face as a Fixed Support.' };
const ERR_NO_LOAD_OR_GRAVITY: StudioSimulationError = { ok: false, message: 'Add at least one Force Load or enable Gravity.' };
const ERR_NO_CLOSED_MESH: StudioSimulationError = { ok: false, message: 'Target body has no closed mesh geometry.' };
const ERR_HEX8_MESH_FAILED: StudioSimulationError = { ok: false, message: 'Failed to generate 3D Hex8 FEA mesh from body.' };
const ERR_INSUFFICIENT_FIXED_NODES: StudioSimulationError = { ok: false, message: 'Fixed support faces did not match enough FEA boundary nodes.' };
const ERR_NO_FREE_LOAD_NODES: StudioSimulationError = { ok: false, message: 'Load faces overlap fixed supports or did not match any free FEA nodes.' };

function isPointInsideClosedMesh(bvh: TriangleBvh, x: number, y: number, z: number): boolean {
  let ox = x, oy = y, oz = z;
  let hits = 0;
  for (let step = 0; step < 32; step++) {
    RAY_ORIGIN[0] = ox;
    RAY_ORIGIN[1] = oy;
    RAY_ORIGIN[2] = oz;
    const t = rayHit(bvh, RAY_ORIGIN, PROBE_DIR, 1e-6);
    if (!Number.isFinite(t)) break;
    hits++;
    ox += PROBE_DIR[0] * (t + 1e-4);
    oy += PROBE_DIR[1] * (t + 1e-4);
    oz += PROBE_DIR[2] * (t + 1e-4);
  }
  return (hits & 1) === 1;
}

/** Resolve a saved SimulationFaceTarget onto a live DisplayFace by persistent name, then centroid proximity fallback. */
export function resolveSimulationFace(body: BodyResult, target: SimulationFaceTarget): DisplayFace | null {
  const byName = body.mesh.faces.find(f => f.name === target.face);
  if (byName) return byName;
  if (!target.centroid || !body.mesh.faces.length) return null;
  let best: DisplayFace | null = null;
  let bestD2 = Infinity;
  for (const face of body.mesh.faces) {
    const dx = face.centroid[0] - target.centroid[0];
    const dy = face.centroid[1] - target.centroid[1];
    const dz = face.centroid[2] - target.centroid[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = face;
    }
  }
  return best;
}

export function loadDirectionVector(direction: SimulationLoadDirection, faceNormal: Vec3): Vec3 {
  if (direction !== 'normal') return AXIS_LOAD_VECTOR[direction];
  const len = Math.hypot(faceNormal[0], faceNormal[1], faceNormal[2]);
  if (len <= 1e-9) return AXIS_LOAD_VECTOR['-z'];
  // Pressing inward onto the picked face (-normal) matches standard structural pressure/force intuition.
  return [-faceNormal[0] / len, -faceNormal[1] / len, -faceNormal[2] / len];
}

/** Auto-detects a clean cantilever study (min-X fixed face + max-X/top downward force) on any live B-Rep body. */
export function buildAutoCantileverStudy(
  bodies: readonly BodyResult[],
  existing?: SimulationStudyDoc,
): SimulationStudyDoc | null {
  const body = bodies.find(b => b.mesh.indices.length > 0 && b.mesh.faces.length >= 2);
  if (!body) return null;
  const allFaces = body.mesh.faces;
  // Prefer outer/structural faces over small internal bolt-hole walls so thin annular
  // housings never get pinned only on tiny cylindrical hole faces.
  const nonHoleFaces = allFaces.filter(f => !/\.hole\d*\.|^hole\d*\./i.test(f.name));
  const faces = nonHoleFaces.length >= 2 ? nonHoleFaces : allFaces;

  const spanX = Math.max(1e-3, body.mesh.bounds.max[0] - body.mesh.bounds.min[0]);
  let fixedFace = faces[0];
  let loadFace = faces[faces.length - 1];
  let minX = Infinity;
  let maxX = -Infinity;
  for (const f of faces) {
    if (f.centroid[0] < minX) {
      minX = f.centroid[0];
      fixedFace = f;
    }
    if (f.centroid[0] > maxX) {
      maxX = f.centroid[0];
      loadFace = f;
    }
  }
  // Axisymmetric / annular parts (e.g. ring housings, flanges) share X centroid across
  // concentric faces: fall back to opposing Z faces (bottom base fixed, top rim loaded).
  if (loadFace.index === fixedFace.index || maxX - minX < spanX * 0.1) {
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const f of faces) {
      if (f.centroid[2] < minZ) {
        minZ = f.centroid[2];
        fixedFace = f;
      }
      if (f.centroid[2] > maxZ) {
        maxZ = f.centroid[2];
        loadFace = f;
      }
    }
  }
  if (loadFace.index === fixedFace.index) {
    loadFace = faces.find(f => f.index !== fixedFace.index) ?? fixedFace;
  }
  return {
    version: 1,
    material: existing?.material ?? 'aluminum-6061',
    fixedFaces: [{
      bodyKey: body.key,
      face: fixedFace.name,
      centroid: [...fixedFace.centroid] as [number, number, number],
      normal: [...fixedFace.normal] as [number, number, number],
    }],
    loads: [{
      id: 'load-1',
      target: {
        bodyKey: body.key,
        face: loadFace.name,
        centroid: [...loadFace.centroid] as [number, number, number],
        normal: [...loadFace.normal] as [number, number, number],
      },
      magnitudeN: 250,
      direction: '-z',
    }],
    gravity: existing?.gravity ?? false,
    targetSafetyFactor: existing?.targetSafetyFactor ?? 2.0,
    displayField: existing?.displayField ?? 'vonMises',
    meshDivisions: existing?.meshDivisions ?? 10,
  };
}

interface VoxelFeaGrid {
  readonly mesh: FeaMesh3D;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly min: Vec3;
  readonly max: Vec3;
  readonly dx: number;
  readonly dy: number;
  readonly dz: number;
  /** Compact node index per grid vertex `(iz*(ny+1) + iy)*(nx+1) + ix`, or -1 if unused. */
  readonly gridToNode: Int32Array;
}

function buildVoxelHexMeshFromDisplay(mesh: DisplayMesh, maxAxisDivisions: number): VoxelFeaGrid | null {
  const bMin = mesh.bounds.min;
  const bMax = mesh.bounds.max;
  const sx = Math.max(1e-3, bMax[0] - bMin[0]);
  const sy = Math.max(1e-3, bMax[1] - bMin[1]);
  const sz = Math.max(1e-3, bMax[2] - bMin[2]);
  const maxSpan = Math.max(sx, sy, sz);
  const clampedMax = Math.max(4, Math.min(20, Math.round(maxAxisDivisions)));
  const nx = Math.max(2, Math.min(clampedMax, Math.round((sx / maxSpan) * clampedMax)));
  const ny = Math.max(2, Math.min(clampedMax, Math.round((sy / maxSpan) * clampedMax)));
  const nz = Math.max(2, Math.min(clampedMax, Math.round((sz / maxSpan) * clampedMax)));

  const dx = sx / nx;
  const dy = sy / ny;
  const dz = sz / nz;
  const bvh = triangleBvh(mesh.positions, mesh.indices);

  const cellCount = nx * ny * nz;
  const active = new Uint8Array(cellCount);
  const cellIdx = (ix: number, iy: number, iz: number) => (iz * ny + iy) * nx + ix;
  let activeCount = 0;

  for (let iz = 0; iz < nz; iz++) {
    const cz = bMin[2] + (iz + 0.5) * dz;
    for (let iy = 0; iy < ny; iy++) {
      const cy = bMin[1] + (iy + 0.5) * dy;
      for (let ix = 0; ix < nx; ix++) {
        const cx = bMin[0] + (ix + 0.5) * dx;
        let inside = false;
        for (let s = 0; s < VOXEL_SUB_OFFSETS.length; s++) {
          const [ox, oy, oz] = VOXEL_SUB_OFFSETS[s];
          if (isPointInsideClosedMesh(bvh, cx + ox * dx, cy + oy * dy, cz + oz * dz)) {
            inside = true;
            break;
          }
        }
        if (inside) {
          active[cellIdx(ix, iy, iz)] = 1;
          activeCount++;
        }
      }
    }
  }

  // Fallback for open/thin shells where center ray parity missed: fill full bounding grid.
  if (activeCount < 2) {
    active.fill(1);
    activeCount = cellCount;
  } else {
    // Keep only the largest 6-connected solid voxel component so the stiffness matrix is non-singular.
    const visited = new Uint8Array(cellCount);
    let bestComp: number[] = [];
    const queue = new Int32Array(cellCount);
    for (let start = 0; start < cellCount; start++) {
      if (!active[start] || visited[start]) continue;
      let head = 0, tail = 0;
      queue[tail++] = start;
      visited[start] = 1;
      const comp: number[] = [];
      while (head < tail) {
        const cur = queue[head++];
        comp.push(cur);
        const ix = cur % nx;
        const iy = Math.floor(cur / nx) % ny;
        const iz = Math.floor(cur / (nx * ny));
        const neighbors = [
          ix > 0 ? cur - 1 : -1,
          ix + 1 < nx ? cur + 1 : -1,
          iy > 0 ? cur - nx : -1,
          iy + 1 < ny ? cur + nx : -1,
          iz > 0 ? cur - nx * ny : -1,
          iz + 1 < nz ? cur + nx * ny : -1,
        ];
        for (const nb of neighbors) {
          if (nb >= 0 && active[nb] && !visited[nb]) {
            visited[nb] = 1;
            queue[tail++] = nb;
          }
        }
      }
      if (comp.length > bestComp.length) bestComp = comp;
    }
    active.fill(0);
    for (const c of bestComp) active[c] = 1;
    activeCount = bestComp.length;
  }

  const vx = nx + 1, vy = ny + 1, vz = nz + 1;
  const gridToNode = new Int32Array(vx * vy * vz).fill(-1);
  const gIdx = (ix: number, iy: number, iz: number) => (iz * vy + iy) * vx + ix;
  const nodeCoords: number[] = [];
  const elements = new Uint32Array(activeCount * 8);

  const ensureNode = (ix: number, iy: number, iz: number): number => {
    const g = gIdx(ix, iy, iz);
    let ni = gridToNode[g];
    if (ni < 0) {
      ni = nodeCoords.length / 3;
      gridToNode[g] = ni;
      nodeCoords.push(bMin[0] + ix * dx, bMin[1] + iy * dy, bMin[2] + iz * dz);
    }
    return ni;
  };

  let e = 0;
  for (let iz = 0; iz < nz; iz++) {
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        if (!active[cellIdx(ix, iy, iz)]) continue;
        const off = e * 8;
        elements[off] = ensureNode(ix, iy, iz);
        elements[off + 1] = ensureNode(ix + 1, iy, iz);
        elements[off + 2] = ensureNode(ix + 1, iy + 1, iz);
        elements[off + 3] = ensureNode(ix, iy + 1, iz);
        elements[off + 4] = ensureNode(ix, iy, iz + 1);
        elements[off + 5] = ensureNode(ix + 1, iy, iz + 1);
        elements[off + 6] = ensureNode(ix + 1, iy + 1, iz + 1);
        elements[off + 7] = ensureNode(ix, iy + 1, iz + 1);
        e++;
      }
    }
  }

  return {
    mesh: {
      elementKind: 'hex8',
      nodes: Float64Array.from(nodeCoords),
      elements,
      nodeCount: nodeCoords.length / 3,
      elementCount: e,
    },
    nx, ny, nz,
    min: [...bMin] as Vec3,
    max: [...bMax] as Vec3,
    dx, dy, dz,
    gridToNode,
  };
}

/** Collects active FEA mesh nodes touching the triangles of a specific DisplayFace. */
function selectFeaNodesForFace(
  grid: VoxelFeaGrid,
  display: DisplayMesh,
  faceIndex: number,
): number[] {
  const faceTris: number[] = [];
  const triCount = display.indices.length / 3;
  for (let t = 0; t < triCount; t++) {
    const v0 = display.indices[t * 3];
    if (Math.round(display.faceOfVertex[v0]) === faceIndex) faceTris.push(t);
  }
  if (!faceTris.length) return [];

  const cellDiag = Math.hypot(grid.dx, grid.dy, grid.dz);
  const tol2 = Math.pow(cellDiag * 0.65, 2);
  const pos = display.positions;
  const idx = display.indices;
  const nodes = grid.mesh.nodes;
  const picked: number[] = [];
  let closestNode = -1;
  let closestD2 = Infinity;

  for (let ni = 0; ni < grid.mesh.nodeCount; ni++) {
    const x = nodes[ni * 3], y = nodes[ni * 3 + 1], z = nodes[ni * 3 + 2];
    let minD2 = Infinity;
    for (let k = 0; k < faceTris.length; k++) {
      const d2 = pointTriangleDistance2(pos, idx, faceTris[k], x, y, z);
      if (d2 < minD2) minD2 = d2;
    }
    if (minD2 < closestD2) {
      closestD2 = minD2;
      closestNode = ni;
    }
    if (minD2 <= tol2) picked.push(ni);
  }

  if (picked.length < 3 && closestNode >= 0) {
    // Ensure at least 3 non-collinear nodes on thin/small faces so rigid-body modes are eliminated.
    const ranked: { ni: number; d2: number }[] = [];
    for (let ni = 0; ni < grid.mesh.nodeCount; ni++) {
      const x = nodes[ni * 3], y = nodes[ni * 3 + 1], z = nodes[ni * 3 + 2];
      let minD2 = Infinity;
      for (let k = 0; k < faceTris.length; k++) {
        const d2 = pointTriangleDistance2(pos, idx, faceTris[k], x, y, z);
        if (d2 < minD2) minD2 = d2;
      }
      ranked.push({ ni, d2: minD2 });
    }
    ranked.sort((a, b) => a.d2 - b.d2);
    return ranked.slice(0, Math.min(4, ranked.length)).map(r => r.ni);
  }
  return picked;
}

/** Subdivides coarse display triangles so planar CAD faces render smooth FEA stress gradients. */
function buildRefinedDisplayMesh(mesh: DisplayMesh, targetEdgeMM: number): AnalysisTriangleMesh {
  const pos: number[] = [];
  const nrm: number[] = [];
  const faces: number[] = [];
  const indices: number[] = [];
  const maxEdge2 = targetEdgeMM * targetEdgeMM;
  const maxTris = 8_000;

  const pushTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    nx: number, ny: number, nz: number,
    faceId: number,
    depth: number,
  ) => {
    const ab2 = (bx - ax) ** 2 + (by - ay) ** 2 + (bz - az) ** 2;
    const bc2 = (cx - bx) ** 2 + (cy - by) ** 2 + (cz - bz) ** 2;
    const ca2 = (ax - cx) ** 2 + (ay - cy) ** 2 + (az - cz) ** 2;
    if (depth < 4 && Math.max(ab2, bc2, ca2) > maxEdge2 && indices.length / 3 < maxTris) {
      const mabx = 0.5 * (ax + bx), maby = 0.5 * (ay + by), mabz = 0.5 * (az + bz);
      const mbcx = 0.5 * (bx + cx), mbcy = 0.5 * (by + cy), mbcz = 0.5 * (bz + cz);
      const mcax = 0.5 * (cx + ax), mcay = 0.5 * (cy + ay), mcaz = 0.5 * (cz + az);
      pushTri(ax, ay, az, mabx, maby, mabz, mcax, mcay, mcaz, nx, ny, nz, faceId, depth + 1);
      pushTri(mabx, maby, mabz, bx, by, bz, mbcx, mbcy, mbcz, nx, ny, nz, faceId, depth + 1);
      pushTri(mcax, mcay, mcaz, mbcx, mbcy, mbcz, cx, cy, cz, nx, ny, nz, faceId, depth + 1);
      pushTri(mabx, maby, mabz, mbcx, mbcy, mbcz, mcax, mcay, mcaz, nx, ny, nz, faceId, depth + 1);
      return;
    }
    const base = pos.length / 3;
    pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    nrm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    indices.push(base, base + 1, base + 2);
    faces.push(faceId);
  };

  const triCount = mesh.indices.length / 3;
  for (let t = 0; t < triCount; t++) {
    const ia = mesh.indices[t * 3], ib = mesh.indices[t * 3 + 1], ic = mesh.indices[t * 3 + 2];
    const ax = mesh.positions[ia * 3], ay = mesh.positions[ia * 3 + 1], az = mesh.positions[ia * 3 + 2];
    const bx = mesh.positions[ib * 3], by = mesh.positions[ib * 3 + 1], bz = mesh.positions[ib * 3 + 2];
    const cx = mesh.positions[ic * 3], cy = mesh.positions[ic * 3 + 1], cz = mesh.positions[ic * 3 + 2];
    const nx = mesh.normals[ia * 3], ny = mesh.normals[ia * 3 + 1], nz = mesh.normals[ia * 3 + 2];
    const faceId = Math.round(mesh.faceOfVertex[ia]);
    pushTri(ax, ay, az, bx, by, bz, cx, cy, cz, nx, ny, nz, faceId, 0);
  }

  return {
    positions: Float32Array.from(pos),
    normals: Float32Array.from(nrm),
    indices: Uint32Array.from(indices),
    faces: Uint32Array.from(faces),
  };
}

function sampleNodalFieldTrilinear(
  grid: VoxelFeaGrid,
  nodalField: Float64Array,
  x: number,
  y: number,
  z: number,
): number {
  const ux = Math.max(0, Math.min(grid.nx - 1e-6, (x - grid.min[0]) / grid.dx));
  const uy = Math.max(0, Math.min(grid.ny - 1e-6, (y - grid.min[1]) / grid.dy));
  const uz = Math.max(0, Math.min(grid.nz - 1e-6, (z - grid.min[2]) / grid.dz));
  const ix = Math.floor(ux), iy = Math.floor(uy), iz = Math.floor(uz);
  const tx = ux - ix, ty = uy - iy, tz = uz - iz;
  const vx = grid.nx + 1, vy = grid.ny + 1;
  const gIdx = (gx: number, gy: number, gz: number) => (gz * vy + gy) * vx + gx;

  let sum = 0;
  let wSum = 0;
  for (let dz = 0; dz <= 1; dz++) {
    const wz = dz ? tz : 1 - tz;
    for (let dy = 0; dy <= 1; dy++) {
      const wy = dy ? ty : 1 - ty;
      for (let dx = 0; dx <= 1; dx++) {
        const wx = dx ? tx : 1 - tx;
        const ni = grid.gridToNode[gIdx(ix + dx, iy + dy, iz + dz)];
        if (ni >= 0) {
          const w = wx * wy * wz;
          sum += nodalField[ni] * w;
          wSum += w;
        }
      }
    }
  }
  if (wSum > 1e-9) return sum / wSum;
  // Nearest active FEA node fallback for surface points right outside a voxel corner.
  let bestVal = 0;
  let bestD2 = Infinity;
  const nodes = grid.mesh.nodes;
  for (let ni = 0; ni < grid.mesh.nodeCount; ni++) {
    const dx = nodes[ni * 3] - x;
    const dy = nodes[ni * 3 + 1] - y;
    const dz = nodes[ni * 3 + 2] - z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestVal = nodalField[ni];
    }
  }
  return bestVal;
}

export function buildSimulationScalarMap(
  bodyKey: string,
  refined: AnalysisTriangleMesh,
  grid: VoxelFeaGrid,
  fea: FeaSolveResult,
  material: FeaMaterialSpec,
  field: SimulationDisplayField,
  targetSf: number,
): ScalarMap {
  const triCount = refined.indices.length / 3;
  const values = new Float32Array(triCount);
  const nodalSource = field === 'displacement' ? fea.displacementMagnitudesMM : fea.nodalVonMisesMPa;

  let maxVal = 0;
  for (let t = 0; t < triCount; t++) {
    const ia = refined.indices[t * 3], ib = refined.indices[t * 3 + 1], ic = refined.indices[t * 3 + 2];
    const cx = (refined.positions[ia * 3] + refined.positions[ib * 3] + refined.positions[ic * 3]) / 3;
    const cy = (refined.positions[ia * 3 + 1] + refined.positions[ib * 3 + 1] + refined.positions[ic * 3 + 1]) / 3;
    const cz = (refined.positions[ia * 3 + 2] + refined.positions[ib * 3 + 2] + refined.positions[ic * 3 + 2]) / 3;
    const raw = sampleNodalFieldTrilinear(grid, nodalSource, cx, cy, cz);
    if (field === 'safetyFactor') {
      const sf = raw > 1e-6 ? Math.min(10, material.yieldStrengthMPa / raw) : 10;
      values[t] = sf;
    } else {
      values[t] = raw;
      if (raw > maxVal) maxVal = raw;
    }
  }

  if (field === 'safetyFactor') {
    const hi = Math.max(4, Math.min(10, targetSf * 3));
    const eps = 1e-4;
    return {
      body: bodyKey,
      per: 'triangle',
      values,
      mesh: refined,
      unit: 'SF',
      range: [0, hi],
      thresholds: [
        { value: 1.0, label: 'yield (SF 1.0)' },
        { value: targetSf, label: `target (SF ${targetSf.toFixed(1)})` },
      ],
      legend: {
        title: 'Safety Factor (Yield / Von Mises)',
        stops: [
          [0, '#b91c1c'],
          [Math.min(1.0, targetSf), '#ef4444'],
          [Math.min(targetSf, hi - eps), '#f59e0b'],
          [Math.min(targetSf + eps, hi), '#22c55e'],
          [hi, '#0ea5e9'],
        ],
      },
      below: '#b91c1c',
      above: '#0ea5e9',
      missing: '#64748b',
    };
  }

  const solverPeak = field === 'displacement' ? fea.maxDisplacementMM : fea.maxVonMisesMPa;
  const hi = Math.max(field === 'displacement' ? 1e-4 : 1e-2, maxVal, Number.isFinite(solverPeak) ? solverPeak : 0);
  const stops: [number, string][] = [
    [0, '#1d4ed8'],
    [hi * 0.25, '#06b6d4'],
    [hi * 0.5, '#22c55e'],
    [hi * 0.75, '#facc15'],
    [hi, '#dc2626'],
  ];

  if (field === 'displacement') {
    return {
      body: bodyKey,
      per: 'triangle',
      values,
      mesh: refined,
      unit: 'mm',
      range: [0, hi],
      thresholds: [{ value: fea.maxDisplacementMM, label: `max (${fea.maxDisplacementMM.toFixed(4)} mm)` }],
      legend: { title: 'Total Displacement Magnitude', stops },
      above: '#dc2626',
      missing: '#64748b',
    };
  }

  return {
    body: bodyKey,
    per: 'triangle',
    values,
    mesh: refined,
    unit: 'MPa',
    range: [0, hi],
    thresholds: material.yieldStrengthMPa <= hi
      ? [{ value: material.yieldStrengthMPa, label: `yield (${material.yieldStrengthMPa} MPa)` }]
      : [{ value: Math.min(hi, fea.maxVonMisesMPa), label: `peak (${fea.maxVonMisesMPa.toFixed(1)} MPa)` }],
    legend: { title: `Von Mises Stress · ${material.name}`, stops },
    above: '#991b1b',
    missing: '#64748b',
  };
}

/**
 * Solves a persisted `SimulationStudyDoc` directly on the user's live B-Rep `BodyResult[]`
 * and produces a smooth 3D WebGPU `ScalarMap[]` ready for `Viewport` + `MapLegend`.
 */
export function solveStudioSimulation(
  bodies: readonly BodyResult[],
  study: SimulationStudyDoc,
): StudioSimulationOutcome {
  if (!bodies.length) return ERR_NO_SOLID_BODY;
  if (!study.fixedFaces.length) return ERR_NO_FIXED_SUPPORT;
  if (!study.loads.length && !study.gravity) return ERR_NO_LOAD_OR_GRAVITY;

  const targetBodyKey = study.fixedFaces[0].bodyKey;
  const body = bodies.find(b => b.key === targetBodyKey) ?? bodies.find(b => b.mesh.indices.length > 0);
  if (!body || !body.mesh.indices.length) return ERR_NO_CLOSED_MESH;

  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const material = FEA_MATERIALS[study.material];
  const grid = buildVoxelHexMeshFromDisplay(body.mesh, study.meshDivisions ?? 10);
  if (!grid || grid.mesh.elementCount < 1) return ERR_HEX8_MESH_FAILED;

  const fixedNodeSet = new Set<number>();
  const resolvedFixed: { target: SimulationFaceTarget; face: DisplayFace }[] = [];
  for (const target of study.fixedFaces) {
    const face = resolveSimulationFace(body, target);
    if (!face) continue;
    resolvedFixed.push({ target, face });
    for (const ni of selectFeaNodesForFace(grid, body.mesh, face.index)) fixedNodeSet.add(ni);
  }
  if (fixedNodeSet.size < 3) return ERR_INSUFFICIENT_FIXED_NODES;

  const constraints: FeaFixedConstraint[] = [...fixedNodeSet].map(nodeIndex => ({
    nodeIndex,
    fixX: true,
    fixY: true,
    fixZ: true,
  }));

  const loads: FeaNodalLoad[] = [];
  const resolvedLoads: { load: SimulationForceLoad; face: DisplayFace; vectorN: Vec3 }[] = [];
  let loadedNodeCount = 0;
  for (const load of study.loads) {
    const face = resolveSimulationFace(body, load.target);
    if (!face) continue;
    const dir = loadDirectionVector(load.direction, face.normal);
    const totalVec: Vec3 = [dir[0] * load.magnitudeN, dir[1] * load.magnitudeN, dir[2] * load.magnitudeN];
    resolvedLoads.push({ load, face, vectorN: totalVec });
    const faceNodes = selectFeaNodesForFace(grid, body.mesh, face.index).filter(ni => !fixedNodeSet.has(ni));
    if (!faceNodes.length) continue;
    loadedNodeCount += faceNodes.length;
    const perNode: Vec3 = [totalVec[0] / faceNodes.length, totalVec[1] / faceNodes.length, totalVec[2] / faceNodes.length];
    for (const nodeIndex of faceNodes) loads.push({ nodeIndex, forceN: perNode });
  }

  if (!loads.length && !study.gravity) return ERR_NO_FREE_LOAD_NODES;

  const fea = solveStructuralFea3D({
    mesh: grid.mesh,
    material,
    constraints,
    loads,
    gravityMPerS2: study.gravity ? GRAVITY_Z_M_PER_S2 : undefined,
    formulation: 'sri',
    tolerance: 1e-6,
    maxIterations: 2500,
  });

  const diag = Math.hypot(grid.max[0] - grid.min[0], grid.max[1] - grid.min[1], grid.max[2] - grid.min[2]);
  const refined = buildRefinedDisplayMesh(body.mesh, Math.max(1.5, diag / 14));
  const targetSafetyFactor = study.targetSafetyFactor ?? 2.0;
  const displayField = study.displayField ?? 'vonMises';
  const map = buildSimulationScalarMap(body.key, refined, grid, fea, material, displayField, targetSafetyFactor);

  const rx = fea.totalAppliedForceN[0] + fea.totalReactionForceN[0];
  const ry = fea.totalAppliedForceN[1] + fea.totalReactionForceN[1];
  const rz = fea.totalAppliedForceN[2] + fea.totalReactionForceN[2];
  const reactionBalanceErrN = Number(Math.hypot(rx, ry, rz).toFixed(3));
  const solveTimeMs = Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0).toFixed(1));

  return {
    ok: true,
    bodyKey: body.key,
    material,
    elementCount: grid.mesh.elementCount,
    nodeCount: grid.mesh.nodeCount,
    solveTimeMs,
    fea,
    reactionBalanceErrN,
    targetSafetyFactor,
    passesTargetSf: fea.minSafetyFactor >= targetSafetyFactor,
    fixedNodeCount: fixedNodeSet.size,
    loadedNodeCount,
    scalarMaps: [map],
    resolvedFaces: { fixed: resolvedFixed, loads: resolvedLoads },
  };
}
