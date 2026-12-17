export type Vec3 = readonly [number, number, number];
export type Axis3 = 'x' | 'y' | 'z';

export interface VoxelGridDims {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
}

export interface PreservedCylinderShape {
  readonly type: 'cylinder';
  readonly center: Vec3;
  readonly radius: number;
  readonly height: number;
  readonly axis: Axis3;
}

export interface PreservedBoxShape {
  readonly type: 'box';
  readonly min: Vec3;
  readonly max: Vec3;
}

export type PreservedRegionShape = PreservedCylinderShape | PreservedBoxShape;

export interface PreservedRegion {
  readonly id: string;
  readonly kind: 'keep-in' | 'keep-out';
  readonly shape: PreservedRegionShape;
}

export interface TopologyOptimizationInput {
  readonly dims: VoxelGridDims;
  readonly voxelSizeMm: number;
  readonly originMm?: Vec3;
  readonly targetVolumeFraction: number;
  readonly penalization?: number;
  readonly filterRadiusVoxels?: number;
  readonly iterations?: number;
  readonly minDensity?: number;
  readonly preservedRegions?: readonly PreservedRegion[];
  readonly sensitivityField?: readonly number[];
  readonly buildAxis?: Axis3;
  readonly maxOverhangDeg?: number;
  readonly solidThreshold?: number;
}

export interface TopologyOptimizationResult {
  readonly dims: VoxelGridDims;
  readonly voxelSizeMm: number;
  readonly originMm: Vec3;
  readonly densities: readonly number[];
  readonly preservedMask: readonly number[];
  readonly achievedVolumeFraction: number;
  readonly preservedSolidCount: number;
  readonly preservedVoidCount: number;
  readonly solidVoxelCount: number;
  readonly overhangViolations: number;
  readonly overhangViolationIndices: readonly number[];
  readonly iterationsRun: number;
}

