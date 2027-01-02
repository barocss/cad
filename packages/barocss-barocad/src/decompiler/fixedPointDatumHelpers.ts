import type { ModelNode, StudioDoc } from '@barocss/cad-model/doc';
import {
  collectOrderedEdgeGeom,
  pointToEdgeMetrics,
  type EdgeGeomInfo,
} from '../compiler/precisionEdgeMatchers.js';
import { canonicalEdgeKey } from '../compiler/edgeKeyMatching.js';
import { splitTopLevelComparison } from '../sharedHelpers.js';

export type AxisPlane = 'xy' | 'xz' | 'yz';
export type MirrorPlaneSpec =
  | AxisPlane
  | { readonly origin: readonly [number, number, number]; readonly normal: readonly [number, number, number] };

export interface CompiledLetDecl {
  readonly name: string;
  readonly expr: string;
}

export interface CompiledRawCheck {
  readonly expr: string;
  readonly lhs?: number;
  readonly rhs?: number;
}

const LET_DECLS_KEY = 'barocad:letDecls';
const RAW_CHECKS_KEY = 'barocad:rawChecks';
const DATUMS_KEY = 'barocad:datums';

const envLetDeclsMap = new WeakMap<object, CompiledLetDecl[]>();

/**
 * Records a top-level `let <name> = <expr>` declaration in source order so
 * decompilation can re-emit symbolic `let` bindings verbatim.
 */
export function recordEnvLetDecl(env: object, name: string, expr: string): void {
  let list = envLetDeclsMap.get(env);
  if (!list) {
    list = [];
    envLetDeclsMap.set(env, list);
  }
  const existingIdx = list.findIndex((item) => item.name === name);
  if (existingIdx >= 0) {
    list[existingIdx] = { name, expr };
  } else {
    list.push({ name, expr });
  }
}

export function getEnvLetDecls(env: object): readonly CompiledLetDecl[] {
  return envLetDeclsMap.get(env) ?? [];
}

function persistRenderMetaEntry(doc: StudioDoc, key: string, value: string): void {
  if (!doc.render) {
    doc.render = {
      version: 1,
      appearances: {},
      defaultAppearance: { color: '#94a3b8', metallic: 0.15, roughness: 0.45, opacity: 1 },
      environment: {
        top: '#1e293b',
        bottom: '#0f172a',
        ambient: 0.4,
        exposure: 1,
        toneMapping: 'aces',
        occlusion: true,
        ground: true,
        grid: false,
        edges: false,
      },
      lights: [],
      camera: null,
      materials: { 'barocad:syntheticRender': 'true' },
      scene: 'studio',
      sceneScale: 1,
      animation: { duration: 1, tracks: {}, turntable: false },
    };
  }
  if (!doc.render.materials) {
    doc.render.materials = {};
  }
  doc.render.materials[key] = value;
}

/**
 * Persists ordered top-level `let` declarations on `doc.render.materials`
 * so they survive JSON serialization and decompile round-trips.
 */
export function registerCompiledLetDecls(
  doc: StudioDoc,
  letDecls: readonly CompiledLetDecl[],
): void {
  if (letDecls.length === 0) return;
  persistRenderMetaEntry(doc, LET_DECLS_KEY, JSON.stringify(letDecls));
}

/**
 * Persists raw symbolic `check` expressions on `doc.render.materials` so
 * decompilation can preserve symbolic `let`/`param` references on check RHS/LHS.
 */
export function registerCompiledRawChecks(
  doc: StudioDoc,
  checks: readonly CompiledRawCheck[],
): void {
  if (checks.length === 0) return;
  persistRenderMetaEntry(doc, RAW_CHECKS_KEY, JSON.stringify(checks));
}

