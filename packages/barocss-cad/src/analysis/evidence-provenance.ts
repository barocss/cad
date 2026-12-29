// Evidence check trust provenance metadata, cited-standard applicability-range evaluation,
// and retroactive provenance registry for existing CAD/mesh/DFM/export checks (#4971).
// Zero Node.js imports (edge-runtime safe); intentionally kept outside `@barocss/cad/api#part`.

import { kernelRefusal, type KernelDiagnostic, type KernelError } from '../core/barocss-error.js';

export const EVIDENCE_PROVENANCE_CLASSES = Object.freeze([
  'verified_tool',
  'cited_standard',
  'heuristic',
] as const);
export type EvidenceProvenanceClass = (typeof EVIDENCE_PROVENANCE_CLASSES)[number];

/** Declared input bounds / validity condition for a `cited_standard` check. */
export interface CitedApplicabilityRange {
  readonly parameter: string;
  readonly min?: number;
  readonly max?: number;
  readonly unit?: string;
  readonly condition?: string;
  /** Observed input value checked against `[min, max]`; outside bounds forces `out_of_scope`. */
  readonly observedInput?: number;
  /** Explicit override declaring the evaluated input fell outside the cited domain. */
  readonly outOfScope?: boolean;
}

/**
 * Trust provenance metadata attached to an evidence or readiness check (#4971):
 * - `'verified_tool'`: direct verdict from an independent verification engine/tool (e.g., `checkBrep`, `diagnoseMesh`).
 * - `'cited_standard'`: cited formula/standard/datasheet with REQUIRED `citation` and `applicabilityRange`.
 * - `'heuristic'`: custom/in-house logic without an independent citation (default when omitted).
 */
export interface EvidenceProvenance {
  readonly kind: EvidenceProvenanceClass;
  readonly tool?: string;
  readonly citation?: string;
  readonly applicabilityRange?: CitedApplicabilityRange | readonly CitedApplicabilityRange[];
  readonly note?: string;
}

export type EvidenceProvenanceInput = EvidenceProvenance | EvidenceProvenanceClass;

export interface NormalizedCheckProvenance {
  readonly provenance: EvidenceProvenance;
  /** True when the caller explicitly supplied provenance; false when omitted and defaulted to `'heuristic'`. */
  readonly declared: boolean;
  readonly outOfScope: boolean;
  readonly outOfScopeReason?: string;
}

export interface ProvenanceRegistryEntry {
  readonly checkId: string;
  readonly provenance: EvidenceProvenance;
  readonly checklistNote: string;
}

const VALID_PROVENANCE_SET: ReadonlySet<string> = new Set(EVIDENCE_PROVENANCE_CLASSES);

function provenanceError(detail: string, diagnostic?: KernelDiagnostic): KernelError & { readonly code: 'INVALID_INPUT' } {
  return kernelRefusal(
    'evidence',
    'INVALID_INPUT',
    `Evidence [INVALID_INPUT]: ${detail}`,
    undefined,
    diagnostic,
  ) as KernelError & { readonly code: 'INVALID_INPUT' };
}

