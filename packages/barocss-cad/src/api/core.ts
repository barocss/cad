// Facade adapters over the R7 MMGS core contract. Results are plain data; expensive work stays explicit.
import { evaluateCadPart, reevaluate, massPropertiesOf, CadPartError, type CadPartDocument, type CadPartOutput, type CadPartSnapshot } from '../part/part-model.js';
import { exportBinaryStl } from '../part/part-model-threads-holes.js';
import { tessellateBrep } from '../brep/brep-tessellate.js';
import { exportPartStep } from '../io/step.js';
import { brepLines, brepSelection, type BodyQuery } from './select.js';
import { BarocssError, bracketedCode, kernelDiagnosticOf, refuse } from './refusal.js';

// (One Vec3 for the facades, api-conventions §10.2: `readonly [x, y, z]`, as gpu's core/geometry-types.ts declares it.)
export type { Vec3 } from './select.js';
import type { Vec3 } from './select.js';

/** A body's mass properties at a density, in MMGS (api-conventions.md §2): mm³, g, mm, and g·mm² about the centre of mass. */
export interface MassResult {
  volume: number; mass: number; centroid: Vec3; inertia: number[][];
  /** The native producer's method, when that producer supplies one. */
  method?: ReturnType<typeof massPropertiesOf>['method'];
  /** Tessellation volume-error estimate in mm³, not a certified bound. Never scaled by material density. */
  volumeBasis?: { method: 'tessellated'; bound: number | null };
}
/** A body's display triangles in the common mesh shape (api-conventions.md §10.3): mm, Z up — what gpu's GeometryInput takes. */
export interface MeshData {
  /** Coordinate storage can retain native doubles; both types remain world millimetres, Z up. */
  key: string; positions: Float32Array | Float64Array; normals: Float32Array; indices: Uint32Array;
  /** Its display lines (the edges a person sees) as segment pairs, x, y, z each end — gpu's line geometry (R7.5b). */
  lines?: Float32Array | Float64Array;
  /** The material id its body names (cad-model: the body's own, else the brief's), for gpu's scene materials (§10.6). */
  material?: string;
}


function fromKernel(error: unknown): BarocssError {
  const diagnostic = kernelDiagnosticOf(error);
  if (error instanceof CadPartError) {
    return new BarocssError(bracketedCode(error.message) ?? error.code, error.message, 'evaluate', {
      feature: error.feature,
      kernelCode: error.code,
      ...(diagnostic ? { diagnostic } : {}),
    });
  }
  const message = error instanceof Error ? error.message : String(error);
  return new BarocssError(bracketedCode(message) ?? 'EVALUATION', message, 'evaluate', diagnostic ? { diagnostic } : undefined);
}

interface CachedPartEval {
  readonly key: string;
  readonly paramKey: string;
  readonly featureKeys: readonly string[];
  readonly snapshot: CadPartSnapshot;
}

const MAX_PART_EVAL_CACHE = 8;
const partEvalCache = /* @__PURE__ */ new Map<string, CachedPartEval>();
const selectionCache = /* @__PURE__ */ new WeakMap<CadPartOutput, BodyQuery>();

function serializePartCacheKeys(doc: CadPartDocument): { key: string; paramKey: string; featureKeys: string[] } | null {
  try {
    const paramKey = JSON.stringify({ format: doc.format, version: doc.version, units: doc.units, parameters: doc.parameters });
    const featureKeys = doc.features.map(f => JSON.stringify(f));
    return { key: `${paramKey}|${featureKeys.join('\u0001')}`, paramKey, featureKeys };
  } catch {
    return null;
  }
}

