/**
 * Pure, zero-dependency geometry-refusal diagnostic builder for `@barocss/barocad`.
 * Keeps `diagnostics.ts` concise while parsing edge-length limits, face-span limits,
 * and surface-approximation refusals into actionable remediation hints.
 */
import { CAD_ERROR_CODES, CAD_REFUSAL_CODES, type KernelDiagnostic } from '@barocss/cad-model/engine';

export const KNOWN_REFUSAL_CODE_SET: ReadonlySet<string> = new Set<string>([...CAD_ERROR_CODES, 'BAD_VALUE']);
const CAD_REFUSAL_CODE_SET: ReadonlySet<string> = new Set<string>(CAD_REFUSAL_CODES);

const FACE_EDIT_PREFIX_RE = /\b(?:Offset|Replace|Delete|Transform)\s+face:/i;
const FAILED_OP_NAME_RE = /\b([a-z_]+)\s+failed\b/gi;
const FAILED_GEOMETRY_OPS: ReadonlySet<string> = new Set([
  'sheet_path_flange', 'sheet_dimple', 'sheet_bead', 'sheet_gusset', 'sheet_jog',
  'sheet_knockout', 'sheet_lance_tab', 'sheet_bridge_lance', 'sheet_extruded_hole',
  'sheet_perforate', 'sheet_lofted_flange', 'sheet_convert',
  'tab_and_slot', 'finger_joint', 'untrim_surface', 'unstitch_surface',
]);
const GEOMETRY_REFUSAL_PROSE_RE =
  /\b(?:fillet|chamfer|shell|offset(?:_surface)?|vent|louver|loft|sweep|boolean|subtract|union|intersect|manifold|non-manifold|non-watertight|too large|insufficient slot width|wall thickness|self-intersect|degenerate solid|folds back|0 solid bodies|skipped (?:fillet|chamfer|shell))\b/i;

const GENERIC_PARAM_ERROR_CODES: ReadonlySet<string> = new Set([
  'BAD_VALUE', 'PARAMETER', 'INVALID_ARGUMENT', 'INPUT_RANGE', 'INPUT_TYPE',
]);

export function hasStructuredKernelLimit(kernelDiag: KernelDiagnostic | undefined): boolean {
  return (
    kernelDiag !== undefined &&
    typeof kernelDiag.limit === 'number' &&
    Number.isFinite(kernelDiag.limit) &&
    kernelDiag.limit > 0
  );
}

export function isGeometryRefusalSignal(
  msg: string,
  kernelCode: string | undefined,
  bracketCode: string | undefined,
  kernelDiag: KernelDiagnostic | undefined,
): boolean {
  if (bracketCode !== undefined || kernelDiag !== undefined) return true;
  if (kernelCode !== undefined && !GENERIC_PARAM_ERROR_CODES.has(kernelCode) && KNOWN_REFUSAL_CODE_SET.has(kernelCode)) {
    return true;
  }
  return isGeometryRefusalProse(msg);
}

export function isGeometryRefusalProse(msg: string): boolean {
  if (FACE_EDIT_PREFIX_RE.test(msg)) return true;
  for (const m of msg.matchAll(FAILED_OP_NAME_RE)) {
    if (FAILED_GEOMETRY_OPS.has(m[1].toLowerCase())) return true;
  }
  return GEOMETRY_REFUSAL_PROSE_RE.test(msg);
}

export interface KernelErrorInfo {
  readonly code?: string;
  readonly feature?: string;
  readonly diagnostic?: KernelDiagnostic;
  readonly message: string;
}

function isKernelDiagnosticShape(value: unknown): value is KernelDiagnostic {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const d = value as Record<string, unknown>;
  return typeof d.diagnosticCode === 'string' && d.diagnosticCode.trim().length > 0;
}

/**
 * Extracts structured `code`, `feature`, `diagnostic` (`KernelDiagnostic`), and concise
 * human-readable `message` from a kernel `FriendlyError`, `BarocssError`, or generic error.
 */
