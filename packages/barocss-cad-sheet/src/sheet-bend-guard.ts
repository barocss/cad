import { kernelRefusal, type Brep } from '@barocss/cad/plugin';
import { recognizeSheetBends as recognizeSheetBendsRaw } from './sheet-convert.js';
import type { BendTable, SheetBendReport } from './sheet-metal.js';

function isValidBrepInput(brep: unknown): brep is Brep {
  if (!brep || typeof brep !== 'object') return false;
  const candidate = brep as Record<string, unknown>;
  return (
    Array.isArray(candidate.faces)
    && Array.isArray(candidate.loops)
    && Array.isArray(candidate.coedges)
    && Array.isArray(candidate.edges)
    && Array.isArray(candidate.vertices)
  );
}

/**
 * Validated public wrapper for `recognizeSheetBends`: rejects missing/invalid B-rep,
 * omitted/malformed bend rules, or non-object options with a coded `BarocssError` (`INPUT`)
 * (or invokes `fail` when supplied) instead of throwing uncoded `TypeError`.
 */
export function recognizeSheetBends(
  brep: Brep,
  thickness: number,
  rules: { readonly kFactor: number } | { readonly bendTable: BendTable },
  fail?: (code: 'REFERENCE' | 'GEOMETRY' | 'PARAMETER' | 'CAPABILITY', msg: string) => never,
  options: { readonly din6935RollCorrection?: boolean; readonly rollRatioThreshold?: number } = {},
): readonly SheetBendReport[] {
  if (!isValidBrepInput(brep)) {
    const msg = 'recognizeSheetBends: expected a valid B-rep object';
    if (fail) fail('REFERENCE', msg);
    throw kernelRefusal('sheet-convert', 'INPUT', msg);
  }
  if (!rules || typeof rules !== 'object' || (!('kFactor' in rules) && !('bendTable' in rules))) {
    const msg = 'bend rules must be an object containing kFactor or bendTable';
    if (fail) fail('PARAMETER', msg);
    throw kernelRefusal('sheet-convert', 'INPUT', msg);
  }
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    const msg = 'recognizeSheetBends: options must be an object';
    if (fail) fail('PARAMETER', msg);
    throw kernelRefusal('sheet-convert', 'INPUT', msg);
  }
  return recognizeSheetBendsRaw(brep, thickness, rules, fail, options);
}
