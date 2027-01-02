import { parseCommandHead, parseQuotedArgHead } from './astDispatch.js';
import { suggestClosestIdentifier } from './diagnostics.js';
import { cloneEnvWithSymbols, getOrAttachEnvSymbols } from '../expr.js';
import type { BarocadAnchorSpec, BarocadCalloutSpec } from '../types.js';
import { tryEmitParamLetOrFnDeclaration } from './paramAndFormulaDeclarations.js';
import {
  assertAllowedKvKeys,
  diagnoseStatementIdentifierError,
  eulerXYZToMat3,
  evalLengthExpr,
  mulMat3Vec3,
  parseColor,
  parseKvArgs,
  parseScalarVec3,
  parseVec3,
  splitTopLevelCommas,
  type ExpectedSlotDim,
} from './parseHelpers.js';
import { reflectVec3, type MirrorPlane } from './placeTransforms.js';
import type { GeometryScopeSpec } from './types.js';

const VALID_ANCHOR_KEYS: ReadonlySet<string> = new Set(['at', 'dir']);
export const ANCHOR_REF_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;

export interface AnchorLookupScope {
  readonly anchors?: ReadonlyMap<string, BarocadAnchorSpec>;
  readonly localAnchors?: ReadonlyMap<string, BarocadAnchorSpec>;
}

function cleanZero(v: number): number {
  return Object.is(v, -0) ? 0 : v;
}

/**
 * Transforms a local anchor `(at, dir?)` through the exact same O(3)/SE(3) order used by
 * `emitScopedBodyWithMirror` + `applyTransforms`:
 *   1. optional coordinate-plane reflection `M(mirror)`
 *   2. proper XYZ Euler rotation `R_z(rz) * R_y(ry) * R_x(rx)`
 *   3. translation `at` (position only; `dir` uses the linear part and is renormalized).
 */
export function transformAnchor(
  def: BarocadAnchorSpec,
  rot: readonly [number, number, number],
  at: readonly [number, number, number],
  mirror?: MirrorPlane,
): BarocadAnchorSpec {
  const r = eulerXYZToMat3(rot);
  const mirroredAt = mirror ? reflectVec3(def.at, mirror) : def.at;
  const rotAt = mulMat3Vec3(r, mirroredAt);
  const worldAt: [number, number, number] = [
    cleanZero(at[0] + rotAt[0]),
    cleanZero(at[1] + rotAt[1]),
    cleanZero(at[2] + rotAt[2]),
  ];
  if (!def.dir) return { at: worldAt };
  const mirroredDir = mirror ? reflectVec3(def.dir, mirror) : def.dir;
  const rotDir = mulMat3Vec3(r, mirroredDir);
  const len = Math.hypot(rotDir[0], rotDir[1], rotDir[2]);
  if (!Number.isFinite(len) || !(len > 1e-12)) {
    throw new Error('Anchor dir became degenerate under transform');
  }
  const worldDir: [number, number, number] = [
    cleanZero(rotDir[0] / len),
    cleanZero(rotDir[1] / len),
    cleanZero(rotDir[2] / len),
  ];
  return { at: worldAt, dir: worldDir };
}

function lookupAnchorRef(
  ref: string,
  scope?: AnchorLookupScope,
): BarocadAnchorSpec | undefined {
  if (!scope) return undefined;
  if (ref.includes('.')) {
    return scope.anchors?.get(ref);
  }
  return scope.localAnchors?.get(ref) ?? scope.anchors?.get(ref);
}

function isKnownEnvVarOrList(
  name: string,
  env: Readonly<Record<string, number>>,
): boolean {
  if (Object.hasOwn(env, name)) return true;
  const sym = getOrAttachEnvSymbols(env as Record<string, number>);
  return sym.lists.has(name);
}

/**
 * Parses `anchor <name> at=[x,y,z] [dir=[dx,dy,dz]]`, refusing duplicate names in the same
 * scope, unknown option keys, non-finite coordinates, and zero-length direction vectors.
 */
