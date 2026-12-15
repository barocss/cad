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
import type { Brep } from '../brep/brep-core.js';
import type { Curve, Point } from '../types.js';
import { checkExpected, expectOf } from './part-expect.js';
import type { CadPartDim } from './part-dim.js';
import type { CadPartFeature, Result, Tools } from './part-model.js';
import { brepOf, isRecord } from './part-runtime.js';

const isPoint3 = (v: unknown): v is Point =>
  Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n));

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

const PATCH_KEYS = new Set(['id', 'kind', 'sides', 'curves', 'continuity', 'bulge', 'expect', 'suppressed']);

export function surfacePatchOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at } = t;
  for (const key of Object.keys(f)) {
    if (!PATCH_KEYS.has(key)) fail('INPUT', `surface-patch has no field ${key}`);
  }
  const expect = expectOf(f, fail);
  const continuity = (f.continuity ?? 'C0') as PatchContinuity;
  if (continuity !== 'C0' && continuity !== 'G1') {
    fail('PARAMETER', `surface-patch continuity must be "C0" or "G1"`);
  }
  if (f.bulge !== undefined && (typeof f.bulge !== 'number' || !Number.isFinite(f.bulge))) {
    fail('PARAMETER', `surface-patch bulge must be a finite number`);
  }

  let resolvedSides: { side: SurfacePatchSideInput; names: string[] }[] | undefined;
  if (f.sides !== undefined) {
    if (!Array.isArray(f.sides) || !f.sides.length) {
      fail('INPUT', 'surface-patch sides must be a non-empty array');
    }
    const sidesArr = f.sides as unknown[];
    resolvedSides = sidesArr.map((raw, i) => {
      if (!isRecord(raw) || typeof raw.target !== 'string' || !Array.isArray(raw.edges) || !raw.edges.length) {
        return fail('INPUT', `surface-patch sides[${i}] must be { target, edges }`);
      }
      const names = raw.edges as unknown[];
      if (!names.every(n => typeof n === 'string' && n.length > 0)) {
        return fail('INPUT', `surface-patch sides[${i}].edges must be non-empty strings`);
      }
      const brep = singleBrepFromRef(t, raw.target, `surface-patch side ${i}`);
      return {
        side: {
          body: raw.target,
          brep,
          edges: names as string[],
          ...(typeof raw.face === 'string' ? { face: raw.face } : {}),
        },
        names: names as string[],
      };
    });
  } else if (!Array.isArray(f.curves) || (f.curves as unknown[]).length < 2) {
    fail('INPUT', 'surface-patch requires either `sides` edge references or `curves` (at least 2)');
  }

  return () => {
    if (expect && resolvedSides) {
      for (const s of resolvedSides) {
        const subMap = new Map([...expect].filter(([n]) => s.names.includes(n)));
        if (subMap.size) checkExpected(s.side.brep, subMap, true, 'surface-patch', fail);
      }
    }
    try {
      const out = surfacePatch({
        id: at,
        ...(resolvedSides ? { sides: resolvedSides.map(s => s.side) } : {}),
        ...(f.curves ? { curves: f.curves as readonly Curve[] } : {}),
        continuity,
        ...(f.bulge !== undefined ? { bulge: f.bulge as number } : {}),
      });
      return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: out.brep }, surfacePatch: out.report }] };
    } catch (cause) {
      if (cause instanceof SurfacePatchError) return fail(cause.refusal, cause.message);
      throw cause;
    }
  };
}

const RULED_KEYS = new Set([
  'id', 'kind', 'target', 'edges', 'curves', 'referenceFace', 'referenceNormal',
  'directionMode', 'length', 'draftAngle', 'direction', 'flip', 'cornerMode', 'expect', 'suppressed',
]);

export function ruledSurfaceOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at, dim } = t;
  for (const key of Object.keys(f)) {
    if (!RULED_KEYS.has(key)) fail('INPUT', `ruled-surface has no field ${key}`);
  }
  const expect = expectOf(f, fail);
  const length = dim(f.length as CadPartDim, 'length', true);
  const directionMode = (f.directionMode ?? 'normal') as RuledDirectionMode;
  if (directionMode !== 'normal' && directionMode !== 'tangent' && directionMode !== 'direction') {
    fail('PARAMETER', `ruled-surface directionMode must be normal, tangent, or direction`);
  }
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
    if (!Array.isArray(f.edges) || !f.edges.length || !(f.edges as unknown[]).every(e => typeof e === 'string' && e.length > 0)) {
      fail('INPUT', 'ruled-surface with target requires non-empty edges list');
    }
    chainBrep = singleBrepFromRef(t, f.target, 'ruled-surface target');
    edgeNames = f.edges as string[];
  } else if (!Array.isArray(f.curves) || !(f.curves as unknown[]).length) {
    fail('INPUT', 'ruled-surface requires { target, edges } or curves');
  }

  return () => {
    if (expect && chainBrep) {
      checkExpected(chainBrep, expect, true, 'ruled-surface', fail);
    }
    try {
      const out = ruledSurface({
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
      });
      return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: out.brep }, ruledSurface: out.report }] };
    } catch (cause) {
      if (cause instanceof RuledSurfaceError) return fail(cause.refusal, cause.message);
      throw cause;
    }
  };
}

const TRIM_KEYS = new Set(['id', 'kind', 'target', 'tool', 'keep', 'suppressed']);