function freezeRange(range: CitedApplicabilityRange, checkId: string): CitedApplicabilityRange {
  if (!range || typeof range !== 'object') {
    throw provenanceError(`Check "${checkId}" cited_standard applicabilityRange entry must be an object.`);
  }
  if (typeof range.parameter !== 'string' || !range.parameter.trim()) {
    throw provenanceError(`Check "${checkId}" cited_standard applicabilityRange requires a non-empty parameter name.`);
  }
  const hasBounds = range.min !== undefined || range.max !== undefined;
  const hasCondition = typeof range.condition === 'string' && range.condition.trim().length > 0;
  if (!hasBounds && !hasCondition) {
    throw provenanceError(
      `Check "${checkId}" cited_standard applicabilityRange for "${range.parameter}" requires min/max bounds or a condition.`,
    );
  }
  if (range.min !== undefined && !Number.isFinite(range.min)) {
    throw provenanceError(`Check "${checkId}" applicabilityRange.min for "${range.parameter}" must be finite.`);
  }
  if (range.max !== undefined && !Number.isFinite(range.max)) {
    throw provenanceError(`Check "${checkId}" applicabilityRange.max for "${range.parameter}" must be finite.`);
  }
  if (range.min !== undefined && range.max !== undefined && range.min > range.max) {
    throw provenanceError(
      `Check "${checkId}" applicabilityRange for "${range.parameter}" has min (${range.min}) > max (${range.max}).`,
    );
  }
  return Object.freeze({
    parameter: range.parameter.trim(),
    ...(range.min !== undefined ? { min: range.min } : {}),
    ...(range.max !== undefined ? { max: range.max } : {}),
    ...(range.unit !== undefined ? { unit: range.unit.trim() } : {}),
    ...(hasCondition ? { condition: range.condition!.trim() } : {}),
    ...(range.observedInput !== undefined ? { observedInput: range.observedInput } : {}),
    ...(range.outOfScope !== undefined ? { outOfScope: range.outOfScope } : {}),
  });
}

function evaluateRangeApplicability(
  ranges: readonly CitedApplicabilityRange[],
  citation: string,
): { readonly outOfScope: boolean; readonly reason?: string } {
  for (const r of ranges) {
    const unitSuffix = r.unit ? ` ${r.unit}` : '';
    if (r.outOfScope === true) {
      const domainDesc = r.condition
        ?? (r.min !== undefined && r.max !== undefined
          ? `[${r.min}..${r.max}]${unitSuffix}`
          : r.min !== undefined
            ? `>= ${r.min}${unitSuffix}`
            : `<= ${r.max}${unitSuffix}`);
      return {
        outOfScope: true,
        reason: `Input "${r.parameter}" is outside applicability range ${domainDesc} (${citation}).`,
      };
    }
    if (r.observedInput !== undefined) {
      if (!Number.isFinite(r.observedInput)) {
        return {
          outOfScope: true,
          reason: `Non-finite input "${r.parameter}" (${String(r.observedInput)}) is outside applicability range (${citation}).`,
        };
      }
      if (r.min !== undefined && r.observedInput < r.min) {
        return {
          outOfScope: true,
          reason: `Input "${r.parameter}" (${r.observedInput}${unitSuffix}) is below applicability minimum ${r.min}${unitSuffix} (${citation}).`,
        };
      }
      if (r.max !== undefined && r.observedInput > r.max) {
        return {
          outOfScope: true,
          reason: `Input "${r.parameter}" (${r.observedInput}${unitSuffix}) exceeds applicability maximum ${r.max}${unitSuffix} (${citation}).`,
        };
      }
    }
  }
  return { outOfScope: false };
}

/**
 * Normalize and validate check provenance metadata (#4971):
 * - Omitted provenance defaults strictly to `'heuristic'` (`declared: false`).
 * - `'cited_standard'` requires non-empty `citation` and valid `applicabilityRange`;
 *   inputs outside `applicabilityRange` return `outOfScope: true`.
 */