export function parseAnchorLine(
  text: string,
  env: Readonly<Record<string, number>>,
  existingInScope: ReadonlyMap<string, BarocadAnchorSpec>,
  scope?: AnchorLookupScope,
): { readonly name: string; readonly def: BarocadAnchorSpec } {
  const head = parseCommandHead(text);
  if (head.verb !== 'anchor' || head.id === undefined) {
    const idErr = diagnoseStatementIdentifierError(text);
    throw new Error(
      idErr ?? `Invalid anchor syntax "${text}" (expected anchor <name> at=[x,y,z] [dir=[dx,dy,dz]])`,
    );
  }
  const name = head.id;
  const rest = head.afterId ?? '';
  if (existingInScope.has(name)) {
    throw new Error(`Duplicate anchor "${name}" in the same scope`);
  }
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_ANCHOR_KEYS, 'anchor');
  if (kv.at === undefined) {
    throw new Error(`anchor "${name}" requires at=[x,y,z]`);
  }
  const at = resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', `anchor "${name}" at`, {
    anchors: scope?.anchors,
    localAnchors: existingInScope,
  });
  if (!at.every((v) => Number.isFinite(v))) {
    throw new Error(`anchor "${name}" at coordinates must be finite`);
  }
  let dir: [number, number, number] | undefined;
  if (kv.dir !== undefined) {
    const rawDir = parseScalarVec3(kv.dir, env, [0, 0, 1], `anchor "${name}" dir`);
    if (!rawDir.every((v) => Number.isFinite(v))) {
      throw new Error(`anchor "${name}" dir components must be finite`);
    }
    const len = Math.hypot(rawDir[0], rawDir[1], rawDir[2]);
    if (!(len > 1e-9)) {
      throw new Error(`anchor "${name}" dir must be a non-zero vector`);
    }
    dir = [cleanZero(rawDir[0] / len), cleanZero(rawDir[1] / len), cleanZero(rawDir[2] / len)];
  }
  return {
    name,
    def: dir
      ? { at: [cleanZero(at[0]), cleanZero(at[1]), cleanZero(at[2])], dir }
      : { at: [cleanZero(at[0]), cleanZero(at[1]), cleanZero(at[2])] },
  };
}

export function tryEmitAnchorStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  localAnchors: Map<string, BarocadAnchorSpec>,
  globalAnchors: Map<string, BarocadAnchorSpec> | undefined,
  scope: GeometryScopeSpec,
): boolean {
  if (!/^anchor\b/i.test(text)) return false;
  const { name, def } = parseAnchorLine(text, env, localAnchors, scope);
  localAnchors.set(name, def);
  if (!scope.prefix && globalAnchors) {
    globalAnchors.set(name, def);
  }
  return true;
}

const VALID_CALLOUT_KEYS: ReadonlySet<string> = new Set(['at', 'offset', 'color']);

/**
 * Parses `callout "<label>" at=[x,y,z]|<anchor> [offset=[dx,dy,dz]] [color="#hex"]` at top level
 * or inside a `part` block, transforming `at` and `offset` through any active `place` SE(3)/mirror.
 */
