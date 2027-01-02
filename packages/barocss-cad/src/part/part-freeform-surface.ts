// Part-model feature adapters for Freeform Surface completion tools (#1194):
// - surface-patch (C0/G1 patch over closed 3D edge/curve loops)
// - ruled-surface (normal/tangent/direction straight ruling sweep with draft angle)
// - trim-surface (sheet B-rep trimmed by intersecting plane, B-rep, or 3D curves)
// - extend-surface (linear/G1 or natural/G2 boundary extension of sheet B-reps)
// - boundary-fill (watertight strict solid materialized from enclosing surfaces/planes/solids)
import {
  boundaryFillSolid, BoundaryFillError, type BoundaryFillInput, type BoundaryFillResult, type BoundaryFillSelect,
} from '../brep/boundary-fill.js';
import {
  surfacePatch, SurfacePatchError, type PatchContinuity, type SurfacePatchReport, type SurfacePatchSideInput,
} from '../features/surface-patch.js';
import {
  ruledSurface, RuledSurfaceError, type RuledDirectionMode, type RuledSurfaceReport,
} from '../features/ruled-surface.js';
import {
  trimSurfaceSheet, extendSurfaceSheet, TrimExtendError, type ExtendBoundarySide,
  type ExtendSurfaceMode, type ExtendSurfaceReport, type TrimKeepSide, type TrimSurfaceReport,
} from '../features/trim-extend-surface.js';
import {
  offsetSurfaceSheet, OffsetSurfaceSheetError, type OffsetSurfaceSheetReport,
} from '../features/offset-surface-sheet.js';
import {
  extrudeSurfaceSheet, frameNormalOf, sketchToWorldCurves, SurfaceExtrudeError,
  type ExtrudeSurfaceSheetReport, type SurfaceExtrudeDirection,
} from '../features/surface-extrude.js';
import {
  revolveSurfaceSheet, SurfaceRevolveError,
  type RevolveSurfaceSheetReport, type SurfaceRevolveDirection,
} from '../features/surface-revolve.js';
import {
  railRevolve, RailRevolveError,
  type RailRevolveReport, type RailRevolveScaleMode,
} from '../features/rail-revolve.js';
import { kernelDiagnosticOf } from '../core/barocss-error.js';
import {
  loftSurfaceSheet, SurfaceLoftError,
  type LoftSurfaceSheetReport,
} from '../features/surface-loft.js';
import { loftGuidesFromFeature } from '../features/skin-loft-solid.js';
import {
  sweepSurfaceSheet, SurfaceSweepError,
  type SurfaceSweepOrientation, type SweepSurfaceSheetReport,
} from '../features/surface-sweep.js';
import {
  capSurfaceSheet, CapSurfaceError,
  type CapSurfaceMode, type CapSurfaceSheetReport,
} from '../features/cap-surface.js';
import {
  reverseSurfaceSheet, ReverseSurfaceError,
  type ReverseSurfaceSheetReport,
} from '../features/reverse-surface.js';
import {
  unstitchSurfaceSheet, UnstitchSurfaceError,
  type UnstitchSurfaceSheetReport,
} from '../features/unstitch-surface.js';
import {
  untrimSurfaceSheet, UntrimSurfaceError,
  type UntrimSurfaceMode, type UntrimSurfaceSheetReport,
} from '../features/untrim-surface.js';
import {
  blendSurfaceSheet, BlendSurfaceError,
  type BlendContinuity, type BlendSideInput, type BlendSurfaceReport,
} from '../features/blend-surface.js';
import {
  networkSurfaceSheet, NetworkSurfaceError,
  type NetworkSurfaceMode, type NetworkSurfaceReport,
} from '../features/network-surface.js';
import { isFinitePoint3 as isPoint3, clone3 } from '../core/vec3.js';
import type { Brep } from '../brep/brep-core.js';
import type { Curve, Point } from '../types.js';
import { checkExpected, expectOf } from './part-expect.js';
import type { CadPartDim } from './part-dim.js';
import type { CadPartErrorCode, CadPartFeature, Part, Result, Tools } from './part-model.js';
import { brepOf, isRecord } from './part-runtime.js';

import { isFiniteNum } from '../core/kernel-ssot-utils.js';

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string,
  fail: Tools['fail'],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) fail('INPUT', `${label} has no field ${key}`);
  }
}

function checkSubExpect(
  brep: Brep,
  expect: ReturnType<typeof expectOf>,
  names: readonly string[],
  isEdge: boolean,
  label: string,
  fail: Tools['fail'],
): void {
  if (!expect) return;
  const subMap = new Map([...expect].filter(([n]) => names.includes(n)));
  if (subMap.size) checkExpected(brep, subMap, isEdge, label, fail);
}

type RefusalErrorCtor = abstract new (...args: never[]) => Error & { readonly refusal: CadPartErrorCode };

function runSurfaceOp<TReport>(
  ErrCtor: RefusalErrorCtor,
  reportKey: keyof Part,
  fail: Tools['fail'],
  run: () => { readonly brep: Brep; readonly report: TReport },
  withDiagnostic = false,
): Result {
  try {
    const out = run();
    return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: out.brep }, [reportKey]: out.report } as Part] };
  } catch (cause) {
    if (cause instanceof ErrCtor) {
      return withDiagnostic ? fail(cause.refusal, cause.message, kernelDiagnosticOf(cause)) : fail(cause.refusal, cause.message);
    }
    throw cause;
  }
}

function requireSketchRef(t: Tools, id: string, role: string, errMsg: string): Extract<Result, { kind: 'sketch' }> {
  const r = t.ref(id, role).result;
  if (r.kind !== 'sketch') return t.fail('REFERENCE', errMsg);
  return r;
}

