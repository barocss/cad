/**
 * Pure, zero-dependency geometry-refusal diagnostic builder for `@barocss/barocad`.
 * Keeps `diagnostics.ts` concise while parsing edge-length limits, face-span limits,
 * and surface-approximation refusals into actionable remediation hints.
 */
import { CAD_REFUSAL_CODES } from '@barocss/cad-model/engine';

const CAD_REFUSAL_CODE_SET: ReadonlySet<string> = new Set<string>(CAD_REFUSAL_CODES);

function findRefusalRemediationCode(msg: string): string | undefined {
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

function parsePositiveParam(text: string): { parameter: string; value: number } | undefined {
  for (const { param, re } of REDUCE_PARAM_PATTERNS) {
    const m = text.match(re);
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
): GeometryRefusedDiagnostic {
  const extracted = parsePositiveParam(msg) ?? (loc.statement ? parsePositiveParam(loc.statement) : undefined);
  const isMissingEdges = /matched 0 edges|no edges found/i.test(msg);
  const isCountAtMin = extracted?.parameter.toLowerCase() === 'count' && extracted.value <= 1;

  // Structured kernel refusal code table lookup across all bracketed codes in msg.
  const refusalCode = findRefusalRemediationCode(msg);
  if (refusalCode) {
    const rule = REFUSAL_CODE_REMEDIATIONS[refusalCode];
    const param = rule.useExtractedParam ? (extracted?.parameter ?? rule.parameter) : rule.parameter;
    return {
      kind: 'geometry_refused',
      severity,
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        ...(param ? { parameter: param } : {}),
        hint: rule.hint,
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
        : 'Reduce feature radius/distance/thickness by 50% or increase local clearance/wall thickness.';
  return {
    kind: 'geometry_refused',
    severity,
    message: msg,
    ...loc,
    remediation: {
      action: isMissingEdges ? 'check_syntax' : 'reduce_50',
      ...(extracted ? { parameter: extracted.parameter } : {}),
      ...(suggestedValue !== undefined && !isMissingEdges ? { suggestedValue } : {}),
      hint,
    },
  };
}