export function normalizeCheckProvenance(
  input: EvidenceProvenanceInput | undefined,
  checkId: string,
): NormalizedCheckProvenance {
  if (input === undefined) {
    return Object.freeze({
      provenance: Object.freeze({
        kind: 'heuristic' as const,
        note: 'Unclassified check: no provenance declared; treated as heuristic.',
      }),
      declared: false,
      outOfScope: false,
    });
  }

  const raw: EvidenceProvenance = typeof input === 'string' ? { kind: input } : input;
  if (!raw || typeof raw !== 'object' || !VALID_PROVENANCE_SET.has(raw.kind)) {
    throw provenanceError(
      `Check "${checkId}" has invalid provenance kind "${String((raw as { kind?: unknown })?.kind)}" (expected verified_tool | cited_standard | heuristic).`,
    );
  }

  if (raw.kind === 'cited_standard') {
    if (typeof raw.citation !== 'string' || !raw.citation.trim()) {
      throw provenanceError(
        `Check "${checkId}" with provenance="cited_standard" requires a non-empty citation identifier.`,
      );
    }
    const rawRanges = raw.applicabilityRange === undefined
      ? []
      : Array.isArray(raw.applicabilityRange)
        ? raw.applicabilityRange
        : [raw.applicabilityRange];
    if (rawRanges.length === 0) {
      throw provenanceError(
        `Check "${checkId}" with provenance="cited_standard" requires a non-empty applicabilityRange.`,
      );
    }
    const frozenRanges = Object.freeze(rawRanges.map(r => freezeRange(r, checkId)));
    const citation = raw.citation.trim();
    const scopeEval = evaluateRangeApplicability(frozenRanges, citation);
    const provenance: EvidenceProvenance = Object.freeze({
      kind: 'cited_standard' as const,
      citation,
      applicabilityRange: frozenRanges.length === 1 ? frozenRanges[0] : frozenRanges,
      ...(raw.tool ? { tool: raw.tool.trim() } : {}),
      ...(raw.note ? { note: raw.note.trim() } : {}),
    });
    return Object.freeze({
      provenance,
      declared: true,
      outOfScope: scopeEval.outOfScope,
      ...(scopeEval.reason ? { outOfScopeReason: scopeEval.reason } : {}),
    });
  }

  const provenance: EvidenceProvenance = Object.freeze({
    kind: raw.kind,
    ...(raw.tool ? { tool: raw.tool.trim() } : {}),
    ...(raw.citation ? { citation: raw.citation.trim() } : {}),
    ...(raw.note ? { note: raw.note.trim() } : {}),
  });
  return Object.freeze({
    provenance,
    declared: true,
    outOfScope: false,
  });
}

/**
 * Retroactive provenance classification checklist mapping existing BaroCSS CAD checks
 * to their audited provenance class (#4971). Any check ID absent from this registry
 * defaults to `'heuristic'`.
 */