export function trimSurfaceOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at } = t;
  for (const key of Object.keys(f)) {
    if (!TRIM_KEYS.has(key)) fail('INPUT', `trim-surface has no field ${key}`);
  }
  if (typeof f.target !== 'string') return fail('INPUT', 'trim-surface requires target sheet id');
  const targetBrep = singleBrepFromRef(t, f.target, 'trim-surface target', true);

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

  return () => {
    try {
      const out = trimSurfaceSheet({
        id: at,
        target: targetBrep,
        tool: resolvedTool,
        ...(f.keep !== undefined ? { keep: f.keep as TrimKeepSide } : {}),
      });
      return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: out.brep }, trimSurface: out.report }] };
    } catch (cause) {
      if (cause instanceof TrimExtendError) {
        return fail(cause.refusal === 'SELECTION' ? 'SELECTION' : cause.refusal, cause.message);
      }
      throw cause;
    }
  };
}

const EXTEND_KEYS = new Set(['id', 'kind', 'target', 'edges', 'side', 'distance', 'mode', 'expect', 'suppressed']);

export function extendSurfaceOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at, dim } = t;
  for (const key of Object.keys(f)) {
    if (!EXTEND_KEYS.has(key)) fail('INPUT', `extend-surface has no field ${key}`);
  }
  const expect = expectOf(f, fail);
  if (typeof f.target !== 'string') return fail('INPUT', 'extend-surface requires target sheet id');
  const distance = dim(f.distance as CadPartDim, 'distance', true);
  const mode = (f.mode ?? 'natural') as ExtendSurfaceMode;
  if (mode !== 'linear' && mode !== 'natural') {
    fail('PARAMETER', 'extend-surface mode must be "linear" or "natural"');
  }
  const targetBrep = singleBrepFromRef(t, f.target, 'extend-surface target', true);

  return () => {
    if (expect && Array.isArray(f.edges)) {
      const edgeNames = f.edges as readonly string[];
      const subMap = new Map([...expect].filter(([n]) => edgeNames.includes(n)));
      if (subMap.size) checkExpected(targetBrep, subMap, true, 'extend-surface', fail);
    }
    try {
      const out = extendSurfaceSheet({
        id: at,
        brep: targetBrep,
        ...(Array.isArray(f.edges) ? { edges: f.edges as readonly string[] } : {}),
        ...(typeof f.side === 'string' ? { side: f.side as ExtendBoundarySide } : {}),
        distance,
        mode,
      });
      return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: out.brep }, extendSurface: out.report }] };
    } catch (cause) {
      if (cause instanceof TrimExtendError) return fail(cause.refusal, cause.message);
      throw cause;
    }
  };
}

const BOUNDARY_FILL_KEYS = new Set(['id', 'kind', 'tools', 'select', 'consume', 'suppressed']);

export function boundaryFillOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at } = t;
  for (const key of Object.keys(f)) {
    if (!BOUNDARY_FILL_KEYS.has(key)) fail('INPUT', `boundary-fill has no field ${key}`);
  }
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

  return () => {
    try {
      const out = boundaryFillSolid(resolved, select, { id: at });
      return {
        kind: 'solid',
        parts: [{
          solid: { kind: 'brep', brep: out.brep },
          boundaryFill: {
            selectedCellIndices: out.selectedCellIndices,
            cells: out.cells,
            volume: out.volume,
            surfaceArea: out.surfaceArea,
            genus: out.genus,
            strictValid: out.strictValid,
          },
        }],
      };
    } catch (cause) {
      if (cause instanceof BoundaryFillError) return fail(cause.refusal, cause.message);
      throw cause;
    }
  };
}

const OFFSET_SURFACE_KEYS = new Set(['id', 'kind', 'target', 'faces', 'distance', 'flip', 'expect', 'suppressed']);

export function offsetSurfaceOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at, dim } = t;
  for (const key of Object.keys(f)) {
    if (!OFFSET_SURFACE_KEYS.has(key)) fail('INPUT', `offset-surface has no field ${key}`);
  }
  const expect = expectOf(f, fail);
  if (typeof f.target !== 'string' || !f.target.length) {
    fail('INPUT', 'offset-surface requires target body reference');
  }
  if (!Array.isArray(f.faces) || !(f.faces as unknown[]).length || !(f.faces as unknown[]).every(n => typeof n === 'string' && n.length > 0)) {
    fail('INPUT', 'offset-surface requires non-empty faces array of face names');
  }
  const distance = dim(f.distance as CadPartDim, 'distance', false);
  const flip = f.flip === true;
  const sourceBrep = singleBrepFromRef(t, f.target as string, 'offset-surface target');
  const faceNames = f.faces as string[];

  return () => {
    if (expect) {
      const subMap = new Map([...expect].filter(([n]) => faceNames.includes(n)));
      if (subMap.size) checkExpected(sourceBrep, subMap, false, 'offset-surface', fail);
    }
    try {
      const out = offsetSurfaceSheet({
        id: at,
        brep: sourceBrep,
        faces: faceNames,
        distance,
        flip,
      });
      return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: out.brep }, offsetSurface: out.report }] };
    } catch (cause) {
      if (cause instanceof OffsetSurfaceSheetError) return fail(cause.refusal, cause.message);
      throw cause;
    }
  };
}