function hasUserFnCall(s: string): boolean {
  const m = s.match(/\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g) ?? [];
  return m.some((tok) => !BUILTIN_CHECK_IDENTS.has(tok.replace(/\s*\($/, '').toLowerCase()));
}

const VALID_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Emits persisted top-level `let <name> = <expr>` declarations right after `param`
 * declarations in original order. Returns the set of emitted `let` names.
 */
export function emitDecompiledLetDecls(
  doc: StudioDoc,
  lines: string[],
): Set<string> {
  const emittedNames = new Set<string>();
  const raw = doc.render?.materials?.[LET_DECLS_KEY];
  if (typeof raw !== 'string' || !raw) return emittedNames;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return emittedNames;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return emittedNames;
  const declLines: string[] = [];
  const declaredVars = new Set<string>(Object.keys(doc.parameters ?? {}));
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as { name?: unknown; expr?: unknown };
    if (typeof rec.name !== 'string' || !VALID_IDENT_RE.test(rec.name)) continue;
    if (typeof rec.expr !== 'string' || rec.expr.trim().length === 0) continue;
    if (hasUserFnCall(rec.expr)) continue;
    if (doc.parameters && Object.hasOwn(doc.parameters, rec.name)) continue;
    if (!allSymbolicIdentsDeclared(rec.expr, declaredVars)) continue;
    declLines.push(`let ${rec.name} = ${rec.expr.trim()}`);
    emittedNames.add(rec.name);
    declaredVars.add(rec.name);
  }
  if (declLines.length > 0) {
    lines.push(...declLines, '');
  }
  return emittedNames;
}

const BUILTIN_CHECK_IDENTS = new Set([
  'clearance',
  'interference',
  'min_wall',
  'volume',
  'area',
  'mass',
  'min',
  'max',
  'abs',
  'sqrt',
  'sin',
  'cos',
  'tan',
  'asin',
  'acos',
  'atan',
  'atan2',
  'floor',
  'ceil',
  'round',
  'pi',
  'PI',
  'e',
  'E',
  'mm',
  'cm',
  'm',
  'in',
  'deg',
  'rad',
  'g',
  'kg',
  'true',
  'false',
  'floating_parts',
  'max_air_gap',
  'min_z',
  'grounded',
]);

function allSymbolicIdentsDeclared(
  side: string,
  declaredVars: ReadonlySet<string>,
): boolean {
  const masked = side.replace(/\b(?:clearance|interference|min_wall)\s*\([^()]*\)/gi, '');
  const re = /\b([A-Za-z_][A-Za-z0-9_]*)\b(\s*\()?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked)) !== null) {
    const name = m[1];
    const isCall = Boolean(m[2]);
    if (isCall || BUILTIN_CHECK_IDENTS.has(name) || BUILTIN_CHECK_IDENTS.has(name.toLowerCase())) {
      continue;
    }
    if (!declaredVars.has(name)) return false;
  }
  return true;
}

/**
 * Restores symbolic `let`/`param` expressions on emitted `check` lines when all
 * referenced identifiers are declared in the decompiled document header.
 */
export function restoreSymbolicCheckLines(
  doc: StudioDoc,
  lines: string[],
  emittedLetNames: ReadonlySet<string>,
): void {
  if (emittedLetNames.size === 0) return;
  const raw = doc.render?.materials?.[RAW_CHECKS_KEY];
  if (typeof raw !== 'string' || !raw) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return;
  if (parsed.some((r) => typeof (r as { expr?: unknown })?.expr === 'string' && hasUserFnCall((r as { expr: string }).expr))) {
    return;
  }

  const declaredVars = new Set<string>([
    ...Object.keys(doc.parameters ?? {}),
    ...emittedLetNames,
  ]);
  const checkIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('check ')) checkIndices.push(i);
  }
  if (checkIndices.length === 0 || checkIndices.length !== parsed.length) return;

  for (let k = 0; k < checkIndices.length; k++) {
    const rawRec = parsed[k] as { expr?: unknown };
    if (typeof rawRec?.expr !== 'string') continue;
    const rawExpr = rawRec.expr.trim();
    const rawCmp = splitTopLevelComparison(rawExpr);
    const curLine = lines[checkIndices[k]];
    const curExpr = curLine.slice('check '.length).trim();
    const curCmp = splitTopLevelComparison(curExpr);
    if (!rawCmp || !curCmp) continue;
    const [rawLhs, rawOp, rawRhs] = rawCmp;
    const [curLhs, curOp, curRhs] = curCmp;
    if (rawOp !== curOp) continue;
    const isPureNum = (s: string): boolean => /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s.trim());
    const nextLhs = isPureNum(curLhs) && !hasUserFnCall(rawLhs) && allSymbolicIdentsDeclared(rawLhs, declaredVars) ? rawLhs : curLhs;
    const nextRhs = isPureNum(curRhs) && !hasUserFnCall(rawRhs) && allSymbolicIdentsDeclared(rawRhs, declaredVars) ? rawRhs : curRhs;
    lines[checkIndices[k]] = `check ${nextLhs} ${curOp} ${nextRhs}`;
  }
}