function assertPositiveInt(value: number, label: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive integer`);
  }
}

export function voxelIndex(x: number, y: number, z: number, dims: VoxelGridDims): number {
  return x + y * dims.nx + z * dims.nx * dims.ny;
}

export function voxelCenterMm(
  x: number,
  y: number,
  z: number,
  voxelSizeMm: number,
  originMm: Vec3 = [0, 0, 0],
): Vec3 {
  return [
    originMm[0] + (x + 0.5) * voxelSizeMm,
    originMm[1] + (y + 0.5) * voxelSizeMm,
    originMm[2] + (z + 0.5) * voxelSizeMm,
  ];
}

function isInsideShape(point: Vec3, shape: PreservedRegionShape): boolean {
  if (shape.type === 'box') {
    return (
      point[0] >= shape.min[0] &&
      point[0] <= shape.max[0] &&
      point[1] >= shape.min[1] &&
      point[1] <= shape.max[1] &&
      point[2] >= shape.min[2] &&
      point[2] <= shape.max[2]
    );
  }

  const dx = point[0] - shape.center[0];
  const dy = point[1] - shape.center[1];
  const dz = point[2] - shape.center[2];
  const halfH = shape.height * 0.5;
  const r2 = shape.radius * shape.radius;

  if (shape.axis === 'x') {
    return Math.abs(dx) <= halfH && dy * dy + dz * dz <= r2;
  }
  if (shape.axis === 'y') {
    return Math.abs(dy) <= halfH && dx * dx + dz * dz <= r2;
  }
  return Math.abs(dz) <= halfH && dx * dx + dy * dy <= r2;
}

export function buildPreservedMask(
  dims: VoxelGridDims,
  voxelSizeMm: number,
  originMm: Vec3,
  regions: readonly PreservedRegion[],
): number[] {
  const total = dims.nx * dims.ny * dims.nz;
  const mask = new Array<number>(total).fill(0);
  if (regions.length === 0) return mask;

  for (let z = 0; z < dims.nz; z++) {
    for (let y = 0; y < dims.ny; y++) {
      for (let x = 0; x < dims.nx; x++) {
        const pt = voxelCenterMm(x, y, z, voxelSizeMm, originMm);
        const idx = voxelIndex(x, y, z, dims);
        let value = 0;
        for (const region of regions) {
          if (isInsideShape(pt, region.shape)) {
            if (region.kind === 'keep-out') {
              value = -1;
              break;
            }
            value = 1;
          }
        }
        mask[idx] = value;
      }
    }
  }

  return mask;
}

function smoothField(
  field: readonly number[],
  dims: VoxelGridDims,
  radiusVoxels: number,
): number[] {
  const total = dims.nx * dims.ny * dims.nz;
  if (radiusVoxels <= 0) return field.slice();

  const r = Math.ceil(radiusVoxels);
  const out = new Array<number>(total).fill(0);

  for (let z = 0; z < dims.nz; z++) {
    const zMin = Math.max(0, z - r);
    const zMax = Math.min(dims.nz - 1, z + r);
    for (let y = 0; y < dims.ny; y++) {
      const yMin = Math.max(0, y - r);
      const yMax = Math.min(dims.ny - 1, y + r);
      for (let x = 0; x < dims.nx; x++) {
        const xMin = Math.max(0, x - r);
        const xMax = Math.min(dims.nx - 1, x + r);
        let wSum = 0;
        let vSum = 0;
        for (let nz = zMin; nz <= zMax; nz++) {
          const dz = nz - z;
          for (let ny = yMin; ny <= yMax; ny++) {
            const dy = ny - y;
            for (let nx = xMin; nx <= xMax; nx++) {
              const dx = nx - x;
              const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
              if (dist < radiusVoxels) {
                const w = radiusVoxels - dist;
                wSum += w;
                vSum += w * field[voxelIndex(nx, ny, nz, dims)];
              }
            }
          }
        }
        const idx = voxelIndex(x, y, z, dims);
        out[idx] = wSum > 0 ? vSum / wSum : field[idx];
      }
    }
  }

  return out;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function mean(arr: readonly number[]): number {
  if (arr.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < arr.length; i++) sum += arr[i];
  return sum / arr.length;
}

function projectToTargetVolume(
  candidates: readonly number[],
  preservedMask: readonly number[],
  targetVolumeFraction: number,
  minDensity: number,
): number[] {
  const total = candidates.length;
  const targetSum = targetVolumeFraction * total;
  let fixedSolid = 0;
  const designIndices: number[] = [];

  for (let i = 0; i < total; i++) {
    if (preservedMask[i] === 1) fixedSolid += 1;
    else if (preservedMask[i] === 0) designIndices.push(i);
  }

  const out = new Array<number>(total);
  for (let i = 0; i < total; i++) {
    if (preservedMask[i] === 1) out[i] = 1;
    else if (preservedMask[i] === -1) out[i] = 0;
    else out[i] = clamp(candidates[i], minDensity, 1);
  }

  if (designIndices.length === 0) return out;

  const desiredDesignSum = clamp(
    targetSum - fixedSolid,
    designIndices.length * minDensity,
    designIndices.length,
  );

  let lo = 0;
  let hi = 1e6;
  for (let step = 0; step < 36; step++) {
    const mid = (lo + hi) * 0.5;
    let s = 0;
    for (let k = 0; k < designIndices.length; k++) {
      const idx = designIndices[k];
      s += clamp(candidates[idx] / Math.max(mid, 1e-12), minDensity, 1);
    }
    if (s > desiredDesignSum) lo = mid;
    else hi = mid;
  }

  const lambda = (lo + hi) * 0.5;
  for (let k = 0; k < designIndices.length; k++) {
    const idx = designIndices[k];
    out[idx] = clamp(candidates[idx] / Math.max(lambda, 1e-12), minDensity, 1);
  }

  return out;
}

export function checkOverhangViolations(
  densities: readonly number[],
  dims: VoxelGridDims,
  buildAxis: Axis3 = 'z',
  maxOverhangDeg = 45,
  solidThreshold = 0.5,
): number[] {
  const maxSlope = Math.tan((clamp(maxOverhangDeg, 0, 89) * Math.PI) / 180);
  const lateralRadius = Math.max(1, Math.floor(maxSlope + 1e-6));
  const violations: number[] = [];

  for (let z = 0; z < dims.nz; z++) {
    for (let y = 0; y < dims.ny; y++) {
      for (let x = 0; x < dims.nx; x++) {
        const idx = voxelIndex(x, y, z, dims);
        if (densities[idx] < solidThreshold) continue;

        const layer = buildAxis === 'x' ? x : buildAxis === 'y' ? y : z;
        if (layer === 0) continue;

        let supported = false;
        for (let da = -lateralRadius; da <= lateralRadius && !supported; da++) {
          for (let db = -lateralRadius; db <= lateralRadius && !supported; db++) {
            const sx = buildAxis === 'x' ? x - 1 : x + da;
            const sy = buildAxis === 'y' ? y - 1 : buildAxis === 'x' ? y + da : y + db;
            const sz = buildAxis === 'z' ? z - 1 : z + db;
            if (sx < 0 || sx >= dims.nx || sy < 0 || sy >= dims.ny || sz < 0 || sz >= dims.nz) {
              continue;
            }
            if (densities[voxelIndex(sx, sy, sz, dims)] >= solidThreshold) {
              supported = true;
            }
          }
        }

        if (!supported) violations.push(idx);
      }
    }
  }

  return violations;
}

export function runTopologyOptimization(
  input: TopologyOptimizationInput,
): TopologyOptimizationResult {
  const { dims, voxelSizeMm, targetVolumeFraction } = input;
  assertPositiveInt(dims.nx, 'dims.nx');
  assertPositiveInt(dims.ny, 'dims.ny');
  assertPositiveInt(dims.nz, 'dims.nz');
  if (!Number.isFinite(voxelSizeMm) || voxelSizeMm <= 0) {
    throw new Error('voxelSizeMm must be a positive finite number');
  }
  if (
    !Number.isFinite(targetVolumeFraction) ||
    targetVolumeFraction <= 0 ||
    targetVolumeFraction > 1
  ) {
    throw new Error('targetVolumeFraction must be in (0, 1]');
  }

  const total = dims.nx * dims.ny * dims.nz;
  const originMm: Vec3 = input.originMm ?? [0, 0, 0];
  const penalization = input.penalization ?? 3;
  const filterRadiusVoxels = input.filterRadiusVoxels ?? 1.2;
  const iterations = input.iterations ?? 8;
  const minDensity = clamp(input.minDensity ?? 0.001, 1e-6, 0.2);
  const buildAxis: Axis3 = input.buildAxis ?? 'z';
  const maxOverhangDeg = input.maxOverhangDeg ?? 45;
  const solidThreshold = input.solidThreshold ?? 0.5;

  if (!Number.isFinite(penalization) || penalization < 1) {
    throw new Error('penalization must be >= 1');
  }
  if (!Number.isInteger(iterations) || iterations <= 0) {
    throw new Error('iterations must be a positive integer');
  }

  if (input.sensitivityField && input.sensitivityField.length !== total) {
    throw new Error(`sensitivityField length (${input.sensitivityField.length}) must match grid size (${total})`);
  }

  const baseSensitivity = new Array<number>(total);
  for (let i = 0; i < total; i++) {
    const raw = input.sensitivityField ? input.sensitivityField[i] : 1;
    baseSensitivity[i] = Number.isFinite(raw) && raw > 0 ? raw : minDensity;
  }

  const preservedMask = buildPreservedMask(
    dims,
    voxelSizeMm,
    originMm,
    input.preservedRegions ?? [],
  );

  let densities = new Array<number>(total);
  for (let i = 0; i < total; i++) {
    if (preservedMask[i] === 1) densities[i] = 1;
    else if (preservedMask[i] === -1) densities[i] = 0;
    else densities[i] = targetVolumeFraction;
  }

  const moveLimit = 0.2;
  for (let iter = 0; iter < iterations; iter++) {
    const rawSensitivity = new Array<number>(total);
    for (let i = 0; i < total; i++) {
      const rho = Math.max(densities[i], minDensity);
      rawSensitivity[i] = penalization * Math.pow(rho, penalization - 1) * baseSensitivity[i];
    }

    const filtered = smoothField(rawSensitivity, dims, filterRadiusVoxels);
    const updated = new Array<number>(total);
    for (let i = 0; i < total; i++) {
      if (preservedMask[i] === 1) {
        updated[i] = 1;
      } else if (preservedMask[i] === -1) {
        updated[i] = 0;
      } else {
        const current = densities[i];
        const be = Math.sqrt(Math.max(filtered[i], minDensity));
        const proposal = current * be;
        updated[i] = clamp(proposal, Math.max(minDensity, current - moveLimit), Math.min(1, current + moveLimit));
      }
    }

    densities = projectToTargetVolume(updated, preservedMask, targetVolumeFraction, minDensity);
  }

  let preservedSolidCount = 0;
  let preservedVoidCount = 0;
  let solidVoxelCount = 0;
  for (let i = 0; i < total; i++) {
    if (preservedMask[i] === 1) preservedSolidCount += 1;
    else if (preservedMask[i] === -1) preservedVoidCount += 1;
    if (densities[i] >= solidThreshold) solidVoxelCount += 1;
  }

  const overhangViolationIndices = checkOverhangViolations(
    densities,
    dims,
    buildAxis,
    maxOverhangDeg,
    solidThreshold,
  );

  return {
    dims,
    voxelSizeMm,
    originMm,
    densities,
    preservedMask,
    achievedVolumeFraction: mean(densities),
    preservedSolidCount,
    preservedVoidCount,
    solidVoxelCount,
    overhangViolations: overhangViolationIndices.length,
    overhangViolationIndices,
    iterationsRun: iterations,
  };
}
