// AST definitions, token types, and canonical first-class builder catalog for @barocss/cad-lang.
import type { BodyRef, StudioDoc } from '@barocss/cad-model/doc';

export type CodeCadTokenKind = 'ident' | 'number' | 'string' | 'punct' | 'eof';

export interface CodeCadToken {
  readonly kind: CodeCadTokenKind;
  readonly value: string;
  readonly line: number;
  readonly col: number;
}

export interface CodeCadBuilderSpec {
  readonly callee: string;
  readonly nodeKind: string;
  readonly category: 'sketch' | 'primary' | 'modifier' | 'pattern' | 'boolean' | 'transform' | 'datum' | 'sheet-metal';
  readonly signature: string;
  readonly summary: string;
}

/**
 * Canonical catalog of all 27 first-class v1 builders in `@barocss/cad-lang`.
 * Every other `ModelNode` kind round-trips losslessly through `node({ kind: "...", ... })`.
 */
export const FIRST_CLASS_BUILDERS: readonly CodeCadBuilderSpec[] = Object.freeze([
  { callee: 'sketch.rectangle', nodeKind: 'sketch', category: 'sketch', signature: 'sketch.rectangle({ min, max, plane?, ... })', summary: 'Axis-aligned rectangular 2D sketch profile.' },
  { callee: 'sketch.circle', nodeKind: 'sketch', category: 'sketch', signature: 'sketch.circle({ center, radius, plane?, ... })', summary: 'Circular 2D sketch profile.' },
  { callee: 'sketch.polygon', nodeKind: 'sketch', category: 'sketch', signature: 'sketch.polygon({ points, plane?, ... })', summary: 'Closed 2D polygon sketch profile.' },
  { callee: 'sketch.loop', nodeKind: 'sketch', category: 'sketch', signature: 'sketch.loop({ segments, plane?, closed?, ... })', summary: 'Analytic line/arc/bezier loop 2D sketch profile.' },
  { callee: 'extrude', nodeKind: 'extrude', category: 'primary', signature: 'extrude(sketchRef, { height, ... })', summary: 'Linearly extrude a sketch profile into a solid body.' },
  { callee: 'revolve', nodeKind: 'revolve', category: 'primary', signature: 'revolve(sketchRef, { axis, angle?, ... })', summary: 'Revolve a sketch profile around an axis.' },
  { callee: 'loft', nodeKind: 'loft', category: 'primary', signature: 'loft({ sections, smooth?, from?, guide?, guides? })', summary: 'Loft a smooth or ruled solid through multiple sketch sections.' },
  { callee: 'sweep', nodeKind: 'sweep', category: 'primary', signature: 'sweep(sketchRef, { path })', summary: 'Sweep a sketch profile along a straight/bend path.' },
  { callee: 'hole', nodeKind: 'hole', category: 'modifier', signature: 'hole(bodyRef, { center, radius, ... })', summary: 'Drill a parametric cylindrical/countersunk hole in a body.' },
  { callee: 'fillet', nodeKind: 'fillet', category: 'modifier', signature: 'fillet(bodyRef, { edges, radius, ... })', summary: 'Apply constant-radius edge fillets to selected edges.' },
  { callee: 'chamfer', nodeKind: 'chamfer', category: 'modifier', signature: 'chamfer(bodyRef, { edges, distance, ... })', summary: 'Apply bevel chamfers to selected edges.' },
  { callee: 'shell', nodeKind: 'shell', category: 'modifier', signature: 'shell(bodyRef, { thickness, open, ... })', summary: 'Hollow a solid body to a uniform wall thickness.' },
  { callee: 'draft', nodeKind: 'draft', category: 'modifier', signature: 'draft(bodyRef, { faces, angle, pull?, neutral?, hingeEdge? })', summary: 'Apply tapered draft angles to selected faces.' },
  { callee: 'rib', nodeKind: 'rib', category: 'modifier', signature: 'rib(bodyRef, { min, max })', summary: 'Add a structural reinforcing rib to a solid body.' },
  { callee: 'split', nodeKind: 'split', category: 'modifier', signature: 'split(bodyRef, { at, axis, normal?, outputSide? })', summary: 'Split a solid body across a plane into positive/negative halves.' },
  { callee: 'pattern.linear', nodeKind: 'linear-pattern', category: 'pattern', signature: 'pattern.linear(bodyRef, { axis, spacing, count })', summary: 'Declarative parametric linear array pattern.' },
  { callee: 'pattern.circular', nodeKind: 'circular-pattern', category: 'pattern', signature: 'pattern.circular(bodyRef, { axis, angle, count, pivot?, span? })', summary: 'Declarative parametric circular array pattern.' },
  { callee: 'boolean.union', nodeKind: 'union', category: 'boolean', signature: 'boolean.union(leftRef, rightRef, opts?)', summary: 'Fuse two solid bodies into one.' },
  { callee: 'boolean.intersect', nodeKind: 'intersect', category: 'boolean', signature: 'boolean.intersect(leftRef, rightRef, opts?)', summary: 'Intersect two solid bodies.' },
  { callee: 'boolean.difference', nodeKind: 'difference', category: 'boolean', signature: 'boolean.difference(parentRef, toolRef, opts?)', summary: 'Subtract a tool body from a parent body.' },
  { callee: 'translate', nodeKind: 'translate', category: 'transform', signature: 'translate(bodyRef, { offset })', summary: 'Translate a body by a 3D offset vector.' },
  { callee: 'rotate', nodeKind: 'rotate', category: 'transform', signature: 'rotate(bodyRef, { axis, angle, pivot? })', summary: 'Rotate a body around an axis.' },
  { callee: 'mirror', nodeKind: 'mirror', category: 'transform', signature: 'mirror(bodyRef, { plane, keep? })', summary: 'Mirror a body across a coordinate plane.' },
  { callee: 'scale', nodeKind: 'scale', category: 'transform', signature: 'scale(bodyRef, { factor, pivot? })', summary: 'Uniformly or non-uniformly scale a body.' },
  { callee: 'offsetPlane', nodeKind: 'offset-plane', category: 'datum', signature: 'offsetPlane({ base, offset, ... })', summary: 'Create a parametric offset construction plane.' },
  { callee: 'sheet.base', nodeKind: 'sheet-base', category: 'sheet-metal', signature: 'sheet.base(sketchRef, { thickness, bendRadius, kFactor? })', summary: 'Create a sheet-metal base flange from a sketch.' },
  { callee: 'sheet.flange', nodeKind: 'sheet-flange', category: 'sheet-metal', signature: 'sheet.flange(bodyRef, { edges, length, angleDegrees?, bendRadius? })', summary: 'Add a bent sheet-metal edge flange.' },
]);

