// Shared Master-Sketch Multi-Region Selective Extrude / Cut / Revolve (#3493).
//
// Enables a single overlapping layout ("master") sketch to drive multiple independent downstream
// Extrude, Cut, and Revolve features by binding each feature to one or more persistent elementary
// region IDs (`reg[e1,e2,...]`) detected by `autoRegions.ts`:
// - Updating the master sketch geometry automatically re-evaluates every bound feature's exact
//   2D Boolean-merged `SketchNode` profile while preserving source boundary `sideTags`.
// - If a master-sketch edit deletes or opens a previously bound region, evaluation surfaces
//   explicit `missingRegionIds` diagnostics without silently corrupting other features.
import type { SketchNode } from '../doc/types';
import {
  detectSketchRegions,
  pickSketchRegionAt,
  profileOfRegions,
  type DetectedSketchRegion,
} from './autoRegions';
import { withIds } from './entityIds';
import type { SketchPlane } from './plane';
import type { P2 } from './profile';
import type { SketchShape } from './types';

export type MasterSketchFeatureKind = 'extrude' | 'cut' | 'revolve';

export interface MasterSketchFeatureBinding {
  /** Unique identifier of the downstream feature driven by this master sketch. */
  readonly featureId: string;
  /** Downstream modeling operation driven by the selected contour(s). */
  readonly kind: MasterSketchFeatureKind;
  /** One or more persistent elementary region IDs (`reg[...]`) selected from the master sketch. */
  readonly regionIds: readonly string[];
  /** Extrude or cut depth in mm (when `kind === 'extrude' | 'cut'`). */
  readonly depth?: number;
  /** Symmetric mid-plane extrusion flag. */
  readonly symmetric?: boolean;
  /** Revolve sweep angle in degrees (when `kind === 'revolve'`, default 360). */
  readonly angleDeg?: number;
  /** Revolve axis in sketch coordinates (when `kind === 'revolve'`). */
  readonly axis?: 'x' | 'y';
  /** Optional human-readable feature label. */
  readonly label?: string;
}

export interface MasterSketchDocument {
  readonly id: string;
  readonly plane: SketchPlane;
  readonly shapes: readonly SketchShape[];
  readonly bindings: readonly MasterSketchFeatureBinding[];
}

export type EvaluatedMasterSketchFeature =
  | {
      readonly featureId: string;
      readonly kind: MasterSketchFeatureKind;
      readonly ok: true;
      readonly regionIds: readonly string[];
      readonly node: SketchNode;
      readonly totalArea: number;
      readonly depth?: number;
      readonly symmetric?: boolean;
      readonly angleDeg?: number;
      readonly axis?: 'x' | 'y';
      readonly label?: string;
    }
  | {
      readonly featureId: string;
      readonly kind: MasterSketchFeatureKind;
      readonly ok: false;
      readonly missingRegionIds: readonly string[];
      readonly reason: string;
    };

export interface MasterSketchEvaluationReport {
  readonly masterSketchId: string;
  readonly regions: readonly DetectedSketchRegion[];
  readonly features: readonly EvaluatedMasterSketchFeature[];
  readonly allResolved: boolean;
}

export type MasterSketchBindResult =
  | { readonly ok: true; readonly document: MasterSketchDocument; readonly binding: MasterSketchFeatureBinding }
  | { readonly ok: false; readonly reason: string };

/**
 * Creates a new shared master-sketch document with stable entity IDs and detects its initial
 * elementary enclosed regions.
 */
export function createMasterSketch(
  id: string,
  plane: SketchPlane,
  shapes: readonly SketchShape[],
  tolerance?: number,
): { readonly document: MasterSketchDocument; readonly regions: readonly DetectedSketchRegion[] } {
  const tagged = withIds(shapes);
  const regions = detectSketchRegions(tagged, tolerance);
  return {
    document: {
      id,
      plane,
      shapes: tagged,
      bindings: [],
    },
    regions,
  };
}

