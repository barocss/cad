// STEP assembly import into multi-level StudioDoc preserving shared definitions, occurrence identities and placements.
import {
  brepMassProperties,
  CadOperationAbortError,
  exportStep,
  importStepAssembly,
  importStepAssemblyAsync,
  isStepAssembly,
  type CadOperationProgress,
  type StepAssembly,
  type StepAssemblyDefinition,
  type StepSchema,
} from '@barocss/cad';
import { emptyDoc, type PartInstance, type Side, type StudioDoc } from '../doc/types';
import { withNode } from '../doc/graph';
import { DEG } from '../util/rotation';
import { stepLengthUnit, type StepUnit } from './stepUnits';

export interface StudioStepAssemblyImport {
  readonly doc: StudioDoc;
  readonly schema: StepSchema;
  readonly rootId: string;
  readonly rootName?: string;
  readonly rootRevision?: string;
  readonly unit: StepUnit;
  /** Total product definitions in the imported STEP assembly DAG. */
  readonly definitionCount: number;
  /** Distinct leaf/geometry-bearing part definitions. */
  readonly partDefinitionCount: number;
  /** Total NEXT_ASSEMBLY_USAGE_OCCURRENCE / mapped child edges across all levels. */
  readonly occurrenceCount: number;
  /** Total placed leaf part instances across the expanded tree. */
  readonly leafOccurrenceCount: number;
  /** Total placed solid bodies across the expanded tree. */
  readonly solidCount: number;
  /** Total solid volume in mm³. */
  readonly volume: number;
}

const cleanZero = (v: number): number => (Object.is(v, -0) ? 0 : v);
const snapExact = (v: number, eps = 1e-12): number => {
  const r = Math.round(v);
  const x = Math.abs(v - r) < eps ? r : v;
  return cleanZero(x);
};

/**
 * Exact X→Y→Z Euler angles (degrees) of a right-handed orthonormal 3×3 row-major rotation matrix `m`
 * such that `rotationMatrix(eulerOfExact(m))` matches `m` within ~1e-14 (well inside 1e-9).
 */
export function eulerOfExact(m: readonly number[]): [number, number, number] {
  const sy = -m[6];
  if (Math.abs(sy) > 1 - 1e-12) {
    const y = sy > 0 ? 90 : -90;
    return [0, y, snapExact(Math.atan2(-m[1], m[4]) / DEG)];
  }
  return [
    snapExact(Math.atan2(m[7], m[8]) / DEG),
    snapExact(Math.atan2(sy, Math.hypot(m[7], m[8])) / DEG),
    snapExact(Math.atan2(m[3], m[0]) / DEG),
  ];
}

const XCAF_INTERNAL_LABEL = /^=>\[\d+(?::\d+)*\]$/;

function occurrenceDisplayName(
  occ: StepAssemblyDefinition['occurrences'][number],
  childDef: StepAssemblyDefinition,
): string {
  const raw = occ.name.trim();
  if (raw && !XCAF_INTERNAL_LABEL.test(raw)) return raw;
  const refDes = occ.referenceDesignator?.trim();
  if (refDes) return refDes;
  const prodName = childDef.name.trim();
  if (prodName && !XCAF_INTERNAL_LABEL.test(prodName)) return prodName;
  return childDef.id || occ.id;
}