function parseSketch2DAxis(
  rawAxis: { origin?: unknown; direction?: unknown } | undefined,
  label: string,
  dirErrMsg: string,
  t: Tools,
): { origin2: [number, number]; dir2: [number, number] } {
  let origin2: [number, number] = [0, 0];
  let dir2: [number, number] = [0, 1];
  if (rawAxis !== undefined) {
    if (!isRecord(rawAxis)) t.fail('INPUT', `${label} axis must be { origin, direction }`);
    if (rawAxis.origin !== undefined) origin2 = t.xy(rawAxis.origin as [CadPartDim, CadPartDim], 'axis.origin');
    const rd = rawAxis.direction;
    if (rd === 'x') dir2 = [1, 0];
    else if (rd === 'y' || rd === undefined) dir2 = [0, 1];
    else if (Array.isArray(rd) && rd.length === 2 && rd.every(n => isFiniteNum(n))) {
      dir2 = [rd[0] as number, rd[1] as number];
    } else {
      t.fail('INPUT', dirErrMsg);
    }
  }
  return { origin2, dir2 };
}

export type {
  BlendContinuity,
  BlendSurfaceReport,
  BoundaryFillResult,
  BoundaryFillSelect,
  CapSurfaceMode,
  CapSurfaceSheetReport,
  ExtendBoundarySide,
  ExtendSurfaceMode,
  ExtendSurfaceReport,
  ExtrudeSurfaceSheetReport,
  LoftSurfaceSheetReport,
  NetworkSurfaceMode,
  NetworkSurfaceReport,
  OffsetSurfaceSheetReport,
  PatchContinuity,
  RailRevolveReport,
  RailRevolveScaleMode,
  ReverseSurfaceSheetReport,
  RevolveSurfaceSheetReport,
  RuledDirectionMode,
  RuledSurfaceReport,
  SurfaceExtrudeDirection,
  SurfacePatchReport,
  SurfaceRevolveDirection,
  SurfaceSweepOrientation,
  SweepSurfaceSheetReport,
  TrimKeepSide,
  TrimSurfaceReport,
  UnstitchSurfaceSheetReport,
  UntrimSurfaceMode,
  UntrimSurfaceSheetReport,
};

function singleBrepFromRef(
  tools: Tools,
  target: string,
  role: string,
  consume = false,
): Brep {
  if (consume) {
    const picked = tools.solids(target, role);
    if (picked.length !== 1) {
      return tools.fail('REFERENCE', `${role}: expected a single body (name as id/k)`);
    }
    return brepOf(picked[0], tools.at);
  }
  const rec = tools.ref(target, role);
  if (rec.result.kind !== 'solid') {
    return tools.fail('REFERENCE', `${role}: ${rec.id} is a sketch, not a body`);
  }
  const parts = rec.result.parts;
  const picked = rec.part === null ? parts : [parts[rec.part]];
  if (picked.length !== 1) {
    return tools.fail('REFERENCE', `${role}: expected a single body (name as id/k)`);
  }
  return brepOf(picked[0], tools.at);
}

function requireTargetBrep(f: Record<string, unknown>, t: Tools, label: string, consume = true): Brep {
  if (typeof f.target !== 'string' || !f.target.length) t.fail('INPUT', `${label} requires target body id`);
  return singleBrepFromRef(t, f.target as string, `${label} target`, consume);
}

const isStrList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.every(n => typeof n === 'string' && n.length > 0);

const keySet = (extra: string) => new Set(['id', 'kind', 'suppressed', ...extra.split(' ')]);

const PATCH_KEYS = keySet('sides curves sketch continuity bulge expect');

export function surfacePatchOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at } = t;
  assertAllowedKeys(f, PATCH_KEYS, 'surface-patch', fail);
  const expect = expectOf(f, fail);
  const continuity = optEnum(f, 'continuity', ['C0', 'G1'] as const, 'surface-patch', fail) as PatchContinuity;
  if (f.bulge !== undefined && (typeof f.bulge !== 'number' || !Number.isFinite(f.bulge))) {
    fail('PARAMETER', `surface-patch bulge must be a finite number`);
  }

  let resolvedSides: { side: SurfacePatchSideInput; names: string[] }[] | undefined;
  let sketchCurves: Curve[] | undefined;
  let sketchHoleCurves: Curve[][] | undefined;
  if (typeof f.sketch === 'string') {
    const skRes = requireSketchRef(t, f.sketch, 'surface-patch sketch', 'surface-patch sketch must be a 2D sketch');
    if (!skRes.outer?.length || skRes.openChain?.length || skRes.openCurves?.length) return fail('INPUT', 'surface-patch requires a closed sketch');
    sketchCurves = sketchToWorldCurves(at, skRes);
    if (skRes.holes?.length) {
      sketchHoleCurves = skRes.holes.map((hole, hi) =>
        sketchToWorldCurves(`${at}_h${hi}`, { outer: hole, frame: skRes.frame }),
      );
    }
  } else if (f.sides !== undefined) {
    if (!Array.isArray(f.sides) || !f.sides.length) {
      fail('INPUT', 'surface-patch sides must be a non-empty array');
    }
    const sidesArr = f.sides as unknown[];
    resolvedSides = sidesArr.map((raw, i) => {
      if (!isRecord(raw) || typeof raw.target !== 'string' || !isStrList(raw.edges)) {
        return fail('INPUT', `surface-patch sides[${i}] must be { target, edges }`);
      }
      const names = raw.edges;
      const brep = singleBrepFromRef(t, raw.target, `surface-patch side ${i}`);
      return {
        side: {
          body: raw.target,
          brep,
          edges: names,
          ...(typeof raw.face === 'string' ? { face: raw.face } : {}),
        },
        names,
      };
    });
  } else if (!Array.isArray(f.curves) || (f.curves as unknown[]).length < 2) {
    fail('INPUT', 'surface-patch requires `sides`, a closed `sketch`, or `curves` (at least 2)');
  }

  return () => {
    if (resolvedSides) {
      for (const s of resolvedSides) checkSubExpect(s.side.brep, expect, s.names, true, 'surface-patch', fail);
    }
    const curves = sketchCurves ?? (f.curves as readonly Curve[] | undefined);
    return runSurfaceOp(SurfacePatchError, 'surfacePatch', fail, () => surfacePatch({
      id: at,
      ...(resolvedSides ? { sides: resolvedSides.map(s => s.side) } : {}),
      ...(curves ? { curves } : {}),
      ...(sketchHoleCurves ? { holeCurves: sketchHoleCurves } : {}),
      continuity,
      ...(f.bulge !== undefined ? { bulge: f.bulge as number } : {}),
    }));
  };
}