/**
 * Checks whether a shared-parent transform node is a pure identity (zero rotation,
 * zero translation, no appearance override) that can be aliased directly to its
 * parent ID instead of emitting a redundant `clone` line.
 */
export function isIdentitySharedTransform(
  rot: readonly [number, number, number],
  at: readonly [number, number, number],
  appearanceSuffix: string,
): boolean {
  if (appearanceSuffix.length > 0) return false;
  return (
    Math.abs(rot[0]) <= 1e-9 &&
    Math.abs(rot[1]) <= 1e-9 &&
    Math.abs(rot[2]) <= 1e-9 &&
    Math.abs(at[0]) <= 1e-9 &&
    Math.abs(at[1]) <= 1e-9 &&
    Math.abs(at[2]) <= 1e-9
  );
}

/**
 * Returns true when an open sketch's segment sequence has a genuine
 * `line -> ... -> line` corner-fillet structure (no dangling leading/trailing arcs
 * and no consecutive arcs without a separating straight leg).
 */
export function isValidOpenFilletedPathStructure(
  segs: readonly { readonly kind: string }[],
): boolean {
  if (segs.length === 1 && segs[0].kind === 'arc') return true;
  if (segs.length < 3) return false;
  if (segs[0].kind !== 'line' || segs[segs.length - 1].kind !== 'line') return false;
  for (let i = 0; i < segs.length - 1; i++) {
    if (segs[i].kind === 'arc' && segs[i + 1].kind === 'arc') return false;
  }
  return true;
}

interface ParsedDatumPlaneRecord {
  readonly name: string;
  readonly kind: string;
  readonly plane?: AxisPlane;
  readonly offset?: number;
}

function readAxisPlaneFromObject(
  plane: { readonly origin: readonly [number, number, number]; readonly normal: readonly [number, number, number] },
): { axisPlane: AxisPlane; offset: number } | null {
  const [nx, ny, nz] = plane.normal;
  const len = Math.hypot(nx, ny, nz);
  if (!(len > 1e-9)) return null;
  const ux = nx / len;
  const uy = ny / len;
  const uz = nz / len;
  if (Math.abs(ux) >= 1 - 1e-6 && Math.abs(uy) <= 1e-6 && Math.abs(uz) <= 1e-6) {
    return { axisPlane: 'yz', offset: Object.is(plane.origin[0], -0) ? 0 : plane.origin[0] };
  }
  if (Math.abs(uy) >= 1 - 1e-6 && Math.abs(ux) <= 1e-6 && Math.abs(uz) <= 1e-6) {
    return { axisPlane: 'xz', offset: Object.is(plane.origin[1], -0) ? 0 : plane.origin[1] };
  }
  if (Math.abs(uz) >= 1 - 1e-6 && Math.abs(ux) <= 1e-6 && Math.abs(uy) <= 1e-6) {
    return { axisPlane: 'xy', offset: Object.is(plane.origin[2], -0) ? 0 : plane.origin[2] };
  }
  return null;
}

/**
 * Compares two compiled `mirror` node planes structurally (supporting both string
 * axis planes and offset `{ origin, normal }` plane objects).
 */
export function mirrorPlanesEqual(a: MirrorPlaneSpec, b: MirrorPlaneSpec): boolean {
  if (typeof a === 'string' && typeof b === 'string') return a === b;
  if (typeof a === 'string' || typeof b === 'string') return false;
  const pa = readAxisPlaneFromObject(a);
  const pb = readAxisPlaneFromObject(b);
  if (pa && pb) {
    return pa.axisPlane === pb.axisPlane && Math.abs(pa.offset - pb.offset) <= 1e-6;
  }
  return (
    Math.abs(a.origin[0] - b.origin[0]) <= 1e-6 &&
    Math.abs(a.origin[1] - b.origin[1]) <= 1e-6 &&
    Math.abs(a.origin[2] - b.origin[2]) <= 1e-6 &&
    Math.abs(a.normal[0] - b.normal[0]) <= 1e-6 &&
    Math.abs(a.normal[1] - b.normal[1]) <= 1e-6 &&
    Math.abs(a.normal[2] - b.normal[2]) <= 1e-6
  );
}

/**
 * Resolves the `across <plane|datum> [offset=<mm>]` fragment for a compiled `mirror`
 * node, preserving named `datum` planes when present and non-zero axis offsets otherwise.
 */