const SURFACE_EXTRUDE_KEYS = new Set(['id', 'kind', 'sketch', 'distance', 'direction', 'distance2', 'draftAngle', 'flip', 'suppressed']);

export function surfaceExtrudeOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at, dim, ref } = t;
  for (const key of Object.keys(f)) {
    if (!SURFACE_EXTRUDE_KEYS.has(key)) fail('INPUT', `surface-extrude has no field ${key}`);
  }
  if (typeof f.sketch !== 'string' || !f.sketch.length) {
    fail('INPUT', 'surface-extrude requires sketch reference');
  }
  const sketchRes = ref(f.sketch, 'sketch').result;
  if (sketchRes.kind !== 'sketch') {
    return fail('REFERENCE', `${f.sketch} is not a sketch`);
  }
  const distance = dim(f.distance as CadPartDim, 'distance', true);
  const direction = (f.direction ?? 'one') as SurfaceExtrudeDirection;
  if (direction !== 'one' && direction !== 'symmetric' && direction !== 'two') {
    fail('INPUT', 'surface-extrude direction must be one, symmetric, or two');
  }
  const distance2 = direction === 'two'
    ? (f.distance2 !== undefined ? dim(f.distance2 as CadPartDim, 'distance2', true) : distance)
    : undefined;
  const draftAngle = f.draftAngle === undefined ? 0 : Number(f.draftAngle);
  if (!Number.isFinite(draftAngle) || Math.abs(draftAngle) > 45) {
    fail('PARAMETER', `surface-extrude draftAngle must be between -45° and 45° (got ${draftAngle}°)`);
  }
  if (f.flip !== undefined && typeof f.flip !== 'boolean') {
    fail('INPUT', 'surface-extrude flip must be true or false');
  }
  const flip = f.flip === true;

  return () => {
    try {
      const curves = sketchToWorldCurves(at, sketchRes);
      const axis = frameNormalOf(sketchRes.frame);
      const out = extrudeSurfaceSheet({
        id: at,
        curves,
        axis,
        distance,
        direction,
        ...(distance2 !== undefined ? { distance2 } : {}),
        draftAngle,
        flip,
      });
      return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: out.brep }, surfaceExtrude: out.report }] };
    } catch (cause) {
      if (cause instanceof SurfaceExtrudeError) return fail(cause.refusal, cause.message);
      throw cause;
    }
  };
}

const SURFACE_REVOLVE_KEYS = new Set(['id', 'kind', 'sketch', 'axis', 'angle', 'direction', 'angle2', 'flip', 'suppressed']);

export function surfaceRevolveOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at, xy, ref } = t;
  for (const key of Object.keys(f)) {
    if (!SURFACE_REVOLVE_KEYS.has(key)) fail('INPUT', `surface-revolve has no field ${key}`);
  }
  if (typeof f.sketch !== 'string' || !f.sketch.length) {
    fail('INPUT', 'surface-revolve requires sketch reference');
  }
  const sketchRes = ref(f.sketch, 'sketch').result;
  if (sketchRes.kind !== 'sketch') {
    return fail('REFERENCE', `${f.sketch} is not a sketch`);
  }
  const rawAxis = f.axis as { origin?: unknown; direction?: unknown } | undefined;
  let origin2: [number, number] = [0, 0];
  let dir2: [number, number] = [0, 1];
  if (rawAxis !== undefined) {
    if (!isRecord(rawAxis)) fail('INPUT', 'surface-revolve axis must be { origin, direction }');
    if (rawAxis.origin !== undefined) origin2 = xy(rawAxis.origin as [CadPartDim, CadPartDim], 'axis.origin');
    const rd = rawAxis.direction;
    if (rd === 'x') dir2 = [1, 0];
    else if (rd === 'y' || rd === undefined) dir2 = [0, 1];
    else if (Array.isArray(rd) && rd.length === 2 && rd.every(n => typeof n === 'number' && Number.isFinite(n))) {
      dir2 = [rd[0] as number, rd[1] as number];
    } else {
      fail('INPUT', 'surface-revolve axis.direction must be "x", "y", or [dx, dy]');
    }
  }
  const angle = f.angle === undefined ? 360 : Number(f.angle);
  if (!Number.isFinite(angle) || angle <= 1e-3 || angle > 360 + 1e-6) {
    fail('PARAMETER', `surface-revolve angle must be in (0°, 360°] (got ${angle}°)`);
  }
  const direction = (f.direction ?? 'one') as SurfaceRevolveDirection;
  if (direction !== 'one' && direction !== 'symmetric' && direction !== 'two') {
    fail('INPUT', 'surface-revolve direction must be one, symmetric, or two');
  }
  const angle2 = direction === 'two' ? (f.angle2 === undefined ? 90 : Number(f.angle2)) : undefined;
  if (direction === 'two' && (!Number.isFinite(angle2!) || angle2! <= 1e-3 || angle + angle2! > 360 + 1e-6)) {
    fail('PARAMETER', `surface-revolve angle + angle2 must be in (0°, 360°] (got ${angle}° + ${angle2}°)`);
  }
  if (f.flip !== undefined && typeof f.flip !== 'boolean') {
    fail('INPUT', 'surface-revolve flip must be true or false');
  }
  const flip = f.flip === true;

  return () => {
    try {
      const curves = sketchToWorldCurves(at, sketchRes);
      const fr = sketchRes.frame;
      const mapPt = (p: [number, number]): Point => fr
        ? [
            fr.o[0] + p[0] * fr.m[0] + p[1] * fr.m[1],
            fr.o[1] + p[0] * fr.m[3] + p[1] * fr.m[4],
            fr.o[2] + p[0] * fr.m[6] + p[1] * fr.m[7],
          ]
        : [p[0], p[1], 0];
      const mapDir = (d: [number, number]): Point => fr
        ? [
            d[0] * fr.m[0] + d[1] * fr.m[1],
            d[0] * fr.m[3] + d[1] * fr.m[4],
            d[0] * fr.m[6] + d[1] * fr.m[7],
          ]
        : [d[0], d[1], 0];
      const out = revolveSurfaceSheet({
        id: at,
        curves,
        axisOrigin: mapPt(origin2),
        axisDirection: mapDir(dir2),
        angle,
        direction,
        ...(angle2 !== undefined ? { angle2 } : {}),
        flip,
      });
      return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: out.brep }, surfaceRevolve: out.report }] };
    } catch (cause) {
      if (cause instanceof SurfaceRevolveError) return fail(cause.refusal, cause.message);
      throw cause;
    }
  };
}