const RULED_KEYS = keySet('target edges curves referenceFace referenceNormal directionMode length draftAngle direction flip cornerMode expect');

export function ruledSurfaceOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at, dim } = t;
  assertAllowedKeys(f, RULED_KEYS, 'ruled-surface', fail);
  const expect = expectOf(f, fail);
  const length = dim(f.length as CadPartDim, 'length', true);
  const directionMode = optEnum(f, 'directionMode', ['normal', 'tangent', 'direction'] as const, 'ruled-surface', fail) as RuledDirectionMode;
  const draftAngle = f.draftAngle === undefined ? 0 : (f.draftAngle as number);
  if (typeof draftAngle !== 'number' || !Number.isFinite(draftAngle)) {
    fail('PARAMETER', 'ruled-surface draftAngle must be a finite number');
  }
  if (directionMode === 'direction' && !isPoint3(f.direction)) {
    fail('INPUT', 'ruled-surface directionMode="direction" requires direction: [x, y, z]');
  }

  let chainBrep: Brep | undefined;
  let edgeNames: string[] = [];
  if (typeof f.target === 'string') {
    if (!isStrList(f.edges)) {
      return fail('INPUT', 'ruled-surface with target requires non-empty edges list');
    }
    chainBrep = singleBrepFromRef(t, f.target, 'ruled-surface target');
    edgeNames = f.edges;
  } else if (!Array.isArray(f.curves) || !(f.curves as unknown[]).length) {
    fail('INPUT', 'ruled-surface requires { target, edges } or curves');
  }

  return () => {
    if (expect && chainBrep) checkExpected(chainBrep, expect, true, 'ruled-surface', fail);
    return runSurfaceOp(RuledSurfaceError, 'ruledSurface', fail, () => ruledSurface({
      id: at,
      ...(chainBrep ? {
        chain: {
          body: f.target as string,
          brep: chainBrep,
          edges: edgeNames,
          ...(typeof f.referenceFace === 'string' ? { referenceFace: f.referenceFace } : {}),
        },
      } : {}),
      ...(f.curves ? { curves: f.curves as readonly Curve[] } : {}),
      ...(isPoint3(f.referenceNormal) ? { referenceNormal: f.referenceNormal as Point } : {}),
      directionMode,
      length,
      draftAngle,
      ...(isPoint3(f.direction) ? { direction: f.direction as Point } : {}),
      ...(f.flip !== undefined ? { flip: Boolean(f.flip) } : {}),
      ...(f.cornerMode === 'split' || f.cornerMode === 'miter' ? { cornerMode: f.cornerMode } : {}),
    }));
  };
}

const TRIM_KEYS = keySet('target tool keep');

export function trimSurfaceOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at } = t;
  assertAllowedKeys(f, TRIM_KEYS, 'trim-surface', fail);
  const targetBrep = requireTargetBrep(f, t, 'trim-surface', true);

  const rawTool = f.tool as unknown;
  if (!isRecord(rawTool) || typeof rawTool.kind !== 'string') {
    return fail('INPUT', 'trim-surface tool must be { kind: plane | target | curves, ... }');
  }
  let resolvedTool: Parameters<typeof trimSurfaceSheet>[0]['tool'];
  if (rawTool.kind === 'plane') {
    if (!isPoint3(rawTool.origin) || !isPoint3(rawTool.normal)) {
      return fail('INPUT', 'trim-surface plane tool requires origin and normal [x, y, z]');
    }
    resolvedTool = { kind: 'plane', origin: rawTool.origin, normal: rawTool.normal };
  } else if (rawTool.kind === 'target') {
    if (typeof rawTool.target !== 'string') return fail('INPUT', 'trim-surface target tool requires target id');
    resolvedTool = { kind: 'brep', brep: singleBrepFromRef(t, rawTool.target, 'trim-surface tool', false) };
  } else if (rawTool.kind === 'curves') {
    if (!Array.isArray(rawTool.curves) || !rawTool.curves.length) return fail('INPUT', 'trim-surface curves tool requires curves');
    resolvedTool = { kind: 'curves', curves: rawTool.curves as readonly Curve[] };
  } else {
    return fail('INPUT', `trim-surface unsupported tool kind ${rawTool.kind}`);
  }

  return () => runSurfaceOp(TrimExtendError, 'trimSurface', fail, () => trimSurfaceSheet({
    id: at,
    target: targetBrep,
    tool: resolvedTool,
    ...(f.keep !== undefined ? { keep: f.keep as TrimKeepSide } : {}),
  }));
}

