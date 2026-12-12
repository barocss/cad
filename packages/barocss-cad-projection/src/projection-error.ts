import { BarocssError } from '@barocss/cad/api';
import type { KernelDiagnostic } from '@barocss/cad';

/**
 * Create a structured `BarocssError` carrying a `KernelDiagnostic` payload (`diagnosticCode`,
 * `recoveryHint`, and optional measured/limit bounds) for `@barocss/cad-projection` input validation.
 */
export function projectionDiagnosticError(
  code: string,
  message: string,
  recoveryHint: string,
  extra?: Omit<KernelDiagnostic, 'diagnosticCode' | 'recoveryHint'>,
): BarocssError {
  const diagnostic: KernelDiagnostic = {
    diagnosticCode: code,
    recoveryHint,
    ...extra,
  };
  return new BarocssError(code, message, 'facade', {
    source: 'cad-projection',
    category: 'INPUT',
    diagnostic,
  });
}
