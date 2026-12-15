// AST definitions, token types, and canonical first-class builder catalog for @barocss/cad-lang.
import type { BodyRef } from '@barocss/cad-model/doc';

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
  readonly category: 'sketch' | 'primary' | 'modifier' | 'boolean' | 'transform' | 'datum' | 'sheet-metal';
  readonly signature: string;
  readonly summary: string;
}

/**
 * Canonical catalog of all 19 first-class v1 builders in `@barocss/cad-lang`.
 * Every other `ModelNode` kind round-trips losslessly through `node({ kind: "...", ... })`.
 */
export const FIRST_CLASS_BUILDERS: readonly CodeCadBuilderSpec[] = Object.freeze([
  { callee: 'sketch.rectangle', nodeKind: 'sketch', category: 'sketch', signature: 'sketch.rectangle({ min, max, plane?, ... })', summary: 'Axis-aligned rectangular 2D sketch profile.' },
  { callee: 'sketch.circle', nodeKind: 'sketch', category: 'sketch', signature: 'sketch.circle({ center, radius, plane?, ... })', summary: 'Circular 2D sketch profile.' },
  { callee: 'sketch.polygon', nodeKind: 'sketch', category: 'sketch', signature: 'sketch.polygon({ points, plane?, ... })', summary: 'Closed 2D polygon sketch profile.' },
  { callee: 'extrude', nodeKind: 'extrude', category: 'primary', signature: 'extrude(sketchRef, { height, ... })', summary: 'Linearly extrude a sketch profile into a solid body.' },
  { callee: 'revolve', nodeKind: 'revolve', category: 'primary', signature: 'revolve(sketchRef, { axis, angle?, ... })', summary: 'Revolve a sketch profile around an axis.' },
  { callee: 'hole', nodeKind: 'hole', category: 'modifier', signature: 'hole(bodyRef, { center, radius, ... })', summary: 'Drill a parametric cylindrical/countersunk hole in a body.' },
  { callee: 'fillet', nodeKind: 'fillet', category: 'modifier', signature: 'fillet(bodyRef, { edges, radius, ... })', summary: 'Apply constant-radius edge fillets to selected edges.' },
  { callee: 'chamfer', nodeKind: 'chamfer', category: 'modifier', signature: 'chamfer(bodyRef, { edges, distance, ... })', summary: 'Apply bevel chamfers to selected edges.' },
  { callee: 'shell', nodeKind: 'shell', category: 'modifier', signature: 'shell(bodyRef, { thickness, openFaces?, ... })', summary: 'Hollow a solid body to a uniform wall thickness.' },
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
