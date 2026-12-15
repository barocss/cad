// Registration bridge connecting `@barocss/cad-sheet` into `@barocss/cad`'s `evaluateCadPart` (#2821 Phase 2).
import {
  registerKernelPartOperation,
  registerSheetFlatPatternProvider,
} from '@barocss/cad/plugin';
import { flatPattern, isFlatPatternError } from './sheet-flat.js';
import { joineryOperation } from './part-joinery.js';
import { sheetOperation } from './part-sheet.js';

export const CAD_SHEET_OPERATION_KINDS = [
  'sheet-base',
  'sheet-contour',
  'sheet-convert',
  'sheet-recognize',
  'sheet-gusset',
  'sheet-lofted-flange',
  'sheet-corner-relief',
  'sheet-flange',
  'sheet-hem',
  'sheet-jog',
  'sheet-bend',
  'sheet-path-flange',
  'sheet-bead',
  'sheet-louver',
  'sheet-bridge-lance',
  'sheet-extruded-hole',
  'sheet-knockout',
  'sheet-card-guide',
  'sheet-half-shear',
  'sheet-lance-tab',
  'sheet-dimple',
  'sheet-perforate',
  'sheet-flat-cut',
] as const;

export const CAD_JOINERY_OPERATION_KINDS = [
  'tab-and-slot',
  'finger-joint',
  'dogbone',
] as const;

let registered = false;

/**
 * Register all sheet-metal (19) and CNC joinery (3) feature evaluators plus `flatPatternOf`
 * unfolding support with `@barocss/cad`'s `evaluateCadPart`. Idempotent — safe to call multiple times.
 */
export function registerCadSheetOperations(): void {
  if (registered) return;
  registerKernelPartOperation(CAD_SHEET_OPERATION_KINDS, (f, t, helpers) => sheetOperation(f, t, helpers));
  registerKernelPartOperation(CAD_JOINERY_OPERATION_KINDS, (f, t) => joineryOperation(f, t));
  registerSheetFlatPatternProvider({
    flatPattern,
    isFlatPatternError,
  });
  registered = true;
}
