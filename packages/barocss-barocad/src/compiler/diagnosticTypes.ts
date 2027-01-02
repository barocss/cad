/**
 * Pure type definitions for machine-readable BaroCAD diagnostics and remediation hints.
 */
import type { KernelDiagnostic } from '@barocss/cad-model/engine';

export type BarocadDiagnosticKind =
  | 'unknown_parameter'
  | 'unknown_reference'
  | 'invalid_params'
  | 'geometry_refused'
  | 'interference_detected'
  | 'coplanar_overlap'
  | 'motion_no_op'
  | 'geometry_clamped'
  | 'check_failed'
  | 'roundtrip_mismatch'
  | 'syntax_error'
  | 'unsupported'
  | 'info';

export interface BarocadCoplanarOverlapDiagnostic {
  readonly bodies: readonly [string, string];
  readonly plane: { readonly axis: 'x' | 'y' | 'z' | 'custom'; readonly offset: number };
  readonly areaMm2: number;
}

export type BarocadDiagnosticSeverity = 'error' | 'warning' | 'info';

export type BarocadBrokenRefKind =
  | 'face'
  | 'edge'
  | 'anchor'
  | 'body'
  | 'sketch'
  | 'material'
  | 'part'
  | 'subassembly'
  | 'plane'
  | 'identifier';

export interface BarocadBrokenReference {
  readonly refKind: BarocadBrokenRefKind;
  readonly missingRef: string;
  readonly featureKind?: string;
  readonly targetBody?: string;
  readonly candidates: readonly string[];
}

export type BarocadRemediationAction =
  | 'replace_parameter'
  | 'replace_reference'
  | 'reduce_50'
  | 'adjust_value'
  | 'check_syntax';

export interface BarocadRemediation {
  readonly action: BarocadRemediationAction;
  readonly parameter?: string;
  readonly suggestedParameter?: string;
  readonly suggestedReference?: string;
  readonly suggestedValue?: number;
  readonly candidates?: readonly string[];
  readonly hint: string;
}

export interface BarocadDiagnostic {
  readonly kind: BarocadDiagnosticKind;
  readonly severity?: BarocadDiagnosticSeverity;
  readonly message: string;
  readonly line?: number;
  readonly statement?: string;
  readonly kernelCode?: string;
  readonly kernelDiagnostic?: KernelDiagnostic;
  readonly brokenRef?: BarocadBrokenReference;
  readonly coplanarOverlap?: BarocadCoplanarOverlapDiagnostic;
  readonly remediation?: BarocadRemediation;
}

export interface BarocadErrorContext {
  readonly source?: string;
  readonly line?: number;
  readonly statement?: string;
  readonly allowedKeys?: readonly string[];
  readonly candidates?: readonly string[];
  readonly kernelError?: unknown;
}