const RAIL_REVOLVE_KEYS = new Set(['id', 'kind', 'profile', 'rail', 'axis', 'scaleMode', 'referenceRadius', 'capEnds', 'solid', 'suppressed']);

export function railRevolveOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at, dim, xy, xyz, ref } = t;
  for (const key of Object.keys(f)) {
    if (!RAIL_REVOLVE_KEYS.has(key)) fail('INPUT', `rail-revolve has no field ${key}`);
  }
  if (typeof f.profile !== 'string' || !f.profile.length) {
    fail('INPUT', 'rail-revolve requires profile sketch reference');
  }
  if (typeof f.rail !== 'string' || !f.rail.length) {
    fail('INPUT', 'rail-revolve requires rail sketch reference');
  }
  const profileRes = ref(f.profile, 'profile').result;
  if (profileRes.kind !== 'sketch') {
    return fail('REFERENCE', `${f.profile} is not a sketch`);
  }
  const railRes = ref(f.rail, 'rail').result;
  if (railRes.kind !== 'sketch') {
    return fail('REFERENCE', `${f.rail} is not a sketch`);
  }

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
      axisWorldDir = [rawDir3[0], rawDir3[1], rawDir3[2]];
    } else {
      if (rawAxis.origin !== undefined) origin2 = xy(rawAxis.origin as [CadPartDim, CadPartDim], 'axis.origin');
      const rd = rawAxis.direction;
      if (rd === 'x') dir2 = [1, 0];
      else if (rd === 'y' || rd === undefined) dir2 = [0, 1];
      else if (Array.isArray(rd) && rd.length === 2 && rd.every(n => typeof n === 'number' && Number.isFinite(n))) {
        dir2 = [rd[0] as number, rd[1] as number];
      } else {
        fail('INPUT', 'rail-revolve axis.direction must be "x", "y", [dx, dy], or [dx, dy, dz]');
      }
    }
  }

  const scaleMode = (f.scaleMode ?? 'radial-proportional') as RailRevolveScaleMode;
  if (scaleMode !== 'radial-proportional' && scaleMode !== 'rigid-offset') {
    fail('INPUT', 'rail-revolve scaleMode must be "radial-proportional" or "rigid-offset"');
  }
  const referenceRadius = f.referenceRadius !== undefined
    ? dim(f.referenceRadius as CadPartDim, 'referenceRadius', true)
    : undefined;
  if (f.capEnds !== undefined && typeof f.capEnds !== 'boolean') {
    fail('INPUT', 'rail-revolve capEnds must be true or false');
  }
  if (f.solid !== undefined && typeof f.solid !== 'boolean') {
    fail('INPUT', 'rail-revolve solid must be true or false');
  }
  const capEnds = f.capEnds !== false;
  const solid = f.solid !== false;

  return () => {
    try {
      const profileCurves = sketchToWorldCurves(`${at}_prof`, profileRes);
      const railCurves = sketchToWorldCurves(`${at}_rail`, railRes);
      const fr = profileRes.frame;
      const mapPt = (p: [number, number]): Point => fr
        ? [
            fr.o[0] + p[0] * fr.m[0] + p[1] * fr.m[1],
            fr.o[1] + p[0] * fr.m[3] + p[1] * fr.m[4],
            fr.o[2] + p[0] * fr.m[6] + p[1] * fr.m[7],
          ]
        : [p[0], p[1], 0];
      const mapDir = (d: [number, number]): Point => fr
        ? [
            d[0] * fr.m[0] + d[1] * fr.m[1],
            d[0] * fr.m[3] + d[1] * fr.m[4],
            d[0] * fr.m[6] + d[1] * fr.m[7],
          ]
        : [d[0], d[1], 0];
      const out = railRevolve({
        id: at,
        axis: {
          origin: axisWorldOrigin ?? mapPt(origin2),
          direction: axisWorldDir ?? mapDir(dir2),
        },
        profileCurve: profileCurves,
        railCurve: railCurves,
        scaleMode,
        ...(referenceRadius !== undefined ? { referenceRadius } : {}),
        capEnds,
        solid,
      });
      return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: out.brep }, railRevolve: out.report }] };
    } catch (cause) {
      if (cause instanceof RailRevolveError) return fail(cause.refusal, cause.message, kernelDiagnosticOf(cause));
      throw cause;
    }
  };
}