/** The document's outputs (the parts no later feature consumes), or the kernel's refusal. */
export function outputsOf(doc: CadPartDocument): readonly CadPartOutput[] {
  const keys = serializePartCacheKeys(doc);
  if (keys) {
    const hit = partEvalCache.get(keys.key);
    if (hit) {
      partEvalCache.delete(keys.key);
      partEvalCache.set(keys.key, hit);
      return hit.snapshot.outputs;
    }
  }
  try {
    let bestPrefix: CachedPartEval | null = null, bestCommon = 0;
    if (keys && keys.featureKeys.length > 0) {
      for (const entry of partEvalCache.values()) {
        if (entry.paramKey !== keys.paramKey) continue;
        const limit = Math.min(entry.featureKeys.length, keys.featureKeys.length);
        let common = 0;
        while (common < limit && entry.featureKeys[common] === keys.featureKeys[common]) common++;
        if (common > bestCommon) { bestCommon = common; bestPrefix = entry; }
      }
    }
    const snapshot = bestPrefix
      ? reevaluate(bestPrefix.snapshot, { document: doc })
      : evaluateCadPart(doc);
    if (keys) {
      if (bestPrefix && bestCommon === bestPrefix.featureKeys.length && bestPrefix.featureKeys.length < keys.featureKeys.length) {
        // Evict superseded prefix snapshot from the same growing chain to prevent O(N^2) heap growth (#4309).
        partEvalCache.delete(bestPrefix.key);
      }
      if (partEvalCache.size >= MAX_PART_EVAL_CACHE) {
        const oldest = partEvalCache.keys().next().value;
        if (oldest !== undefined) partEvalCache.delete(oldest);
      }
      partEvalCache.set(keys.key, { ...keys, snapshot });
    }
    return snapshot.outputs;
  } catch (e) { throw fromKernel(e); }
}

/** An output's mass properties at a density (g/cm³). */
export function massOf(output: CadPartOutput, density: number): MassResult {
  if (!(Number.isFinite(density) && density > 0)) throw refuse('DENSITY', `a density must be a positive number of g/cm³, not ${density}`);
  let m;
  // (The core's mass is in MMGS since R7.3b: the facade's adapter converts nothing.)
  try { m = massPropertiesOf(output, density); } catch (e) { throw fromKernel(e); }
  return {
    volume: m.volume, mass: m.mass, centroid: [m.centroid[0], m.centroid[1], m.centroid[2]],
    inertia: m.inertia.map(row => [...row]), method: m.method,
    ...(m.method === 'tessellated' ? { volumeBasis: { method: 'tessellated' as const, bound: m.volumeBound ?? null } } : {}),
  };
}

/** The outputs as one STEP AP214 file: one through its own export, several as the kernel writes a list of bodies. */
export function stepOf(outputs: readonly CadPartOutput[], name: string): string {
  if (!outputs.length) throw refuse('NO_BODY', 'the part has no body to export');
  try { return outputs.length === 1 ? exportPartStep(outputs[0], name) : exportPartStep(outputs.map(o => o.brep), name); } catch (e) { throw new BarocssError(bracketedCode(String(e)) ?? 'EXPORT', e instanceof Error ? e.message : String(e), 'export'); }
}

/** An output as binary STL (its display tessellation). */
export function stlOf(output: CadPartOutput): Uint8Array {
  try { return exportBinaryStl(output); } catch (e) { throw new BarocssError(bracketedCode(String(e)) ?? 'EXPORT', e instanceof Error ? e.message : String(e), 'export'); }
}

/** An output's display triangles, from the kernel's tessellation (its Float64 positions and normals as the common shape's Float32). */
export function meshOf(output: CadPartOutput): MeshData {
  const m = tessellateBrep(output.brep);
  return { key: output.id, positions: Float32Array.from(m.positions), normals: Float32Array.from(m.normals), indices: m.indices, lines: brepLines(output.brep, m) };
}

/** An output's edges and faces, to select from. */
export function selectionOf(output: CadPartOutput): BodyQuery {
  let cached = selectionCache.get(output);
  if (!cached) {
    cached = brepSelection(output.brep, tessellateBrep(output.brep));
    selectionCache.set(output, cached);
  }
  return cached;
}