function sanitizeOccurrenceId(raw: string, used: Set<string>, fallbackIndex: number): string {
  // Studio uses '/' as the nested occurrence path separator.
  const base = raw.replace(/\//g, '_').trim() || `part_${fallbackIndex + 1}`;
  if (!used.has(base)) { used.add(base); return base; }
  let k = 2;
  while (used.has(`${base}_${k}`)) k++;
  const unique = `${base}_${k}`;
  used.add(unique);
  return unique;
}

/**
 * Import a STEP assembly into an editable multi-level StudioDoc, preserving sub-assembly hierarchy,
 * shared part definitions (`part: { id, rev, source }` and shared `doc` instances), occurrence names,
 * and exact rigid placements. Returns `null` when the STEP file has no assembly structure (so plain
 * single-part STEP files keep their existing direct import path).
 */
export function importStudioStepAssembly(
  step: string,
  fallbackName = 'assembly',
  options?: { readonly signal?: AbortSignal; readonly onProgress?: (progress: CadOperationProgress) => void },
): StudioStepAssemblyImport | null {
  if (options?.signal?.aborted) throw new CadOperationAbortError();
  if (!isStepAssembly(step)) return null;
  const unit = stepLengthUnit(step);
  const asm = importStepAssembly(step, { id: 'step', signal: options?.signal, onProgress: options?.onProgress });
  return finalizeStudioStepAssembly(asm, unit, fallbackName);
}

/**
 * Asynchronous counterpart to `importStudioStepAssembly` that yields between assembly definitions via `yieldTick`.
 */
export async function importStudioStepAssemblyAsync(
  step: string,
  fallbackName = 'assembly',
  options?: { readonly signal?: AbortSignal; readonly onProgress?: (progress: CadOperationProgress) => void },
  yieldTick?: () => Promise<void>,
): Promise<StudioStepAssemblyImport | null> {
  if (options?.signal?.aborted) throw new CadOperationAbortError();
  if (!isStepAssembly(step)) return null;
  const unit = stepLengthUnit(step);
  const asm = await importStepAssemblyAsync(step, { id: 'step', signal: options?.signal, onProgress: options?.onProgress }, yieldTick);
  return finalizeStudioStepAssembly(asm, unit, fallbackName);
}

function finalizeStudioStepAssembly(asm: StepAssembly, unit: StepUnit, fallbackName: string): StudioStepAssemblyImport {
  const byId = new Map<string, StepAssemblyDefinition>(asm.definitions.map(d => [d.id, d]));
  const docCache = new Map<string, StudioDoc>();
  const ownVolumeCache = new Map<string, number>();
  const ownSolidsCache = new Map<string, number>();

  const ownVolumeOf = (def: StepAssemblyDefinition): number => {
    const cached = ownVolumeCache.get(def.id);
    if (cached !== undefined) return cached;
    let vol = 0;
    for (const br of def.breps) {
      if (br.bodies.some(b => b.kind === 'solid')) vol += brepMassProperties(br, 1).volume;
    }
    const scaled = vol * unit.to ** 3;
    ownVolumeCache.set(def.id, scaled);
    return scaled;
  };

  const ownSolidsOf = (def: StepAssemblyDefinition): number => {
    const cached = ownSolidsCache.get(def.id);
    if (cached !== undefined) return cached;
    const n = def.breps.reduce((sum, br) => sum + br.bodies.length, 0);
    ownSolidsCache.set(def.id, n);
    return n;
  };

  const buildDoc = (defId: string): StudioDoc => {
    const cached = docCache.get(defId);
    if (cached) return cached;
    const def = byId.get(defId)!;
    let doc = emptyDoc();
    if (def.breps.length > 0) {
      const solidCount = ownSolidsOf(def);
      const partStep = exportStep(def.breps, {
        name: def.name || def.id || fallbackName,
        timestamp: '2026-01-01T00:00:00',
        validationProperties: false,
      });
      doc = withNode(doc, {
        kind: 'import',
        name: def.name || def.id,
        step: partStep,
        ...(solidCount > 1 ? { solids: solidCount } : {}),
      });
      if (unit.to !== 1) {
        for (let k = 0; k < solidCount; k++) {
          doc = withNode(doc, {
            kind: 'scale',
            parent: { node: 0, side: solidCount > 1 ? (`part${k}` as Side) : 'solid' },
            factor: unit.to,
            pivot: [0, 0, 0],
          });
        }
      }
    }
    if (def.occurrences.length > 0) {
      const usedSiblingIds = new Set<string>();
      const instances: PartInstance[] = def.occurrences.map((occ, idx) => {
        const childDef = byId.get(occ.definitionId)!;
        const childDoc = buildDoc(occ.definitionId);
        return {
          id: sanitizeOccurrenceId(occ.id, usedSiblingIds, idx),
          name: occurrenceDisplayName(occ, childDef),
          doc: childDoc,
          position: [
            cleanZero(occ.placement.offset[0] * unit.to),
            cleanZero(occ.placement.offset[1] * unit.to),
            cleanZero(occ.placement.offset[2] * unit.to),
          ],
          rotation: eulerOfExact(occ.placement.matrix),
          part: {
            id: childDef.id,
            rev: childDef.revision ?? 'A',
            source: childDef.name || childDef.id,
          },
        };
      });
      doc = { ...doc, instances };
    }
    docCache.set(defId, doc);
    return doc;
  };

  const rootDoc = buildDoc(asm.rootId);

  let occurrenceCount = 0;
  let leafOccurrenceCount = 0;
  let solidCount = 0;
  let volume = 0;
  const walkStats = (defId: string, isRoot: boolean) => {
    const def = byId.get(defId)!;
    const ownSolids = ownSolidsOf(def);
    if (ownSolids > 0) {
      solidCount += ownSolids;
      volume += ownVolumeOf(def);
      if (!isRoot && def.occurrences.length === 0) leafOccurrenceCount++;
    }
    for (const occ of def.occurrences) {
      occurrenceCount++;
      walkStats(occ.definitionId, false);
    }
  };
  walkStats(asm.rootId, true);

  const rootDef = byId.get(asm.rootId);
  const partDefinitionCount = asm.definitions.filter(d => d.breps.length > 0).length;
  return {
    doc: rootDoc,
    schema: asm.schema,
    rootId: asm.rootId,
    ...(rootDef?.name ? { rootName: rootDef.name } : {}),
    ...(rootDef?.revision !== undefined ? { rootRevision: rootDef.revision } : {}),
    unit,
    definitionCount: asm.definitions.length,
    partDefinitionCount,
    occurrenceCount,
    leafOccurrenceCount,
    solidCount,
    volume,
  };
}