const SURFACE_LOFT_KEYS = new Set(['id', 'kind', 'sections', 'smooth', 'closed', 'suppressed']);

export function surfaceLoftOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at, ref } = t;
  for (const key of Object.keys(f)) {
    if (!SURFACE_LOFT_KEYS.has(key)) fail('INPUT', `surface-loft has no field ${key}`);
  }
  if (!Array.isArray(f.sections) || f.sections.length < 2 || !(f.sections as unknown[]).every(s => typeof s === 'string' && s.length > 0)) {
    fail('INPUT', 'surface-loft requires sections: array of at least 2 sketch ids');
  }
  if (f.smooth !== undefined && typeof f.smooth !== 'boolean') {
    fail('INPUT', 'surface-loft smooth must be true or false');
  }
  if (f.closed !== undefined && typeof f.closed !== 'boolean') {
    fail('INPUT', 'surface-loft closed must be true or false');
  }
  const smooth = f.smooth === true;
  const closed = f.closed === true;
  const sectionIds = f.sections as string[];
  if (closed && sectionIds.length < 3) {
    fail('PARAMETER', 'closed surface-loft requires at least 3 sections');
  }
  const sketchResults = sectionIds.map((sid, idx) => {
    const r = ref(sid, `sections[${idx}]`).result;
    if (r.kind !== 'sketch') return fail('REFERENCE', `sections[${idx}] (${sid}) is not a sketch`);
    return r;
  });

  return () => {
    try {
      const sectionCurves = sketchResults.map((sk, idx) => sketchToWorldCurves(`${at}_s${idx}`, sk));
      const out = loftSurfaceSheet({ id: at, sections: sectionCurves, smooth, closed });
      return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: out.brep }, surfaceLoft: out.report }] };
    } catch (cause) {
      if (cause instanceof SurfaceLoftError) return fail(cause.refusal, cause.message);
      throw cause;
    }
  };
}

const SURFACE_SWEEP_KEYS = new Set([
  'id', 'kind', 'profile', 'path', 'orientation', 'twistAngle', 'endScale', 'suppressed',
]);

export function surfaceSweepOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at, ref } = t;
  for (const key of Object.keys(f)) {
    if (!SURFACE_SWEEP_KEYS.has(key)) fail('INPUT', `surface-sweep has no field ${key}`);
  }
  if (typeof f.profile !== 'string' || !f.profile.length) {
    fail('INPUT', 'surface-sweep requires profile: sketch id');
  }
  if (typeof f.path !== 'string' || !f.path.length) {
    fail('INPUT', 'surface-sweep requires path: sketch id');
  }
  if (f.profile === f.path) {
    fail('INPUT', 'surface-sweep profile and path must be different sketches');
  }
  const orientation = (f.orientation ?? 'perpendicular') as SurfaceSweepOrientation;
  if (orientation !== 'perpendicular' && orientation !== 'parallel') {
    fail('PARAMETER', 'surface-sweep orientation must be "perpendicular" or "parallel"');
  }
  const twistAngle = f.twistAngle === undefined ? 0 : Number(f.twistAngle);
  if (!Number.isFinite(twistAngle) || Math.abs(twistAngle) > 720 + 1e-6) {
    fail('PARAMETER', `surface-sweep twistAngle must be in [-720°, 720°] (got ${twistAngle}°)`);
  }
  const endScale = f.endScale === undefined ? 1 : Number(f.endScale);
  if (!Number.isFinite(endScale) || endScale < 0.05 - 1e-9 || endScale > 20 + 1e-9) {
    fail('PARAMETER', `surface-sweep endScale must be in [0.05, 20] (got ${endScale})`);
  }
  const profileRes = ref(f.profile, 'profile').result;
  if (profileRes.kind !== 'sketch') return fail('REFERENCE', `profile (${f.profile}) is not a sketch`);
  const pathRes = ref(f.path, 'path').result;
  if (pathRes.kind !== 'sketch') return fail('REFERENCE', `path (${f.path}) is not a sketch`);

  return () => {
    try {
      const profileCurves = sketchToWorldCurves(`${at}_prof`, profileRes);
      const pathCurves = sketchToWorldCurves(`${at}_path`, pathRes);
      const fr = profileRes.frame;
      const profileFrame = fr
        ? {
            origin: [fr.o[0], fr.o[1], fr.o[2]] as Point,
            uAxis: [fr.m[0], fr.m[3], fr.m[6]] as Point,
            vAxis: [fr.m[1], fr.m[4], fr.m[7]] as Point,
            normal: [fr.m[2], fr.m[5], fr.m[8]] as Point,
          }
        : {
            origin: [0, 0, 0] as Point,
            uAxis: [1, 0, 0] as Point,
            vAxis: [0, 1, 0] as Point,
            normal: [0, 0, 1] as Point,
          };
      const out = sweepSurfaceSheet({
        id: at,
        profile: profileCurves,
        path: pathCurves,
        profileFrame,
        orientation,
        twistAngle,
        endScale,
      });
      return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: out.brep }, surfaceSweep: out.report }] };
    } catch (cause) {
      if (cause instanceof SurfaceSweepError) return fail(cause.refusal, cause.message);
      throw cause;
    }
  };
}

