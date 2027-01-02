/**
 * Non-fatal compiler/verifier warning classifier extracted from `diagnostics.ts`
 * to keep `diagnostics.ts` concise and cycle-free.
 */
import { buildGeometryRefusedDiagnostic } from './diagnosticGeometryRefusal.js';
import {
  extractLineAndStatement,
  INFO_NOTICE_RE,
  parseSkippedBrokenRef,
} from './diagnosticSimilarity.js';
import type { BarocadDiagnostic, BarocadErrorContext } from './diagnosticTypes.js';

/**
 * Classifies a non-fatal BaroCAD compiler or verifier warning without ever falling
 * back to `syntax_error` / `check_syntax`.
 */
export function classifyBarocadWarning(
  message: string,
  context?: BarocadErrorContext,
): BarocadDiagnostic {
  const msg = String(message ?? '');
  const loc = extractLineAndStatement(msg, context);

  // 1. Pure informational notices (skipped clearance checks, motion sweep ratio).
  if (INFO_NOTICE_RE.test(msg)) {
    return {
      kind: 'info',
      severity: 'info',
      message: msg,
      ...loc,
    };
  }

  // 1b. Same-facing coplanar overlap (z-fighting) warnings — check before generic interference/overlap rules.
  const coplanarMatch = msg.match(
    /^Coplanar overlap(?:\s*\(z-fighting\))?\s+between\s+"([^"]+)"\s+and\s+"([^"]+)"\s+on\s+plane\s+(x|y|z|custom)=([+-]?\d+(?:\.\d+)?)\s*\((\d+(?:\.\d+)?)\s*mm\^?2(?:,\s*\d+\s*facets?)?\)/i,
  );
  if (coplanarMatch) {
    const [, bodyA, bodyB, axisRaw, offRaw, areaRaw] = coplanarMatch;
    return {
      kind: 'coplanar_overlap',
      severity: 'warning',
      message: msg,
      ...loc,
      coplanarOverlap: {
        bodies: [bodyA, bodyB],
        plane: { axis: axisRaw.toLowerCase() as 'x' | 'y' | 'z' | 'custom', offset: Number(offRaw) },
        areaMm2: Number(areaRaw),
      },
      remediation: {
        action: 'adjust_value',
        hint: 'Union coplanar bodies or offset one face by >= 0.1 mm to eliminate z-fighting.',
      },
    };
  }

  // 2. Assembly clearance / motion interference warnings.
  if (/\b(?:Assembly clearance detected\b.*\boverlapping\b|interference\b)/i.test(msg)) {
    const pairsPart = msg.match(/(?:mm\^?3(?:\s*\([^:]+\))?):\s*(.+?)\.?$/i)?.[1]?.trim();
    return {
      kind: 'interference_detected',
      severity: 'warning',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        hint: pairsPart
          ? `Separate or union overlapping pair(s): ${pairsPart}.`
          : 'Separate overlapping parts or increase clearance between mating bodies.',
      },
    };
  }

  // 2b. Unbound / no-op motion sweep parameters or empty motion sweep.
  const noOpMatch = msg.match(/^Motion sweep for param "([^"]+)" produced zero geometric change/i);
  if (noOpMatch) {
    const param = noOpMatch[1];
    return {
      kind: 'motion_no_op',
      severity: 'warning',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: param,
        hint: `Bind param "${param}" to geometry or a mate, or remove it from the motion sweep.`,
      },
    };
  }
  if (/^Motion sweep found 0 sweepable parameters\b/i.test(msg)) {
    return {
      kind: 'motion_no_op',
      severity: 'warning',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        hint: 'Add a [min..max] range to a kinematic param or declare mate revolute|slider limits=[min, max].',
      },
    };
  }

  // 3. Auto-clamped geometry warnings (e.g. `pipe ... bend_r ... clamped to ...`).
  if (/\b(?:emboss|engrave)\s+text\s+"[^"]+".*(?:overflows|extends past|targets a non-planar surface)\b/i.test(msg)) {
    const sizeMatch = msg.match(/\bsize<=([0-9.]+)/i);
    return {
      kind: 'geometry_clamped',
      severity: 'warning',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: 'size',
        hint: sizeMatch
          ? `Reduce text size to <= ${sizeMatch[1]} mm, adjust at=[u,v], or target a wider face.`
          : 'Reduce text size, adjust at=[u,v], or target a wider face.',
      },
    };
  }
  if (/\brecovered straight edge\s+"[^"]+"\s+via linear overrun\b/i.test(msg)) {
    const midMatch = msg.match(/recommended midpoint\s+\[([^\]]+)\]/i);
    return {
      kind: 'geometry_clamped',
      severity: 'warning',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: 'edges',
        hint: midMatch
          ? `Update edges=near(...) coordinate to the recommended edge midpoint [${midMatch[1]}].`
          : 'Update edges=near(...) coordinate to lie directly on the target edge.',
      },
    };
  }
  if (/\b(?:clamped to|exceeds segment limit)\b/i.test(msg)) {
    const clampedParam = msg.match(/\b(bend_r|corner_r)\b/i)?.[1]?.toLowerCase();
    return {
      kind: 'geometry_clamped',
      severity: 'warning',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        ...(clampedParam ? { parameter: clampedParam } : {}),
        hint: 'Reduce the requested bend/corner radius or lengthen adjacent segments to avoid clamping.',
      },
    };
  }

  // 3a. Unknown or ambiguous `render: isolate` body target (#6000).
  const isolateMissing = msg.match(/^render:\s*isolate target\s+"([^"]+)"\s+(matched no body|is ambiguous)/i);
  if (isolateMissing) {
    const missingRef = isolateMissing[1];
    const candMatch = msg.match(/\(candidates:\s*([^)]+)\)/i);
    const candidates = candMatch
      ? candMatch[1].split(',').map((s) => s.trim()).filter(Boolean)
      : [];
    return {
      kind: 'unknown_reference',
      severity: 'warning',
      message: msg,
      ...loc,
      remediation: {
        action: 'replace_reference',
        ...(candidates.length > 0 ? { candidates } : {}),
        hint: candidates.length > 0
          ? `Replace render: isolate "${missingRef}" with an existing body or part ID (e.g. ${candidates[0]}).`
          : `Check that render: isolate "${missingRef}" matches an emitted body or part ID.`,
      },
    };
  }

  // 3b. Broken or ambiguous face/edge reference warnings from skipped modifiers.
  const skippedRef = parseSkippedBrokenRef(msg);
  if (skippedRef) {
    const hint = skippedRef.ambiguous
      ? `Disambiguate ${skippedRef.refKind} "${skippedRef.missingRef}" on "${skippedRef.targetBody}" using one of the surviving candidates.`
      : skippedRef.suggestedReference
        ? `Replace missing ${skippedRef.refKind} "${skippedRef.missingRef}" with "${skippedRef.suggestedReference}".`
        : `Update missing ${skippedRef.refKind} "${skippedRef.missingRef}" on "${skippedRef.targetBody}" using a surviving candidate.`;
    return {
      kind: 'unknown_reference',
      severity: 'warning',
      message: msg,
      ...loc,
      brokenRef: {
        refKind: skippedRef.refKind,
        missingRef: skippedRef.missingRef,
        featureKind: skippedRef.featureKind,
        targetBody: skippedRef.targetBody,
        candidates: skippedRef.candidates,
      },
      remediation: {
        action: 'replace_reference',
        ...(skippedRef.suggestedReference ? { suggestedReference: skippedRef.suggestedReference } : {}),
        ...(skippedRef.candidates.length > 0 ? { candidates: skippedRef.candidates } : {}),
        hint,
      },
    };
  }

  // 3c. Failed design `check` constraint warnings (#5922) & quantitative cut-miss warnings (#6080).
  if (/^Check failed:\s*/i.test(msg)) {
    return {
      kind: 'check_failed',
      severity: 'warning',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        hint: 'Adjust part dimensions or placement so the design check constraint passes.',
      },
    };
  }
  if (/\bCut miss warning:/i.test(msg)) {
    return {
      kind: 'geometry_clamped',
      severity: 'warning',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        hint: 'Shift the cutting tool or hole coordinates by the reported bbox delta so it intersects the stock body.',
      },
    };
  }

  // 4. Known non-fatal geometry skip / partial-application warnings (fillet/chamfer/shell).
  if (/\b(?:skipped|partially applied)\s+(?:fillet|chamfer|shell)\b|\[TANGENT_FACES\]|\bmeet tangentially\b/i.test(msg)) {
    return buildGeometryRefusedDiagnostic(msg, loc, 'warning');
  }

  // 5. Safe default for all other warnings: never emit syntax_error / check_syntax.
  return {
    kind: 'info',
    severity: 'warning',
    message: msg,
    ...loc,
  };
}