export function extractKernelErrorInfo(rawErr: unknown): KernelErrorInfo {
  if (typeof rawErr === 'string' && rawErr.trim()) {
    return { message: rawErr.trim() };
  }
  if (rawErr && typeof rawErr === 'object') {
    const obj = rawErr as {
      detail?: unknown;
      message?: unknown;
      title?: unknown;
      feature?: unknown;
      code?: unknown;
      diagnostic?: unknown;
      details?: unknown;
    };
    const detail = typeof obj.detail === 'string' && obj.detail.trim() ? obj.detail.trim() : undefined;
    const message = typeof obj.message === 'string' && obj.message.trim() ? obj.message.trim() : undefined;
    const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : undefined;
    const feature = typeof obj.feature === 'string' && obj.feature.trim() ? obj.feature.trim() : undefined;
    const nestedDiag =
      obj.details && typeof obj.details === 'object'
        ? (obj.details as { diagnostic?: unknown }).diagnostic
        : undefined;
    const diagnostic = isKernelDiagnosticShape(obj.diagnostic)
      ? obj.diagnostic
      : isKernelDiagnosticShape(nestedDiag)
        ? nestedDiag
        : undefined;
    const rawCode =
      diagnostic?.diagnosticCode.trim().toUpperCase()
      ?? (typeof obj.code === 'string' && obj.code.trim() ? obj.code.trim().toUpperCase() : undefined);
    const primary = detail ?? message ?? title;
    const formatted = primary ? `${feature ? `[${feature}] ` : ''}${primary}` : 'Script evaluated to 0 solid bodies';
    return {
      ...(rawCode ? { code: rawCode } : {}),
      ...(feature ? { feature } : {}),
      ...(diagnostic ? { diagnostic } : {}),
      message: formatted,
    };
  }
  return { message: 'Script evaluated to 0 solid bodies' };
}

export function extractKnownRefusalCode(msg: string): string | undefined {
  for (const m of msg.matchAll(/\[([A-Za-z][A-Za-z0-9_]+)\]/g)) {
    const code = m[1].toUpperCase();
    if (KNOWN_REFUSAL_CODE_SET.has(code)) return code;
  }
  return undefined;
}

export function attachKernelDiagnosticMeta<
  T extends { readonly kernelCode?: string; readonly kernelDiagnostic?: KernelDiagnostic },
>(diag: T, kernelCode?: string, kernelDiagnostic?: KernelDiagnostic): T {
  const addCode = kernelCode && !diag.kernelCode;
  const addDiag = kernelDiagnostic && !diag.kernelDiagnostic;
  if (!addCode && !addDiag) return diag;
  return {
    ...diag,
    ...(addCode ? { kernelCode } : {}),
    ...(addDiag ? { kernelDiagnostic } : {}),
  };
}

function findRefusalRemediationCode(msg: string, structuredCode?: string): string | undefined {
  if (structuredCode) {
    const upper = structuredCode.toUpperCase();
    if (CAD_REFUSAL_CODE_SET.has(upper) && Object.prototype.hasOwnProperty.call(REFUSAL_CODE_REMEDIATIONS, upper)) {
      return upper;
    }
  }
  for (const m of msg.matchAll(/\[([A-Za-z][A-Za-z0-9_]+)\]/g)) {
    const code = m[1].toUpperCase();
    if (CAD_REFUSAL_CODE_SET.has(code) && Object.prototype.hasOwnProperty.call(REFUSAL_CODE_REMEDIATIONS, code)) {
      return code;
    }
  }
  return undefined;
}

export interface GeometryRefusedDiagnostic {
  readonly kind: 'geometry_refused';
  readonly severity: 'error' | 'warning' | 'info';
  readonly message: string;
  readonly line?: number;
  readonly statement?: string;
  readonly kernelCode?: string;
  readonly kernelDiagnostic?: KernelDiagnostic;
  readonly remediation: {
    readonly action: 'adjust_value' | 'check_syntax' | 'reduce_50';
    readonly parameter?: string;
    readonly suggestedValue?: number;
    readonly hint: string;
  };
}

export const REDUCE_PARAM_ORDER: readonly string[] = [
  'r', 'radius', 'd', 'distance', 't', 'thickness', 'depth', 'wall', 'slot_w', 'collar_h', 'collar_wall', 'bore', 'count',
];

const REDUCE_PARAM_PATTERNS: readonly { readonly param: string; readonly re: RegExp }[] = REDUCE_PARAM_ORDER.map(
  (param) => ({
    param,
    re: new RegExp(
      `(?:^|[\\s,(])${param}\\s*=\\s*(\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)(?=$|[\\s,;)]|(?:mm|cm|in)(?=$|[\\s,;)]))`,
      'i',
    ),
  }),
);

interface RefusalCodeRemediation {
  readonly parameter?: string;
  readonly useExtractedParam?: boolean;
  readonly hint: string;
}