const CAP_SURFACE_KEYS = new Set(['id', 'kind', 'target', 'mode', 'suppressed']);

export function capSurfaceOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at } = t;
  for (const key of Object.keys(f)) {
    if (!CAP_SURFACE_KEYS.has(key)) fail('INPUT', `cap-surface has no field ${key}`);
  }
  if (typeof f.target !== 'string' || !f.target.length) {
    fail('INPUT', 'cap-surface requires target: open sheet body id');
  }
  const mode = (f.mode ?? 'solid') as CapSurfaceMode;
  if (mode !== 'solid' && mode !== 'sheet') {
    fail('PARAMETER', 'cap-surface mode must be "solid" or "sheet"');
  }
  const targetBrep = singleBrepFromRef(t, f.target as string, 'cap-surface target', true);

  return () => {
    try {
      const out = capSurfaceSheet({ id: at, brep: targetBrep, mode });
      return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: out.brep }, capSurface: out.report }] };
    } catch (cause) {
      if (cause instanceof CapSurfaceError) return fail(cause.refusal, cause.message);
      throw cause;
    }
  };
}

const REVERSE_SURFACE_KEYS = new Set(['id', 'kind', 'target', 'suppressed']);

export function reverseSurfaceOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at } = t;
  for (const key of Object.keys(f)) {
    if (!REVERSE_SURFACE_KEYS.has(key)) fail('INPUT', `reverse-surface has no field ${key}`);
  }
  if (typeof f.target !== 'string' || !f.target.length) {
    fail('INPUT', 'reverse-surface requires target: open sheet body id');
  }
  const targetBrep = singleBrepFromRef(t, f.target as string, 'reverse-surface target', true);

  return () => {
    try {
      const out = reverseSurfaceSheet({ id: at, brep: targetBrep });
      return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: out.brep }, reverseSurface: out.report }] };
    } catch (cause) {
      if (cause instanceof ReverseSurfaceError) return fail(cause.refusal, cause.message);
      throw cause;
    }
  };
}

const UNSTITCH_SURFACE_KEYS = new Set(['id', 'kind', 'target', 'faces', 'suppressed']);

export function unstitchSurfaceOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at } = t;
  for (const key of Object.keys(f)) {
    if (!UNSTITCH_SURFACE_KEYS.has(key)) fail('INPUT', `unstitch-surface has no field ${key}`);
  }
  if (typeof f.target !== 'string' || !f.target.length) {
    fail('INPUT', 'unstitch-surface requires target: body id');
  }
  let faces: readonly string[] | undefined;
  if (f.faces !== undefined) {
    if (!Array.isArray(f.faces) || !(f.faces as unknown[]).every(n => typeof n === 'string' && n.length > 0)) {
      fail('INPUT', 'unstitch-surface faces must be an array of non-empty face names');
    }
    faces = f.faces as readonly string[];
  }
  const targetBrep = singleBrepFromRef(t, f.target as string, 'unstitch-surface target', true);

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

const UNTRIM_SURFACE_KEYS = new Set(['id', 'kind', 'target', 'faces', 'mode', 'keepParent', 'suppressed']);
const BLEND_SURFACE_KEYS = new Set(['id', 'kind', 'a', 'b', 'continuity', 'bulge1', 'bulge2', 'flipA', 'flipB', 'reverse', 'expect', 'suppressed']);
const BLEND_SIDE_KEYS = new Set(['target', 'edges', 'face']);
const BLEND_SIDE_NAMES = ['a', 'b'] as const;
const BLEND_MAX_EDGES = 32;

