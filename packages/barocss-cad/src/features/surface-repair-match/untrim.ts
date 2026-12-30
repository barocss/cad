// Class-A Surface Repair & Continuity Matching (#3452) — Face Untrimming (`untrimFace`).
import { checkBrep, type Brep } from '../../brep/brep-core.js';
import { indexById } from '../../core/kernel-ssot-utils.js';
import { analyzeSurfaceCurvature } from '../../analysis/surface-diagnostics.js';
import type { Curve } from '../../types.js';
import type { UntrimFaceMode, UntrimFaceOptions, UntrimFaceResult } from './types.js';
import { srmInputError } from './math-frames.js';
import {
  srmBuildFullDomainFaceBrep,
  srmBuildTrimmedFaceWithFilteredHoles,
} from './brep-sewing.js';

/**
 * Restores the underlying analytic/NURBS surface patch of a trimmed B-Rep face and selectively
 * keeps or removes interior hole trim loops.
 */
export function untrimFace(options: UntrimFaceOptions): UntrimFaceResult {
  if (!options || !options.brep) {
    throw srmInputError('brep is required');
  }
  const face =
    options.brep.faces.find((f) => f.id === options.faceId) ??
    options.brep.faces.find((f) => f.name === options.faceId);
  if (!face) {
    throw srmInputError(`face "${options.faceId}" not found in B-Rep`);
  }
  if (face.surface.kind !== 'surface') {
    throw srmInputError(`face "${face.id}" is faceted and has no underlying NURBS surface`);
  }

  const loopById = indexById(options.brep.loops);
  const coedgeById = indexById(options.brep.coedges);
  const edgeById = indexById(options.brep.edges);
  const innerLoopObjs = face.loops
    .map((lid) => loopById.get(lid))
    .filter((l): l is NonNullable<typeof l> => l !== undefined && l.kind === 'inner');

  const mode: UntrimFaceMode = options.mode ?? 'all';
  const tolerance = options.tolerance ?? 1e-4;
  const id = options.id ?? `untrim_${face.id}`;
  const totalHoles = innerLoopObjs.length;

  const keepSet = new Set<number>();
  if (mode === 'all' || mode === 'holes-only') {
    // remove all holes
  } else if (mode === 'outer-only') {
    if (options.keepHoleIndices) {
      for (const idx of options.keepHoleIndices) {
        if (idx >= 0 && idx < totalHoles) keepSet.add(idx);
      }
    } else {
      for (let i = 0; i < totalHoles; i++) keepSet.add(i);
    }
  } else {
    if (options.keepHoleIndices) {
      for (const idx of options.keepHoleIndices) {
        if (idx >= 0 && idx < totalHoles) keepSet.add(idx);
      }
    } else if (options.removeHoleIndices) {
      const rem = new Set(options.removeHoleIndices);
      for (let i = 0; i < totalHoles; i++) {
        if (!rem.has(i)) keepSet.add(i);
      }
    } else {
      for (let i = 0; i < totalHoles; i++) keepSet.add(i);
    }
  }

  const restoreOuter = mode === 'all' || mode === 'outer-only';
  let resultBrep: Brep;
  if (restoreOuter) {
    const keepInnerItems: Array<Array<{ readonly curve: Curve; readonly sense: 'forward' | 'reversed' }>> = [];
    for (let i = 0; i < totalHoles; i++) {
      if (!keepSet.has(i)) continue;
      const loop = innerLoopObjs[i];
      const items: Array<{ readonly curve: Curve; readonly sense: 'forward' | 'reversed' }> = [];
      for (let ci = 0; ci < loop.coedges.length; ci++) {
        const ce = coedgeById.get(loop.coedges[ci]);
        if (!ce) continue;
        const e = edgeById.get(ce.edge);
        if (e) items.push({ curve: e.curve, sense: ce.sense });
      }
      keepInnerItems.push(items);
    }
    resultBrep = srmBuildFullDomainFaceBrep(id, face, keepInnerItems, tolerance);
  } else {
    resultBrep = srmBuildTrimmedFaceWithFilteredHoles(id, options.brep, face, keepSet, tolerance);
  }

  const strictCheck = checkBrep(resultBrep, { strict: true });
  const builtFaceId = resultBrep.faces[0].id;
  const curvature = analyzeSurfaceCurvature(resultBrep, builtFaceId, { samplesU: 8, samplesV: 8 });

  return {
    brep: resultBrep,
    faceId: builtFaceId,
    mode,
    surface: face.surface,
    analyticKind: face.analytic?.kind,
    restoredOuterDomain: restoreOuter,
    removedHoleCount: totalHoles - keepSet.size,
    keptHoleCount: keepSet.size,
    strictCheck,
    curvature,
  };
}