const REFUSAL_CODE_REMEDIATIONS: Readonly<Record<string, RefusalCodeRemediation>> = {
  APPROX_TOLERANCE_NOT_MET: {
    useExtractedParam: true,
    parameter: 'r',
    hint: 'Surface approximation hit the station limit across a multi-patch or high-curvature seam; slightly adjust the fillet radius or simplify/smooth the adjacent loft or sweep surface topology.',
  },
  TANGENT_FACES: {
    parameter: 'edges',
    hint: 'Selected edge joins tangent (smooth) faces and cannot be filleted or chamfered; target sharp edges (e.g. edges=top, edges=bottom, or explicit edges=[...]) instead.',
  },
  VERTEX_BLEND_UNSUPPORTED: {
    hint: 'Unsupported multi-edge vertex blend topology; select specific edges=[...] that avoid the unsupported vertex or adjust corner=.',
  },
  FILLET_BUDGET_EXCEEDED: {
    hint: 'Fillet edge batch exceeded the kernel evaluation time budget; split into smaller explicit edges=[...] batches or target top/bottom/vertical edges only.',
  },
  SHELL_FACE_KIND: {
    hint: 'Shell before adding fillets/trims, or use supported analytic/untrimmed faces.',
  },
};

function parsePositiveParam(errorMsg: string): { parameter: string; value: number } | undefined {
  for (const { param, re } of REDUCE_PARAM_PATTERNS) {
    const m = errorMsg.match(re);
    if (!m) continue;
    const val = Number(m[1]);
    if (Number.isFinite(val) && val > 0) {
      return { parameter: param, value: val };
    }
  }
  return undefined;
}

function computeReducedValue(parameter: string, value: number): number | undefined {
  if (parameter.toLowerCase() === 'count') {
    if (value <= 1) return undefined;
    return Math.max(1, Math.floor(value * 0.5));
  }
  const half = value * 0.5;
  if (!Number.isFinite(half) || !(half > 0)) return undefined;
  return half < 1e-3 ? half : half < 0.1 ? Number(half.toPrecision(6)) : Number(half.toFixed(4));
}

function formatSafeDimension(val: number): number {
  return val < 1e-3 ? val : val < 0.1 ? Number(val.toPrecision(4)) : Number(val.toFixed(4));
}