export function blendSurfaceOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, ref, at } = t;
  for (const key of Object.keys(f)) {
    if (!BLEND_SURFACE_KEYS.has(key)) fail('INPUT', `blend-surface has no field ${key}`);
  }
  const continuity = (f.continuity ?? 'g1') as BlendContinuity;
  if (continuity !== 'g0' && continuity !== 'g1' && continuity !== 'g2') {
    fail('PARAMETER', 'blend-surface continuity must be "g0", "g1", or "g2"');
  }
  const bulge1 = f.bulge1 === undefined ? 1 : Number(f.bulge1);
  const bulge2 = f.bulge2 === undefined ? 1 : Number(f.bulge2);
  if (!Number.isFinite(bulge1) || bulge1 < 0.05 || bulge1 > 4) {
    fail('PARAMETER', 'blend-surface bulge1 must be between 0.05 and 4');
  }
  if (!Number.isFinite(bulge2) || bulge2 < 0.05 || bulge2 > 4) {
    fail('PARAMETER', 'blend-surface bulge2 must be between 0.05 and 4');
  }
  if (f.flipA !== undefined && typeof f.flipA !== 'boolean') fail('INPUT', 'blend-surface flipA must be a boolean');
  if (f.flipB !== undefined && typeof f.flipB !== 'boolean') fail('INPUT', 'blend-surface flipB must be a boolean');
  if (f.reverse !== undefined && typeof f.reverse !== 'boolean') fail('INPUT', 'blend-surface reverse must be a boolean');

  const expect = expectOf(f, fail);
  const seen = new Set<string>();
  const sides = BLEND_SIDE_NAMES.map((key): BlendSideInput & { readonly edges: readonly string[] } => {
    const raw = f[key] as unknown;
    const label = key.toUpperCase();
    if (!isRecord(raw) || typeof raw.target !== 'string' || !Array.isArray(raw.edges)) {
      return fail('INPUT', `blend-surface ${key} must be { target, edges }`);
    }
    for (const sk of Object.keys(raw)) {
      if (!BLEND_SIDE_KEYS.has(sk)) fail('INPUT', `blend-surface ${key} has no field ${sk}`);
    }
    if (raw.face !== undefined && (typeof raw.face !== 'string' || !raw.face.length)) {
      return fail('INPUT', `blend-surface ${key}.face must be a non-empty face name`);
    }
    const edgeNames = raw.edges as unknown[];
    if (!edgeNames.length || edgeNames.length > BLEND_MAX_EDGES || !edgeNames.every(n => typeof n === 'string' && n.length > 0)) {
      return fail('INPUT', `blend-surface ${key}.edges must list 1 to ${BLEND_MAX_EDGES} edge names`);
    }
    for (const n of edgeNames as string[]) {
      if (seen.has(n)) fail('INPUT', `blend-surface edge ${n} appears on both sides`);
      seen.add(n);
    }
    const { id, part, result } = ref(raw.target, `blend side ${label}`);
    if (result.kind !== 'solid') return fail('REFERENCE', `blend side ${label}: ${id} is a sketch, not a body`);
    const parts = result.parts;
    const picked = part === null ? parts : [parts[part]];
    if (picked.length !== 1) return fail('REFERENCE', `blend side ${label}: take one body (name it as id/k)`);
    return {
      body: raw.target,
      brep: brepOf(picked[0], at),
      edges: edgeNames as string[],
      ...(typeof raw.face === 'string' ? { referenceFace: raw.face } : {}),
    };
  });

  return () => {
    if (expect) {
      for (const s of sides) {
        checkExpected(s.brep, new Map([...expect].filter(([n]) => s.edges.includes(n))), true, 'blend surface', fail);
      }
    }
    try {
      const out = blendSurfaceSheet({
        id: at,
        sideA: sides[0],
        sideB: sides[1],
        continuity,
        bulge1,
        bulge2,
        ...(f.flipA === true ? { flipA: true } : {}),
        ...(f.flipB === true ? { flipB: true } : {}),
        ...(f.reverse === true ? { reverse: true } : {}),
      });
      return {
        kind: 'solid',
        parts: [{ solid: { kind: 'brep', brep: out.brep }, blendSurface: out.report }],
      };
    } catch (cause) {
      if (cause instanceof BlendSurfaceError) return fail(cause.refusal, cause.message);
      throw cause;
    }
  };
}

export function untrimSurfaceOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, at } = t;
  for (const key of Object.keys(f)) {
    if (!UNTRIM_SURFACE_KEYS.has(key)) fail('INPUT', `untrim-surface has no field ${key}`);
  }
  if (typeof f.target !== 'string' || !f.target.length) {
    fail('INPUT', 'untrim-surface requires target: body id');
  }
  let faces: readonly string[] | undefined;
  if (f.faces !== undefined) {
    if (!Array.isArray(f.faces) || !(f.faces as unknown[]).every(n => typeof n === 'string' && n.length > 0)) {
      fail('INPUT', 'untrim-surface faces must be an array of non-empty face names');
    }
    faces = f.faces as readonly string[];
  }
  if (f.mode !== undefined && f.mode !== 'internal' && f.mode !== 'all') {
    fail('PARAMETER', 'untrim-surface mode must be "internal" or "all"');
  }
  if (f.keepParent !== undefined && typeof f.keepParent !== 'boolean') {
    fail('PARAMETER', 'untrim-surface keepParent must be a boolean');
  }
  const mode = (f.mode as UntrimSurfaceMode | undefined) ?? 'internal';
  const keepParent = f.keepParent === true;
  const targetBrep = singleBrepFromRef(t, f.target as string, 'untrim-surface target', !keepParent);

  return () => {
    try {
      const out = untrimSurfaceSheet({ id: at, brep: targetBrep, ...(faces?.length ? { faces } : {}), mode });
      return {
        kind: 'solid',
        parts: [{ solid: { kind: 'brep', brep: out.brep }, untrimSurface: out.report }],
      };
    } catch (cause) {
      if (cause instanceof UntrimSurfaceError) return fail(cause.refusal, cause.message);
      throw cause;
    }
  };
}

const NETWORK_SURFACE_KEYS = new Set([
  'id', 'kind', 'uCurves', 'vCurves', 'uSides', 'vSides', 'intersectionTolerance',
  'width', 'depth', 'uCrown', 'vCrown', 'centerHeight', 'twist',
  'origin', 'xAxis', 'normal', 'mode', 'uSamples', 'vSamples', 'flip', 'suppressed',
]);
const NETWORK_SIDE_KEYS = new Set(['target', 'edges']);