const EXTEND_KEYS = keySet('target edges side distance mode expect');

export function extendSurfaceOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at, dim } = t;
  assertAllowedKeys(f, EXTEND_KEYS, 'extend-surface', fail);
  const expect = expectOf(f, fail);
  const targetBrep = requireTargetBrep(f, t, 'extend-surface', true);
  const distance = dim(f.distance as CadPartDim, 'distance', true);
  const mode = optEnum(f, 'mode', ['natural', 'linear'] as const, 'extend-surface', fail) as ExtendSurfaceMode;

  return () => {
    if (Array.isArray(f.edges)) checkSubExpect(targetBrep, expect, f.edges as readonly string[], true, 'extend-surface', fail);
    return runSurfaceOp(TrimExtendError, 'extendSurface', fail, () => extendSurfaceSheet({
      id: at,
      brep: targetBrep,
      ...(Array.isArray(f.edges) ? { edges: f.edges as readonly string[] } : {}),
      ...(typeof f.side === 'string' ? { side: f.side as ExtendBoundarySide } : {}),
      distance,
      mode,
    }));
  };
}

const BOUNDARY_FILL_KEYS = keySet('tools select consume');

export function boundaryFillOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at } = t;
  assertAllowedKeys(f, BOUNDARY_FILL_KEYS, 'boundary-fill', fail);
  if (!Array.isArray(f.tools) || f.tools.length < 2) {
    fail('INPUT', 'boundary-fill requires at least 2 tools (surfaces, planes, or solids)');
  }
  const consume = f.consume === true;
  const resolved: BoundaryFillInput[] = (f.tools as unknown[]).map((raw, i) => {
    if (!isRecord(raw) || typeof raw.kind !== 'string') {
      return fail('INPUT', `boundary-fill tools[${i}] must be { kind: target | plane, ... }`);
    }
    if (raw.kind === 'target') {
      if (typeof raw.target !== 'string') return fail('INPUT', `boundary-fill tools[${i}] target must be string`);
      const brep = singleBrepFromRef(t, raw.target, `boundary-fill tool ${i}`, consume);
      return { kind: 'brep', id: raw.target, brep };
    }
    if (raw.kind === 'plane') {
      if (!isPoint3(raw.origin) || !isPoint3(raw.normal)) {
        return fail('INPUT', `boundary-fill tools[${i}] plane requires origin and normal [x, y, z]`);
      }
      return { kind: 'plane', id: typeof raw.id === 'string' ? raw.id : `${at}_plane${i}`, origin: raw.origin as Point, normal: raw.normal as Point };
    }
    return fail('INPUT', `boundary-fill unsupported tool kind ${raw.kind}`);
  });

  const select: BoundaryFillSelect = (f.select as BoundaryFillSelect | undefined) ?? 'largest';

  return () => runSurfaceOp(BoundaryFillError, 'boundaryFill', fail, () => {
    const { brep, selectedCellIndices, cells, volume, surfaceArea, genus, strictValid } = boundaryFillSolid(resolved, select, { id: at });
    return { brep, report: { selectedCellIndices, cells, volume, surfaceArea, genus, strictValid } };
  });
}

const OFFSET_SURFACE_KEYS = keySet('target faces distance flip expect');

export function offsetSurfaceOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at, dim } = t;
  assertAllowedKeys(f, OFFSET_SURFACE_KEYS, 'offset-surface', fail);
  const expect = expectOf(f, fail);
  const sourceBrep = requireTargetBrep(f, t, 'offset-surface', false);
  if (!isStrList(f.faces)) {
    return fail('INPUT', 'offset-surface requires non-empty faces array of face names');
  }
  const distance = dim(f.distance as CadPartDim, 'distance', false);
  const flip = f.flip === true;
  const faceNames = f.faces;

  return () => {
    checkSubExpect(sourceBrep, expect, faceNames, false, 'offset-surface', fail);
    return runSurfaceOp(OffsetSurfaceSheetError, 'offsetSurface', fail, () => offsetSurfaceSheet({
      id: at,
      brep: sourceBrep,
      faces: faceNames,
      distance,
      flip,
    }));
  };
}

function optFaces(f: Record<string, unknown>, op: string, fail: Tools['fail']): readonly string[] | undefined {
  if (f.faces === undefined) return undefined;
  if (!Array.isArray(f.faces) || !(f.faces as unknown[]).every(n => typeof n === 'string' && n.length > 0)) {
    fail('INPUT', `${op} faces must be an array of non-empty face names`);
  }
  return f.faces as readonly string[];
}
function optBool(f: Record<string, unknown>, key: string, op: string, def: boolean, fail: Tools['fail'], code: 'INPUT' | 'PARAMETER' = 'INPUT'): boolean {
  const v = f[key];
  if (v === undefined) return def;
  if (typeof v !== 'boolean') fail(code, `${op} ${key} must be true or false`);
  return v;
}
function optEnum<T extends string>(f: Record<string, unknown>, key: string, vals: readonly T[], op: string, fail: Tools['fail'], code: 'INPUT' | 'PARAMETER' = 'PARAMETER'): T {
  const v = (f[key] ?? vals[0]) as T;
  if (!vals.includes(v)) fail(code, `${op} ${key} must be ${vals.join(' | ')}`);
  return v;
}
function optRange(f: Record<string, unknown>, key: string, lo: number, hi: number, op: string, fail: Tools['fail'], def?: number): number | undefined {
  const v = f[key];
  const n = v === undefined ? def : Number(v);
  if (n !== undefined && (!Number.isFinite(n) || n < lo || n > hi)) {
    fail('PARAMETER', `${op} ${key} must be between ${lo} and ${hi}`);
  }
  return n;
}
function reqStr(f: Record<string, unknown>, key: string, op: string, fail: Tools['fail']): string {
  const v = f[key];
  if (typeof v !== 'string' || !v.length) fail('INPUT', `${op} requires ${key} reference`);
  return v;
}

