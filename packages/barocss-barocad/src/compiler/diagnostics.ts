/**
 * Pure, zero-dependency machine-readable refusal diagnostics, Levenshtein
 * nearest-identifier suggestion, and structured remediation hints for `@barocss/barocad`.
 */
import type { KernelDiagnostic } from '@barocss/cad-model/engine';
import { matchSpecificGeometryRefusal } from './diagnosticsGeometryRules.js';
import {
  attachKernelDiagnosticMeta,
  buildGeometryRefusedDiagnostic,
  extractKernelErrorInfo,
  extractKnownRefusalCode,
  hasStructuredKernelLimit,
  isGeometryRefusalSignal,
  REDUCE_PARAM_ORDER,
} from './diagnosticGeometryRefusal.js';
import {
  extractLineAndStatement,
  INFO_NOTICE_RE,
  isSingleTransposition,
  levenshteinDistance,
  parseCouldNotFindRef,
  parseInlineCandidates,
  rankClosestIdentifiers,
  suggestClosestIdentifier,
} from './diagnosticSimilarity.js';
import { matchInvalidBooleanDiagnostic, matchSyntaxDiagnostic } from './diagnosticsSyntaxRules.js';
import type {
  BarocadBrokenRefKind,
  BarocadDiagnostic,
  BarocadErrorContext,
} from './diagnosticTypes.js';

export type {
  BarocadBrokenRefKind,
  BarocadBrokenReference,
  BarocadCoplanarOverlapDiagnostic,
  BarocadDiagnostic,
  BarocadDiagnosticKind,
  BarocadDiagnosticSeverity,
  BarocadErrorContext,
  BarocadRemediation,
  BarocadRemediationAction,
} from './diagnosticTypes.js';
export {
  levenshteinDistance,
  rankClosestIdentifiers,
  suggestClosestIdentifier,
} from './diagnosticSimilarity.js';
export { classifyBarocadWarning } from './diagnosticsWarningRules.js';