export function resolveDecompiledMirrorAcrossArg(
  doc: StudioDoc,
  node: Extract<ModelNode, { kind: 'mirror' }>,
  fmtNum: (v: number) => string,
): string {
  const rawPlane = node.plane as MirrorPlaneSpec;
  const axisInfo = typeof rawPlane === 'string'
    ? { axisPlane: rawPlane, offset: 0 }
    : readAxisPlaneFromObject(rawPlane);
  if (!axisInfo) return 'xz';
  const rawDatums = doc.render?.materials?.[DATUMS_KEY];
  if (typeof rawDatums === 'string' && rawDatums) {
    try {
      const parsed = JSON.parse(rawDatums) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as ParsedDatumPlaneRecord;
          if (
            rec.kind === 'plane' &&
            typeof rec.name === 'string' &&
            VALID_IDENT_RE.test(rec.name) &&
            rec.plane === axisInfo.axisPlane &&
            typeof rec.offset === 'number' &&
            Math.abs(rec.offset - axisInfo.offset) <= 1e-6
          ) {
            return rec.name;
          }
        }
      }
    } catch {
      // Ignore malformed datum metadata and emit inline plane+offset.
    }
  }
  if (Math.abs(axisInfo.offset) <= 1e-9) return axisInfo.axisPlane;
  return `${axisInfo.axisPlane} offset=${fmtNum(axisInfo.offset)}`;
}

/**
 * Formats a single edge token as a node-index-independent `edges=near([x, y, z])`
 * selector when the edge's midpoint uniquely identifies that edge on the parent mesh.
 * Returns null if the match is not strictly unique or the edge cannot be located.
 */
export function tryFormatUniqueNearEdgeArg(
  mesh: Parameters<typeof collectOrderedEdgeGeom>[0],
  edges: readonly string[],
  fmtNum: (v: number) => string,
): string | null {
  if (edges.length !== 1) return null;
  const targetKey = canonicalEdgeKey(edges[0]);
  const geoms = collectOrderedEdgeGeom(mesh);
  if (geoms.length === 0) return null;
  const target: EdgeGeomInfo | undefined = geoms.find((g) => canonicalEdgeKey(g.name) === targetKey);
  if (!target) return null;
  const q = target.mid;
  const scored = geoms.map((info) => ({ info, ...pointToEdgeMetrics(q, info) }));
  scored.sort((a, b) => a.dist - b.dist);
  const best = scored[0];
  if (!best || canonicalEdgeKey(best.info.name) !== targetKey || best.dist > 1e-4) {
    return null;
  }
  if (scored.length > 1 && scored[1].dist - best.dist < 1e-2) {
    return null;
  }
  return ` edges=near([${fmtNum(q[0])}, ${fmtNum(q[1])}, ${fmtNum(q[2])}])`;
}

/** Single-target in-place modifier ModelNode kinds whose chains preserve body naming through decompile (#6679). */
export const IN_PLACE_MODIFIER_KINDS = new Set([
  'draft',
  'fillet',
  'chamfer',
  'shell',
  'shell-walls',
  'hole',
  'translate',
  'rotate',
  'sheet-convert',
  'sheet-corner-relief',
  'sheet-flange',
  'sheet-hem',
  'sheet-jog',
  'sheet-bend',
  'sheet-louver',
  'rib',
  'mounting-boss',
  'lip-groove',
  'snap-fit',
  'snap-groove',
  'vent',
  'web',
  'plastic-rest',
  'living-hinge',
  'cell-grid',
  'thicken',
  'cap-surface',
  'trim-surface',
  'keyway',
  'oring-gland',
  'offset-face',
  'delete-face',
  'defeature',
  'split-line',
  'scale',
  'rectangular-feature-pattern',
  'split-face',
  'extend-surface',
  'replace-face',
  'untrim-surface',
  'unstitch-surface',
  'reverse-surface',
  'face-dome',
  'face-fillet',
  'full-round',
  'transform-face',
  'cylindrical-wrap',
  'face-knurl',
  'face-thread',
  'surface-emboss',
  'linear-feature-pattern',
  'circular-feature-pattern',
  'fill-feature-pattern',
  'curve-feature-pattern',
  'connector-opening',
  'cable-grommet',
  'panel-cutout',
  'keyhole-slot',
  'captive-nut-slot',
  'crush-rib',
  'dogbone',
  'sheet-bead',
  'sheet-bridge-lance',
  'sheet-dimple',
  'sheet-extruded-hole',
  'sheet-gusset',
  'sheet-knockout',
  'sheet-lance-tab',
  'sheet-perforate',
]);