const SURFACE_EXTRUDE_KEYS = keySet('sketch distance direction distance2 draftAngle flip');

export function surfaceExtrudeOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at, dim } = t;
  assertAllowedKeys(f, SURFACE_EXTRUDE_KEYS, 'surface-extrude', fail);
  const sketchId = reqStr(f, 'sketch', 'surface-extrude', fail);
  const sketchRes = requireSketchRef(t, sketchId, 'sketch', `${sketchId} is not a sketch`);
  const distance = dim(f.distance as CadPartDim, 'distance', true);
  const direction = optEnum(f, 'direction', ['one', 'symmetric', 'two'] as const, 'surface-extrude', fail, 'INPUT') as SurfaceExtrudeDirection;
  const distance2 = direction === 'two'
    ? (f.distance2 !== undefined ? dim(f.distance2 as CadPartDim, 'distance2', true) : distance)
    : undefined;
  const draftAngle = optRange(f, 'draftAngle', -45, 45, 'surface-extrude', fail, 0)!;
  const flip = optBool(f, 'flip', 'surface-extrude', false, fail);

  return () => runSurfaceOp(SurfaceExtrudeError, 'surfaceExtrude', fail, () => extrudeSurfaceSheet({
    id: at,
    curves: sketchToWorldCurves(at, sketchRes),
    axis: frameNormalOf(sketchRes.frame),
    distance,
    direction,
    ...(distance2 !== undefined ? { distance2 } : {}),
    draftAngle,
    flip,
  }));
}

const SURFACE_REVOLVE_KEYS = keySet('sketch axis angle direction angle2 flip');

export function surfaceRevolveOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at } = t;
  assertAllowedKeys(f, SURFACE_REVOLVE_KEYS, 'surface-revolve', fail);
  const sketchId = reqStr(f, 'sketch', 'surface-revolve', fail);
  const sketchRes = requireSketchRef(t, sketchId, 'sketch', `${sketchId} is not a sketch`);
  const { origin2, dir2 } = parseSketch2DAxis(
    f.axis as { origin?: unknown; direction?: unknown } | undefined,
    'surface-revolve',
    'surface-revolve axis.direction must be "x", "y", or [dx, dy]',
    t,
  );
  const angle = optRange(f, 'angle', 1e-3, 360 + 1e-6, 'surface-revolve', fail, 360)!;
  const direction = optEnum(f, 'direction', ['one', 'symmetric', 'two'] as const, 'surface-revolve', fail, 'INPUT') as SurfaceRevolveDirection;
  const angle2 = direction === 'two' ? (f.angle2 === undefined ? 90 : Number(f.angle2)) : undefined;
  if (direction === 'two' && (!Number.isFinite(angle2!) || angle2! <= 1e-3 || angle + angle2! > 360 + 1e-6)) {
    fail('PARAMETER', `surface-revolve angle + angle2 must be in (0°, 360°] (got ${angle}° + ${angle2}°)`);
  }
  const flip = optBool(f, 'flip', 'surface-revolve', false, fail);

  return () => runSurfaceOp(SurfaceRevolveError, 'surfaceRevolve', fail, () => {
    const fr = sketchRes.frame;
    return revolveSurfaceSheet({
      id: at,
      curves: sketchToWorldCurves(at, sketchRes),
      axisOrigin: mapSketch2DPoint(fr, origin2),
      axisDirection: mapSketch2DDir(fr, dir2),
      angle,
      direction,
      ...(angle2 !== undefined ? { angle2 } : {}),
      flip,
    });
  });
}

function mapSketch2DPoint(fr: { readonly o: Point; readonly m: readonly number[] } | undefined, p: readonly [number, number]): Point {
  return fr
    ? [
        fr.o[0] + p[0] * fr.m[0] + p[1] * fr.m[1],
        fr.o[1] + p[0] * fr.m[3] + p[1] * fr.m[4],
        fr.o[2] + p[0] * fr.m[6] + p[1] * fr.m[7],
      ]
    : [p[0], p[1], 0];
}

function mapSketch2DDir(fr: { readonly m: readonly number[] } | undefined, d: readonly [number, number]): Point {
  return fr
    ? [
        d[0] * fr.m[0] + d[1] * fr.m[1],
        d[0] * fr.m[3] + d[1] * fr.m[4],
        d[0] * fr.m[6] + d[1] * fr.m[7],
      ]
    : [d[0], d[1], 0];
}

const RAIL_REVOLVE_KEYS = keySet('profile rail axis scaleMode referenceRadius angle capEnds solid');