function dedupeStrings(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

/**
 * Binds (or updates) a downstream Extrude/Cut/Revolve feature on a shared master sketch
 * by persistent elementary region IDs.
 */
export function bindMasterSketchFeature(
  doc: MasterSketchDocument,
  binding: MasterSketchFeatureBinding,
): MasterSketchBindResult {
  if (!binding.featureId || binding.featureId.trim().length === 0) {
    return { ok: false, reason: 'Master-sketch feature binding requires a non-empty featureId.' };
  }
  const uniqueIds = dedupeStrings(binding.regionIds);
  if (uniqueIds.length === 0) {
    return {
      ok: false,
      reason: `Feature '${binding.featureId}' must select at least one enclosed region ID.`,
    };
  }
  if ((binding.kind === 'extrude' || binding.kind === 'cut') && binding.depth !== undefined) {
    if (!Number.isFinite(binding.depth) || binding.depth <= 0) {
      return {
        ok: false,
        reason: `Feature '${binding.featureId}' depth must be a positive finite number (got ${String(binding.depth)}).`,
      };
    }
  }
  if (binding.kind === 'revolve' && binding.angleDeg !== undefined) {
    if (!Number.isFinite(binding.angleDeg) || binding.angleDeg <= 0 || binding.angleDeg > 360 + 1e-6) {
      return {
        ok: false,
        reason: `Feature '${binding.featureId}' revolve angleDeg must be in (0, 360] (got ${String(binding.angleDeg)}).`,
      };
    }
  }

  const normalized: MasterSketchFeatureBinding = {
    ...binding,
    regionIds: uniqueIds,
  };
  const existingIdx = doc.bindings.findIndex((b) => b.featureId === normalized.featureId);
  const nextBindings =
    existingIdx >= 0
      ? doc.bindings.map((b, idx) => (idx === existingIdx ? normalized : b))
      : [...doc.bindings, normalized];

  return {
    ok: true,
    binding: normalized,
    document: {
      ...doc,
      bindings: nextBindings,
    },
  };
}

/**
 * Convenience helper that picks elementary regions in a master sketch by 2D click points
 * and binds them to a downstream Extrude/Cut/Revolve feature.
 */
export function bindMasterSketchFeatureAtPoints(
  doc: MasterSketchDocument,
  featureSpec: Omit<MasterSketchFeatureBinding, 'regionIds'>,
  pickPoints: readonly P2[],
  tolerance?: number,
): MasterSketchBindResult {
  if (!pickPoints || pickPoints.length === 0) {
    return {
      ok: false,
      reason: `Feature '${featureSpec.featureId}' requires at least one 2D pick point.`,
    };
  }
  const regions = detectSketchRegions(doc.shapes, tolerance);
  const pickedIds: string[] = [];
  for (let i = 0; i < pickPoints.length; i++) {
    const hit = pickSketchRegionAt(regions, pickPoints[i], tolerance);
    if (!hit) {
      return {
        ok: false,
        reason: `Pick point #${i} [${pickPoints[i][0]}, ${pickPoints[i][1]}] did not fall inside any enclosed master-sketch region.`,
      };
    }
    pickedIds.push(hit.id);
  }
  return bindMasterSketchFeature(doc, {
    ...featureSpec,
    regionIds: pickedIds,
  });
}

/**
 * Updates the shared master-sketch geometry while preserving all existing downstream feature
 * bindings so edits propagate to every Extrude/Cut/Revolve feature on re-evaluation.
 */
export function updateMasterSketchShapes(
  doc: MasterSketchDocument,
  updatedShapes: readonly SketchShape[],
): MasterSketchDocument {
  return {
    ...doc,
    shapes: withIds(updatedShapes),
  };
}

/**
 * Re-evaluates all downstream features bound to a shared master sketch, returning the exact
 * Boolean-merged `SketchNode` profile and area for each resolved feature and explicit missing-region
 * diagnostics for any invalidated binding.
 */
export function evaluateMasterSketchFeatures(
  doc: MasterSketchDocument,
  tolerance?: number,
): MasterSketchEvaluationReport {
  const regions = detectSketchRegions(doc.shapes, tolerance);
  const byId = new Map<string, DetectedSketchRegion>();
  for (const r of regions) byId.set(r.id, r);

  const features: EvaluatedMasterSketchFeature[] = [];
  let allResolved = true;

  for (const binding of doc.bindings) {
    const missing: string[] = [];
    let totalArea = 0;
    for (const rid of binding.regionIds) {
      const reg = byId.get(rid);
      if (!reg) {
        missing.push(rid);
      } else {
        totalArea += reg.area;
      }
    }

    if (missing.length > 0) {
      allResolved = false;
      features.push({
        featureId: binding.featureId,
        kind: binding.kind,
        ok: false,
        missingRegionIds: missing,
        reason: `Feature '${binding.featureId}' references missing region(s): ${missing.join(', ')}.`,
      });
      continue;
    }

    const built = profileOfRegions(doc.shapes, binding.regionIds, tolerance);
    if ('error' in built) {
      allResolved = false;
      features.push({
        featureId: binding.featureId,
        kind: binding.kind,
        ok: false,
        missingRegionIds: [],
        reason: built.error,
      });
      continue;
    }

    features.push({
      featureId: binding.featureId,
      kind: binding.kind,
      ok: true,
      regionIds: built.selectedIds,
      node: built.node,
      totalArea,
      ...(binding.depth !== undefined ? { depth: binding.depth } : {}),
      ...(binding.symmetric !== undefined ? { symmetric: binding.symmetric } : {}),
      ...(binding.angleDeg !== undefined ? { angleDeg: binding.angleDeg } : {}),
      ...(binding.axis !== undefined ? { axis: binding.axis } : {}),
      ...(binding.label !== undefined ? { label: binding.label } : {}),
    });
  }

  return {
    masterSketchId: doc.id,
    regions,
    features,
    allResolved,
  };
}