export function buildGeometryRefusedDiagnostic(
  msg: string,
  loc: { line?: number; statement?: string },
  severity: 'error' | 'warning' | 'info',
  kernelInfo?: { readonly code?: string; readonly diagnostic?: KernelDiagnostic },
): GeometryRefusedDiagnostic {
  const extracted = parsePositiveParam(msg) ?? (loc.statement ? parsePositiveParam(loc.statement) : undefined);
  const isMissingEdges = /matched 0 edges|no edges found/i.test(msg);
  const isCountAtMin = extracted?.parameter.toLowerCase() === 'count' && extracted.value <= 1;
  const kernelCode = kernelInfo?.code ?? extractKnownRefusalCode(msg);
  const kernelDiagnostic = kernelInfo?.diagnostic;
  const meta = {
    ...(kernelCode ? { kernelCode } : {}),
    ...(kernelDiagnostic ? { kernelDiagnostic } : {}),
  };

  // 1. Structured kernel refusal code table lookup (direct structured code first, then bracketed codes in msg).
  const refusalCode = findRefusalRemediationCode(msg, kernelCode);
  if (refusalCode) {
    const rule = REFUSAL_CODE_REMEDIATIONS[refusalCode];
    const param = rule.useExtractedParam ? (extracted?.parameter ?? rule.parameter) : rule.parameter;
    return {
      kind: 'geometry_refused',
      severity,
      message: msg,
      ...loc,
      ...meta,
      remediation: {
        action: 'adjust_value',
        ...(param ? { parameter: param } : {}),
        hint: rule.hint,
      },
    };
  }

  // 2. Structured KernelDiagnostic payload with an explicit numeric limit from @barocss/cad.
  const diagLimit =
    kernelDiagnostic && typeof kernelDiagnostic.limit === 'number' && Number.isFinite(kernelDiagnostic.limit) && kernelDiagnostic.limit > 0
      ? kernelDiagnostic.limit
      : undefined;
  if (kernelDiagnostic && diagLimit !== undefined) {
    const measured = typeof kernelDiagnostic.measured === 'number' && Number.isFinite(kernelDiagnostic.measured)
      ? kernelDiagnostic.measured
      : undefined;
    const suggestedValue = measured !== undefined && measured < diagLimit
      ? formatSafeDimension(diagLimit)
      : formatSafeDimension(diagLimit * 0.9);
    const unit = kernelDiagnostic.unit ? ` ${kernelDiagnostic.unit}` : '';
    const hint = kernelDiagnostic.recoveryHint
      ?? (measured !== undefined && measured < diagLimit
        ? `Measured ${measured}${unit} is below kernel minimum ${diagLimit}${unit}; increase to >= ${suggestedValue}${unit} and retry.`
        : `Kernel limit is ${diagLimit}${unit}; adjust ${extracted?.parameter ?? 'value'} to <= ${suggestedValue}${unit} and retry.`);
    return {
      kind: 'geometry_refused',
      severity,
      message: msg,
      ...loc,
      ...meta,
      remediation: {
        action: 'adjust_value',
        ...(extracted ? { parameter: extracted.parameter } : {}),
        suggestedValue,
        hint,
      },
    };
  }

  // Prose-only geometry refusal checks (when kernel message has no bracketed refusal code).
  if (/rolls along a sharp edge to the end of its run|its end meets more than one face|ending a general fillet there is not supported/i.test(msg)) {
    return {
      kind: 'geometry_refused',
      severity,
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        hint: 'Unsupported fillet edge/vertex termination topology (edge ends at a multi-face junction or cliff); exclude those edges with explicit edges=[...] or simplify adjacent faces.',
      },
    };
  }
  if (/\bmeet tangentially\b/i.test(msg)) {
    return {
      kind: 'geometry_refused',
      severity,
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: 'edges',
        hint: REFUSAL_CODE_REMEDIATIONS.TANGENT_FACES.hint,
      },
    };
  }
  if (/\b(?:not a manifold solid|non-manifold)\b/i.test(msg)) {
    return {
      kind: 'geometry_refused',
      severity,
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        hint: 'Resulting solid is non-manifold; eliminate zero-thickness tangencies, overlapping coplanar cuts, or unsupported edge combinations.',
      },
    };
  }
  if (/cannot be untrimmed for shelling/i.test(msg)) {
    return {
      kind: 'geometry_refused',
      severity,
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        hint: REFUSAL_CODE_REMEDIATIONS.SHELL_FACE_KIND.hint,
      },
    };
  }

  // Corner setback exceeds edge length: parse actual `<L> mm edge` so we never suggest a radius > L (#5897).
  const edgeLenMatch = msg.match(/\bof a (\d+(?:\.\d+)?) mm edge\b/i);
  if (edgeLenMatch) {
    const edgeLen = Number(edgeLenMatch[1]);
    if (Number.isFinite(edgeLen) && edgeLen > 0) {
      const param = extracted?.parameter ?? 'r';
      const cap = edgeLen * 0.4;
      const safeRaw = extracted ? Math.min(extracted.value * 0.5, cap) : cap;
      const safeVal = formatSafeDimension(safeRaw);
      return {
        kind: 'geometry_refused',
        severity,
        message: msg,
        ...loc,
        remediation: {
          action: 'adjust_value',
          parameter: param,
          suggestedValue: safeVal,
          hint: `Local edge length is ${edgeLen} mm; reduce ${param} to <= ${safeVal} mm (<= 40% of the ${edgeLen} mm edge) or remove the short edge conflict and retry.`,
        },
      };
    }
  }

  // Available face span max radius: parse `max radius <M> mm` (#5832).
  const maxRadMatch = msg.match(/\bmax radius (\d+(?:\.\d+)?) mm\b/i);
  if (maxRadMatch) {
    const maxR = Number(maxRadMatch[1]);
    if (Number.isFinite(maxR) && maxR > 0) {
      const param = extracted?.parameter ?? 'r';
      const safeVal = formatSafeDimension(maxR * 0.9);
      return {
        kind: 'geometry_refused',
        severity,
        message: msg,
        ...loc,
        remediation: {
          action: 'adjust_value',
          parameter: param,
          suggestedValue: safeVal,
          hint: `Available face span limits radius to ${maxR} mm; reduce ${param} to <= ${safeVal} mm and retry.`,
        },
      };
    }
  }

  const suggestedValue = extracted ? computeReducedValue(extracted.parameter, extracted.value) : undefined;
  const hint = isMissingEdges
    ? 'Verify the edges= filter or explicit edge key list matches an edge on the target solid.'
    : isCountAtMin
      ? 'Adjust count or slot dimensions and retry.'
      : extracted && suggestedValue !== undefined
        ? `Reduce ${extracted.parameter} from ${extracted.value} to ${suggestedValue} (50%) and retry.`
        : (kernelDiagnostic?.recoveryHint ?? 'Reduce feature radius/distance/thickness by 50% or increase local clearance/wall thickness.');
  return {
    kind: 'geometry_refused',
    severity,
    message: msg,
    ...loc,
    ...meta,
    remediation: {
      action: isMissingEdges ? 'check_syntax' : 'reduce_50',
      ...(extracted ? { parameter: extracted.parameter } : {}),
      ...(suggestedValue !== undefined && !isMissingEdges ? { suggestedValue } : {}),
      hint,
    },
  };
}