export function railRevolveOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at, dim, xyz } = t;
  assertAllowedKeys(f, RAIL_REVOLVE_KEYS, 'rail-revolve', fail);
  const profileId = reqStr(f, 'profile', 'rail-revolve', fail);
  const railId = reqStr(f, 'rail', 'rail-revolve', fail);
  const profileRes = requireSketchRef(t, profileId, 'profile', `${profileId} is not a sketch`);
  const railRes = requireSketchRef(t, railId, 'rail', `${railId} is not a sketch`);

  let axisWorldOrigin: Point | undefined;
  let axisWorldDir: Point | undefined;
  let origin2: [number, number] = [0, 0];
  let dir2: [number, number] = [0, 1];
  const rawAxis = f.axis as { origin?: unknown; direction?: unknown } | undefined;
  if (rawAxis !== undefined) {
    if (!isRecord(rawAxis)) fail('INPUT', 'rail-revolve axis must be { origin, direction }');
    if (Array.isArray(rawAxis.origin) && rawAxis.origin.length === 3) {
      axisWorldOrigin = xyz(rawAxis.origin as [CadPartDim, CadPartDim, CadPartDim], 'axis.origin');
      const rawDir3 = rawAxis.direction;
      if (!isPoint3(rawDir3)) {
        return fail('INPUT', 'rail-revolve 3D axis.direction must be [dx, dy, dz]');
      }
      axisWorldDir = clone3(rawDir3);
    } else {
      ({ origin2, dir2 } = parseSketch2DAxis(
        rawAxis,
        'rail-revolve',
        'rail-revolve axis.direction must be "x", "y", [dx, dy], or [dx, dy, dz]',
        t,
      ));
    }
  }

  const scaleMode = optEnum(f, 'scaleMode', ['radial-proportional', 'rigid-offset'] as const, 'rail-revolve', fail, 'INPUT') as RailRevolveScaleMode;
  const referenceRadius = f.referenceRadius !== undefined
    ? dim(f.referenceRadius as CadPartDim, 'referenceRadius', true)
    : undefined;
  const angle = optRange(f, 'angle', 1e-3, 360 + 1e-6, 'rail-revolve', fail);
  const capEnds = optBool(f, 'capEnds', 'rail-revolve', true, fail);
  const solid = optBool(f, 'solid', 'rail-revolve', true, fail);

  return () => runSurfaceOp(RailRevolveError, 'railRevolve', fail, () => {
    const fr = profileRes.frame;
    return railRevolve({
      id: at,
      axis: {
        origin: axisWorldOrigin ?? mapSketch2DPoint(fr, origin2),
        direction: axisWorldDir ?? mapSketch2DDir(fr, dir2),
      },
      profileCurve: sketchToWorldCurves(`${at}_prof`, profileRes),
      railCurve: sketchToWorldCurves(`${at}_rail`, railRes),
      scaleMode,
      ...(referenceRadius !== undefined ? { referenceRadius } : {}),
      ...(angle !== undefined ? { angleDeg: angle } : {}),
      capEnds,
      solid,
    });
  }, true);
}

const SURFACE_LOFT_KEYS = keySet('sections smooth closed guide guides');

export function surfaceLoftOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at } = t;
  assertAllowedKeys(f, SURFACE_LOFT_KEYS, 'surface-loft', fail);
  if (!isStrList(f.sections) || f.sections.length < 2) {
    fail('INPUT', 'surface-loft requires sections: array of at least 2 sketch ids');
  }
  const smooth = optBool(f, 'smooth', 'surface-loft', false, fail);
  const closed = optBool(f, 'closed', 'surface-loft', false, fail);
  const sectionIds = f.sections as string[];
  if (closed && sectionIds.length < 3) {
    fail('PARAMETER', 'closed surface-loft requires at least 3 sections');
  }
  const guideCurves = loftGuidesFromFeature(f, fail);
  if (closed && guideCurves) {
    fail('PARAMETER', 'closed surface-loft cannot be combined with guide curves');
  }
  const sketchResults = sectionIds.map((sid, idx) =>
    requireSketchRef(t, sid, `sections[${idx}]`, `sections[${idx}] (${sid}) is not a sketch`),
  );

  return () => runSurfaceOp(SurfaceLoftError, 'surfaceLoft', fail, () => loftSurfaceSheet({
    id: at,
    sections: sketchResults.map((sk, idx) => sketchToWorldCurves(`${at}_s${idx}`, sk)),
    ...(guideCurves ? { guides: guideCurves } : {}),
    smooth,
    closed,
  }));
}

const SURFACE_SWEEP_KEYS = keySet('profile path orientation twistAngle endScale');

export function surfaceSweepOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at } = t;
  assertAllowedKeys(f, SURFACE_SWEEP_KEYS, 'surface-sweep', fail);
  const profileId = reqStr(f, 'profile', 'surface-sweep', fail);
  const pathId = reqStr(f, 'path', 'surface-sweep', fail);
  if (profileId === pathId) {
    fail('INPUT', 'surface-sweep profile and path must be different sketches');
  }
  const orientation = optEnum(f, 'orientation', ['perpendicular', 'parallel'] as const, 'surface-sweep', fail) as SurfaceSweepOrientation;
  const twistAngle = optRange(f, 'twistAngle', -720 - 1e-6, 720 + 1e-6, 'surface-sweep', fail, 0)!;
  const endScale = optRange(f, 'endScale', 0.05 - 1e-9, 20 + 1e-9, 'surface-sweep', fail, 1)!;
  const profileRes = requireSketchRef(t, profileId, 'profile', `profile (${profileId}) is not a sketch`);
  const pathRes = requireSketchRef(t, pathId, 'path', `path (${pathId}) is not a sketch`);

  return () => runSurfaceOp(SurfaceSweepError, 'surfaceSweep', fail, () => {
    const fr = profileRes.frame;
    const profileFrame = fr
      ? { origin: clone3(fr.o), uAxis: [fr.m[0], fr.m[3], fr.m[6]] as Point, vAxis: [fr.m[1], fr.m[4], fr.m[7]] as Point, normal: [fr.m[2], fr.m[5], fr.m[8]] as Point }
      : { origin: [0, 0, 0] as Point, uAxis: [1, 0, 0] as Point, vAxis: [0, 1, 0] as Point, normal: [0, 0, 1] as Point };
    return sweepSurfaceSheet({
      id: at,
      profile: sketchToWorldCurves(`${at}_prof`, profileRes),
      path: sketchToWorldCurves(`${at}_path`, pathRes),
      profileFrame,
      orientation,
      twistAngle,
      endScale,
    });
  });
}

