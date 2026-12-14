import {
  PiecewiseRationalLoftDiagnosticCode as _PiecewiseRationalLoftDiagnosticCode,
  PiecewiseRationalLoftError as _PiecewiseRationalLoftError,
  buildPiecewiseRationalLoftSurface as _buildPiecewiseRationalLoftSurface,
  validatePiecewiseRationalLoftSurface as _validatePiecewiseRationalLoftSurface,
  type PiecewiseRationalLoftDiagnosticCode as _PiecewiseRationalLoftDiagnosticCodeType,
  type PiecewiseRationalLoftOptions as _PiecewiseRationalLoftOptions,
  type PiecewiseRationalLoftProvenance as _PiecewiseRationalLoftProvenance,
  type PiecewiseRationalLoftReport as _PiecewiseRationalLoftReport,
  type PiecewiseRationalLoftResult as _PiecewiseRationalLoftResult,
} from '../nurbs/surfaces/piecewise-rational-loft.js';
import type { Curve } from '../types.js';

export const PiecewiseRationalLoftDiagnosticCode = _PiecewiseRationalLoftDiagnosticCode;
export type PiecewiseRationalLoftDiagnosticCode = _PiecewiseRationalLoftDiagnosticCodeType;
export const PiecewiseRationalLoftError = _PiecewiseRationalLoftError;
export type PiecewiseRationalLoftError = _PiecewiseRationalLoftError;
export type PiecewiseRationalLoftOptions = _PiecewiseRationalLoftOptions;
export type PiecewiseRationalLoftProvenance = _PiecewiseRationalLoftProvenance;
export type PiecewiseRationalLoftReport = _PiecewiseRationalLoftReport;
export type PiecewiseRationalLoftResult = _PiecewiseRationalLoftResult;

/** Copy ordered independent-weight section columns into a real piecewise-linear-V native construction Surface. */
export function buildPiecewiseRationalLoftSurface(
  sectionsInput: Curve[],
  parametersInput: number[],
  optionsInput: PiecewiseRationalLoftOptions,
): PiecewiseRationalLoftResult {
  return _buildPiecewiseRationalLoftSurface(sectionsInput, parametersInput, optionsInput);
}

/** Rebuild one complete native construction and all actual observations, preserving every original/source/count bit. */
export function validatePiecewiseRationalLoftSurface(
  input: PiecewiseRationalLoftResult,
): PiecewiseRationalLoftReport {
  return _validatePiecewiseRationalLoftSurface(input);
}