export function tryEmitCalloutStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  localAnchors: ReadonlyMap<string, BarocadAnchorSpec>,
  globalAnchors: ReadonlyMap<string, BarocadAnchorSpec> | undefined,
  scope: GeometryScopeSpec,
  calloutsOut: BarocadCalloutSpec[] | undefined,
): boolean {
  if (!/^callout\b/i.test(text)) return false;
  const quoted = parseQuotedArgHead(text, 'callout');
  if (!quoted) {
    throw new Error(`Invalid callout syntax "${text}" (expected callout "<label>" at=[x,y,z]|<anchor> [offset=[dx,dy,dz]] [color="#hex"])`);
  }
  const rawLabel = quoted.inner.replace(/\\(["'\\])/g, '$1').trim();
  if (!rawLabel) throw new Error('callout label must not be empty');
  const kv = parseKvArgs(quoted.after.trim());
  assertAllowedKvKeys(kv, VALID_CALLOUT_KEYS, 'callout');
  if (kv.at === undefined) throw new Error(`callout "${rawLabel}" requires at=[x,y,z]|<anchor>`);
  const lookup: AnchorLookupScope = { anchors: globalAnchors, localAnchors };
  const localAt = resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', `callout "${rawLabel}" at`, lookup);
  if (!localAt.every(Number.isFinite)) throw new Error(`callout "${rawLabel}" at coordinates must be finite`);
  const snapZero = (v: number): number => (Math.abs(v) < 1e-12 ? 0 : v);
  const rawWorldAt = transformAnchor({ at: localAt }, scope.instanceRot, scope.instanceAt, scope.instanceMirror).at;
  const worldAt: [number, number, number] = [snapZero(rawWorldAt[0]), snapZero(rawWorldAt[1]), snapZero(rawWorldAt[2])];
  let worldOffset: readonly [number, number, number] | undefined;
  if (kv.offset !== undefined) {
    const localOff = parseVec3(kv.offset, env, [0, 0, 0], 'length', `callout "${rawLabel}" offset`);
    if (!localOff.every(Number.isFinite)) throw new Error(`callout "${rawLabel}" offset coordinates must be finite`);
    const rawOff = transformAnchor({ at: localOff }, scope.instanceRot, [0, 0, 0], scope.instanceMirror).at;
    worldOffset = [snapZero(rawOff[0]), snapZero(rawOff[1]), snapZero(rawOff[2])];
  }
  let color: string | undefined;
  if (kv.color !== undefined) {
    color = parseColor(kv.color.replace(/^["']|["']$/g, '').trim());
    if (!color) throw new Error(`Invalid callout color "${kv.color}" (expected #hex)`);
  }
  calloutsOut?.push({
    label: rawLabel,
    at: worldAt,
    ...(worldOffset ? { offset: worldOffset } : {}),
    ...(color ? { color } : {}),
  });
  return true;
}

/**
 * Resolves a 3D point argument that may be a named anchor reference (`<anchor>` or
 * `<alias>.<anchor>`, nested `<sub.part.anchor>`), a bracketed `[x,y,z]` literal, or a
 * list expression. Dotted identifiers always resolve strictly as anchors.
 */
function unknownAnchorError(ref: string, label: string | undefined, scope?: AnchorLookupScope): Error {
  const names: string[] = [];
  if (scope?.localAnchors) for (const k of scope.localAnchors.keys()) names.push(k);
  if (scope?.anchors) for (const k of scope.anchors.keys()) names.push(k);
  const suggested = suggestClosestIdentifier(ref, names);
  const hint = suggested ? ` (did you mean "${suggested}"?)` : '';
  return new Error(`Unknown anchor "${ref}"${label ? ` in ${label}` : ''}${hint}`);
}

export function resolvePointRefOrVec3(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  fallback: [number, number, number],
  expectedDim: ExpectedSlotDim = 'length',
  label?: string,
  scope?: AnchorLookupScope,
): [number, number, number] {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (expectedDim === 'length' && ANCHOR_REF_RE.test(trimmed)) {
    const found = lookupAnchorRef(trimmed, scope);
    if (found) {
      return [found.at[0], found.at[1], found.at[2]];
    }
    if (trimmed.includes('.')) {
      throw unknownAnchorError(trimmed, label, scope);
    }
    if (!isKnownEnvVarOrList(trimmed, env)) {
      throw unknownAnchorError(trimmed, label, scope);
    }
  }
  return parseVec3(trimmed, env, fallback, expectedDim, label);
}

export interface SubPlaceAnchorFrame {
  readonly prefix: string;
  readonly rot: readonly [number, number, number];
  readonly at: readonly [number, number, number];
  readonly mirror?: MirrorPlane;
}

/**
 * Resolves `place ... at=<vec3|alias.anchor>` into the placement's local coordinate frame.
 * Inside a `subassembly`, sibling anchors (`<sibling>.<anchor>`) stored in world space under
 * `${subFrame.prefix}.${ref}` are mapped cleanly back to subassembly-local coordinates so
 * `composeReflectedAffine` yields exact world alignment (#5947).
 */
export function resolvePlaceAtPoint(
  atRaw: string | undefined,
  env: Readonly<Record<string, number>>,
  anchors?: ReadonlyMap<string, BarocadAnchorSpec>,
  subFrame?: SubPlaceAnchorFrame,
): [number, number, number] {
  if (!atRaw) return [0, 0, 0];
  const trimmed = atRaw.trim();
  if (subFrame && anchors && ANCHOR_REF_RE.test(trimmed)) {
    const localWorld = anchors.get(`${subFrame.prefix}.${trimmed}`);
    if (localWorld) {
      const dx = localWorld.at[0] - subFrame.at[0];
      const dy = localWorld.at[1] - subFrame.at[1];
      const dz = localWorld.at[2] - subFrame.at[2];
      const r = eulerXYZToMat3(subFrame.rot);
      const unrot: [number, number, number] = [
        cleanZero(r[0] * dx + r[3] * dy + r[6] * dz),
        cleanZero(r[1] * dx + r[4] * dy + r[7] * dz),
        cleanZero(r[2] * dx + r[5] * dy + r[8] * dz),
      ];
      return subFrame.mirror ? reflectVec3(unrot, subFrame.mirror) : unrot;
    }
  }
  return resolvePointRefOrVec3(atRaw, env, [0, 0, 0], 'length', 'place at', anchors ? { anchors } : undefined);
}

/**
 * Resolves a `flex_pipe` `dir_from=` / `dir_to=` value supporting `anchor_dir(<ref>)`,
 * bare/dotted `<ref>` (requiring `dir=` on that anchor), or standard `[dx,dy,dz]` vectors.
 */
export function resolveFlexDirRefOrVec3(
  raw: string,
  env: Readonly<Record<string, number>>,
  fallback: [number, number, number],
  label: string,
  scope?: AnchorLookupScope,
): [number, number, number] {
  const trimmed = raw.trim();
  const negated = trimmed.startsWith('-');
  const body = negated ? trimmed.slice(1).trim() : trimmed;
  const applySign = (v: readonly [number, number, number]): [number, number, number] =>
    negated ? [cleanZero(-v[0]), cleanZero(-v[1]), cleanZero(-v[2])] : [v[0], v[1], v[2]];
  const fnMatch = body.match(/^anchor_dir\s*\(([\s\S]*)\)$/i);
  if (fnMatch) {
    const ref = fnMatch[1].trim();
    if (!ANCHOR_REF_RE.test(ref)) {
      throw new Error(`Invalid anchor_dir("${ref}") in ${label}`);
    }
    const found = lookupAnchorRef(ref, scope);
    if (!found) {
      throw unknownAnchorError(ref, label, scope);
    }
    if (!found.dir) {
      throw new Error(`Anchor "${ref}" has no dir= vector defined (required by ${label})`);
    }
    return applySign(found.dir);
  }
  if (ANCHOR_REF_RE.test(body)) {
    const found = lookupAnchorRef(body, scope);
    if (found) {
      if (!found.dir) {
        throw new Error(`Anchor "${body}" has no dir= vector defined (required by ${label})`);
      }
      return applySign(found.dir);
    }
    if (body.includes('.')) {
      throw unknownAnchorError(body, label, scope);
    }
    if (!isKnownEnvVarOrList(body, env)) {
      throw unknownAnchorError(body, label, scope);
    }
  }
  return parseScalarVec3(trimmed, env, fallback, label);
}

/**
 * Resolves a `pipe` or `frame` `path=[...]` array where each element may be a named 3D anchor
 * reference (`br.upper_f`, `up.ball_top`) or an `[x,y,z]` (or 2D `[x,y]` for `pipe`) literal.
 */
export function parsePointListWithAnchors(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  label: string,
  allow2D: boolean,
  scope?: AnchorLookupScope,
): { readonly points: [number, number, number][]; readonly arity: 2 | 3 } {
  if (!raw) throw new Error(`${label} requires path=[[x1,y1,z1], ...]`);
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Invalid ${label} path "${raw}" (expected [[x1,y1,z1], ...])`);
  }
  const items = splitTopLevelCommas(trimmed.slice(1, -1));
  if (items.length < 2) {
    throw new Error(`${label} path requires at least 2 ${allow2D ? 'points' : '3D points'}`);
  }
  let arity: 2 | 3 | null = null;
  const points: [number, number, number][] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i].trim();
    if (ANCHOR_REF_RE.test(item)) {
      if (arity === 2) {
        throw new Error(`${label} path points must all be 2D [x,y] or all 3D [x,y,z]`);
      }
      arity = 3;
      const pt = resolvePointRefOrVec3(item, env, [0, 0, 0], 'length', `${label} path[${i}]`, scope);
      if (!pt.every((v) => Number.isFinite(v))) {
        throw new Error(`${label} path[${i}] must contain finite coordinates`);
      }
      points.push(pt);
      continue;
    }
    if (!item.startsWith('[') || !item.endsWith(']')) {
      throw new Error(`Expected ${allow2D ? '[x,y[,z]]' : '[x,y,z]'} point or anchor ref in ${label} path, got "${item}"`);
    }
    const coords = splitTopLevelCommas(item.slice(1, -1));
    if (allow2D) {
      if (coords.length !== 2 && coords.length !== 3) {
        throw new Error(`Expected 2 or 3 coordinates in ${label} path point "${item}"`);
      }
      if (arity === null) arity = coords.length as 2 | 3;
      else if (arity !== coords.length) {
        throw new Error(`${label} path points must all be 2D [x,y] or all 3D [x,y,z]`);
      }
    } else {
      if (coords.length !== 3) {
        throw new Error(`Expected 3 components in "${item}"`);
      }
      arity = 3;
    }
    const x = evalLengthExpr(coords[0], env, `${label} path[${i}]`);
    const y = evalLengthExpr(coords[1], env, `${label} path[${i}]`);
    const z = arity === 3 ? evalLengthExpr(coords[2], env, `${label} path[${i}]`) : 0;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new Error(`${label} path coordinates must be finite`);
    }
    points.push([x, y, z]);
  }
  return { points, arity: arity ?? 3 };
}

/**
 * Evaluates a `part` or top-level slice of `param`/`let`/`fn` declarations into a cloned
 * preview env (ignoring errors because the main compilation pass reports diagnostics once).
 */
export function buildPreviewEnvWithDecls(
  baseEnv: Readonly<Record<string, number>>,
  lines: readonly { readonly indent: number; readonly text: string }[],
  isPartScope: boolean,
  initialDeclared?: ReadonlySet<string>,
): Record<string, number> {
  const previewEnv = cloneEnvWithSymbols(baseEnv as Record<string, number>);
  const declared = new Set<string>(initialDeclared);
  const dummyParamEnv: Record<string, number> = {};
  for (const line of lines) {
    if (line.indent > 0 && !isPartScope) continue;
    try {
      tryEmitParamLetOrFnDeclaration(line.text, isPartScope, previewEnv, dummyParamEnv, declared, []);
    } catch {
      // Main pass emits authoritative diagnostics at exact source lines.
    }
  }
  return previewEnv;
}

export function anchorsMapToRecord(
  map: ReadonlyMap<string, BarocadAnchorSpec>,
): Record<string, BarocadAnchorSpec> {
  const out: Record<string, BarocadAnchorSpec> = {};
  for (const [k, v] of map) {
    out[k] = v.dir
      ? { at: [v.at[0], v.at[1], v.at[2]], dir: [v.dir[0], v.dir[1], v.dir[2]] }
      : { at: [v.at[0], v.at[1], v.at[2]] };
  }
  return out;
}