const CAP_SURFACE_KEYS = keySet('target mode');

export function capSurfaceOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at } = t;
  assertAllowedKeys(f, CAP_SURFACE_KEYS, 'cap-surface', fail);
  const targetBrep = requireTargetBrep(f, t, 'cap-surface', true);
  const mode = optEnum(f, 'mode', ['solid', 'sheet'] as const, 'cap-surface', fail) as CapSurfaceMode;

  return () => runSurfaceOp(CapSurfaceError, 'capSurface', fail, () => capSurfaceSheet({ id: at, brep: targetBrep, mode }));
}

const REVERSE_SURFACE_KEYS = keySet('target');

export function reverseSurfaceOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at } = t;
  assertAllowedKeys(f, REVERSE_SURFACE_KEYS, 'reverse-surface', fail);
  const targetBrep = requireTargetBrep(f, t, 'reverse-surface', true);

  return () => runSurfaceOp(ReverseSurfaceError, 'reverseSurface', fail, () => reverseSurfaceSheet({ id: at, brep: targetBrep }));
}

const UNSTITCH_SURFACE_KEYS = keySet('target faces');

export function unstitchSurfaceOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at } = t;
  assertAllowedKeys(f, UNSTITCH_SURFACE_KEYS, 'unstitch-surface', fail);
  const targetBrep = requireTargetBrep(f, t, 'unstitch-surface', true);
  const faces = optFaces(f, 'unstitch-surface', fail);

  return () => {
    try {
      const out = unstitchSurfaceSheet({ id: at, brep: targetBrep, ...(faces?.length ? { faces } : {}) });
      return {
        kind: 'solid',
        parts: out.breps.map((brep, idx) => ({
          solid: { kind: 'brep', brep },
          ...(idx === 0 ? { unstitchSurface: out.report } : {}),
        })),
      };
    } catch (cause) {
      if (cause instanceof UnstitchSurfaceError) return fail(cause.refusal, cause.message);
      throw cause;
    }
  };
}

const UNTRIM_SURFACE_KEYS = keySet('target faces mode keepParent');
const BLEND_SURFACE_KEYS = keySet('a b continuity bulge1 bulge2 flipA flipB reverse expect');
const BLEND_SIDE_KEYS = new Set(['target', 'edges', 'face']);
const BLEND_SIDE_NAMES = ['a', 'b'] as const;
const BLEND_MAX_EDGES = 256;

export function blendSurfaceOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at } = t;
  assertAllowedKeys(f, BLEND_SURFACE_KEYS, 'blend-surface', fail);
  const continuity = optEnum(f, 'continuity', ['g1', 'g0', 'g2'] as const, 'blend-surface', fail) as BlendContinuity;
  const bulge1 = optRange(f, 'bulge1', 0.05, 4, 'blend-surface', fail, 1)!;
  const bulge2 = optRange(f, 'bulge2', 0.05, 4, 'blend-surface', fail, 1)!;
  const flipA = optBool(f, 'flipA', 'blend-surface', false, fail);
  const flipB = optBool(f, 'flipB', 'blend-surface', false, fail);
  const reverse = optBool(f, 'reverse', 'blend-surface', false, fail);

  const expect = expectOf(f, fail);
  const seen = new Set<string>();
  const sides = BLEND_SIDE_NAMES.map((key): BlendSideInput & { readonly edges: readonly string[] } => {
    const raw = f[key] as unknown;
    const label = key.toUpperCase();
    if (!isRecord(raw) || typeof raw.target !== 'string' || !Array.isArray(raw.edges)) {
      return fail('INPUT', `blend-surface ${key} must be { target, edges }`);
    }
    assertAllowedKeys(raw, BLEND_SIDE_KEYS, `blend-surface ${key}`, fail);
    if (raw.face !== undefined && (typeof raw.face !== 'string' || !raw.face.length)) {
      return fail('INPUT', `blend-surface ${key}.face must be a non-empty face name`);
    }
    if (!isStrList(raw.edges) || raw.edges.length > BLEND_MAX_EDGES) {
      return fail('INPUT', `blend-surface ${key}.edges must list 1 to ${BLEND_MAX_EDGES} edge names`);
    }
    for (const n of raw.edges) {
      if (seen.has(n)) fail('INPUT', `blend-surface edge ${n} appears on both sides`);
      seen.add(n);
    }
    return {
      body: raw.target,
      brep: singleBrepFromRef(t, raw.target, `blend side ${label}`),
      edges: raw.edges,
      ...(typeof raw.face === 'string' ? { referenceFace: raw.face } : {}),
    };
  });

  return () => {
    if (expect) {
      for (const s of sides) {
        checkSubExpect(s.brep, expect, s.edges, true, 'blend surface', fail);
      }
    }
    return runSurfaceOp(BlendSurfaceError, 'blendSurface', fail, () => blendSurfaceSheet({
      id: at,
      sideA: sides[0],
      sideB: sides[1],
      continuity,
      bulge1,
      bulge2,
      ...(flipA ? { flipA: true } : {}),
      ...(flipB ? { flipB: true } : {}),
      ...(reverse ? { reverse: true } : {}),
    }));
  };
}