function extractInvalidParamName(message: string, statement?: string): string | undefined {
  const fromMsg = message.match(/\b(?:requires positive|Invalid|parameter|option)\s+(?:[a-z]+\s+)?([a-z_][a-z0-9_]*)\b/i);
  if (fromMsg && REDUCE_PARAM_ORDER.includes(fromMsg[1].toLowerCase())) return fromMsg[1].toLowerCase();
  const neg = statement?.match(/(?:^|[\s,(])([a-z_][a-z0-9_]*)\s*=\s*-\d+(?:\.\d+)?/i);
  return neg ? neg[1] : undefined;
}

/**
 * Classifies a BaroCAD compiler, verifier, or kernel refusal message into a
 * machine-readable `BarocadDiagnostic` with an actionable remediation hint.
 */
export function classifyBarocadError(
  message: string,
  context?: BarocadErrorContext,
): BarocadDiagnostic {
  const msg = String(message ?? '');
  const loc = extractLineAndStatement(msg, context);
  const kernelInfo = context?.kernelError !== undefined ? extractKernelErrorInfo(context.kernelError) : undefined;
  const bracketCode = extractKnownRefusalCode(msg);
  const kernelCode = kernelInfo?.code ?? bracketCode;
  const kernelDiag = kernelInfo?.diagnostic;
  return attachKernelDiagnosticMeta(
    classifyBarocadErrorCore(msg, loc, context, kernelCode, bracketCode, kernelDiag),
    kernelCode,
    kernelDiag,
  );
}

function classifyBarocadErrorCore(
  msg: string,
  loc: { line?: number; statement?: string },
  context: BarocadErrorContext | undefined,
  kernelCode: string | undefined,
  bracketCode: string | undefined,
  kernelDiag: KernelDiagnostic | undefined,
): BarocadDiagnostic {

  // 0. Pure lexer/parser syntax errors (unrecognized statements, invalid/missing identifiers, duplicate `as`, invalid syntax, unterminated tokens) must never be shadowed by rules 1-4 (e.g. `subtract`, `union`, `NaN`, `fillet`).
  const syntaxDiag = matchSyntaxDiagnostic(msg, loc);
  if (syntaxDiag) return syntaxDiag;

  // 0b. Decompile/recompile round-trip topology/volume/metadata mismatch (#5924, #6024), failed design check (#5922),
  // spec version / circular param / arc radius mismatch diagnostics (#6080).
  if (/^Round-trip\b.*\b(?:mismatch|diverged|failed)\b/i.test(msg)) {
    return {
      kind: 'roundtrip_mismatch',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        hint: 'Decompile/recompile round-trip diverged; inspect emitted curve segments, topology, mates, checks, studies, or appearances.',
      },
    };
  }
  if (/^Check failed:\s*/i.test(msg)) {
    return { kind: 'check_failed', severity: 'error', message: msg, ...loc, remediation: { action: 'adjust_value', hint: 'Adjust part dimensions or placement so the design check constraint passes.' } };
  }
  if (/\bUnsupported BaroCAD spec version\b/i.test(msg)) {
    return { kind: 'unsupported', severity: 'error', message: msg, ...loc, remediation: { action: 'adjust_value', parameter: 'version', hint: 'Use a supported BaroCAD version header (1.0 or 1.1) or upgrade the compiler.' } };
  }
  if (/\bCircular param dependency:/i.test(msg)) {
    return { kind: 'invalid_params', severity: 'error', message: msg, ...loc, remediation: { action: 'adjust_value', hint: 'Break the circular parameter dependency cycle by replacing one default expression with a non-cyclic value.' } };
  }
  if (/\bArc radius mismatch:/i.test(msg)) {
    return { kind: 'geometry_refused', severity: 'error', message: msg, ...loc, remediation: { action: 'adjust_value', parameter: 'r', hint: 'Adjust arc center, endpoint, or radius so start and end radii match within tolerance.' } };
  }

  // 1. Unknown parameter / option key (e.g. typo `materal=steel`, `raduis=5`).
  const unkParamMatch = msg.match(
    /\bUnknown\s+(?:option|key|parameter|argument|attribute)\s+"([^"]+)"/i,
  );
  if (unkParamMatch || /\bunknown option\b/i.test(msg)) {
    const badKey = unkParamMatch?.[1];
    const allowedMatch = msg.match(/\(allowed:\s*([^)]+)\)/i);
    const dymMatch = msg.match(/did you mean\s+"([^"]+)"/i);
    const allowedFromMsg = allowedMatch
      ? allowedMatch[1].split(',').map((s) => s.trim()).filter(Boolean)
      : [];
    const allowed = allowedFromMsg.length > 0 ? allowedFromMsg : (context?.allowedKeys ?? []);
    const explicitSuggested = dymMatch?.[1];
    const candidates = badKey && allowed.length > 0
      ? rankClosestIdentifiers(badKey, allowed, 3, 3)
      : (explicitSuggested ? [explicitSuggested] : []);
    const suggestedParameter = explicitSuggested ?? candidates[0];
    const hint = suggestedParameter
      ? `Replace unknown parameter "${badKey ?? ''}" with "${suggestedParameter}".`
      : badKey
        ? `Remove or rename unknown parameter "${badKey}"${allowed.length > 0 ? ` (allowed: ${allowed.join(', ')})` : ''}.`
        : 'Replace or remove the unknown option key.';
    return {
      kind: 'unknown_parameter',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'replace_parameter',
        ...(badKey ? { parameter: badKey } : {}),
        ...(suggestedParameter ? { suggestedParameter } : {}),
        ...(candidates.length > 0 ? { candidates } : {}),
        hint,
      },
    };
  }

  // 1b. Unknown tour step directive (#6033).
  const unkTourDir = msg.match(/\bUnknown\s+tour\s+step\s+directive\s+"([^"]+)"/i);
  if (unkTourDir) {
    const badDir = unkTourDir[1];
    const allowedDirs = ['view', 'camera', 'caption', 'duration', 'section', 'isolate', 'floor', 'callout', 'param'];
    const candidates = rankClosestIdentifiers(badDir, allowedDirs, 3, 3);
    const suggestedParameter = candidates[0];
    return {
      kind: 'unknown_parameter',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'replace_parameter',
        parameter: badDir,
        ...(suggestedParameter ? { suggestedParameter } : {}),
        candidates: candidates.length > 0 ? candidates : allowedDirs,
        hint: suggestedParameter
          ? `Replace unknown tour step directive "${badDir}" with "${suggestedParameter}" (allowed: ${allowedDirs.join(', ')}).`
          : `Replace unknown tour step directive "${badDir}" with one of: ${allowedDirs.join(', ')}.`,
      },
    };
  }

  // 1c. Unsupported option with explicit replacement (e.g. `vent pattern=honeycomb does not support count; use slot_w instead`, #5867).
  const replaceOptMatch = msg.match(
    /\bdoes not support\s+([a-z_][a-z0-9_]*)\s*;\s*use\s+([a-z_][a-z0-9_]*)\s+instead\b/i,
  );
  if (replaceOptMatch) {
    const badParam = replaceOptMatch[1];
    const goodParam = replaceOptMatch[2];
    return {
      kind: 'invalid_params',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'replace_parameter',
        parameter: badParam,
        suggestedParameter: goodParam,
        candidates: [goodParam],
        hint: `Replace "${badParam}" with "${goodParam}".`,
      },
    };
  }

  // 2. Unknown reference (anchor, body, sketch, material, part, subassembly, plane, identifier, or missing face/edge).
  const missingFaceOrEdge = parseCouldNotFindRef(msg);
  if (missingFaceOrEdge) {
    const hint = missingFaceOrEdge.suggestedReference
      ? `Replace missing ${missingFaceOrEdge.refKind} "${missingFaceOrEdge.missingRef}" with "${missingFaceOrEdge.suggestedReference}".`
      : `Update missing ${missingFaceOrEdge.refKind} "${missingFaceOrEdge.missingRef}" on "${missingFaceOrEdge.targetBody}" using a surviving candidate.`;
    return {
      kind: 'unknown_reference',
      severity: 'error',
      message: msg,
      ...loc,
      brokenRef: {
        refKind: missingFaceOrEdge.refKind,
        missingRef: missingFaceOrEdge.missingRef,
        featureKind: missingFaceOrEdge.featureKind,
        targetBody: missingFaceOrEdge.targetBody,
        candidates: missingFaceOrEdge.candidates,
      },
      remediation: {
        action: 'replace_reference',
        ...(missingFaceOrEdge.suggestedReference ? { suggestedReference: missingFaceOrEdge.suggestedReference } : {}),
        ...(missingFaceOrEdge.candidates.length > 0 ? { candidates: missingFaceOrEdge.candidates } : {}),
        hint,
      },
    };
  }
  const unkRefMatch = msg.match(
    /\bUnknown\s+(?:tank\s+)?(anchor|body(?:\s+or\s+part)?|sketch|material|part|subassembly|plane|identifier|import|isolate\s+target)\s+"([^"]+)"/i,
  );
  if (unkRefMatch) {
    const rawKind = unkRefMatch[1].toLowerCase();
    const refKind = (rawKind.startsWith('isolate') || rawKind.startsWith('body') ? 'body' : rawKind === 'import' ? 'identifier' : rawKind) as BarocadBrokenRefKind;
    const badRef = unkRefMatch[2];
    const dymMatch = msg.match(/did you mean\s+"([^"]+)"/i);
    const inlineCands = parseInlineCandidates(msg);
    const pool = inlineCands.length > 0 ? inlineCands : (context?.candidates ?? []);
    const ranked = pool.length > 0 ? rankClosestIdentifiers(badRef, pool, 3, 3) : [];
    const suggestedReference = dymMatch?.[1] ?? ranked[0] ?? inlineCands[0];
    const candidates = inlineCands.length > 0
      ? inlineCands
      : (ranked.length > 0 ? ranked : (suggestedReference ? [suggestedReference] : []));
    const hint = suggestedReference
      ? `Replace unknown ${refKind} "${badRef}" with "${suggestedReference}"${inlineCands.length > 1 ? ` (available: ${inlineCands.join(', ')})` : ''}.`
      : `Define or correct the referenced ${refKind} "${badRef}" before using it.`;
    return {
      kind: 'unknown_reference',
      severity: 'error',
      message: msg,
      ...loc,
      brokenRef: {
        refKind,
        missingRef: badRef,
        candidates,
      },
      remediation: {
        action: 'replace_reference',
        ...(suggestedReference ? { suggestedReference } : {}),
        ...(candidates.length > 0 ? { candidates } : {}),
        hint,
      },
    };
  }

  if (/\bCircular import detected:/i.test(msg)) {
    return { kind: 'invalid_params', severity: 'error', message: msg, ...loc, remediation: { action: 'replace_reference', hint: 'Break the circular import cycle so sub-part dependencies form a DAG.' } };
  }
  const impBudget = /\bImport nesting depth exceeded\b/i.test(msg)
    ? ['maxImportDepth', 'Flatten nested sub-part imports or increase maxImportDepth.'] as const
    : /\bImport read budget exceeded\b/i.test(msg)
      ? ['maxImportReads', 'Reduce total sibling import references or increase maxImportReads.'] as const
      : null;
  if (impBudget) {
    return { kind: 'invalid_params', severity: 'error', message: msg, ...loc, remediation: { action: 'adjust_value', parameter: impBudget[0], hint: impBudget[1] } };
  }

  // 3. Invalid parameter enum or value / range / sign / domain (checked before generic geometry terms so `Invalid chamfer edges filter "end"` and `cylinder c r=-5` classify accurately).
  const unkPresetMatch = msg.match(
    /\bUnknown\s+material\s+preset\s+"([^"]*)"\s*\(expected\s+one\s+of:\s*([^)]+)\)/i,
  );
  if (unkPresetMatch) {
    const badPreset = unkPresetMatch[1];
    const candidates = unkPresetMatch[2].split(',').map((s) => s.trim()).filter(Boolean);
    let suggested = badPreset ? suggestClosestIdentifier(badPreset, candidates, 3) : undefined;
    if (!suggested && badPreset) {
      const badLower = badPreset.toLowerCase();
      const badToks = new Set(badLower.split(/[_\s-]+/).filter((t) => t.length >= 2));
      let bestScore = 0;
      let bestDist = Infinity;
      for (const cand of candidates) {
        const cToks = cand.toLowerCase().split('_');
        let score = 0;
        for (const t of cToks) if (badToks.has(t)) score += t.length;
        if (score <= 0) continue;
        const dist = levenshteinDistance(badLower, cand.toLowerCase());
        if (score > bestScore || (score === bestScore && dist < bestDist)) {
          bestScore = score;
          bestDist = dist;
          suggested = cand;
        }
      }
    }
    return {
      kind: 'invalid_params',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: 'preset',
        ...(suggested ? { suggestedParameter: suggested } : {}),
        candidates,
        hint: suggested
          ? `Replace unknown material preset "${badPreset}" with "${suggested}" (allowed: ${candidates.join(', ')}).`
          : `Replace unknown material preset "${badPreset}" with one of: ${candidates.join(', ')}.`,
      },
    };
  }
  // 3a. Unknown tour step view/camera preset (#6033) & unknown sketch hole shape (#6001) — never syntax_error or reduce_50.
  const unkTourView = msg.match(/\bUnknown\s+tour\s+step\s+(view|camera\s+preset)\s+"([^"]*)"/i);
  if (unkTourView) {
    const parameter = unkTourView[1].toLowerCase().startsWith('camera') ? 'camera' : 'view';
    const badVal = unkTourView[2];
    const candidates = ['iso', 'front', 'back', 'left', 'right', 'top', 'bottom', 'side', 'hero-low'];
    const suggested = badVal ? suggestClosestIdentifier(badVal, candidates, 3) : undefined;
    return {
      kind: 'invalid_params',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter,
        ...(suggested ? { suggestedParameter: suggested } : {}),
        candidates,
        hint: suggested
          ? `Replace unknown tour step ${parameter} "${badVal}" with "${suggested}" (expected: ${candidates.join(' | ')}).`
          : `Replace unknown tour step ${parameter} "${badVal}" with one of: ${candidates.join(' | ')}.`,
      },
    };
  }
  const unkHoleShape = msg.match(/\bUnknown\s+hole\s+shape\s+"([^"]*)"\s*\(expected\s+([^)]+)\)/i);
  if (unkHoleShape) {
    const badShape = unkHoleShape[1];
    const candidates = unkHoleShape[2].split(/\s*\|\s*/).map((s) => s.trim()).filter(Boolean);
    const suggested = badShape ? suggestClosestIdentifier(badShape, candidates, 3) : undefined;
    return {
      kind: 'invalid_params',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: 'hole',
        ...(suggested ? { suggestedParameter: suggested } : {}),
        candidates,
        hint: suggested
          ? `Replace unknown hole shape "${badShape}" with "${suggested}" (expected: ${candidates.join(' | ')}).`
          : `Replace unknown hole shape "${badShape}" with one of: ${candidates.join(' | ')} (for text cutouts, use a separate sketch text + extrude + subtract).`,
      },
    };
  }
  // 3a-bis. Missing required named parameter (`pipe_flange bcd is required`, etc.), flex_pipe zero chord, and split gap options (#6056, #6067).
  const reqParamMatch = msg.match(/\b[A-Za-z_][A-Za-z0-9_]*\s+([a-z_][a-z0-9_]*)\s+is\s+required\b/i);
  if (reqParamMatch) {
    const parameter = reqParamMatch[1].toLowerCase();
    return {
      kind: 'invalid_params',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter,
        hint: `Specify required parameter "${parameter}=<value>" on this statement.`,
      },
    };
  }
  if (/\bchord\s+distance\s+must\s+be\b/i.test(msg)) {
    return {
      kind: 'invalid_params',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: 'to',
        hint: 'Separate from= and to= endpoints so chord distance is strictly positive (>= 0.001 mm).',
      },
    };
  }
  if (/\bsplit\s+gap=\s*(?:requires\s+keep=both|is\s+only\s+supported)|Invalid\s+split\s+gap\b/i.test(msg)) {
    return {
      kind: 'invalid_params',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: 'gap',
        hint: 'Use a finite non-negative gap=<mm> together with keep=both on split.',
      },
    };
  }
  const invalidEnumMatch = msg.match(
    /\bInvalid\s+[A-Za-z_][A-Za-z0-9_]*\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+filter)?\s+"([^"]*)"\s*\(expected\s+([^)]+)\)/i,
  );
  if (invalidEnumMatch && !/expected\s+\[/i.test(invalidEnumMatch[0])) {
    const expectedRaw = invalidEnumMatch[3];
    const hasPipe = expectedRaw.includes('|');
    const rawTokens = hasPipe
      ? expectedRaw.split(/\s*\|\s*/).map((s) => s.trim()).filter(Boolean)
      : expectedRaw.includes(',')
        ? expectedRaw.split(/\s*,\s*/).map((s) => s.trim()).filter(Boolean)
        : [];
    const enumTokenRe = /^[A-Za-z0-9_+-]+$/;
    const candidates = rawTokens.filter((s) => enumTokenRe.test(s));
    const isCleanEnum = hasPipe
      ? candidates.length >= 2
      : rawTokens.length >= 2 && candidates.length === rawTokens.length;
    if (isCleanEnum) {
      const parameter = invalidEnumMatch[1].toLowerCase();
      const badVal = invalidEnumMatch[2];
      const badLower = badVal.toLowerCase();
      const enumMaxDist = badVal.length <= 3 ? 1 : 2;
      const suggested = badVal
        ? (suggestClosestIdentifier(badVal, candidates, enumMaxDist)
          ?? candidates.find((c) => isSingleTransposition(badLower, c.toLowerCase())))
        : undefined;
      return {
        kind: 'invalid_params',
        severity: 'error',
        message: msg,
        ...loc,
        remediation: {
          action: 'adjust_value',
          parameter,
          ...(suggested ? { suggestedParameter: suggested } : {}),
          candidates,
          hint: suggested
            ? `Replace invalid ${parameter} value "${badVal}" with "${suggested}" (allowed: ${candidates.join(' | ')}).`
            : `Replace invalid ${parameter} value "${badVal}" with one of: ${candidates.join(' | ')}.`,
        },
      };
    }
    const parameter = invalidEnumMatch[1].toLowerCase();
    return {
      kind: 'invalid_params',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter,
        hint: `Adjust ${parameter} value "${invalidEnumMatch[2]}" to satisfy expected ${expectedRaw.trim()}.`,
      },
    };
  }
  const boolDiag = matchInvalidBooleanDiagnostic(msg, loc, suggestClosestIdentifier);
  if (boolDiag) return boolDiag;
  if (
    /\b(must be (?:(?:an?\s+)?(?:positive|non-negative|finite|greater|less|between|integer))|Expected (?:finite|positive|integer|number)|out of range|outside declared range|Division by zero|Domain error|requires (?:positive|non-zero|integer|finite|labels=deg)|is supported only with mode=decal|Invalid (?:number|length|angle|dimension|radius|thickness|count|maxTotalInstances|maxImportDepth|maxImportReads)|not finite|NaN|Infinity)\b|\(expected\s+[+-]?\d+(?:\.\d+)?\.\.[+-]?\d+(?:\.\d+)?\)/i.test(msg)
  ) {
    const parameter = extractInvalidParamName(msg, loc.statement);
    return {
      kind: 'invalid_params',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        ...(parameter ? { parameter } : {}),
        hint: parameter
          ? `Adjust "${parameter}" to satisfy its valid positive/finite range.`
          : 'Adjust the numeric parameter value to satisfy its valid domain/range.',
      },
    };
  }

  // 3b. Informational notices (e.g. skipped clearance checks, motion sweep ratio) must be checked
  // before geometry_refused (which matches `\bsweep\b`) and must not become syntax_error.
  const noOpErrMatch = msg.match(/^Motion sweep for param "([^"]+)" produced zero geometric change/i);
  if (noOpErrMatch) {
    const param = noOpErrMatch[1];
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
  if (INFO_NOTICE_RE.test(msg)) {
    return {
      kind: 'info',
      severity: 'info',
      message: msg,
      ...loc,
    };
  }

  // 4. Geometry refusal (specific topological/sheet/surface/sketch/powertrain refusals first, then generic fillet/chamfer/shell/etc.).
  const specific = matchSpecificGeometryRefusal(msg, loc, kernelCode, hasStructuredKernelLimit(kernelDiag));
  if (specific) return specific;
  if (isGeometryRefusalSignal(msg, kernelCode, bracketCode, kernelDiag)) {
    return buildGeometryRefusedDiagnostic(msg, loc, 'error', { code: kernelCode, diagnostic: kernelDiag });
  }

  // 5. Unsupported feature / kernel limitation.
  if (/\b(not supported|does not support|unsupported|not implemented|engine gap|kernel limitation|cannot be combined)\b/i.test(msg)) {
    return { kind: 'unsupported', severity: 'error', message: msg, ...loc, remediation: { action: 'check_syntax', hint: 'Replace this unsupported construct or option combination with a supported alternative.' } };
  }

  // 5b. COTS / domain parameter clearance & range refusals (evaluated after geometry_refused).
  if (
    /\b(must be (?:at least|at most)|must (?:leave|exceed|stay|extend)(?:\s+\S+)?\s+at least|must (?:not exceed|clear|lie between|stay clear of|stay within|reach past|be narrower than|exceed)\b|leaves (?:less than|too little|insufficient)\b|leave less than\b|exceeds (?:safe|available|clear span|base length)\b|breaks through\b)/i.test(msg)
  ) {
    const parameter = extractInvalidParamName(msg, loc.statement);
    return {
      kind: 'invalid_params',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        ...(parameter ? { parameter } : {}),
        hint: parameter
          ? `Adjust "${parameter}" to satisfy its valid positive/finite range.`
          : 'Adjust the numeric parameter value to satisfy its valid domain/range.',
      },
    };
  }

  // 6. Syntax / parse / structural error.
  const isArraySyntax = /Unterminated\s+[^\n]*(?:\[|array)|\bpolygon\b|\[/i.test(msg);
  return {
    kind: 'syntax_error',
    severity: 'error',
    message: msg,
    ...loc,
    remediation: {
      action: 'check_syntax',
      hint: isArraySyntax
        ? 'Check statement syntax, required arguments, quotes, and bracket balance, and keep arrays on a single line.'
        : 'Check statement syntax, required arguments, quotes, and bracket balance on this line.',
    },
  };
}
