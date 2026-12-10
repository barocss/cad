import { checkBrep, importStep, isStepAssembly, readStl, tessellateBrep } from '@barocss/cad';
import { stepLengthUnit } from '@barocss/cad-model/engine';
import {
  DISPLAY_MESH_LIMITS,
  DISPLAY_MESH_PRODUCTION_LIMITS,
  type DisplayMeshBudgetProfile,
  type ViewerDisplayMeshInputV0,
} from '@barocss/viewer';

interface ExchangeBudget {
  readonly fileLimit: number;
  readonly fileLimitLabel: string;
  readonly vertexLimit: number;
  readonly indexLimit: number;
  readonly maxStepFaces: number;
}

const EXCHANGE_BUDGETS: Record<DisplayMeshBudgetProfile, ExchangeBudget> = {
  bounded: {
    fileLimit: 256 * 1024,
    fileLimitLabel: '256 KiB',
    vertexLimit: DISPLAY_MESH_LIMITS.vertices,
    indexLimit: DISPLAY_MESH_LIMITS.indices,
    maxStepFaces: 128,
  },
  production: {
    fileLimit: 16 * 1024 * 1024,
    fileLimitLabel: '16 MiB',
    vertexLimit: DISPLAY_MESH_PRODUCTION_LIMITS.vertices,
    indexLimit: DISPLAY_MESH_PRODUCTION_LIMITS.indices,
    maxStepFaces: 1024,
  },
};

export const exchangePreviewScale = .02;
type Body = ViewerDisplayMeshInputV0['bodies'][number];

export interface ExchangePreviewOptions {
  readonly budget?: DisplayMeshBudgetProfile;
}

export interface ExchangePreview {
  readonly label: string;
  readonly format: 'STEP' | 'STL';
  readonly units: string;
  readonly triangles: number;
  readonly extent: readonly number[];
  readonly meshes: ViewerDisplayMeshInputV0;
}
export function exchangeFormat(name: string): ExchangePreview['format'] | null {
  if (/\.(step|stp)$/i.test(name)) return 'STEP';
  return /\.stl$/i.test(name) ? 'STL' : null;
}

function stlBody(bytes: Uint8Array, budget: ExchangeBudget): Body {
  const positions = readStl(bytes);
  const maxTris = Math.floor(budget.vertexLimit / 3);
  if (positions.length < 9 || positions.length % 9 || positions.length / 3 > budget.vertexLimit) {
    throw new RangeError(`STL preview requires 1–${maxTris} triangles.`);
  }
  const normals = new Float32Array(positions.length);
  const indices = Uint32Array.from({ length: positions.length / 3 }, (_, i) => i);
  for (let i = 0; i < positions.length; i += 9) {
    const ax = positions[i + 3] - positions[i], ay = positions[i + 4] - positions[i + 1], az = positions[i + 5] - positions[i + 2];
    const bx = positions[i + 6] - positions[i], by = positions[i + 7] - positions[i + 1], bz = positions[i + 8] - positions[i + 2];
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx, len = Math.hypot(nx, ny, nz);
    if (!(len > 0) || !Number.isFinite(len)) throw new RangeError('STL preview rejects degenerate triangles.');
    for (let j = i; j < i + 9; j += 3) normals.set([nx / len, ny / len, nz / len], j);
  }
  return { bodyId: 'stl-mesh', positions, normals, indices };
}
function stepBody(bytes: Uint8Array, budget: ExchangeBudget): Body {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (!/^ISO-10303-21;\s*HEADER\s*;/i.test(text.trimStart()) || !/END-ISO-10303-21;\s*$/i.test(text))
    throw new RangeError('Choose a complete STEP Part 21 file.');
  const names = text.replace(/\/\*[\s\S]*?\*\/|'(?:[^']|'')*'/g, ' ');
  const unit = stepLengthUnit(text);
  if (!unit.declared || unit.to !== 1 || [...names.matchAll(/\bLENGTH_UNIT\b/g)].length !== 1)
    throw new RangeError('STEP preview requires one explicit millimetre length unit.');
  if (isStepAssembly(text) || /\b(?:NEXT_ASSEMBLY_USAGE_OCCURRENCE|MAPPED_ITEM)\b/.test(names))
    throw new RangeError('Open STEP assemblies in CAD Studio; this Viewer preview supports one solid.');
  const brep = importStep(text);
  if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid' || brep.faces.length > budget.maxStepFaces || !checkBrep(brep, { strict: true }).valid)
    throw new RangeError(`STEP preview requires one valid solid with at most ${budget.maxStepFaces} faces.`);
  const mesh = tessellateBrep(brep);
  return { bodyId: 'step-solid', positions: mesh.positions, normals: Float32Array.from(mesh.normals), indices: mesh.indices };
}

export async function readExchangePreview(
  file: File,
  revision: number,
  options?: ExchangePreviewOptions,
): Promise<ExchangePreview> {
  const profile: DisplayMeshBudgetProfile = options?.budget ?? 'bounded';
  const budget = EXCHANGE_BUDGETS[profile];
  const format = exchangeFormat(file.name);
  if (!format || !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > budget.fileLimit)
    throw new RangeError(`Choose a nonempty STEP or STL file of ${budget.fileLimitLabel} or less.`);
  const buffer = await file.arrayBuffer();
  if (buffer.byteLength !== file.size) throw new RangeError('File bytes do not match the declared size.');
  const bytes = new Uint8Array(buffer);
  const body = format === 'STEP' ? stepBody(bytes, budget) : stlBody(bytes, budget);
  const { positions, indices, normals } = body;
  if (positions.length < 9 || positions.length % 3 !== 0 || positions.length / 3 > budget.vertexLimit ||
      normals.length !== positions.length || indices.length < 3 || indices.length > budget.indexLimit || indices.length % 3 !== 0)
    throw new RangeError('Geometry exceeds the Viewer preview mesh budget.');
  if (indices.some(i => i >= positions.length / 3))
    throw new RangeError('Geometry has invalid display triangle indices.');
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    if (Math.abs(Math.hypot(normals[i], normals[i + 1], normals[i + 2]) - 1) >= 1e-3 ||
      !Number.isFinite(normals[i] + normals[i + 1] + normals[i + 2]))
      throw new RangeError('Geometry has invalid display normals.');
    for (let axis = 0; axis < 3; axis++) {
      const x = positions[i + axis];
      if (!Number.isFinite(x) || Math.abs(x * exchangePreviewScale) > 1000)
        throw new RangeError('Geometry is outside the Viewer preview bounds.');
      min[axis] = Math.min(min[axis], x); max[axis] = Math.max(max[axis], x);
    }
  }
  const meshes: ViewerDisplayMeshInputV0 = profile === 'production'
    ? { version: 0, sourceFrame: 'right-handed-z-up', sourceUnit: 'mm', revision, budget: 'production', bodies: [body] }
    : { version: 0, sourceFrame: 'right-handed-z-up', sourceUnit: 'mm', revision, bodies: [body] };
  return {
    label: file.name,
    format,
    units: format === 'STEP' ? 'mm declared in file' : 'mm assumed; STL has no units',
    triangles: indices.length / 3,
    extent: max.map((value, i) => value - min[i]),
    meshes,
  };
}