export function untrimSurfaceOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at } = t;
  assertAllowedKeys(f, UNTRIM_SURFACE_KEYS, 'untrim-surface', fail);
  const targetId = reqStr(f, 'target', 'untrim-surface', fail);
  const faces = optFaces(f, 'untrim-surface', fail);
  const mode = optEnum(f, 'mode', ['internal', 'all'] as const, 'untrim-surface', fail) as UntrimSurfaceMode;
  const keepParent = optBool(f, 'keepParent', 'untrim-surface', false, fail, 'PARAMETER');
  const targetBrep = singleBrepFromRef(t, targetId, 'untrim-surface target', !keepParent);

  return () => runSurfaceOp(UntrimSurfaceError, 'untrimSurface', fail, () => untrimSurfaceSheet({
    id: at,
    brep: targetBrep,
    ...(faces?.length ? { faces } : {}),
    mode,
  }));
}

const NETWORK_SURFACE_KEYS = keySet('uCurves vCurves uSides vSides intersectionTolerance width depth uCrown vCrown centerHeight twist origin xAxis normal mode uSamples vSamples flip');
const NETWORK_SIDE_KEYS = new Set(['target', 'edges']);

function resolveSideCurves(
  rawSides: unknown,
  role: string,
  t: Tools,
): Curve[] {
  const { fail } = t;
  if (!Array.isArray(rawSides) || !rawSides.length) {
    return fail('INPUT', `${role} must be a non-empty array of { target, edges }`);
  }
  const curves: Curve[] = [];
  for (const item of rawSides) {
    if (!isRecord(item) || typeof item.target !== 'string' || !Array.isArray(item.edges)) {
      return fail('INPUT', `${role} entries must be { target, edges }`);
    }
    assertAllowedKeys(item, NETWORK_SIDE_KEYS, role, fail);
    if (!isStrList(item.edges)) {
      return fail('INPUT', `${role}.edges must list non-empty edge names`);
    }
    const brep = singleBrepFromRef(t, item.target, role);
    for (const en of item.edges) {
      const edge = brep.edges.find(e => e.name === en || e.id === en);
      if (!edge) return fail('REFERENCE', `${role}: edge ${en} not found on ${item.target}`);
      curves.push(edge.curve);
    }
  }
  return curves;
}

export function networkSurfaceOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, dim, at } = t;
  assertAllowedKeys(f, NETWORK_SURFACE_KEYS, 'network-surface', fail);
  const mode = optEnum(f, 'mode', ['smooth', 'ruled'] as const, 'network-surface', fail) as NetworkSurfaceMode;
  optBool(f, 'flip', 'network-surface', false, fail);
  const intersectionTolerance = f.intersectionTolerance === undefined ? undefined : Number(f.intersectionTolerance);
  if (intersectionTolerance !== undefined && (!Number.isFinite(intersectionTolerance) || intersectionTolerance < 0)) {
    fail('PARAMETER', 'network-surface intersectionTolerance must be a non-negative finite number');
  }
  const uSamples = optRange(f, 'uSamples', 5, 25, 'network-surface', fail);
  const vSamples = optRange(f, 'vSamples', 5, 25, 'network-surface', fail);

  let uCurves: Curve[] | undefined;
  let vCurves: Curve[] | undefined;
  if (f.uSides !== undefined || f.vSides !== undefined) {
    uCurves = resolveSideCurves(f.uSides, 'network-surface uSides', t);
    vCurves = resolveSideCurves(f.vSides, 'network-surface vSides', t);
  } else if (f.uCurves !== undefined || f.vCurves !== undefined) {
    if (!Array.isArray(f.uCurves) || f.uCurves.length < 2 || !Array.isArray(f.vCurves) || f.vCurves.length < 2) {
      fail('INPUT', 'network-surface uCurves/vCurves require >= 2 curves each');
    }
    uCurves = f.uCurves as Curve[];
    vCurves = f.vCurves as Curve[];
  }

  const optDim = (k: string) => (f[k] === undefined ? undefined : dim(f[k] as CadPartDim, `network-surface ${k}`));
  const optPt3 = (k: string) => (f[k] === undefined ? undefined : isPoint3(f[k]) ? f[k] : fail('INPUT', `network-surface ${k} must be [x, y, z]`));
  const width = optDim('width'), depth = optDim('depth'), uCrown = optDim('uCrown'), vCrown = optDim('vCrown'), centerHeight = optDim('centerHeight');
  const twist = optRange(f, 'twist', -45, 45, 'network-surface', fail);
  const origin = optPt3('origin'), xAxis = optPt3('xAxis'), normal = optPt3('normal');

  return () => runSurfaceOp(NetworkSurfaceError, 'networkSurface', fail, () => networkSurfaceSheet({
    id: at,
    ...(uCurves ? { uCurves } : {}),
    ...(vCurves ? { vCurves } : {}),
    ...(intersectionTolerance !== undefined ? { intersectionTolerance } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(depth !== undefined ? { depth } : {}),
    ...(uCrown !== undefined ? { uCrown } : {}),
    ...(vCrown !== undefined ? { vCrown } : {}),
    ...(centerHeight !== undefined ? { centerHeight } : {}),
    ...(twist !== undefined ? { twist } : {}),
    ...(origin ? { origin } : {}),
    ...(xAxis ? { xAxis } : {}),
    ...(normal ? { normal } : {}),
    mode,
    ...(uSamples !== undefined ? { uSamples } : {}),
    ...(vSamples !== undefined ? { vSamples } : {}),
    ...(f.flip === true ? { flip: true } : {}),
  }));
}