export const CHECK_PROVENANCE_REGISTRY: Readonly<Record<string, ProvenanceRegistryEntry>> = Object.freeze({
  evaluation: Object.freeze({
    checkId: 'evaluation',
    provenance: Object.freeze({ kind: 'verified_tool', tool: 'evaluateDoc' }),
    checklistNote: 'Direct kernel parametric document evaluator output.',
  }),
  brep: Object.freeze({
    checkId: 'brep',
    provenance: Object.freeze({ kind: 'verified_tool', tool: 'checkBrep(strict)' }),
    checklistNote: 'Strict B-Rep manifold, Euler, edge-use, and vertex-gap kernel validator.',
  }),
  brep_manifold: Object.freeze({
    checkId: 'brep_manifold',
    provenance: Object.freeze({ kind: 'verified_tool', tool: 'checkBrep(strict)' }),
    checklistNote: 'Strict B-Rep closed-shell manifoldness verification.',
  }),
  mesh_watertight: Object.freeze({
    checkId: 'mesh_watertight',
    provenance: Object.freeze({ kind: 'verified_tool', tool: 'diagnoseMesh' }),
    checklistNote: 'Triangle mesh closed/hole boundary loop detector.',
  }),
  mesh_manifold: Object.freeze({
    checkId: 'mesh_manifold',
    provenance: Object.freeze({ kind: 'verified_tool', tool: 'diagnoseMesh' }),
    checklistNote: 'Triangle mesh non-manifold and inconsistent-winding edge detector.',
  }),
  mesh_self_intersections: Object.freeze({
    checkId: 'mesh_self_intersections',
    provenance: Object.freeze({ kind: 'verified_tool', tool: 'diagnoseMesh' }),
    checklistNote: 'BVH-accelerated exact triangle-triangle self-intersection detector.',
  }),
  mesh_diagnosis: Object.freeze({
    checkId: 'mesh_diagnosis',
    provenance: Object.freeze({ kind: 'verified_tool', tool: 'diagnoseMesh' }),
    checklistNote: 'Full triangle mesh topology and self-intersection diagnosis.',
  }),
  dfm_wall_thickness: Object.freeze({
    checkId: 'dfm_wall_thickness',
    provenance: Object.freeze({ kind: 'verified_tool', tool: 'analyzeWallThicknessField' }),
    checklistNote: 'Ray-cast B-Rep wall thickness solver.',
  }),
  dfm_cnc_machinability: Object.freeze({
    checkId: 'dfm_cnc_machinability',
    provenance: Object.freeze({ kind: 'verified_tool', tool: 'analyzeCncMachinability' }),
    checklistNote: '3/5-axis CNC accessibility, tool-radius, and aspect-ratio solver.',
  }),
  dfm_mold_undercut: Object.freeze({
    checkId: 'dfm_mold_undercut',
    provenance: Object.freeze({ kind: 'verified_tool', tool: 'analyzeMoldParting' }),
    checklistNote: 'Pull-axis draft angle and undercut triangle classifier.',
  }),
  dfm_overhang: Object.freeze({
    checkId: 'dfm_overhang',
    provenance: Object.freeze({ kind: 'heuristic', note: 'In-house overhang angle rule without external process datasheet.' }),
    checklistNote: 'Custom overhang threshold check (heuristic unless backed by cited printer datasheet).',
  }),
  assembly: Object.freeze({
    checkId: 'assembly',
    provenance: Object.freeze({ kind: 'verified_tool', tool: 'solveAssembly+checkInterference' }),
    checklistNote: 'Assembly constraint solver and 3D solid interference detector.',
  }),
  drawing: Object.freeze({
    checkId: 'drawing',
    provenance: Object.freeze({ kind: 'verified_tool', tool: 'drawingValidator' }),
    checklistNote: '2D projection and drawing rule verifier.',
  }),
  export_validation: Object.freeze({
    checkId: 'export_validation',
    provenance: Object.freeze({ kind: 'verified_tool', tool: 'exportValidation' }),
    checklistNote: 'STEP/STL/GLB export integrity and round-trip verification.',
  }),
  iso_fit_clearance: Object.freeze({
    checkId: 'iso_fit_clearance',
    provenance: Object.freeze({
      kind: 'cited_standard',
      citation: 'ISO-286-1:2010',
      applicabilityRange: Object.freeze({ parameter: 'nominal_diameter_mm', min: 1, max: 3150, unit: 'mm' }),
    }),
    checklistNote: 'ISO 286-1 cylindrical shaft/hole limit & fit table.',
  }),
  requirements: Object.freeze({
    checkId: 'requirements',
    provenance: Object.freeze({ kind: 'heuristic', note: 'User-authored parametric requirement expressions.' }),
    checklistNote: 'Document requirement checks unless individually linked to a cited standard.',
  }),
});

/**
 * Resolve the registered provenance for a known check ID; returns a default `'heuristic'`
 * provenance when the check ID is not registered (#4971).
 */
export function resolveRegisteredCheckProvenance(checkId: string): EvidenceProvenance {
  const key = checkId.trim();
  const hit = CHECK_PROVENANCE_REGISTRY[key];
  if (hit) return hit.provenance;
  return Object.freeze({
    kind: 'heuristic' as const,
    note: `Unclassified check "${key}": defaulted to heuristic provenance.`,
  });
}

/** Return the full retroactive provenance checklist as a deterministic sorted array. */
export function listCheckProvenanceChecklist(): readonly ProvenanceRegistryEntry[] {
  return Object.freeze(
    Object.keys(CHECK_PROVENANCE_REGISTRY)
      .sort()
      .map(k => CHECK_PROVENANCE_REGISTRY[k]),
  );
}
