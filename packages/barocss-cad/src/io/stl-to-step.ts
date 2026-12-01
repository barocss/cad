// Direct STL-to-STEP analytic B-rep conversion helper (@barocss/cad/io).
import { readStl } from '../mesh/mesh-brep.js';
import {
  convertMeshToCad,
  type ConvertMeshToCadOptions,
  type MeshToCadReport,
} from '../mesh/mesh-to-cad.js';
import { exportStep, type StepExportOptions } from './step.js';
import type { Brep } from '../brep/brep-core.js';

export interface StlToStepOptions extends ConvertMeshToCadOptions, StepExportOptions {
  /** Optional callback receiving the reconstructed B-rep and recognition report before returning STEP text. */
  readonly onResult?: (result: { readonly brep: Brep; readonly report: MeshToCadReport }) => void;
}

/**
 * Converts a binary or ASCII STL (bytes, ASCII string, or triangle `{ positions, indices }`)
 * into a recognized analytic B-rep solid and serializes it directly as STEP AP214/AP242 text.
 */
export function stlToStep(
  stl: Uint8Array | string | { readonly positions: ArrayLike<number>; readonly indices?: ArrayLike<number> | null },
  options: StlToStepOptions = {},
): string {
  const input = stl instanceof Uint8Array
    ? { positions: readStl(stl), indices: null }
    : typeof stl === 'string'
      ? { positions: readStl(new TextEncoder().encode(stl)), indices: null }
      : stl;
  const converted = convertMeshToCad(input, options);
  options.onResult?.(converted);
  return exportStep(converted.brep, {
    ...(options.name !== undefined ? { name: options.name } : {}),
  });
}