function resolveSideCurves(
  rawSides: unknown,
  role: string,
  t: Tools,
): Curve[] {
  const { fail, ref, at } = t;
  if (!Array.isArray(rawSides) || !rawSides.length) {
    return fail('INPUT', `${role} must be a non-empty array of { target, edges }`);
  }
  const curves: Curve[] = [];
  for (const item of rawSides) {
    if (!isRecord(item) || typeof item.target !== 'string' || !Array.isArray(item.edges)) {
      return fail('INPUT', `${role} entries must be { target, edges }`);
    }
    for (const sk of Object.keys(item)) {
      if (!NETWORK_SIDE_KEYS.has(sk)) fail('INPUT', `${role} has no field ${sk}`);
    }
    const edgeNames = item.edges as unknown[];
    if (!edgeNames.length || !edgeNames.every(n => typeof n === 'string' && n.length > 0)) {
      return fail('INPUT', `${role}.edges must list non-empty edge names`);
    }
    const { id, part, result } = ref(item.target, role);
    if (result.kind !== 'solid') return fail('REFERENCE', `${role}: ${id} is a sketch, not a body`);
    const parts = result.parts;
    const picked = part === null ? parts : [parts[part]];
    if (picked.length !== 1) return fail('REFERENCE', `${role}: expected a single body (name as id/k)`);
    const brep = brepOf(picked[0], at);
    for (const en of edgeNames as string[]) {
      const edge = brep.edges.find(e => e.name === en || e.id === en);
      if (!edge) return fail('REFERENCE', `${role}: edge ${en} not found on ${item.target}`);
      curves.push(edge.curve);
    }
  }
  return curves;
}

export function networkSurfaceOperation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { fail, dim, at } = t;
  for (const key of Object.keys(f)) {
    if (!NETWORK_SURFACE_KEYS.has(key)) fail('INPUT', `network-surface has no field ${key}`);
  }
  const mode = (f.mode ?? 'smooth') as NetworkSurfaceMode;
  if (mode !== 'smooth' && mode !== 'ruled') {
    fail('PARAMETER', 'network-surface mode must be "smooth" or "ruled"');
  }
  if (f.flip !== undefined && typeof f.flip !== 'boolean') {
    fail('INPUT', 'network-surface flip must be a boolean');
  }
  const intersectionTolerance = f.intersectionTolerance === undefined ? undefined : Number(f.intersectionTolerance);
  if (intersectionTolerance !== undefined && (!Number.isFinite(intersectionTolerance) || intersectionTolerance < 0)) {
    fail('PARAMETER', 'network-surface intersectionTolerance must be a non-negative finite number');
  }
  const uSamples = f.uSamples === undefined ? undefined : Number(f.uSamples);
  if (uSamples !== undefined && (!Number.isFinite(uSamples) || uSamples < 5 || uSamples > 25)) {
    fail('PARAMETER', 'network-surface uSamples must be between 5 and 25');
  }
  const vSamples = f.vSamples === undefined ? undefined : Number(f.vSamples);
  if (vSamples !== undefined && (!Number.isFinite(vSamples) || vSamples < 5 || vSamples > 25)) {
    fail('PARAMETER', 'network-surface vSamples must be between 5 and 25');
  }

  let uCurves: Curve[] | undefined;
  let vCurves: Curve[] | undefined;
  if (f.uSides !== undefined || f.vSides !== undefined) {
    uCurves = resolveSideCurves(f.uSides, 'network-surface uSides', t);
    vCurves = resolveSideCurves(f.vSides, 'network-surface vSides', t);
  } else if (f.uCurves !== undefined || f.vCurves !== undefined) {
    if (!Array.isArray(f.uCurves) || f.uCurves.length < 2) {
      fail('INPUT', 'network-surface uCurves must contain at least 2 curves');
    }
    if (!Array.isArray(f.vCurves) || f.vCurves.length < 2) {
      fail('INPUT', 'network-surface vCurves must contain at least 2 curves');
    }
    uCurves = f.uCurves as Curve[];
    vCurves = f.vCurves as Curve[];
  }

  const width = f.width === undefined ? undefined : dim(f.width as CadPartDim, 'network-surface width');
  const depth = f.depth === undefined ? undefined : dim(f.depth as CadPartDim, 'network-surface depth');
  const uCrown = f.uCrown === undefined ? undefined : dim(f.uCrown as CadPartDim, 'network-surface uCrown');
  const vCrown = f.vCrown === undefined ? undefined : dim(f.vCrown as CadPartDim, 'network-surface vCrown');
  const centerHeight = f.centerHeight === undefined ? undefined : dim(f.centerHeight as CadPartDim, 'network-surface centerHeight');
  const twist = f.twist === undefined ? undefined : Number(f.twist);
  if (twist !== undefined && (!Number.isFinite(twist) || Math.abs(twist) > 45)) {
    fail('PARAMETER', 'network-surface twist must be between -45 and 45 degrees');
  }

  const origin = f.origin === undefined ? undefined : (isPoint3(f.origin) ? f.origin : fail('INPUT', 'network-surface origin must be [x, y, z]'));
  const xAxis = f.xAxis === undefined ? undefined : (isPoint3(f.xAxis) ? f.xAxis : fail('INPUT', 'network-surface xAxis must be [x, y, z]'));
  const normal = f.normal === undefined ? undefined : (isPoint3(f.normal) ? f.normal : fail('INPUT', 'network-surface normal must be [x, y, z]'));

  return () => {
    try {
      const out = networkSurfaceSheet({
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
      });
      return {
        kind: 'solid',
        parts: [{ solid: { kind: 'brep', brep: out.brep }, networkSurface: out.report }],
      };
    } catch (cause) {
      if (cause instanceof NetworkSurfaceError) return fail(cause.refusal, cause.message);
      throw cause;
    }
  };
}