/**
 * Representative specialized `ModelNode.kind` categories intentionally emitted via lossless `node({...})`
 * fallback in v1 (documented in `SPEC.md` Section 3.2).
 */
export const FALLBACK_BOUNDARY_KINDS: readonly string[] = Object.freeze([
  'linear-span-pattern',
  'linear-feature-pattern',
  'fill-feature-pattern',
  'curve-feature-pattern',
  'sweep-curve',
  'carve-views',
  'face-fillet',
  'full-round',
  'face-dome',
  'face-thread',
  'face-knurl',
  'crush-rib',
  'rectangular-relief',
  'sheet-hem',
  'sheet-jog',
  'sheet-bend',
  'sheet-contour',
  'sheet-corner-relief',
  'sheet-path-flange',
  'import',
  'base-feature',
  'mesh',
  'point-cloud',
  'thread',
]);

export interface CodeCadRefValue {
  readonly __codeCadRef: true;
  readonly node: number;
  readonly side: BodyRef['side'];
}

export function isCodeCadRefValue(v: unknown): v is CodeCadRefValue {
  return !!v && typeof v === 'object' && (v as CodeCadRefValue).__codeCadRef === true;
}

export const FORBIDDEN_DSL_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
export const MAX_PARSE_DEPTH = 64;
export const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Policy controlling how non-timeline document-level fields (`render`, `bodies`, `configurations`,
 * `mates`, `instances`, `drawing`, `requirements`, etc.) are handled during Code-CAD emission (#4119).
 */
export type CodeCadDocumentFieldsMode = 'preserve' | 'omit' | 'refuse';

/**
 * Core `StudioDoc` fields represented natively by the Code-CAD header and `param` / `const` / `export` statements.
 * All other defined own properties on `StudioDoc` are treated as document-level metadata fields.
 */
export const CODECAD_CORE_DOC_FIELDS: ReadonlySet<string> = new Set([
  'format',
  'schema',
  'units',
  'nextId',
  'parameters',
  'parameterExpressions',
  'nodes',
  'outputs',
]);

/** Extract all non-core, defined own document-level metadata fields in deterministic sorted key order. */
export function extractDocumentMetadata(doc: StudioDoc): Record<string, unknown> {
  const raw = doc as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const keys = Object.keys(raw).sort();
  for (const k of keys) {
    if (CODECAD_CORE_DOC_FIELDS.has(k) || FORBIDDEN_DSL_KEYS.has(k)) continue;
    const val = raw[k];
    if (val !== undefined) {
      out[k] = val;
    }
  }
  return out;
}

/** Return the sorted list of present non-core document-level metadata field names on `doc`. */
export function listDocumentMetadataFields(doc: StudioDoc): readonly string[] {
  return Object.keys(extractDocumentMetadata(doc));
}

/** Deterministic sorted-key canonical JSON literal serializer (zero Dim rewriting; exact lossless JSON). */
export function formatCanonicalJsonLiteral(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map(el => (el === undefined ? 'null' : formatCanonicalJsonLiteral(el))).join(', ')}]`;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter(k => !FORBIDDEN_DSL_KEYS.has(k) && obj[k] !== undefined)
      .sort();
    if (keys.length === 0) return '{}';
    return `{ ${keys.map(k => `${JSON.stringify(k)}: ${formatCanonicalJsonLiteral(obj[k])}`).join(', ')} }`;
  }
  return 'null';
}
