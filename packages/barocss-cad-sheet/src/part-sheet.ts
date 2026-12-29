// R5.3 (D226): the part model's sheet-metal features — base and contour flanges, corner reliefs and edge flanges — moved
// out of part-model.ts's operation() as they were there. Since D361 the sheet helpers (`sheetFlange` and the rest) live
// here too and reach part-model.ts's values through a function-level import. The dispatcher calls `sheetOperation` for those kinds.
import {
  type BendTable,
  type BendTableUse,
  type CornerOverlapMode,
  type PressBrakeUnfoldSpec,
  type SheetFormFeature,
  type SheetFormKind,
  type SheetFormSegment,
  type SheetJogMeasure,
  type SheetJogPosition,
  type SheetPerforationPattern,
  type SheetReport,
  type SheetUnfoldMethod,
  bendAllowance,
  bendDeduction,
  bendTableProblem,
  classifyBendDin6935,
  contourFlangeSection,
  DIN_6935_ROLL_RATIO_THRESHOLD,
  flangeSection,
  hemSection,
  isSheetMetalError,
  jogSection,
  lookupBend,
  outsideSetback,
  resolvePressBrakeUnfoldRule,
} from './sheet-metal.js';
import { applyFlatCutToFoldedSheet, type SheetFlatCutSpec } from './sheet-simultaneous.js';
import { planCornerOverlap, type CornerOverlapInput, type CornerPrismSpec } from './sheet-corner-overlap.js';
import { buildSheetPathFlange, normalizeConnectedPath, pathFromPoints, type PathFlangeMeasure, type PathFlangePosition } from './sheet-path-flange.js';
import { buildSheetBead, type BeadEndCondition } from './sheet-bead.js';
import { buildSheetLouver } from './sheet-louver.js';
import { buildSheetBridgeLance } from './sheet-bridge-lance.js';
import { buildSheetExtrudedHole } from './sheet-extruded-hole.js';
import { buildSheetCardGuideTools, type SheetCardGuideStyle } from './sheet-card-guide.js';
import { buildSheetKnockoutTools } from './sheet-knockout.js';
import { resolveEnclosureFaceFrame } from '@barocss/cad/plugin';
import { booleanPrismatic, prismaticFromProfile } from '@barocss/cad/plugin';
import { checkBrep, type Brep } from '@barocss/cad/plugin';
import { buildSheetDimple, type SheetDimpleShape } from './sheet-dimple.js';
import { buildSheetConvert, buildSheetRecognize, type SheetRecognizeNewRuleSpec } from './sheet-convert.js';
import {
  resolveJogStepHeight,
  sheetJogOnFace,
  sheetSegmentedFlange,
  type ResolvedFlangeSegment,
} from './sheet-advanced-flange-jog.js';
import { planSheetGusset, type SheetGussetProfile } from './sheet-gusset.js';
import { buildSheetHalfShearTools, type SheetHalfShearDirection, type SheetHalfShearShape } from './sheet-half-shear.js';
import { buildSheetLanceTabTools, type SheetLanceTabDirection } from './sheet-lance-tab.js';
import {
  buildSheetLoftedFlange, SheetLoftedFlangeError,
  type LoftedFlangeForming, type LoftedFlangeSide,
} from './sheet-lofted-flange.js';
import { sketchToWorldCurves } from '@barocss/cad/plugin';
import { buildSheetPerforate } from './sheet-perforate.js';
import { WORLD_XY_FRAME, type ConnectedPath2D, type Frame3D } from './sheet-path-utils.js';
import type { CurveRegion2, CurveSegment2, XY } from '@barocss/cad/plugin';
import { type Point } from '@barocss/cad/plugin';
import { faceGeometry } from '@barocss/cad/plugin';
import { type BrepAffine } from '@barocss/cad/plugin';
import { type ProfileSegmentInput } from '@barocss/cad/plugin';
import { add, cross, dot, len, scale, sub } from '@barocss/cad/plugin';
import type { CadPartDim, CadPartPathSegment, CadPartPoint2, CadPartSketchPlane, Result, Solid, CadPartFeature, Tools, PartHelpers, Part, Frame } from '@barocss/cad/plugin';
import { affine, boolean, brepOf, exactVolume, faceVertices, splitBodies } from '@barocss/cad/plugin';

const noSheet = '[NOT_A_SHEET] the target is not sheet metal. Select a body with a retained sheet report.';

interface ResolvedFeatureSheetRules {
  readonly rules: { readonly kFactor: number } | { readonly bendTable: BendTable };
  readonly unfoldMethod?: SheetUnfoldMethod;
  readonly bendDeduction90?: number;
  readonly bendAllowance90?: number;
  readonly din6935RollCorrection?: boolean;
  readonly din6935RollThreshold?: number;
}

function resolveReferenceAngleAlias(
  obj: Record<string, unknown>,
  prefix: string,
  fail: Tools['fail'],
): number | undefined {
  const rawA = obj.referenceAngle;
  const rawB = obj.referenceAngleDeg;
  if (rawA !== undefined && (typeof rawA !== 'number' || !Number.isFinite(rawA))) {
    fail('PARAMETER', `${prefix}referenceAngle must be a finite number (got ${String(rawA)})`);
  }
  if (rawB !== undefined && (typeof rawB !== 'number' || !Number.isFinite(rawB))) {
    fail('PARAMETER', `${prefix}referenceAngleDeg must be a finite number (got ${String(rawB)})`);
  }
  if (typeof rawA === 'number' && typeof rawB === 'number' && Math.abs(rawA - rawB) > 1e-9) {
    fail('PARAMETER', `${prefix}referenceAngle and ${prefix}referenceAngleDeg conflict`);
  }
  return (rawA ?? rawB) as number | undefined;
}

function resolveFeatureSheetRules(
  f: Record<string, unknown>,
  T: number,
  R: number,
  fail: Tools['fail'],
): ResolvedFeatureSheetRules {
  const K = f.kFactor;
  const table = f.bendTable as BendTable | undefined;
  const unfoldMethod = f.unfoldMethod as SheetUnfoldMethod | undefined;
  const bendDeductionVal = f.bendDeduction as number | undefined;
  const bendAllowanceVal = f.bendAllowance as number | undefined;
  const referenceAngleDeg = resolveReferenceAngleAlias(f, '', fail);
  const din6935RollCorrection = f.din6935RollCorrection === true ? true : undefined;
  const din6935RollThreshold = f.rollRatioThreshold as number | undefined;
  if (din6935RollThreshold !== undefined && (typeof din6935RollThreshold !== 'number' || !Number.isFinite(din6935RollThreshold) || !(din6935RollThreshold > 0))) {
    fail('PARAMETER', `rollRatioThreshold must be a finite positive number (got ${String(din6935RollThreshold)})`);
  }

  const hasPressBrake = unfoldMethod !== undefined || bendDeductionVal !== undefined || bendAllowanceVal !== undefined;
  if (table !== undefined) {
    if (K !== undefined || hasPressBrake) {
      fail('PARAMETER', 'give the sheet a kFactor or a bendTable (one of them)');
    }
    const problem = bendTableProblem(table);
    if (problem) fail('PARAMETER', `[BEND_TABLE] ${problem}`);
    return {
      rules: { bendTable: table },
      ...(din6935RollCorrection ? { din6935RollCorrection, ...(din6935RollThreshold !== undefined ? { din6935RollThreshold } : {}) } : {}),
    };
  }

  if (hasPressBrake) {
    const spec: PressBrakeUnfoldSpec = {
      ...(unfoldMethod !== undefined ? { unfoldMethod } : {}),
      ...(K !== undefined ? { kFactor: K as number } : {}),
      ...(bendDeductionVal !== undefined ? { bendDeduction: bendDeductionVal } : {}),
      ...(bendAllowanceVal !== undefined ? { bendAllowance: bendAllowanceVal } : {}),
      ...(referenceAngleDeg !== undefined ? { referenceAngleDeg } : {}),
    };
    let resolved: ReturnType<typeof resolvePressBrakeUnfoldRule>;
    try {
      resolved = resolvePressBrakeUnfoldRule(spec, T, R);
    } catch (cause) {
      if (isSheetMetalError(cause)) fail(cause.code, cause.message);
      throw cause;
    }
    return {
      rules: { kFactor: resolved.kFactor },
      unfoldMethod: resolved.unfoldMethod,
      ...(resolved.unfoldMethod === 'deduction' ? { bendDeduction90: bendDeduction(Math.PI / 2, R, T, resolved.kFactor) } : {}),
      ...(resolved.unfoldMethod === 'allowance' ? { bendAllowance90: bendAllowance(Math.PI / 2, R, T, resolved.kFactor) } : {}),
      ...(din6935RollCorrection ? { din6935RollCorrection, ...(din6935RollThreshold !== undefined ? { din6935RollThreshold } : {}) } : {}),
    };
  }

  if (K === undefined) fail('PARAMETER', 'give the sheet a kFactor or a bendTable (one of them)');
  if (typeof K !== 'number' || !Number.isFinite(K) || K < 0 || K > 1) {
    fail('PARAMETER', 'kFactor must be a number from 0 to 1 (the neutral layer lies within the sheet)');
  }
  return {
    rules: { kFactor: K },
    ...(din6935RollCorrection ? { din6935RollCorrection, ...(din6935RollThreshold !== undefined ? { din6935RollThreshold } : {}) } : {}),
  };
}

/** Register newly created sheet forming faces onto `sheet.forms` so `flatPatternOf` unfolds & annotates them (#4292). */
function withRegisteredSheetForm(
  beforeBrep: Brep,
  afterBrep: Brep,
  targetSheet: SheetReport,
  meta: {
    readonly id: string;
    readonly kind: SheetFormKind;
    readonly face: string;
    readonly endCondition: 'rounded' | 'lance' | 'flat';
    readonly width: number;
    readonly depth: number;
    readonly direction: 'up' | 'down';
    readonly closed: boolean;
    readonly frame?: { readonly origin: Point; readonly uAxis: Point; readonly vAxis: Point };
    readonly center2D?: XY;
    readonly spanX?: number;
    readonly spanY?: number;
    readonly angleDeg?: number;
    readonly count?: number;
    readonly spacing?: number;
    readonly pilotHoleDiameter?: number;
    readonly outerDiameter?: number;
  },
): SheetReport {
  const stripSuffix = (n: string) => n.replace(/#\d+$/, '');
  const beforeBases = new Set(beforeBrep.faces.map(f => stripSuffix(f.name ?? f.id)));
  const faceNames: string[] = [];
  const seen = new Set<string>();
  const idPrefix = `${meta.id}.`;
  for (const f of afterBrep.faces) {
    const fn = f.name ?? f.id;
    const base = stripSuffix(fn);
    if (!beforeBases.has(base) || base.startsWith(idPrefix)) {
      if (!seen.has(base)) {
        seen.add(base);
        faceNames.push(base);
      }
    }
  }
  let centerline3D: SheetFormSegment[] = [];
  let footprint3D: SheetFormSegment[][] = [];
  if (meta.frame && meta.center2D) {
    const rad = ((meta.angleDeg ?? 0) * Math.PI) / 180;
    const cs = Math.cos(rad), sn = Math.sin(rad);
    const hx = Math.max(0.5, (meta.spanX ?? meta.width) * 0.5);
    const hy = Math.max(0.5, (meta.spanY ?? meta.width) * 0.5);
    const count = Math.max(1, Math.trunc(meta.count ?? 1));
    const spacing = meta.spacing ?? 0;
    const mapPt = (lx: number, ly: number): Point => {
      const u = meta.center2D![0] + lx * cs - ly * sn;
      const v = meta.center2D![1] + lx * sn + ly * cs;
      return add(add(meta.frame!.origin, scale(meta.frame!.uAxis, u)), scale(meta.frame!.vAxis, v));
    };
    centerline3D = [];
    footprint3D = [];
    for (let idx = 0; idx < count; idx++) {
      const shiftY = count > 1 ? (idx - (count - 1) / 2) * spacing : 0;
      centerline3D.push({ kind: 'line', from: mapPt(-hx, shiftY), to: mapPt(hx, shiftY) });
      const c0 = mapPt(-hx, shiftY - hy), c1 = mapPt(hx, shiftY - hy), c2 = mapPt(hx, shiftY + hy), c3 = mapPt(-hx, shiftY + hy);
      footprint3D.push([
        { kind: 'line', from: c0, to: c1 },
        { kind: 'line', from: c1, to: c2 },
        { kind: 'line', from: c2, to: c3 },
        { kind: 'line', from: c3, to: c0 },
      ]);
    }
  }
  const form: SheetFormFeature = {
    id: meta.id,
    kind: meta.kind,
    face: meta.face,
    endCondition: meta.endCondition,
    width: meta.width,
    depth: meta.depth,
    direction: meta.direction,
    closed: meta.closed,
    centerline3D,
    footprint3D,
    faceNames,
    ...(meta.pilotHoleDiameter !== undefined ? { pilotHoleDiameter: meta.pilotHoleDiameter } : {}),
    ...(meta.outerDiameter !== undefined ? { outerDiameter: meta.outerDiameter } : {}),
  };
  return {
    ...targetSheet,
    forms: [...(targetSheet.forms ?? []), form],
  };
}

/** A sheet-metal feature's evaluation (part-model.ts's operation() for these kinds). */
export function sheetOperation(f: CadPartFeature & Record<string, unknown>, t: Tools, k: PartHelpers): () => Result {
  const { dim, xy, xyz, solids, ref, fail, at } = t;
  const { isRecord, CadPartLimits, frameOf, framed, placed } = k;
  const one = (s: Solid): Result => ({ kind: 'solid', parts: [{ solid: s }] });
  switch (f.kind) {
    case 'sheet-base': case 'sheet-contour': {
      const T = dim(f.thickness as CadPartDim, 'thickness', true), R = dim(f.bendRadius as CadPartDim, 'bendRadius', true);
      const resolvedRules = resolveFeatureSheetRules(f, T, R, fail);
      const { rules, unfoldMethod, bendDeduction90, bendAllowance90, din6935RollCorrection, din6935RollThreshold } = resolvedRules;
      const rollThreshold = din6935RollThreshold ?? DIN_6935_ROLL_RATIO_THRESHOLD;
      if (f.kind === 'sheet-base') {
        const sketch = ref(f.sketch, 'sketch').result;
        if (sketch.kind !== 'sketch') fail('REFERENCE', `${f.sketch} is not a sketch`);
        const { outer, frame, regions, holes, tags, open, openCurves } = sketch as Extract<Result, { kind: 'sketch' }>;
        if (open || openCurves?.length) fail('INPUT', 'sheet-base requires a closed sketch loop');
        if (regions?.length) fail('CAPABILITY', 'a sheet\'s base takes one outer loop (holes allowed) yet');
        if (f.reverse !== undefined && typeof f.reverse !== 'boolean') fail('INPUT', 'reverse must be true or false');
        const minSpan = profileMinSpan2D(outer);
        if (minSpan > 0 && T > minSpan + 1e-9) {
          fail('PARAMETER', `[SHEET_THICKNESS_EXCEEDS_SPAN] sheet thickness ${T} mm exceeds the sheet's minimum span (${+minSpan.toFixed(6)} mm): use a thinner gauge or Extrude for a thick solid block`);
        }
        const report: SheetReport = {
          thickness: T,
          bendRadius: R,
          ...rules,
          ...(unfoldMethod !== undefined ? { unfoldMethod } : {}),
          ...(bendDeduction90 !== undefined ? { bendDeduction90 } : {}),
          ...(bendAllowance90 !== undefined ? { bendAllowance90 } : {}),
          ...(din6935RollCorrection ? { din6935RollCorrection, ...(din6935RollThreshold !== undefined ? { din6935RollThreshold } : {}) } : {}),
          fixedFace: `${at}.top`,
          bends: [],
        };
        return () => withSheet(placed(frame, () => one({ kind: 'upright', solid: prismaticFromProfile({ outer, ...(holes ? { holes } : {}), ...(tags ? { sideTags: tags } : {}), height: T, from: f.reverse ? -T : 0, tag: at }) }))(), report);
      }
      const list = f.path as unknown;
      if (!Array.isArray(list) || list.length < 2 || list.length > CadPartLimits.copies) fail('INPUT', 'path must list 2 to 64 points');
      const path = (list as CadPartPoint2[]).map((p, i) => xy(p, `path[${i}]`));
      if (f.side !== 'left' && f.side !== 'right') fail('INPUT', 'side must be left or right (where the material lies, looking along the path)');
      const width = dim(f.width as CadPartDim, 'width', true), frame = f.plane === undefined ? undefined : frameOf(f.plane as CadPartSketchPlane, xyz, fail);
      let section: ReturnType<typeof contourFlangeSection>;
      try { section = contourFlangeSection(path, f.side as 'left' | 'right', T, R, at); }
      catch (cause) { if (isSheetMetalError(cause)) fail(cause.code, cause.message); throw cause; }
      const report: SheetReport = {
        thickness: T,
        bendRadius: R,
        ...rules,
        ...(unfoldMethod !== undefined ? { unfoldMethod } : {}),
        ...(bendDeduction90 !== undefined ? { bendDeduction90 } : {}),
        ...(bendAllowance90 !== undefined ? { bendAllowance90 } : {}),
        ...(din6935RollCorrection ? { din6935RollCorrection, ...(din6935RollThreshold !== undefined ? { din6935RollThreshold } : {}) } : {}),
        fixedFace: `${at}.leg0.a`,
        bends: section!.bends.map(b => {
          const angle = Math.abs(b.angle);
          const classification = classifyBendDin6935(R, T, rollThreshold);
          const k = din6935RollCorrection && classification === 'roll' ? { kFactor: 0.5 } : bendK(rules, T, R, angle, `bend${b.vertex}`, fail);
          const angleDeg = angle * 180 / Math.PI;
          return {
            name: `${at}.bend${b.vertex}`,
            inner: b.inner,
            outer: b.outer,
            radius: R,
            angle: angleDeg,
            angleDeg,
            includedAngleDeg: 180 - angleDeg,
            classification,
            axis: { origin: framed(frame, [b.center[0], b.center[1], 0]), direction: frame ? [frame.m[2], frame.m[5], frame.m[8]] as Point : [0, 0, 1] as Point },
            allowance: bendAllowance(angle, R, T, k.kFactor),
            setback: outsideSetback(angle, R, T),
            deduction: bendDeduction(angle, R, T, k.kFactor),
            kFactor: k.kFactor,
            ...(k.use ? { table: k.use } : {}),
          };
        }),
      };
      return () => withSheet(placed(frame, () => one({ kind: 'upright', solid: prismaticFromProfile({ outer: section!.segments, height: width, from: 0, tag: at, names: { outer: section!.names, bottom: `${at}.front`, top: `${at}.back` } }) }))(), report);
    }
    case 'sheet-convert': {
      const parts = solids(f.target, 'target');
      if (parts.length !== 1) fail('SELECTION', 'convert to sheet metal takes one solid body');
      const p = parts[0];
      if (typeof f.face !== 'string' || !f.face) fail('INPUT', 'face must name a planar skin face');
      const T = f.thickness === undefined ? undefined : dim(f.thickness as CadPartDim, 'thickness', true);
      const R = dim(f.bendRadius as CadPartDim, 'bendRadius', true);
      const K = f.kFactor, table = f.bendTable as BendTable | undefined;
      const unfoldMethod = f.unfoldMethod as SheetUnfoldMethod | undefined;
      const bendDeductionVal = f.bendDeduction as number | undefined;
      const bendAllowanceVal = f.bendAllowance as number | undefined;
      const hasPressBrake = unfoldMethod !== undefined || bendDeductionVal !== undefined || bendAllowanceVal !== undefined;
      const din6935RollCorrection = f.din6935RollCorrection === true ? true : undefined;
      const rollRatioThreshold = f.rollRatioThreshold as number | undefined;
      if (rollRatioThreshold !== undefined && (typeof rollRatioThreshold !== 'number' || !Number.isFinite(rollRatioThreshold) || !(rollRatioThreshold > 0))) {
        fail('PARAMETER', `rollRatioThreshold must be a finite positive number (got ${String(rollRatioThreshold)})`);
      }
      if (!hasPressBrake && (K === undefined) === (table === undefined)) fail('PARAMETER', 'give the sheet a kFactor, a bendTable, or an unfoldMethod (deduction/allowance)');
      if (K !== undefined && !hasPressBrake && (typeof K !== 'number' || !Number.isFinite(K) || K < 0 || K > 1)) fail('PARAMETER', 'kFactor must be a number from 0 to 1 (the neutral layer lies within the sheet)');
      const problem = table === undefined ? null : bendTableProblem(table);
      if (problem) fail('PARAMETER', `[BEND_TABLE] ${problem}`);
      return () => {
        const targetBrep = brepOf(p, `${at}_src`);
        if (hasPressBrake) {
          const probeT = T ?? buildSheetConvert({ targetBrep, existingSheet: p.sheet, faceName: f.face as string, bendRadius: R, rules: { kFactor: 0.5 }, fail }).detectedThickness;
          const resolved = resolveFeatureSheetRules(f, probeT, R, fail);
          const converted = buildSheetConvert({
            targetBrep,
            existingSheet: p.sheet,
            faceName: f.face as string,
            thickness: T,
            bendRadius: R,
            rules: resolved.rules,
            unfoldMethod: resolved.unfoldMethod,
            bendDeduction90: resolved.bendDeduction90,
            bendAllowance90: resolved.bendAllowance90,
            din6935RollCorrection,
            rollRatioThreshold,
            fail,
          });
          return { kind: 'solid', parts: [{ solid: p.solid, sheet: converted.sheet }] };
        }
        const rules = K !== undefined ? { kFactor: K as number } : { bendTable: table! };
        const converted = buildSheetConvert({
          targetBrep,
          existingSheet: p.sheet,
          faceName: f.face as string,
          thickness: T,
          bendRadius: R,
          rules,
          din6935RollCorrection,
          rollRatioThreshold,
          fail,
        });
        return { kind: 'solid', parts: [{ solid: p.solid, sheet: converted.sheet }] };
      };
    }
    case 'sheet-recognize': {
      const parts = solids(f.target, 'target');
      if (parts.length !== 1) fail('SELECTION', 'sheet-recognize takes one solid body');
      const p = parts[0];
      if (f.face !== undefined && (typeof f.face !== 'string' || !f.face)) fail('INPUT', 'face must name a planar skin face');
      const T = f.thickness === undefined ? undefined : dim(f.thickness as CadPartDim, 'thickness', true);
      const R = f.bendRadius === undefined ? undefined : dim(f.bendRadius as CadPartDim, 'bendRadius', true);
      const K = f.kFactor as number | undefined;
      const table = f.bendTable as BendTable | undefined;
      if (table !== undefined) {
        const problem = bendTableProblem(table);
        if (problem) fail('PARAMETER', `[BEND_TABLE] ${problem}`);
      }
      if (K !== undefined && (typeof K !== 'number' || !Number.isFinite(K) || K < 0 || K > 1)) {
        fail('PARAMETER', 'kFactor must be a number from 0 to 1 (the neutral layer lies within the sheet)');
      }
      const rawNewRule = f.newRule;
      let newRule: boolean | SheetRecognizeNewRuleSpec | undefined;
      if (rawNewRule !== undefined) {
        if (typeof rawNewRule === 'boolean') {
          newRule = rawNewRule;
        } else if (isRecord(rawNewRule)) {
          const rawNewRuleRec = rawNewRule as Record<string, unknown>;
          for (const key of ['kFactor', 'bendDeduction', 'bendAllowance', 'referenceAngle', 'referenceAngleDeg', 'rollRatioThreshold'] as const) {
            if (rawNewRuleRec[key] !== undefined && (typeof rawNewRuleRec[key] !== 'number' || !Number.isFinite(rawNewRuleRec[key] as number))) {
              return fail('PARAMETER', `newRule.${key} must be a finite number (got ${String(rawNewRuleRec[key])})`);
            }
          }
          if (
            typeof rawNewRuleRec.referenceAngle === 'number'
            && typeof rawNewRuleRec.referenceAngleDeg === 'number'
            && Math.abs(rawNewRuleRec.referenceAngle - rawNewRuleRec.referenceAngleDeg) > 1e-9
          ) {
            return fail('PARAMETER', 'newRule.referenceAngle and newRule.referenceAngleDeg conflict');
          }
          if (typeof rawNewRule.rollRatioThreshold === 'number' && !(rawNewRule.rollRatioThreshold > 0)) {
            return fail('PARAMETER', `newRule.rollRatioThreshold must be positive (got ${rawNewRule.rollRatioThreshold})`);
          }
          if (typeof rawNewRule.kFactor === 'number' && (rawNewRule.kFactor < 0 || rawNewRule.kFactor > 1)) {
            return fail('PARAMETER', `newRule.kFactor must lie in [0, 1] (got ${rawNewRule.kFactor})`);
          }
          if (rawNewRule.unfoldMethod !== undefined && rawNewRule.unfoldMethod !== 'k_factor' && rawNewRule.unfoldMethod !== 'deduction' && rawNewRule.unfoldMethod !== 'allowance') {
            return fail('PARAMETER', `newRule.unfoldMethod must be "k_factor", "deduction", or "allowance" (got ${String(rawNewRule.unfoldMethod)})`);
          }
          const newRuleRefAngle = (rawNewRuleRec.referenceAngle ?? rawNewRuleRec.referenceAngleDeg) as number | undefined;
          newRule = {
            ...(rawNewRule.bendRadius !== undefined ? { bendRadius: dim(rawNewRule.bendRadius as CadPartDim, 'newRule.bendRadius', true) } : {}),
            ...(typeof rawNewRule.kFactor === 'number' ? { kFactor: rawNewRule.kFactor } : {}),
            ...(rawNewRule.unfoldMethod !== undefined ? { unfoldMethod: rawNewRule.unfoldMethod as SheetUnfoldMethod } : {}),
            ...(typeof rawNewRule.bendDeduction === 'number' ? { bendDeduction: rawNewRule.bendDeduction } : {}),
            ...(typeof rawNewRule.bendAllowance === 'number' ? { bendAllowance: rawNewRule.bendAllowance } : {}),
            ...(newRuleRefAngle !== undefined ? { referenceAngleDeg: newRuleRefAngle } : {}),
            ...(typeof rawNewRule.rollRatioThreshold === 'number' ? { rollRatioThreshold: rawNewRule.rollRatioThreshold } : {}),
          };
        } else {
          fail('INPUT', 'newRule must be a boolean or rule options object');
        }
      }
      const unfoldMethod = f.unfoldMethod as SheetUnfoldMethod | undefined;
      const bendDeductionVal = f.bendDeduction as number | undefined;
      const bendAllowanceVal = f.bendAllowance as number | undefined;
      const referenceAngleDeg = resolveReferenceAngleAlias(f, '', fail);
      const hasPressBrake = unfoldMethod !== undefined || bendDeductionVal !== undefined || bendAllowanceVal !== undefined;
      const hasTopLevelRule = table !== undefined || K !== undefined || hasPressBrake;
      const hasNewRule = newRule === true || (typeof newRule === 'object' && newRule !== null);
      if (hasTopLevelRule && hasNewRule) {
        return fail('PARAMETER', 'give sheet-recognize either top-level unfold rules (kFactor/bendTable/unfoldMethod/bendDeduction/bendAllowance) OR newRule (not both)');
      }
      if (table !== undefined && (K !== undefined || hasPressBrake)) {
        return fail('PARAMETER', 'give the sheet a kFactor or a bendTable (one of them)');
      }
      if (K !== undefined && (unfoldMethod === 'deduction' || unfoldMethod === 'allowance' || bendDeductionVal !== undefined || bendAllowanceVal !== undefined)) {
        return fail('PARAMETER', 'give kFactor OR bendDeduction/bendAllowance (not both)');
      }
      const din6935RollCorrection = f.din6935RollCorrection === undefined ? true : Boolean(f.din6935RollCorrection);
      const rollRatioThreshold = f.rollRatioThreshold as number | undefined;
      if (rollRatioThreshold !== undefined && (typeof rollRatioThreshold !== 'number' || !Number.isFinite(rollRatioThreshold) || !(rollRatioThreshold > 0))) {
        fail('PARAMETER', `rollRatioThreshold must be a finite positive number (got ${String(rollRatioThreshold)})`);
      }
      return () => {
        const recognized = buildSheetRecognize({
          targetBrep: brepOf(p, `${at}_src`),
          existingSheet: p.sheet,
          ...(typeof f.face === 'string' ? { faceName: f.face } : {}),
          ...(T !== undefined ? { thickness: T } : {}),
          ...(R !== undefined ? { bendRadius: R } : {}),
          ...(table !== undefined ? { rules: { bendTable: table } } : (!hasPressBrake && K !== undefined ? { rules: { kFactor: K } } : {})),
          ...(hasPressBrake
            ? {
                pressBrake: {
                  ...(unfoldMethod !== undefined ? { unfoldMethod } : {}),
                  ...(K !== undefined ? { kFactor: K } : {}),
                  ...(bendDeductionVal !== undefined ? { bendDeduction: bendDeductionVal } : {}),
                  ...(bendAllowanceVal !== undefined ? { bendAllowance: bendAllowanceVal } : {}),
                  ...(referenceAngleDeg !== undefined ? { referenceAngleDeg } : {}),
                },
              }
            : {}),
          ...(newRule !== undefined ? { newRule } : {}),
          din6935RollCorrection,
          ...(rollRatioThreshold !== undefined ? { rollRatioThreshold } : {}),
          fail,
        });
        return { kind: 'solid', parts: [{ solid: p.solid, sheet: recognized.sheet }] };
      };
    }
    case 'sheet-lofted-flange': {
      const skA = ref(f.sketchA, 'sketchA').result;
      const skB = ref(f.sketchB, 'sketchB').result;
      if (skA.kind !== 'sketch') fail('REFERENCE', `sketchA (${f.sketchA}) is not a sketch`);
      if (skB.kind !== 'sketch') fail('REFERENCE', `sketchB (${f.sketchB}) is not a sketch`);
      const T = dim(f.thickness as CadPartDim, 'thickness', true);
      const R = dim(f.bendRadius as CadPartDim, 'bendRadius', false);
      const K = f.kFactor as number | undefined;
      const table = f.bendTable as BendTable | undefined;
      if (K !== undefined && (typeof K !== 'number' || !Number.isFinite(K) || K < 0 || K > 1)) {
        fail('PARAMETER', 'kFactor must be a number from 0 to 1');
      }
      if (table !== undefined) {
        const problem = bendTableProblem(table);
        if (problem) fail('PARAMETER', `[BEND_TABLE] ${problem}`);
      }
      const forming = (f.forming ?? 'bent') as LoftedFlangeForming;
      if (forming !== 'bent' && forming !== 'formed') fail('PARAMETER', 'forming must be bent or formed');
      const side = (f.side ?? 'outside') as LoftedFlangeSide;
      if (side !== 'outside' && side !== 'inside' && side !== 'midplane') fail('PARAMETER', 'side must be outside, inside, or midplane');
      const seamGap = f.seamGap === undefined ? 0 : dim(f.seamGap as CadPartDim, 'seamGap', false);
      const facetsPerQuarter = f.facetsPerQuarter === undefined ? undefined : t.integer(f.facetsPerQuarter, 'facetsPerQuarter', 1, 12);
      return () => {
        try {
          const curvesA = sketchToWorldCurves(`${at}_a`, skA as Extract<Result, { kind: 'sketch' }>);
          const curvesB = sketchToWorldCurves(`${at}_b`, skB as Extract<Result, { kind: 'sketch' }>);
          const out = buildSheetLoftedFlange({
            id: at,
            curvesA,
            curvesB,
            thickness: T,
            bendRadius: R,
            ...(table ? { bendTable: table } : { kFactor: K ?? 0.5 }),
            forming,
            side,
            seamGap,
            ...(facetsPerQuarter !== undefined ? { facetsPerQuarter } : {}),
          });
          return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: out.brep }, sheet: out.sheet }] };
        } catch (cause) {
          if (cause instanceof SheetLoftedFlangeError) return fail(cause.refusal, cause.message);
          throw cause;
        }
      };
    }
    case 'sheet-gusset': {
      const parts = solids(f.target, 'target');
      if (parts.length !== 1) fail('SELECTION', 'a sheet bend gusset takes one sheet body');
      const p = parts[0], sheet = p.sheet;
      if (!sheet) return fail('CAPABILITY', noSheet);
      if (typeof f.face !== 'string' || !f.face) fail('INPUT', 'face must name a bend face of the sheet');
      const width = dim(f.width as CadPartDim, 'width', true);
      const leg1 = dim(f.leg1 as CadPartDim, 'leg1', true);
      const leg2 = f.leg2 === undefined ? leg1 : dim(f.leg2 as CadPartDim, 'leg2', true);
      const profile = (f.profile ?? 'triangular') as SheetGussetProfile;
      if (profile !== 'triangular' && profile !== 'flat') fail('INPUT', 'gusset profile must be triangular or flat');
      const stamped = f.stamped !== false;
      const count = f.count === undefined ? 1 : Number(f.count);
      if (!Number.isFinite(count) || count < 1 || count > 8) fail('PARAMETER', 'gusset count must be between 1 and 8');
      const spacing = f.spacing === undefined ? width + 6 : dim(f.spacing as CadPartDim, 'spacing', true);
      const offset = f.offset === undefined ? 0 : dim(f.offset as CadPartDim, 'offset', false);
      return () => {
        const srcBrep = brepOf(p, `${at}_src`);
        const plan = planSheetGusset({
          targetBrep: srcBrep,
          targetSheet: sheet,
          faceName: f.face as string,
          width,
          leg1,
          leg2,
          profile,
          stamped,
          count,
          spacing,
          offset,
          fail,
        });
        const G: BrepAffine['matrix'] = [
          plan.uAxis[0], plan.vAxis[0], plan.axisDir[0],
          plan.uAxis[1], plan.vAxis[1], plan.axisDir[1],
          plan.uAxis[2], plan.vAxis[2], plan.axisDir[2],
        ];
        const outerSegs: ProfileSegmentInput[] = plan.outerPolygon.map(start => ({ kind: 'line', start }));
        const cavSegs: ProfileSegmentInput[] | null = plan.cavityPolygon
          ? plan.cavityPolygon.map(start => ({ kind: 'line', start }))
          : null;
        let cur = p.solid;
        for (let i = 0; i < plan.stations.length; i++) {
          const s = plan.stations[i];
          const ribTool = affine(
            { kind: 'upright', solid: prismaticFromProfile({ outer: outerSegs, height: plan.width, from: s - plan.width / 2, tag: `${at}.rib${i}` }) },
            G,
            plan.frameOrigin,
          );
          cur = boolean(cur, ribTool, 'union', `${at}_u${i}`);
          if (cavSegs) {
            const cavTool = affine(
              { kind: 'upright', solid: prismaticFromProfile({ outer: cavSegs, height: plan.cavityWidth, from: s - plan.cavityWidth / 2, tag: `${at}.cav${i}` }) },
              G,
              plan.frameOrigin,
            );
            cur = boolean(cur, cavTool, 'difference', `${at}_d${i}`);
          }
        }
        const outBrep = brepOf({ solid: cur }, at);
        const updatedSheet = withRegisteredSheetForm(srcBrep, outBrep, sheet, {
          id: at,
          kind: 'gusset',
          face: f.face as string,
          endCondition: profile === 'flat' ? 'flat' : 'rounded',
          width,
          depth: Math.max(leg1, leg2),
          direction: 'up',
          closed: true,
        });
        return { kind: 'solid', parts: [{ solid: cur, sheet: updatedSheet }] };
      };
    }
    case 'sheet-corner-relief': {
      const parts = solids(f.target, 'target');
      if (parts.length !== 1) fail('SELECTION', 'a corner relief takes one sheet body');
      const p = parts[0];
      if (!p.sheet) return fail('CAPABILITY', noSheet);
      if (f.shape !== 'square' && f.shape !== 'round' && f.shape !== 'obround' && f.shape !== 'tear') {
        fail('INPUT', 'shape must be square, round, obround, or tear');
      }
      if (typeof f.corner !== 'string') fail('INPUT', 'corner must name the edge of the corner (between its two thickness faces)');
      const size = dim(f.size as CadPartDim, 'size', true);
      return () => sheetCornerRelief(p, p.sheet!, at, f.corner as string, f.shape as 'square' | 'round' | 'obround' | 'tear', size, fail);
    }
    case 'sheet-flange': {
      const parts = solids(f.target, 'target');
      if (parts.length !== 1) fail('SELECTION', 'a flange takes one sheet body');
      const p = parts[0], sheet = p.sheet;
      if (!sheet) return fail('CAPABILITY', noSheet);
      const T = sheet.thickness;
      const defaultR = f.bendRadius === undefined ? sheet.bendRadius : dim(f.bendRadius as CadPartDim, 'bendRadius', true);
      const defaultMeasure = f.measure ?? 'outer';
      const defaultPosition = f.position ?? 'material-inside';
      if (defaultMeasure !== 'outer' && defaultMeasure !== 'inner' && defaultMeasure !== 'tangent') fail('INPUT', 'measure must be outer, inner or tangent');
      if (defaultPosition !== 'material-inside' && defaultPosition !== 'material-outside' && defaultPosition !== 'bend-outside') fail('INPUT', 'position must be material-inside, material-outside or bend-outside');
      const rl = f.relief as Record<string, unknown> | undefined;
      if (rl !== undefined && !isRecord(rl)) fail('INPUT', 'relief must be { kind, width, depth }');
      if (rl !== undefined && rl.kind !== 'rectangular' && rl.kind !== 'obround' && rl.kind !== 'none') fail('INPUT', 'relief.kind must be rectangular, obround or none');
      for (const rk of ['width', 'depth'] as const) if (rl !== undefined && rl.kind !== 'none' && rl[rk] === undefined) fail('PARAMETER', `[RELIEF_REQUIRED] a ${String(rl.kind)} relief needs its ${rk} (mm): the kernel takes no default`);
      const relief = rl === undefined ? undefined : rl.kind === 'none' ? null : { kind: rl.kind as 'rectangular' | 'obround', width: dim(rl.width as CadPartDim, 'relief width', true), depth: dim(rl.depth as CadPartDim, 'relief depth', true) };
      if (typeof f.edge !== 'string') fail('INPUT', 'edge must name an edge of the sheet');
      if (f.flip !== undefined && typeof f.flip !== 'boolean') fail('INPUT', 'flip must be true or false');
      const defaultFlip = f.flip === true;
      const defaultDeg = f.angle === undefined ? 90 : f.angle;
      if (typeof defaultDeg !== 'number' || !Number.isFinite(defaultDeg)) fail('INPUT', 'angle must be a number');

      // Multi-segment edge flange (`segments: [{ from, to, height|length, angle?, flip?, ... }]`, #3868)
      if (f.segments !== undefined) {
        const rawSegs = f.segments as unknown;
        if (!Array.isArray(rawSegs) || rawSegs.length === 0 || rawSegs.length > 32) {
          return fail('INPUT', '[INVALID_SEGMENTS] segments must be a non-empty array of 1 to 32 flange intervals');
        }
        const defaultLenRaw = f.length ?? f.height;
        const resolvedSegs: ResolvedFlangeSegment[] = [];
        for (let i = 0; i < rawSegs.length; i++) {
          const s = rawSegs[i];
          if (!isRecord(s)) return fail('INPUT', `[INVALID_SEGMENTS] segments[${i}] must be an object`);
          if (typeof s.from !== 'number' || typeof s.to !== 'number' || !Number.isFinite(s.from) || !Number.isFinite(s.to) || s.from < 0 || s.to > 1 || !(s.to - s.from > 1e-6)) {
            return fail('PARAMETER', `[INVALID_SEGMENTS] segments[${i}] must satisfy 0 <= from < to <= 1 (got [${String(s.from)}, ${String(s.to)}])`);
          }
          const from = s.from;
          const to = s.to;
          const segLenRaw = s.height ?? s.length ?? defaultLenRaw;
          if (segLenRaw === undefined) {
            return fail('PARAMETER', `[INVALID_SEGMENTS] segments[${i}] requires a positive height or length`);
          }
          const segL = dim(segLenRaw as CadPartDim, `segments[${i}].height`, true);
          if (s.angle !== undefined && (typeof s.angle !== 'number' || !Number.isFinite(s.angle))) {
            return fail('PARAMETER', `[BEND_ANGLE] segments[${i}] angle must be a finite number (got ${String(s.angle)})`);
          }
          const segDeg = s.angle === undefined ? (defaultDeg as number) : s.angle;
          if (!Number.isFinite(segDeg) || !(segDeg > 1e-6 && segDeg < 180 - 1e-6)) {
            fail('PARAMETER', `[BEND_ANGLE] segments[${i}] angle must lie in (0, 180)° (got ${String(s.angle)})`);
          }
          if (s.flip !== undefined && typeof s.flip !== 'boolean') {
            return fail('INPUT', `segments[${i}].flip must be true or false`);
          }
          const segFlip: boolean = s.flip === undefined ? defaultFlip : s.flip;
          const segR = s.bendRadius === undefined ? defaultR : dim(s.bendRadius as CadPartDim, `segments[${i}].bendRadius`, true);
          const segMeasure = (s.measure ?? defaultMeasure) as 'outer' | 'inner' | 'tangent';
          const segPosition = (s.position ?? defaultPosition) as 'material-inside' | 'material-outside' | 'bend-outside';
          if (segMeasure !== 'outer' && segMeasure !== 'inner' && segMeasure !== 'tangent') fail('INPUT', `segments[${i}].measure must be outer, inner or tangent`);
          if (segPosition !== 'material-inside' && segPosition !== 'material-outside' && segPosition !== 'bend-outside') fail('INPUT', `segments[${i}].position must be material-inside, material-outside or bend-outside`);
          const segTh = (segDeg * Math.PI) / 180;
          const segOssb = outsideSetback(segTh, segR, T);
          const segIssb = segR * Math.tan(segTh / 2);
          const segStraight = segMeasure === 'outer' ? segL - segOssb : segMeasure === 'inner' ? segL - segIssb : segL;
          if (!(segStraight > 1e-6)) {
            fail('PARAMETER', `[BEND_DOES_NOT_FIT] segments[${i}] height ${segL} mm (${segMeasure}) is within its bend setback ${+(segMeasure === 'inner' ? segIssb : segOssb).toFixed(6)} mm`);
          }
          const segTrim = segPosition === 'material-inside' ? segOssb : segPosition === 'material-outside' ? segIssb : 0;
          const segK = bendK(sheet, T, segR, segTh, `segment ${i}`, fail);
          resolvedSegs.push({
            index: i,
            from,
            to,
            R: segR,
            th: segTh,
            deg: segDeg,
            trim: segTrim,
            straight: segStraight,
            flip: segFlip,
            K: segK,
          });
        }
        const ordered = [...resolvedSegs].sort((a, b) => a.from - b.from);
        for (let i = 1; i < ordered.length; i++) {
          if (ordered[i].from < ordered[i - 1].to - 1e-9) {
            fail('PARAMETER', `[INVALID_SEGMENTS] segments ${ordered[i - 1].index} [${ordered[i - 1].from}, ${ordered[i - 1].to}] and ${ordered[i].index} [${ordered[i].from}, ${ordered[i].to}] overlap`);
          }
        }
        const junctionSlitWidth = f.junctionSlitWidth === undefined ? undefined : dim(f.junctionSlitWidth as CadPartDim, 'junctionSlitWidth', true);
        const junctionSlitDepth = f.junctionSlitDepth === undefined ? undefined : dim(f.junctionSlitDepth as CadPartDim, 'junctionSlitDepth', true);
        return () => sheetSegmentedFlange({
          part: p,
          sheet,
          at,
          edge: f.edge as string,
          T,
          segments: resolvedSegs,
          relief,
          ...(junctionSlitWidth !== undefined ? { junctionSlitWidth } : {}),
          ...(junctionSlitDepth !== undefined ? { junctionSlitDepth } : {}),
          edgeNamed,
          hasEdgeBelow,
          fail,
        });
      }

      const R = defaultR;
      const L = dim((f.length ?? f.height) as CadPartDim, 'length', true);
      const deg = defaultDeg;
      if (!((deg as number) > 1e-6 && (deg as number) < 180 - 1e-6)) fail('PARAMETER', `[BEND_ANGLE] a flange bends between 0 and 180° (not ${deg}°: 180° is a hem, not supported yet)`);
      const measure = defaultMeasure, position = defaultPosition;
      const offs = f.offsets === undefined ? [0, 0] : f.offsets as unknown;
      if (!Array.isArray(offs) || offs.length !== 2) fail('INPUT', 'offsets must be [from the start, from the end]');
      const off = (offs as CadPartDim[]).map((v, i) => { const x = dim(v, `offsets[${i}]`); if (x < 0) fail('PARAMETER', 'offsets must not be negative'); return x; }) as [number, number];
      const cornerOverlap = f.cornerOverlap as CornerOverlapMode | undefined;
      if (cornerOverlap !== undefined && cornerOverlap !== 'butt' && cornerOverlap !== 'partial' && cornerOverlap !== 'full' && cornerOverlap !== 'miter') {
        fail('INPUT', 'cornerOverlap must be butt, partial, full, or miter');
      }
      const hasCornerGap = f.cornerGap !== undefined;
      const hasGap = f.gap !== undefined;
      if (hasCornerGap && hasGap) {
        fail('INPUT', 'give cornerGap or gap, not both');
      }
      // Note: copyDocument serializes non-finite numbers (NaN, ±Infinity) to null, so avoid `??` collapsing them to undefined.
      const rawGap = hasCornerGap ? f.cornerGap : hasGap ? f.gap : undefined;
      if (rawGap === null) {
        fail('PARAMETER', `[GAP_SIZE] cornerGap must be a finite number above 0 mm (got ${String(rawGap)})`);
      }
      const cornerGap = rawGap === undefined ? undefined : dim(rawGap as CadPartDim, 'cornerGap', false);
      if (cornerGap !== undefined && (!Number.isFinite(cornerGap) || !(cornerGap > 0))) {
        fail('PARAMETER', `[GAP_SIZE] cornerGap must be a finite number above 0 mm (got ${cornerGap})`);
      }
      const overlapRatio = f.overlapRatio === undefined ? undefined : Number(f.overlapRatio);
      if (overlapRatio !== undefined && (!Number.isFinite(overlapRatio) || overlapRatio <= 0 || overlapRatio >= 1)) {
        fail('PARAMETER', 'overlapRatio must lie strictly between 0 and 1 (use butt for 0 or full for 1)');
      }
      const th = (deg as number) * Math.PI / 180, ossb = outsideSetback(th, R, T), issb = R * Math.tan(th / 2);
      const straight = measure === 'outer' ? L - ossb : measure === 'inner' ? L - issb : L;
      if (!(straight > 1e-6)) fail('PARAMETER', `[BEND_DOES_NOT_FIT] a flange ${L} mm long (${measure}) is within its bend's setback of ${+(measure === 'inner' ? issb : ossb).toFixed(6)} mm`);
      const trim = position === 'material-inside' ? ossb : position === 'material-outside' ? issb : 0, k = bendK(sheet, T, R, th, 'the flange', fail);
      const overlap: CornerOverlapInput | undefined = (cornerOverlap !== undefined || cornerGap !== undefined || overlapRatio !== undefined)
        ? { ...(cornerOverlap !== undefined ? { mode: cornerOverlap } : {}), ...(cornerGap !== undefined ? { cornerGap } : {}), ...(overlapRatio !== undefined ? { overlapRatio } : {}) }
        : undefined;
      const flip = defaultFlip;
      return () => sheetFlange({ part: p, sheet, at, edge: f.edge as string, T, K: k, R, th, trim, straight, off, relief, overlap, flip, fail });
    }
    case 'sheet-hem': {
      const parts = solids(f.target, 'target');
      if (parts.length !== 1) fail('SELECTION', 'a hem takes one sheet body');
      const p = parts[0], sheet = p.sheet;
      if (!sheet) return fail('CAPABILITY', noSheet);
      if (typeof f.edge !== 'string') fail('INPUT', 'edge must name an edge of the sheet');
      const hemType = (f.hemType ?? 'open') as 'open' | 'closed' | 'teardrop' | 'rolled';
      if (hemType !== 'open' && hemType !== 'closed' && hemType !== 'teardrop' && hemType !== 'rolled') {
        fail('INPUT', 'hemType must be open, closed, teardrop, or rolled');
      }
      const T = sheet.thickness;
      const offs = f.offsets === undefined ? [0, 0] : f.offsets as unknown;
      if (!Array.isArray(offs) || offs.length !== 2) fail('INPUT', 'offsets must be [from the start, from the end]');
      const off = (offs as CadPartDim[]).map((v, i) => { const x = dim(v, `offsets[${i}]`); if (x < 0) fail('PARAMETER', 'offsets must not be negative'); return x; }) as [number, number];
      let R: number;
      let deg: number;
      let straight: number;
      if (hemType === 'open') {
        const gap = f.gap === undefined ? 2 : dim(f.gap as CadPartDim, 'gap', true);
        R = gap / 2;
        deg = 180;
        straight = f.length === undefined ? 8 : dim(f.length as CadPartDim, 'length', true);
      } else if (hemType === 'closed') {
        const minGap = Math.max(0.1, 0.1 * T);
        R = minGap / 2;
        deg = 180;
        straight = f.length === undefined ? 8 : dim(f.length as CadPartDim, 'length', true);
      } else if (hemType === 'teardrop') {
        deg = f.angle === undefined ? 220 : Number(f.angle);
        if (!Number.isFinite(deg) || deg < 185 || deg > 250) fail('PARAMETER', `[BEND_ANGLE] a teardrop hem bends between 185° and 250° (got ${deg}°)`);
        R = f.radius === undefined ? 2 : dim(f.radius as CadPartDim, 'radius', true);
        straight = f.length === undefined ? 2 : dim(f.length as CadPartDim, 'length', true);
        const thCheck = deg * Math.PI / 180;
        const tipY = R * (1 - Math.cos(thCheck)) + straight * Math.sin(thCheck);
        if (!(tipY > 0.05)) fail('PARAMETER', `[BEND_DOES_NOT_FIT] teardrop hem return leg (${straight} mm at ${deg}°) reaches the plate skin; reduce length or increase radius`);
      } else {
        deg = f.angle === undefined ? 250 : Number(f.angle);
        if (!Number.isFinite(deg) || deg < 185 || deg > 270) fail('PARAMETER', `[BEND_ANGLE] a rolled hem bends between 185° and 270° (got ${deg}°)`);
        R = f.radius === undefined ? 2.5 : dim(f.radius as CadPartDim, 'radius', true);
        straight = 0;
      }
      if (f.flip !== undefined && typeof f.flip !== 'boolean') fail('INPUT', 'flip must be true or false');
      const flip = f.flip === true;
      const th = deg * Math.PI / 180;
      const k = sheet.bendTable ? { kFactor: sheet.kFactor ?? 0.5 } : bendK(sheet, T, R, Math.min(th, Math.PI - 1e-3), 'the hem', fail);
      return () => sheetHem({ part: p, sheet, at, edge: f.edge as string, T, K: k, R, th, straight, off, flip, fail });
    }
    case 'sheet-jog': {
      const parts = solids(f.target, 'target');
      if (parts.length !== 1) fail('SELECTION', 'a jog takes one sheet body');
      const p = parts[0], sheet = p.sheet;
      if (!sheet) return fail('CAPABILITY', noSheet);
      const T = sheet.thickness;
      const R = f.bendRadius === undefined ? sheet.bendRadius : dim(f.bendRadius as CadPartDim, 'bendRadius', true);
      if (f.angle !== undefined && (typeof f.angle !== 'number' || !Number.isFinite(f.angle))) {
        return fail('PARAMETER', `[BEND_ANGLE] a jog angle must be a finite number (got ${String(f.angle)})`);
      }
      const deg = f.angle === undefined ? 90 : f.angle;
      if (!Number.isFinite(deg) || deg < 15 || deg > 90) return fail('PARAMETER', `[BEND_ANGLE] a jog bends between 15° and 90° (got ${deg}°)`);
      const th = deg * Math.PI / 180;
      const offset = f.offset === undefined ? 10 : dim(f.offset as CadPartDim, 'offset', true);
      if (f.flip !== undefined && typeof f.flip !== 'boolean') fail('INPUT', 'flip must be true or false');
      const flip = f.flip === true;
      const k = bendK(sheet, T, R, th, 'the jog', fail);

      // Interior sketch-line / face jog mode (`face` + `sketch` or `line`, #3868)
      const isLineMode = f.face !== undefined || f.sketch !== undefined || f.line !== undefined;
      if (isLineMode) {
        if (f.face !== undefined && (typeof f.face !== 'string' || !f.face)) {
          return fail('INPUT', 'face must name a planar skin face');
        }
        const faceName = typeof f.face === 'string' ? f.face : sheet.fixedFace;
        const measure = (f.measure ?? 'outside') as SheetJogMeasure;
        if (measure !== 'outside' && measure !== 'inside' && measure !== 'faces') {
          fail('INPUT', 'measure must be outside, inside, or faces');
        }
        const position = (f.position ?? 'start') as SheetJogPosition;
        if (position !== 'start' && position !== 'middle' && position !== 'end') {
          fail('INPUT', 'position must be start, middle, or end');
        }
        let line3: [Point, Point];
        if (f.sketch !== undefined) {
          const sk = ref(f.sketch, 'sketch').result;
          if (sk.kind !== 'sketch') return fail('REFERENCE', `${f.sketch} is not a sketch`);
          const skRes = sk as Extract<Result, { kind: 'sketch' }>;
          if (skRes.openChain && skRes.openChain.length === 1 && skRes.openChain[0].kind === 'line' && skRes.openChain[0].end) {
            const seg = skRes.openChain[0];
            line3 = [
              framed(skRes.frame, [seg.start[0], seg.start[1], 0]),
              framed(skRes.frame, [seg.end![0], seg.end![1], 0]),
            ];
          } else {
            const worldCurves = sketchToWorldCurves(`${at}_line`, skRes);
            if (worldCurves.length === 1 && worldCurves[0].degree === 1 && worldCurves[0].controlPoints.length >= 2) {
              const cps = worldCurves[0].controlPoints;
              line3 = [cps[0], cps[cps.length - 1]];
            } else if (skRes.outer.length === 2 && skRes.outer[0].kind === 'line' && skRes.outer[1].kind === 'line') {
              line3 = [
                framed(skRes.frame, [skRes.outer[0].start[0], skRes.outer[0].start[1], 0]),
                framed(skRes.frame, [skRes.outer[1].start[0], skRes.outer[1].start[1], 0]),
              ];
            } else {
              return fail('INPUT', 'sheet-jog sketch must contain a single straight line');
            }
          }
        } else if (Array.isArray(f.line) && f.line.length === 2) {
          const toPoint3 = (raw: unknown, label: string): Point => {
            if (!Array.isArray(raw) || (raw.length !== 2 && raw.length !== 3)) {
              return fail('INPUT', `${label} must be a [x, y] or [x, y, z] point`);
            }
            if (raw.length === 3) return xyz(raw as [CadPartDim, CadPartDim, CadPartDim], label);
            const pt2 = xy(raw as unknown as CadPartPoint2, label);
            return [pt2[0], pt2[1], 0];
          };
          line3 = [toPoint3(f.line[0], 'line[0]'), toPoint3(f.line[1], 'line[1]')];
        } else {
          return fail('INPUT', 'sheet-jog in face mode requires sketch or line: [p0, p1]');
        }

        const rawStay = f.stays ?? f.fixed ?? 'left';
        let fixedSide: 'left' | 'right' | Point;
        if (rawStay === 'left' || rawStay === 'right') {
          fixedSide = rawStay;
        } else if (Array.isArray(rawStay) && (rawStay.length === 2 || rawStay.length === 3)) {
          if (rawStay.length === 3) fixedSide = xyz(rawStay as [CadPartDim, CadPartDim, CadPartDim], 'stays');
          else {
            const p2 = xy(rawStay as CadPartPoint2, 'stays');
            fixedSide = [p2[0], p2[1], 0];
          }
        } else {
          fail('INPUT', 'stays/fixed must be "left", "right", or a [x, y] / [x, y, z] point');
        }
        return () => sheetJogOnFace({
          part: p,
          sheet,
          at,
          faceName,
          line: line3,
          T,
          K: k,
          R,
          th,
          offset,
          measure,
          position,
          fixedSide,
          flip,
          fail,
        });
      }

      if (typeof f.edge !== 'string') fail('INPUT', 'edge must name an edge of the sheet (or provide face + sketch/line)');
      const measure = (f.measure ?? 'faces') as SheetJogMeasure;
      if (measure !== 'outside' && measure !== 'inside' && measure !== 'faces') {
        fail('INPUT', 'measure must be outside, inside, or faces');
      }
      const length = f.length === undefined ? 15 : dim(f.length as CadPartDim, 'length', true);
      const { stepHeight, minStepHeight, minFeasibleOffset } = resolveJogStepHeight(offset, T, R, th, measure);
      if (!(stepHeight > minStepHeight + 0.05)) {
        fail('PARAMETER', `[BEND_DOES_NOT_FIT] jog offset ${offset} mm (measure=${measure}) is too small for T=${T} mm, R=${R} mm at ${deg}° (minimum feasible offset: ${+minFeasibleOffset.toFixed(2)} mm)`);
      }
      const offs = f.offsets === undefined ? [0, 0] : f.offsets as unknown;
      if (!Array.isArray(offs) || offs.length !== 2) fail('INPUT', 'offsets must be [from the start, from the end]');
      const off = (offs as CadPartDim[]).map((v, i) => { const x = dim(v, `offsets[${i}]`); if (x < 0) fail('PARAMETER', 'offsets must not be negative'); return x; }) as [number, number];
      return () => sheetJog({ part: p, sheet, at, edge: f.edge as string, T, K: k, R, th, offset: stepHeight, length, off, flip, fail });
    }
    case 'sheet-bend': {
      const parts = solids(f.target, 'target');
      if (parts.length !== 1) fail('SELECTION', 'a sheet bend takes one sheet body');
      const p = parts[0], sheet = p.sheet;
      if (!sheet) return fail('CAPABILITY', noSheet);
      if (typeof f.edge !== 'string') fail('INPUT', 'edge must name an edge of the sheet');
      const T = sheet.thickness;
      const R = f.bendRadius === undefined ? sheet.bendRadius : dim(f.bendRadius as CadPartDim, 'bendRadius', true);
      const deg = f.angle === undefined ? 90 : Number(f.angle);
      if (!Number.isFinite(deg) || deg < 1 || deg > 175) fail('PARAMETER', `[BEND_ANGLE] a sheet bend bends between 1° and 175° (got ${deg}°)`);
      const th = deg * Math.PI / 180;
      const distance = f.distance === undefined ? 20 : dim(f.distance as CadPartDim, 'distance', true);
      const offs = f.offsets === undefined ? [0, 0] : f.offsets as unknown;
      if (!Array.isArray(offs) || offs.length !== 2) fail('INPUT', 'offsets must be [from the start, from the end]');
      const off = (offs as CadPartDim[]).map((v, i) => { const x = dim(v, `offsets[${i}]`); if (x < 0) fail('PARAMETER', 'offsets must not be negative'); return x; }) as [number, number];
      if (f.flip !== undefined && typeof f.flip !== 'boolean') fail('INPUT', 'flip must be true or false');
      const flip = f.flip === true;
      const k = bendK(sheet, T, R, th, 'the bend', fail);
      const ba = bendAllowance(th, R, T, k.kFactor);
      if (!(distance > ba + 0.05)) {
        fail('PARAMETER', `[BEND_DOES_NOT_FIT] bend distance ${distance} mm must exceed bend allowance ${+ba.toFixed(2)} mm for T=${T} mm, R=${R} mm at ${deg}°`);
      }
      return () => sheetBend({ part: p, sheet, at, edge: f.edge as string, T, K: k, R, th, distance, off, flip, fail });
    }
    case 'sheet-path-flange': {
      const resolvePathFromSegments = (rawSegs: unknown, closed: boolean, requireTangent: boolean): ConnectedPath2D => {
        if (!Array.isArray(rawSegs) || !rawSegs.length) fail('INPUT', 'segments must list 1 to 64 segments');
        const resolved = (rawSegs as CadPartPathSegment[]).map((s, idx) => {
          if (!isRecord(s)) fail('INPUT', `segments[${idx}] must be an object`);
          const start = xy(s.start as CadPartPoint2, `segments[${idx}].start`);
          const end = s.end !== undefined ? xy(s.end as CadPartPoint2, `segments[${idx}].end`) : undefined;
          if (s.kind === 'line') return { kind: 'line' as const, start, ...(end ? { end } : {}) };
          if (s.kind === 'arc') {
            if (s.direction !== 'ccw' && s.direction !== 'cw') fail('INPUT', `segments[${idx}].direction must be ccw or cw`);
            return { kind: 'arc' as const, start, ...(end ? { end } : {}), center: xy(s.center as CadPartPoint2, `segments[${idx}].center`), direction: s.direction };
          }
          return fail('INPUT', `segments[${idx}].kind must be line or arc`);
        });
        return normalizeConnectedPath(resolved, { closed, requireTangent, fail });
      };
      const frameTo3D = (fr?: Frame): Frame3D => !fr ? WORLD_XY_FRAME : {
        origin: fr.o,
        xAxis: [fr.m[0], fr.m[3], fr.m[6]],
        yAxis: [fr.m[1], fr.m[4], fr.m[7]],
        normal: [fr.m[2], fr.m[5], fr.m[8]],
      };

      const rawH = f.height !== undefined ? f.height : f.length;
      if (rawH === undefined) fail('PARAMETER', 'sheet-path-flange requires height or length');
      const height = dim(rawH as CadPartDim, f.height !== undefined ? 'height' : 'length', true);
      const deg = f.angle === undefined ? 90 : f.angle;
      if (typeof deg !== 'number' || !Number.isFinite(deg)) fail('INPUT', 'angle must be a number');
      const measure = (f.measure ?? 'outer') as PathFlangeMeasure;
      if (measure !== 'outer' && measure !== 'inner' && measure !== 'tangent') fail('INPUT', 'measure must be outer, inner or tangent');
      const position = (f.position ?? 'material-inside') as PathFlangePosition;
      if (position !== 'material-inside' && position !== 'material-outside' && position !== 'bend-outside') fail('INPUT', 'position must be material-inside, material-outside or bend-outside');
      const direction = (f.direction ?? 'up') as 'up' | 'down';
      if (direction !== 'up' && direction !== 'down') fail('INPUT', 'direction must be up or down');

      if (f.target !== undefined) {
        const parts = solids(f.target, 'target');
        if (parts.length !== 1) fail('SELECTION', 'a path flange takes one sheet body');
        const p = parts[0], sheet = p.sheet;
        if (!sheet) return fail('CAPABILITY', noSheet);
        if (!Array.isArray(f.edges) || !f.edges.length || !f.edges.every(e => typeof e === 'string')) {
          fail('INPUT', 'edges must list 1 to 64 edge names on the sheet body');
        }
        const R = f.bendRadius === undefined ? sheet.bendRadius : dim(f.bendRadius as CadPartDim, 'bendRadius', true);
        return () => {
          const baseBrep = brepOf(p, `${at}_src`);
          const built = buildSheetPathFlange({
            id: at,
            targetBrep: baseBrep,
            targetSheet: sheet,
            edges: f.edges as string[],
            trimWithCutter: (cutter, frame, _setback) => {
              const cutterSolid: Solid = { kind: 'upright', solid: cutter };
              const placedCutter = affine(
                cutterSolid,
                [frame.xAxis[0], frame.yAxis[0], frame.normal[0], frame.xAxis[1], frame.yAxis[1], frame.normal[1], frame.xAxis[2], frame.yAxis[2], frame.normal[2]],
                frame.origin,
              );
              const trimmed = boolean(p.solid, placedCutter, 'difference', `${at}_trim`);
              return brepOf({ solid: trimmed }, at);
            },
            height,
            angleDeg: deg,
            thickness: sheet.thickness,
            bendRadius: R,
            measure,
            position,
            side: (f.side ?? 'left') as 'left' | 'right',
            direction,
            kFactor: sheet.kFactor,
            bendTable: sheet.bendTable,
            fail,
          });
          return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: built.brep }, sheet: built.sheet }] };
        };
      }

      // Standalone swept flange mode: sketch OR segments OR path
      const T = dim(f.thickness as CadPartDim, 'thickness', true);
      const R = dim(f.bendRadius as CadPartDim, 'bendRadius', true);
      const width = dim(f.width as CadPartDim, 'width', true);
      const K = f.kFactor, table = f.bendTable as BendTable | undefined;
      if ((K === undefined) === (table === undefined)) fail('PARAMETER', 'give the sheet a kFactor or a bendTable (one of them)');
      if (K !== undefined && (typeof K !== 'number' || !Number.isFinite(K) || K < 0 || K > 1)) fail('PARAMETER', 'kFactor must be a number from 0 to 1');
      if (table !== undefined) {
        const problem = bendTableProblem(table);
        if (problem) fail('PARAMETER', `[BEND_TABLE] ${problem}`);
      }
      const side = (f.side ?? 'left') as 'left' | 'right';
      if (side !== 'left' && side !== 'right') fail('INPUT', 'side must be left or right');

      let sketchPath: ConnectedPath2D | undefined;
      let segmentsPath: ConnectedPath2D | undefined;
      let sketchFrame: Frame3D = f.plane ? frameTo3D(frameOf(f.plane as CadPartSketchPlane, xyz, fail)) : WORLD_XY_FRAME;

      if (f.sketch !== undefined) {
        const sk = ref(f.sketch, 'sketch').result;
        if (sk.kind !== 'sketch') fail('REFERENCE', `${f.sketch} is not a sketch`);
        const skData = sk as Extract<Result, { kind: 'sketch' }>;
        sketchPath = resolvePathFromSegments(skData.outer, true, true);
        if (skData.frame && !f.plane) sketchFrame = frameTo3D(skData.frame);
      } else if (f.segments !== undefined) {
        segmentsPath = resolvePathFromSegments(f.segments, f.closed === true, true);
      } else if (f.path !== undefined) {
        if (!Array.isArray(f.path)) fail('INPUT', 'path must be an array of [x, y] points');
        const pts: XY[] = (f.path as CadPartPoint2[]).map((p, idx) => xy(p, `path[${idx}]`));
        segmentsPath = pathFromPoints(pts, f.closed === true, true, fail);
      } else {
        fail('INPUT', 'sheet-path-flange requires sketch, segments, path, or target with edges');
      }

      return () => {
        const built = buildSheetPathFlange({
          id: at,
          sketchPath,
          sketchFrame,
          segmentsPath,
          width,
          height,
          angleDeg: deg,
          thickness: T,
          bendRadius: R,
          measure,
          position,
          side,
          direction,
          ...(K !== undefined ? { kFactor: K as number } : { bendTable: table! }),
          fail,
        });
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: built.brep }, sheet: built.sheet }] };
      };
    }
    case 'sheet-bead': {
      const parts = solids(f.target, 'target');
      if (parts.length !== 1) fail('SELECTION', 'a sheet bead takes one sheet body');
      const p = parts[0], sheet = p.sheet;
      if (!sheet) return fail('CAPABILITY', noSheet);
      if (typeof f.face !== 'string' || !f.face) fail('INPUT', 'face must name a planar skin face');
      const width = dim(f.width as CadPartDim, 'width', true);
      const depth = dim(f.depth as CadPartDim, 'depth', true);
      const draftDeg = f.draftAngle === undefined ? 15 : f.draftAngle;
      if (typeof draftDeg !== 'number' || !Number.isFinite(draftDeg)) fail('INPUT', 'draftAngle must be a number');
      const filletRadius = f.filletRadius === undefined ? 0 : dim(f.filletRadius as CadPartDim, 'filletRadius', false);
      if (filletRadius < 0) fail('PARAMETER', 'filletRadius must not be negative');
      const endCondition = (f.endCondition ?? 'rounded') as BeadEndCondition;
      if (endCondition !== 'rounded' && endCondition !== 'lance' && endCondition !== 'flat') fail('INPUT', 'endCondition must be rounded, lance, or flat');
      const direction = (f.direction ?? 'up') as 'up' | 'down';
      if (direction !== 'up' && direction !== 'down') fail('INPUT', 'direction must be up or down');

      let path: ConnectedPath2D;
      let sketchFrame: Frame3D | undefined;
      if (f.sketch !== undefined) {
        const sk = ref(f.sketch, 'sketch').result;
        if (sk.kind !== 'sketch') fail('REFERENCE', `${f.sketch} is not a sketch`);
        const skData = sk as Extract<Result, { kind: 'sketch' }>;
        const segs = skData.outer.map((s, idx) => {
          if (s.kind === 'line') return { kind: 'line' as const, start: xy(s.start as CadPartPoint2, 'sketch') };
          if (s.kind === 'arc') {
            return { kind: 'arc' as const, start: xy(s.start as CadPartPoint2, 'sketch'), center: xy(s.center as CadPartPoint2, 'sketch'), direction: s.direction };
          }
          return fail('INPUT', `sketch.outer[${idx}] kind ${s.kind} is not supported (line or arc required)`);
        });
        path = normalizeConnectedPath(segs, { closed: true, requireTangent: false, fail });
        if (skData.frame) {
          sketchFrame = {
            origin: skData.frame.o,
            xAxis: [skData.frame.m[0], skData.frame.m[3], skData.frame.m[6]],
            yAxis: [skData.frame.m[1], skData.frame.m[4], skData.frame.m[7]],
            normal: [skData.frame.m[2], skData.frame.m[5], skData.frame.m[8]],
          };
        }
      } else if (f.segments !== undefined) {
        if (!Array.isArray(f.segments) || !f.segments.length) fail('INPUT', 'segments must list 1 to 64 segments');
        const resolved = (f.segments as CadPartPathSegment[]).map((s, idx) => {
          if (!isRecord(s)) fail('INPUT', `segments[${idx}] must be an object`);
          const start = xy(s.start as CadPartPoint2, `segments[${idx}].start`);
          const end = s.end !== undefined ? xy(s.end as CadPartPoint2, `segments[${idx}].end`) : undefined;
          if (s.kind === 'line') return { kind: 'line' as const, start, ...(end ? { end } : {}) };
          if (s.kind === 'arc') {
            if (s.direction !== 'ccw' && s.direction !== 'cw') fail('INPUT', `segments[${idx}].direction must be ccw or cw`);
            return { kind: 'arc' as const, start, ...(end ? { end } : {}), center: xy(s.center as CadPartPoint2, `segments[${idx}].center`), direction: s.direction };
          }
          return fail('INPUT', `segments[${idx}].kind must be line or arc`);
        });
        path = normalizeConnectedPath(resolved, { closed: f.closed === true, requireTangent: false, fail });
      } else if (f.path !== undefined) {
        if (!Array.isArray(f.path)) fail('INPUT', 'path must be an array of [x, y] points');
        const pts: XY[] = (f.path as CadPartPoint2[]).map((pt, idx) => xy(pt, `path[${idx}]`));
        path = pathFromPoints(pts, f.closed === true, false, fail);
      } else {
        fail('INPUT', 'sheet-bead requires sketch, segments, or path');
      }

      return () => {
        const built = buildSheetBead({
          id: at,
          targetBrep: brepOf(p, `${at}_src`),
          targetSheet: sheet,
          faceName: f.face as string,
          path,
          sketchFrame,
          width,
          depth,
          draftDeg,
          filletRadius,
          endCondition,
          direction,
          fail,
        });
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: built.brep }, sheet: built.sheet }] };
      };
    }
    case 'sheet-louver': {
      const parts = solids(f.target, 'target');
      if (parts.length !== 1) fail('SELECTION', 'a sheet louver takes one sheet body');
      const p = parts[0], sheet = p.sheet;
      if (!sheet) return fail('CAPABILITY', noSheet);
      if (typeof f.face !== 'string' || !f.face) fail('INPUT', 'face must name a planar skin face');
      const center = xy(f.center as CadPartPoint2, 'center');
      const length = dim(f.length as CadPartDim, 'length', true);
      const width = dim(f.width as CadPartDim, 'width', true);
      const height = dim(f.height as CadPartDim, 'height', true);
      const count = f.count === undefined ? 1 : Number(f.count);
      if (!Number.isInteger(count)) fail('PARAMETER', 'louver count must be an integer');
      const spacing = f.spacing === undefined ? width + 4 : dim(f.spacing as CadPartDim, 'spacing', true);
      const angleDeg = f.angle === undefined ? 0 : Number(f.angle);
      if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'louver angle must be a finite number');
      const direction = (f.direction ?? 'up') as 'up' | 'down';
      if (direction !== 'up' && direction !== 'down') fail('INPUT', 'direction must be up or down');
      return () => {
        const srcBrep = brepOf(p, `${at}_src`);
        const built = buildSheetLouver({
          id: at,
          targetBrep: srcBrep,
          targetSheet: sheet,
          faceName: f.face as string,
          center,
          length,
          width,
          height,
          count,
          spacing,
          angleDeg,
          direction,
          fail,
        });
        const updatedSheet = withRegisteredSheetForm(srcBrep, built.brep, built.sheet, {
          id: at,
          kind: 'louver',
          face: f.face as string,
          endCondition: 'lance',
          width,
          depth: height,
          direction,
          closed: false,
          frame: { origin: built.frame.origin, uAxis: built.frame.xAxis, vAxis: built.frame.yAxis },
          center2D: center,
          spanX: length,
          spanY: width,
          angleDeg,
          count,
          spacing,
        });
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: built.brep }, sheet: updatedSheet }] };
      };
    }
    case 'sheet-extruded-hole': {
      const parts = solids(f.target, 'target');
      if (parts.length !== 1) fail('SELECTION', 'an extruded hole takes one sheet body');
      const p = parts[0], sheet = p.sheet;
      if (!sheet) return fail('CAPABILITY', noSheet);
      if (typeof f.face !== 'string' || !f.face) fail('INPUT', 'face must name a planar skin face');
      const center = xy(f.center as CadPartPoint2, 'center');
      const innerDiameter = dim(f.innerDiameter as CadPartDim, 'innerDiameter', true);
      const height = dim(f.height as CadPartDim, 'height', true);
      const wallThickness = f.wallThickness === undefined ? undefined : dim(f.wallThickness as CadPartDim, 'wallThickness', true);
      const flare = f.flare === undefined ? undefined : dim(f.flare as CadPartDim, 'flare');
      const count = f.count === undefined ? 1 : Number(f.count);
      if (!Number.isInteger(count)) fail('PARAMETER', 'extruded hole count must be an integer');
      const spacing = f.spacing === undefined ? innerDiameter + 12 : dim(f.spacing as CadPartDim, 'spacing', true);
      const angleDeg = f.angle === undefined ? 0 : Number(f.angle);
      if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'extruded hole angle must be a finite number');
      const direction = (f.direction ?? 'up') as 'up' | 'down';
      if (direction !== 'up' && direction !== 'down') fail('INPUT', 'direction must be up or down');
      return () => {
        const srcBrep = brepOf(p, `${at}_src`);
        const frame = resolveEnclosureFaceFrame(srcBrep, f.face as string, fail);
        const built = buildSheetExtrudedHole({
          id: at,
          targetBrep: srcBrep,
          targetSheet: sheet,
          faceName: f.face as string,
          center,
          innerDiameter,
          height,
          ...(wallThickness !== undefined ? { wallThickness } : {}),
          ...(flare !== undefined ? { flare } : {}),
          count,
          spacing,
          angleDeg,
          direction,
          fail,
        });
        const updatedSheet = withRegisteredSheetForm(srcBrep, built.brep, built.sheet, {
          id: at,
          kind: 'extruded-hole',
          face: f.face as string,
          endCondition: 'rounded',
          width: innerDiameter,
          depth: height,
          direction,
          closed: true,
          frame,
          center2D: center,
          spanX: innerDiameter,
          spanY: innerDiameter,
          angleDeg,
          pilotHoleDiameter: built.pilotHoleDiameter,
          outerDiameter: built.outerDiameter,
        });
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: built.brep }, sheet: updatedSheet }] };
      };
    }
    case 'sheet-bridge-lance': {
      const parts = solids(f.target, 'target');
      if (parts.length !== 1) fail('SELECTION', 'a bridge lance takes one sheet body');
      const p = parts[0], sheet = p.sheet;
      if (!sheet) return fail('CAPABILITY', noSheet);
      if (typeof f.face !== 'string' || !f.face) fail('INPUT', 'face must name a planar skin face');
      const center = xy(f.center as CadPartPoint2, 'center');
      const length = dim(f.length as CadPartDim, 'length', true);
      const width = dim(f.width as CadPartDim, 'width', true);
      const height = dim(f.height as CadPartDim, 'height', true);
      const legAngleDeg = f.legAngle === undefined ? 60 : Number(f.legAngle);
      if (!Number.isFinite(legAngleDeg)) fail('PARAMETER', 'bridge lance legAngle must be a finite number');
      const count = f.count === undefined ? 1 : Number(f.count);
      if (!Number.isInteger(count)) fail('PARAMETER', 'bridge lance count must be an integer');
      const spacing = f.spacing === undefined ? width + 6 : dim(f.spacing as CadPartDim, 'spacing', true);
      const angleDeg = f.angle === undefined ? 0 : Number(f.angle);
      if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'bridge lance angle must be a finite number');
      const direction = (f.direction ?? 'up') as 'up' | 'down';
      if (direction !== 'up' && direction !== 'down') fail('INPUT', 'direction must be up or down');
      return () => {
        const srcBrep = brepOf(p, `${at}_src`);
        const frame = resolveEnclosureFaceFrame(srcBrep, f.face as string, fail);
        const built = buildSheetBridgeLance({
          id: at,
          targetBrep: srcBrep,
          targetSheet: sheet,
          faceName: f.face as string,
          center,
          length,
          width,
          height,
          legAngleDeg,
          count,
          spacing,
          angleDeg,
          direction,
          fail,
        });
        const updatedSheet = withRegisteredSheetForm(srcBrep, built.brep, built.sheet, {
          id: at,
          kind: 'bridge-lance',
          face: f.face as string,
          endCondition: 'lance',
          width,
          depth: height,
          direction,
          closed: false,
          frame,
          center2D: center,
          spanX: length,
          spanY: width,
          angleDeg,
          count,
          spacing,
        });
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: built.brep }, sheet: updatedSheet }] };
      };
    }
    case 'sheet-knockout': {
      const parts = solids(f.target, 'target');
      if (parts.length !== 1) fail('SELECTION', 'a sheet knock-out takes one sheet body');
      const p = parts[0], sheet = p.sheet;
      if (!sheet) return fail('CAPABILITY', noSheet);
      if (typeof f.face !== 'string' || !f.face) fail('INPUT', 'face must name a planar skin face');
      const center = xy(f.center as CadPartPoint2, 'center');
      const diameter = dim(f.diameter as CadPartDim, 'diameter', true);
      const outerDiameter = f.outerDiameter === undefined ? 0 : dim(f.outerDiameter as CadPartDim, 'outerDiameter', false);
      const kerfWidth = f.kerfWidth === undefined ? 0.8 : dim(f.kerfWidth as CadPartDim, 'kerfWidth', true);
      const tabCount = f.tabCount === undefined ? 2 : Number(f.tabCount);
      if (!Number.isInteger(tabCount)) fail('PARAMETER', 'sheet-knockout tabCount must be an integer');
      const tabWidth = f.tabWidth === undefined ? 2.5 : dim(f.tabWidth as CadPartDim, 'tabWidth', true);
      const angleDeg = f.angle === undefined ? 0 : Number(f.angle);
      if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'sheet-knockout angle must be a finite number');
      const depth = f.depth === undefined ? null : dim(f.depth as CadPartDim, 'depth', true);
      return () => {
        const brep = brepOf({ solid: p.solid }, at);
        const frame = resolveEnclosureFaceFrame(brep, f.face as string, fail);
        const tools = buildSheetKnockoutTools(
          p.solid.kind === 'upright',
          frame,
          { center, diameter, outerDiameter, kerfWidth, tabCount, tabWidth, angleDeg, depth, sheetThickness: sheet.thickness },
          at,
          fail,
        );
        const beforeVol = exactVolume(p.solid);
        let result: Solid;
        if (tools.upright && p.solid.kind === 'upright') {
          result = { kind: 'upright', solid: booleanPrismatic(p.solid.solid, tools.upright, 'difference') };
        } else {
          let acc: Solid = p.solid;
          for (let i = 0; i < tools.general!.length; i++) {
            acc = boolean(acc, { kind: 'brep', brep: tools.general![i] }, 'difference', `${at}_ko${i}`);
          }
          result = acc;
        }
        const afterVol = exactVolume(result);
        if (!(afterVol < beforeVol - 1e-2)) {
          fail('PARAMETER', 'sheet-knockout arc slots did not intersect the selected sheet skin face');
        }
        const outBrep = brepOf({ solid: result }, at);
        const check = checkBrep(outBrep, { strict: true });
        if (!check.valid) {
          fail('GEOMETRY', `sheet-knockout did not produce one strict manifold solid${check.issues.length ? `: ${check.issues[0]}` : ''}`);
        }
        if (outBrep.bodies.length > 1) {
          const pieces = splitBodies(outBrep);
          const outerR = (outerDiameter > 0 ? outerDiameter : diameter) / 2;
          const footprintR = outerR + kerfWidth / 2 + 0.25;
          const isConfinedToKnockout = (piece: Brep): boolean => {
            if (piece.vertices.length === 0) return false;
            for (const v of piece.vertices) {
              const rel = sub(v.point, frame.origin);
              const du = dot(rel, frame.uAxis) - center[0];
              const dv = dot(rel, frame.vAxis) - center[1];
              if (Math.hypot(du, dv) > footprintR) return false;
            }
            return true;
          };
          let bestIdx = -1;
          let bestPiece: Brep | null = null;
          let bestVol = 0;
          for (let pi = 0; pi < pieces.length; pi++) {
            const piece = pieces[pi];
            const pc = checkBrep(piece, { strict: true });
            if (!pc.valid || piece.bodies.length !== 1) continue;
            const v = exactVolume({ kind: 'brep', brep: piece });
            if (Number.isFinite(v) && v > bestVol) {
              bestVol = v;
              bestPiece = piece;
              bestIdx = pi;
            }
          }
          const allDetachedConfined = bestIdx >= 0
            && pieces.every((piece, idx) => idx === bestIdx || isConfinedToKnockout(piece));
          if (bestPiece && allDetachedConfined && bestVol >= 0.75 * afterVol && bestVol >= 0.5 * beforeVol) {
            result = { kind: 'brep', brep: bestPiece };
          } else {
            fail('GEOMETRY', `[SHEET_IN_PIECES] sheet-knockout split the sheet into ${outBrep.bodies.length} disconnected pieces (reposition at=[u,v] or reduce diameter/outerDiameter)`);
          }
        }
        return { kind: 'solid', parts: [{ solid: result, sheet }] };
      };
    }
    case 'sheet-card-guide': {
      const parts = solids(f.target, 'target');
      if (parts.length !== 1) fail('SELECTION', 'a sheet card guide takes one sheet body');
      const p = parts[0], sheet = p.sheet;
      if (!sheet) return fail('CAPABILITY', noSheet);
      if (typeof f.face !== 'string' || !f.face) fail('INPUT', 'face must name a planar skin face');
      const center = xy(f.center as CadPartPoint2, 'center');
      const style = (f.style ?? 'lanced') as SheetCardGuideStyle;
      if (style !== 'lanced' && style !== 'embossed') {
        fail('PARAMETER', `sheet-card-guide style must be lanced or embossed (got ${String(style)})`);
      }
      const length = dim(f.length as CadPartDim, 'length', true);
      const slotWidth = dim(f.slotWidth as CadPartDim, 'slotWidth', true);
      const railHeight = dim(f.railHeight as CadPartDim, 'railHeight', true);
      const railWidth = f.railWidth === undefined ? 3 : dim(f.railWidth as CadPartDim, 'railWidth', true);
      const leadIn = f.leadIn === undefined ? 4 : dim(f.leadIn as CadPartDim, 'leadIn', false);
      const angleDeg = f.angle === undefined ? 0 : Number(f.angle);
      if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'sheet-card-guide angle must be a finite number');
      return () => {
        const brep = brepOf({ solid: p.solid }, at);
        const frame = resolveEnclosureFaceFrame(brep, f.face as string, fail);
        const tools = buildSheetCardGuideTools(
          frame,
          { center, style, length, slotWidth, railHeight, railWidth, leadIn, angleDeg, sheetThickness: sheet.thickness },
          at,
          fail,
        );
        let acc: Solid = p.solid;
        for (let i = 0; i < tools.cutters.length; i++) {
          acc = boolean(acc, { kind: 'brep', brep: tools.cutters[i] }, 'difference', `${at}_cgc${i}`);
        }
        for (let i = 0; i < tools.additions.length; i++) {
          acc = boolean(acc, { kind: 'brep', brep: tools.additions[i] }, 'union', `${at}_cga${i}`);
        }
        const outBrep = brepOf({ solid: acc }, at);
        const check = checkBrep(outBrep, { strict: true });
        if (!check.valid || outBrep.bodies.length !== 1) {
          fail('GEOMETRY', `sheet-card-guide did not produce one strict manifold solid${check.issues.length ? `: ${check.issues[0]}` : ''}`);
        }
        const updatedSheet = withRegisteredSheetForm(brep, outBrep, sheet, {
          id: at,
          kind: 'card-guide',
          face: f.face as string,
          endCondition: style === 'lanced' ? 'lance' : 'flat',
          width: slotWidth + 2 * railWidth,
          depth: railHeight,
          direction: 'up',
          closed: false,
          frame,
          center2D: center,
          spanX: length,
          spanY: slotWidth + 2 * railWidth,
          angleDeg,
        });
        return { kind: 'solid', parts: [{ solid: acc, sheet: updatedSheet }] };
      };
    }
    case 'sheet-half-shear': {
      const parts = solids(f.target, 'target');
      if (parts.length !== 1) fail('SELECTION', 'a sheet half-shear takes one sheet body');
      const p = parts[0], sheet = p.sheet;
      if (!sheet) return fail('CAPABILITY', noSheet);
      if (typeof f.face !== 'string' || !f.face) fail('INPUT', 'face must name a planar skin face');
      const center = xy(f.center as CadPartPoint2, 'center');
      const shape = (f.shape ?? 'round') as SheetHalfShearShape;
      if (shape !== 'round' && shape !== 'obround') {
        fail('PARAMETER', `sheet-half-shear shape must be round or obround (got ${String(shape)})`);
      }
      const diameter = dim(f.diameter as CadPartDim, 'diameter', true);
      const slotLength = f.slotLength === undefined ? diameter * 2 : dim(f.slotLength as CadPartDim, 'slotLength', true);
      const depth = dim(f.depth as CadPartDim, 'depth', true);
      const chamfer = f.chamfer === undefined ? 0 : dim(f.chamfer as CadPartDim, 'chamfer', false);
      const recess = f.recess !== false;
      const direction = (f.direction ?? 'up') as SheetHalfShearDirection;
      if (direction !== 'up' && direction !== 'down') {
        fail('PARAMETER', `sheet-half-shear direction must be up or down (got ${String(direction)})`);
      }
      const angleDeg = f.angle === undefined ? 0 : Number(f.angle);
      if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'sheet-half-shear angle must be a finite number');
      return () => {
        const brep = brepOf({ solid: p.solid }, at);
        const frame = resolveEnclosureFaceFrame(brep, f.face as string, fail);
        const tools = buildSheetHalfShearTools(
          frame,
          { center, shape, diameter, slotLength, depth, chamfer, recess, direction, angleDeg, sheetThickness: sheet.thickness },
          at,
          fail,
        );
        let acc: Solid = p.solid;
        for (let i = 0; i < tools.cutters.length; i++) {
          acc = boolean(acc, { kind: 'brep', brep: tools.cutters[i] }, 'difference', `${at}_hsc${i}`);
        }
        for (let i = 0; i < tools.additions.length; i++) {
          acc = boolean(acc, { kind: 'brep', brep: tools.additions[i] }, 'union', `${at}_hsa${i}`);
        }
        const outBrep = brepOf({ solid: acc }, at);
        const check = checkBrep(outBrep, { strict: true });
        if (!check.valid || outBrep.bodies.length !== 1) {
          fail('GEOMETRY', `sheet-half-shear did not produce one strict manifold solid${check.issues.length ? `: ${check.issues[0]}` : ''}`);
        }
        const updatedSheet = withRegisteredSheetForm(brep, outBrep, sheet, {
          id: at,
          kind: 'half-shear',
          face: f.face as string,
          endCondition: 'flat',
          width: diameter,
          depth,
          direction,
          closed: true,
          frame,
          center2D: center,
          spanX: shape === 'obround' ? slotLength : diameter,
          spanY: diameter,
          angleDeg,
        });
        return { kind: 'solid', parts: [{ solid: acc, sheet: updatedSheet }] };
      };
    }
    case 'sheet-lance-tab': {
      const parts = solids(f.target, 'target');
      if (parts.length !== 1) fail('SELECTION', 'a sheet lance tab takes one sheet body');
      const p = parts[0], sheet = p.sheet;
      if (!sheet) return fail('CAPABILITY', noSheet);
      if (typeof f.face !== 'string' || !f.face) fail('INPUT', 'face must name a planar skin face');
      const center = xy(f.center as CadPartPoint2, 'center');
      const length = dim(f.length as CadPartDim, 'length', true);
      const width = dim(f.width as CadPartDim, 'width', true);
      const bendAngle = f.bendAngle === undefined ? 90 : Number(f.bendAngle);
      if (!Number.isFinite(bendAngle)) fail('PARAMETER', 'sheet-lance-tab bendAngle must be a finite number');
      const holeDiameter = f.holeDiameter === undefined ? 3.2 : dim(f.holeDiameter as CadPartDim, 'holeDiameter', false);
      const direction = (f.direction ?? 'up') as SheetLanceTabDirection;
      if (direction !== 'up' && direction !== 'down') {
        fail('PARAMETER', `sheet-lance-tab direction must be up or down (got ${String(direction)})`);
      }
      const angleDeg = f.angle === undefined ? 0 : Number(f.angle);
      if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'sheet-lance-tab angle must be a finite number');
      return () => {
        const brep = brepOf({ solid: p.solid }, at);
        const frame = resolveEnclosureFaceFrame(brep, f.face as string, fail);
        const tools = buildSheetLanceTabTools(
          frame,
          { center, length, width, bendAngle, holeDiameter, direction, angleDeg, sheetThickness: sheet.thickness },
          at,
          fail,
        );
        let acc: Solid = p.solid;
        for (let i = 0; i < tools.cutters.length; i++) {
          acc = boolean(acc, { kind: 'brep', brep: tools.cutters[i] }, 'difference', `${at}_ltc${i}`);
        }
        for (let i = 0; i < tools.additions.length; i++) {
          acc = boolean(acc, { kind: 'brep', brep: tools.additions[i] }, 'union', `${at}_lta${i}`);
        }
        const outBrep = brepOf({ solid: acc }, at);
        const check = checkBrep(outBrep, { strict: true });
        if (!check.valid || outBrep.bodies.length !== 1) {
          fail('GEOMETRY', `sheet-lance-tab did not produce one strict manifold solid${check.issues.length ? `: ${check.issues[0]}` : ''}`);
        }
        const updatedSheet = withRegisteredSheetForm(brep, outBrep, sheet, {
          id: at,
          kind: 'lance-tab',
          face: f.face as string,
          endCondition: 'lance',
          width,
          depth: length,
          direction,
          closed: false,
          frame,
          center2D: center,
          spanX: length,
          spanY: width,
          angleDeg,
        });
        return { kind: 'solid', parts: [{ solid: acc, sheet: updatedSheet }] };
      };
    }
    case 'sheet-dimple': {
      const parts = solids(f.target, 'target');
      if (parts.length !== 1) fail('SELECTION', 'a sheet dimple takes one sheet body');
      const p = parts[0], sheet = p.sheet;
      if (!sheet) return fail('CAPABILITY', noSheet);
      if (typeof f.face !== 'string' || !f.face) fail('INPUT', 'face must name a planar skin face');
      const center = xy(f.center as CadPartPoint2, 'center');
      const shape = (f.shape ?? 'round') as SheetDimpleShape;
      if (shape !== 'round' && shape !== 'rectangle' && shape !== 'hex') {
        fail('INPUT', 'dimple shape must be round, rectangle, or hex');
      }
      const size = dim(f.size as CadPartDim, 'size', true);
      const length = f.length === undefined ? undefined : dim(f.length as CadPartDim, 'length', true);
      const depth = dim(f.depth as CadPartDim, 'depth', true);
      const draftAngle = f.draftAngle === undefined ? 20 : Number(f.draftAngle);
      if (!Number.isFinite(draftAngle)) fail('PARAMETER', 'dimple draft angle must be a finite number');
      const holeDiameter = f.holeDiameter === undefined ? 0 : dim(f.holeDiameter as CadPartDim, 'holeDiameter', false);
      const angleDeg = f.angle === undefined ? 0 : Number(f.angle);
      if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'dimple angle must be a finite number');
      const direction = (f.direction ?? 'up') as 'up' | 'down';
      if (direction !== 'up' && direction !== 'down') fail('INPUT', 'direction must be up or down');
      return () => {
        const srcBrep = brepOf(p, `${at}_src`);
        const frame = resolveEnclosureFaceFrame(srcBrep, f.face as string, fail);
        const built = buildSheetDimple({
          id: at,
          targetBrep: srcBrep,
          targetSheet: sheet,
          faceName: f.face as string,
          center,
          shape,
          size,
          ...(length !== undefined ? { length } : {}),
          depth,
          draftAngle,
          holeDiameter,
          angleDeg,
          direction,
          fail,
        });
        const updatedSheet = withRegisteredSheetForm(srcBrep, built.brep, built.sheet, {
          id: at,
          kind: 'dimple',
          face: f.face as string,
          endCondition: 'rounded',
          width: size,
          depth,
          direction,
          closed: true,
          frame,
          center2D: center,
          spanX: length ?? size,
          spanY: size,
          angleDeg,
        });
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: built.brep }, sheet: updatedSheet }] };
      };
    }
    case 'sheet-perforate': {
      const parts = solids(f.target, 'target');
      if (parts.length !== 1) fail('SELECTION', 'a sheet perforation takes one sheet body');
      const p = parts[0], sheet = p.sheet;
      if (!sheet) return fail('CAPABILITY', noSheet);
      if (typeof f.face !== 'string' || !f.face) fail('INPUT', 'face must name a planar skin face');
      const pattern = f.pattern as SheetPerforationPattern;
      if (pattern !== 'hex' && pattern !== 'round' && pattern !== 'square' && pattern !== 'slotted') {
        fail('INPUT', 'perforation pattern must be hex, round, square, or slotted');
      }
      const holeSize = dim(f.holeSize as CadPartDim, 'holeSize', false);
      const slotLength = f.slotLength === undefined ? undefined : dim(f.slotLength as CadPartDim, 'slotLength', false);
      const pitch = dim(f.pitch as CadPartDim, 'pitch', false);
      const pitchY = f.pitchY === undefined ? undefined : dim(f.pitchY as CadPartDim, 'pitchY', false);
      const margin = f.margin === undefined ? 0 : dim(f.margin as CadPartDim, 'margin', false);
      const bendMargin = f.bendMargin === undefined ? undefined : dim(f.bendMargin as CadPartDim, 'bendMargin', false);
      const angleDeg = f.angle === undefined ? 0 : Number(f.angle);
      if (!Number.isFinite(angleDeg)) fail('PARAMETER', 'perforation angle must be a finite number of degrees');

      const sketchId = (f.boundarySketch ?? f.sketch) as string | undefined;
      if (f.boundarySketch !== undefined && f.sketch !== undefined && f.boundarySketch !== f.sketch) {
        fail('INPUT', 'specify boundarySketch or sketch, not two different sketches');
      }
      if (sketchId !== undefined && f.profiles !== undefined) {
        fail('INPUT', 'specify boundarySketch/sketch or profiles, not both');
      }

      let boundaryRegions: CurveRegion2[] | undefined;
      let boundaryFrame: Frame3D | undefined;

      if (sketchId !== undefined) {
        if (typeof sketchId !== 'string' || !sketchId) fail('INPUT', 'boundarySketch must reference a sketch feature');
        const sk = ref(sketchId, 'boundarySketch').result;
        if (sk.kind !== 'sketch') fail('REFERENCE', `${sketchId} is not a sketch`);
        const skData = sk as Extract<Result, { kind: 'sketch' }>;
        if (skData.open || skData.openCurves?.length) {
          fail('GEOMETRY', `[PERFORATE_INVALID_BOUNDARY] boundary sketch ${sketchId} must be closed`);
        }
        const toCurveSegs = (loop: readonly ProfileSegmentInput[]): CurveSegment2[] => {
          if (!loop.length) fail('GEOMETRY', `[PERFORATE_INVALID_BOUNDARY] boundary loop in ${sketchId} is empty`);
          const outSegs: CurveSegment2[] = [];
          for (let i = 0; i < loop.length; i++) {
            const s = loop[i], a = s.start, b = loop[(i + 1) % loop.length].start;
            if (s.kind === 'line') {
              outSegs.push({ kind: 'line', a, b });
            } else if (s.kind === 'arc') {
              const r = Math.hypot(a[0] - s.center[0], a[1] - s.center[1]);
              const t0 = Math.atan2(a[1] - s.center[1], a[0] - s.center[0]);
              let sweep: number;
              if (loop.length === 1 || Math.hypot(b[0] - a[0], b[1] - a[1]) <= 1e-9) {
                sweep = s.direction === 'ccw' ? 2 * Math.PI : -2 * Math.PI;
              } else {
                const t1 = Math.atan2(b[1] - s.center[1], b[0] - s.center[0]);
                sweep = t1 - t0;
                if (s.direction === 'ccw') { while (sweep <= 0) sweep += 2 * Math.PI; }
                else { while (sweep >= 0) sweep -= 2 * Math.PI; }
              }
              outSegs.push({ kind: 'arc', c: s.center, r, t0, sweep });
            } else {
              fail('GEOMETRY', `[PERFORATE_INVALID_BOUNDARY] boundary sketch ${sketchId} contains unsupported curve segment kind ${s.kind}`);
            }
          }
          return outSegs;
        };
        boundaryRegions = skData.regions?.length
          ? skData.regions.map(r => ({ outer: toCurveSegs(r), holes: [] }))
          : [{ outer: toCurveSegs(skData.outer), holes: (skData.holes ?? []).map(toCurveSegs) }];
        if (skData.frame) {
          boundaryFrame = {
            origin: skData.frame.o,
            xAxis: [skData.frame.m[0], skData.frame.m[3], skData.frame.m[6]],
            yAxis: [skData.frame.m[1], skData.frame.m[4], skData.frame.m[7]],
            normal: [skData.frame.m[2], skData.frame.m[5], skData.frame.m[8]],
          };
        }
      } else if (f.profiles !== undefined) {
        if (!Array.isArray(f.profiles) || !f.profiles.length) {
          fail('INPUT', 'profiles must list at least one closed loop');
        }
        const rawProfiles = f.profiles as unknown[];
        boundaryRegions = rawProfiles.map((rawLoop, loopIdx) => {
          if (!Array.isArray(rawLoop) || !rawLoop.length) {
            fail('GEOMETRY', `[PERFORATE_INVALID_BOUNDARY] profiles[${loopIdx}] must list 1 to 64 closed segments`);
          }
          const resolved = (rawLoop as CadPartPathSegment[]).map((s, idx) => {
            if (!isRecord(s)) fail('INPUT', `profiles[${loopIdx}][${idx}] must be an object`);
            const start = xy(s.start as CadPartPoint2, `profiles[${loopIdx}][${idx}].start`);
            const end = s.end !== undefined ? xy(s.end as CadPartPoint2, `profiles[${loopIdx}][${idx}].end`) : undefined;
            if (s.kind === 'line') return { kind: 'line' as const, start, ...(end ? { end } : {}) };
            if (s.kind === 'arc') {
              if (s.direction !== 'ccw' && s.direction !== 'cw') fail('INPUT', `profiles[${loopIdx}][${idx}].direction must be ccw or cw`);
              return { kind: 'arc' as const, start, ...(end ? { end } : {}), center: xy(s.center as CadPartPoint2, `profiles[${loopIdx}][${idx}].center`), direction: s.direction };
            }
            return fail('INPUT', `profiles[${loopIdx}][${idx}].kind must be line or arc`);
          });
          const conn = normalizeConnectedPath(resolved, { closed: true, requireTangent: false, fail });
          const segs: CurveSegment2[] = conn.segments.map(s => s.kind === 'line'
            ? { kind: 'line', a: s.start, b: s.end }
            : { kind: 'arc', c: s.center, r: s.radius, t0: s.startAngle, sweep: s.sweep });
          return { outer: segs, holes: [] };
        });
        if (f.plane !== undefined) {
          const fr = frameOf(f.plane as CadPartSketchPlane, xyz, fail);
          boundaryFrame = {
            origin: fr.o,
            xAxis: [fr.m[0], fr.m[3], fr.m[6]],
            yAxis: [fr.m[1], fr.m[4], fr.m[7]],
            normal: [fr.m[2], fr.m[5], fr.m[8]],
          };
        }
      }

      return () => {
        const built = buildSheetPerforate({
          id: at,
          targetBrep: brepOf(p, `${at}_src`),
          targetSheet: sheet,
          faceName: f.face as string,
          ...(boundaryRegions !== undefined ? { boundaryRegions } : {}),
          ...(boundaryFrame !== undefined ? { boundaryFrame } : {}),
          pattern,
          holeSize,
          ...(slotLength !== undefined ? { slotLength } : {}),
          pitch,
          ...(pitchY !== undefined ? { pitchY } : {}),
          margin,
          ...(bendMargin !== undefined ? { bendMargin } : {}),
          angleDeg,
          fail,
        });
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: built.brep }, sheet: built.sheet }] };
      };
    }
    case 'sheet-flat-cut': {
      const parts = solids(f.target, 'target');
      if (parts.length !== 1) fail('SELECTION', 'sheet-flat-cut takes one sheet body');
      const p = parts[0], sheet = p.sheet;
      if (!sheet) return fail('CAPABILITY', noSheet);
      const rawCut = f.cut as Record<string, unknown>;
      if (!isRecord(rawCut) || typeof rawCut.kind !== 'string') fail('INPUT', 'cut must specify a flat cut shape');
      let cut: SheetFlatCutSpec;
      if (rawCut.kind === 'circle') {
        cut = {
          kind: 'circle',
          center: xy(rawCut.center as CadPartPoint2, 'cut.center'),
          radius: dim(rawCut.radius as CadPartDim, 'cut.radius', true),
        };
      } else if (rawCut.kind === 'rectangle') {
        const rawAngle = rawCut.angle !== undefined ? rawCut.angle : rawCut.angleDeg;
        cut = {
          kind: 'rectangle',
          center: xy(rawCut.center as CadPartPoint2, 'cut.center'),
          width: dim(rawCut.width as CadPartDim, 'cut.width', true),
          height: dim(rawCut.height as CadPartDim, 'cut.height', true),
          ...(rawAngle !== undefined ? { angleDeg: dim(rawAngle as CadPartDim, 'cut.angle') } : {}),
        };
      } else if (rawCut.kind === 'slot') {
        const rawAngle = rawCut.angle !== undefined ? rawCut.angle : rawCut.angleDeg;
        cut = {
          kind: 'slot',
          center: xy(rawCut.center as CadPartPoint2, 'cut.center'),
          length: dim(rawCut.length as CadPartDim, 'cut.length', true),
          width: dim(rawCut.width as CadPartDim, 'cut.width', true),
          ...(rawAngle !== undefined ? { angleDeg: dim(rawAngle as CadPartDim, 'cut.angle') } : {}),
        };
      } else if (rawCut.kind === 'polygon') {
        if (!Array.isArray(rawCut.points) || rawCut.points.length < 3) fail('INPUT', 'cut.points must list at least 3 [x, y] points');
        cut = {
          kind: 'polygon',
          points: (rawCut.points as CadPartPoint2[]).map((pt, i) => xy(pt, `cut.points[${i}]`)),
        };
      } else {
        return fail('INPUT', `unsupported flat cut kind: ${rawCut.kind}`);
      }
      const fixedFace = typeof f.fixedFace === 'string' ? f.fixedFace : undefined;
      return () => {
        try {
          const res = applyFlatCutToFoldedSheet({
            brep: brepOf(p, `${at}_src`),
            sheet,
            id: at,
            cut,
            fixedFace,
          });
          return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: res.brep }, sheet: res.sheet }] };
        } catch (cause) {
          if (isSheetMetalError(cause)) fail(cause.code, cause.message);
          throw cause;
        }
      };
    }
  }
  throw new Error(`sheetOperation: ${f.kind} is not one of its features`);
}
// Sheet-metal helpers moved from part-model.ts (3b, D361).
/** A bend's K: the sheet's, or its table's for T, R and the angle (R12.4, D120); a bend outside the table refused by name. */
export function bendK(
  rules: {
    readonly kFactor?: number;
    readonly bendTable?: BendTable;
    readonly din6935RollCorrection?: boolean;
    readonly din6935RollThreshold?: number;
  },
  T: number,
  R: number,
  angle: number,
  what: string,
  fail: Tools['fail'],
): { kFactor: number; use?: BendTableUse } {
  if (rules.din6935RollCorrection && classifyBendDin6935(R, T, rules.din6935RollThreshold ?? DIN_6935_ROLL_RATIO_THRESHOLD) === 'roll') {
    return { kFactor: 0.5 };
  }
  if (rules.kFactor !== undefined) return { kFactor: rules.kFactor };
  const r = lookupBend(rules.bendTable!, T, R, angle);
  if ('miss' in r) return fail('PARAMETER', `[BEND_TABLE_MISS] ${what}: ${r.miss}`);
  return r;
}
/**
 * An edge flange on a sheet (R12.3, D118; see the feature): its edge's frame (x out across the edge, y up from the picked
 * skin, z along the edge), the plate trimmed and relieved, the flange's section extruded and united; refused where it
 * meets the sheet anywhere but its root.
 */
export function sheetFlange(o: { part: Part; sheet: SheetReport; at: string; edge: string; T: number; K: { kFactor: number; use?: BendTableUse }; R: number; th: number; trim: number; straight: number; off: [number, number]; relief: { kind: 'rectangular' | 'obround'; width: number; depth: number } | null | undefined; overlap?: CornerOverlapInput; flip?: boolean; fail: Tools['fail'] }): Result {
  const { part, sheet, at, T, K, R, th, trim, straight, off, relief, overlap, flip = false, fail } = o, brep = brepOf(part, 'target');
  const e = edgeNamed(brep, o.edge, fail);
  const ends = e.curve.controlPoints, rawA = ends[0], rawB = ends[ends.length - 1], Le = len(sub(rawB, rawA));
  const tol = 1e-9 * Math.max(1, ...rawA.map(Math.abs), ...rawB.map(Math.abs));
  if (!(e.curve.degree === 1 && ends.length === 2 && Le > tol)) fail('PARAMETER', `[EDGE_NOT_SHEET] ${e.name} is not straight: a flange goes on a straight edge`);
  const u = scale(sub(rawB, rawA), 1 / Le);
  // The picked skin S and the thickness face E: both planes, square to each other and the edge; E with an edge along this
  // one T below S over some of its length (the sheet T thick there; E may run on, merged with a flange's end beside it),
  // locally convex at edge e (works on non-convex L/U/notched/holed blanks, #4438).
  const resolved = resolveSheetEdgeFrame(brep, e, rawA, u, Le, T);
  if (!resolved) return fail('PARAMETER', `[EDGE_NOT_SHEET] ${e.name} is not an edge between the sheet's skin and its ${T} mm thickness`);
  const { faces, ...frame } = resolved;
  const A = flip ? add(rawA, scale(frame.n, -T)) : rawA;
  const B = flip ? add(rawB, scale(frame.n, -T)) : rawB;
  const n = flip ? scale(frame.n, -1) : frame.n;
  const m = frame.m, w = cross(m, n), zB = dot(sub(B, A), w), zlo = Math.min(0, zB), zhi = Math.max(0, zB);
  // (Offsets from the edge's start (A) and end (B).)
  const z0 = zlo + (zB > 0 ? off[0] : off[1]), z1 = zhi - (zB > 0 ? off[1] : off[0]);
  if (!(z1 - z0 > 1e-6)) fail('PARAMETER', `[BEND_DOES_NOT_FIT] offsets ${off[0]} and ${off[1]} leave nothing of the ${+Le.toFixed(6)} mm edge`);
  // The plate behind the edge must reach past the trim.
  const depth = -Math.min(...faceVertices(brep, faces[frame.S].id).map(q => dot(sub(q, A), m)));
  if (trim > 0 && !(depth > trim + tol)) fail('PARAMETER', `[BEND_DOES_NOT_FIT] the sheet is ${+depth.toFixed(6)} mm deep behind ${e.name}; the bend takes ${+trim.toFixed(6)} mm of it`);
  const cornerPlan = planCornerOverlap({
    brep, sheet, at, edgeA: A, edgeB: B, m2: m, n, w2: w, z0, z1, zlo, zhi, T, R2: R, th2: th, trim2: trim, straight2: straight, overlap: overlap ?? {}, fail,
  });
  const F: BrepAffine['matrix'] = [m[0], n[0], w[0], m[1], n[1], w[1], m[2], n[2], w[2]];
  const local = (outer: ProfileSegmentInput[], from: number, h: number, tag: string, names?: { outer: string[]; bottom: string; top: string }) => affine({ kind: 'upright', solid: prismaticFromProfile({ outer, height: h, from: from, tag, ...(names ? { names } : {}) }) }, F, A);
  const runCornerPrism = (spec: CornerPrismSpec): Solid => {
    const base = affine({
      kind: 'upright',
      solid: prismaticFromProfile({
        outer: [...spec.outer],
        height: spec.height,
        from: spec.from,
        tag: spec.tag,
        ...(spec.names ? { names: { outer: [...spec.names.outer], bottom: spec.names.bottom, top: spec.names.top } } : {}),
      }),
    }, spec.matrix, spec.origin);
    return spec.clip
      ? boolean(base, runCornerPrism(spec.clip), 'intersection', spec.tag.replace(/[^A-Za-z0-9_-]/g, '_'))
      : base;
  };
  // The cut into the plate, one tool (no two cuts with faces on one plane): the trim [−trim, 1] × [z0, z1] and a relief at
  // each end inside the edge, `depth` past the bend's start, as one loop across the edge (x) and along it (z), taken down
  // through the plate. (Bend outside: no trim, each relief its own loop.)
  // An end inside the edge needs a relief said (kind, width and depth, or 'none'); 'none' cuts nothing there.
  const inside0 = z0 > zlo + tol, inside1 = z1 < zhi - tol;
  if ((inside0 || inside1) && relief === undefined) fail('PARAMETER', `[RELIEF_REQUIRED] the flange on ${e.name} ends inside the edge: give its relief — { kind: 'rectangular' | 'obround', width, depth } or { kind: 'none' }`);
  const cut = relief ?? null, at0 = cut !== null && inside0, at1 = cut !== null && inside1;
  const xd = cut ? -(trim + cut.depth) : -trim, r = cut ? cut.width / 2 : 0;
  if ((at0 && z0 - 2 * r < zlo - tol) || (at1 && z1 + 2 * r > zhi + tol)) fail('PARAMETER', `[BEND_DOES_NOT_FIT] a relief ${cut!.width} mm wide does not fit beside the flange on ${e.name} (offset it at least that far)`);
  if (cut?.kind === 'obround' && cut.depth < r) fail('PARAMETER', `[BEND_DOES_NOT_FIT] an obround relief needs a depth of at least half its width (${r} mm)`);
  const loops: ProfileSegmentInput[][] = [];
  const tail = (y: number, out: ProfileSegmentInput[], up: boolean) => {
    // A relief from the edge (x = 1) across to its deep end and back, between y and y ± width (up: towards +z).
    const y1 = up ? y + 2 * r : y - 2 * r;
    if (cut!.kind === 'rectangular') { out.push({ kind: 'line', start: [xd, up ? y1 : y] }, { kind: 'line', start: [xd, up ? y : y1] }); return; }
    out.push({ kind: 'arc', start: [xd + r, up ? y1 : y], center: [xd + r, (y + y1) / 2], direction: 'ccw' }, { kind: 'line', start: [xd + r, up ? y : y1] });
  };
  if (trim > 0) {
    const ya = at0 ? z0 - 2 * r : cornerPlan.z0Trim, yb = at1 ? z1 + 2 * r : cornerPlan.z1Trim;
    const trimReach = cornerPlan.ends.length ? Math.min(1, Math.max(0.1, cornerPlan.effectiveGap ?? 0.2)) : 1;
    const loop: ProfileSegmentInput[] = [{ kind: 'line', start: [trimReach, ya] }, { kind: 'line', start: [trimReach, yb] }];
    if (at1) tail(z1, loop, true);
    // Keep inner base trim flush with `yb`/`ya` at closed corners so no angled wedge or corner horn remains (#30546).
    loop.push({ kind: 'line', start: [-trim, at1 ? z1 : yb] }, { kind: 'line', start: [-trim, at0 ? z0 : ya] });
    if (at0) tail(z0, loop, false);
    loops.push(loop);
  } else {
    if (at0) { const l: ProfileSegmentInput[] = [{ kind: 'line', start: [1, z0 - 2 * r] }, { kind: 'line', start: [1, z0] }]; tail(z0 - 2 * r, l, true); loops.push(l); }
    if (at1) { const l: ProfileSegmentInput[] = [{ kind: 'line', start: [1, z1] }, { kind: 'line', start: [1, z1 + 2 * r] }]; tail(z1, l, true); loops.push(l); }
  }
  const topOvershoot = cornerPlan.ends.length ? Math.min(0.5, 0.25 * T, Math.max(0.1, 0.5 * R)) : 1;
  const G: BrepAffine['matrix'] = [m[0], w[0], -n[0], m[1], w[1], -n[1], m[2], w[2], -n[2]], top = add(A, scale(n, topOvershoot));
  let plate = part.solid;
  // (Where the cut or the flange reaches another bend of the sheet the Boolean meets it along an edge: said so by name.)
  const collide = (cause: unknown): never => {
    if (cause instanceof Error && /not a manifold solid|touch along an edge/.test(cause.message)) fail('GEOMETRY', `[FLANGES_COLLIDE] the flange on ${e!.name} or its cut into the plate meets the sheet's other bends or flanges: keep it at least its setback (${+Math.max(trim, (R + T) * Math.tan(th / 2)).toFixed(6)} mm) from them`);
    throw cause;
  };
  try {
    for (const ce of cornerPlan.ends) {
      for (const spec of ce.plateCuts) plate = boolean(plate, runCornerPrism(spec), 'difference', at);
      for (const spec of ce.plateAdds) plate = boolean(plate, runCornerPrism(spec), 'union', at);
      for (const spec of ce.platePostCuts ?? []) plate = boolean(plate, runCornerPrism(spec), 'difference', at);
    }
    loops.forEach((outer, k) => { plate = boolean(plate, affine({ kind: 'upright', solid: prismaticFromProfile({ outer, height: T + 1 + topOvershoot, from: 0, tag: k ? `${at}.relief${k}` : trim > 0 ? `${at}.trim` : `${at}.relief0` }) }, G, top), 'difference', at); });
  }
  catch (cause) { collide(cause); }
  const sec = flangeSection(at, T, R, th, trim, straight);
  let piece: Solid = local([...sec.segments], cornerPlan.z0Bend, cornerPlan.z1Bend - cornerPlan.z0Bend, at, { outer: [...sec.names], bottom: `${at}.start`, top: `${at}.end` });
  try {
    for (const ce of cornerPlan.ends) {
      for (const spec of ce.pieceAdds) piece = boolean(piece, runCornerPrism(spec), 'union', at);
      for (const spec of ce.pieceCuts) piece = boolean(piece, runCornerPrism(spec), 'difference', at);
    }
  }
  catch (cause) { collide(cause); }
  // Joined at its root only: anything more is the flange running into the sheet (or another flange).
  let out: Solid;
  try { out = boolean(plate, piece, 'union', at); }
  catch (cause) { collide(cause); }
  // (Reliefs of neighbouring flanges may meet and cut a corner off: the sheet must stay one piece.)
  const pieces = out!.kind === 'brep' ? out!.brep.bodies.length : 1;
  if (pieces > 1) fail('GEOMETRY', `[SHEET_IN_PIECES] the flange on ${e.name} and its reliefs leave the sheet in ${pieces} pieces: move it, or its neighbour, further from the corner`);
  const vp = exactVolume(plate), vf = exactVolume(piece), vu = exactVolume(out!);
  if (vp + vf - vu > 1e-8 * (vp + vf)) fail('GEOMETRY', `[FLANGES_COLLIDE] the flange on ${e.name} runs into the sheet: ${+(vp + vf - vu).toPrecision(6)} mm³ of it overlaps`);
  const c = add(A, add(scale(m, sec.center[0]), scale(n, sec.center[1])));
  const bendAngleDeg = th * 180 / Math.PI;
  const bend = {
    authoredFlange: { featureId: at },
    name: `${at}.bend`,
    inner: `${at}.bend.inner`,
    outer: `${at}.bend.outer`,
    radius: R,
    angle: bendAngleDeg,
    angleDeg: bendAngleDeg,
    includedAngleDeg: 180 - bendAngleDeg,
    classification: classifyBendDin6935(R, T, sheet.din6935RollThreshold ?? DIN_6935_ROLL_RATIO_THRESHOLD),
    axis: { origin: c, direction: w },
    allowance: bendAllowance(th, R, T, K.kFactor),
    setback: outsideSetback(th, R, T),
    deduction: bendDeduction(th, R, T, K.kFactor),
    kFactor: K.kFactor,
    ...(K.use ? { table: K.use } : {}),
    ...(overlap?.mode !== undefined ? { cornerOverlap: overlap.mode } : {}),
    ...(overlap?.cornerGap !== undefined ? { cornerGap: overlap.cornerGap } : {}),
    ...(overlap?.overlapRatio !== undefined ? { overlapRatio: overlap.overlapRatio } : {}),
  };
  return { kind: 'solid', parts: [{ solid: out!, sheet: { ...sheet, bends: [...sheet.bends, bend] } }] };
}
export function sheetHem(o: { part: Part; sheet: SheetReport; at: string; edge: string; T: number; K: { kFactor: number; use?: BendTableUse }; R: number; th: number; straight: number; off: [number, number]; flip?: boolean; fail: Tools['fail'] }): Result {
  const { part, sheet, at, T, K, R, th, straight, off, flip = false, fail } = o, brep = brepOf(part, 'target');
  const e = edgeNamed(brep, o.edge, fail);
  const ends = e.curve.controlPoints, rawA = ends[0], rawB = ends[ends.length - 1], Le = len(sub(rawB, rawA));
  const tol = 1e-9 * Math.max(1, ...rawA.map(Math.abs), ...rawB.map(Math.abs));
  if (!(e.curve.degree === 1 && ends.length === 2 && Le > tol)) fail('PARAMETER', `[EDGE_NOT_SHEET] ${e.name} is not straight: a hem goes on a straight edge`);
  const u = scale(sub(rawB, rawA), 1 / Le);
  const frame = resolveSheetEdgeFrame(brep, e, rawA, u, Le, T);
  if (!frame) return fail('PARAMETER', `[EDGE_NOT_SHEET] ${e.name} is not an edge between the sheet's skin and its ${T} mm thickness`);
  const A = flip ? add(rawA, scale(frame.n, -T)) : rawA;
  const B = flip ? add(rawB, scale(frame.n, -T)) : rawB;
  const n = flip ? scale(frame.n, -1) : frame.n;
  const m = frame.m, w = cross(m, n), zB = dot(sub(B, A), w), zlo = Math.min(0, zB), zhi = Math.max(0, zB);
  const z0 = zlo + (zB > 0 ? off[0] : off[1]), z1 = zhi - (zB > 0 ? off[1] : off[0]);
  if (!(z1 - z0 > 1e-6)) fail('PARAMETER', `[BEND_DOES_NOT_FIT] offsets ${off[0]} and ${off[1]} leave nothing of the ${+Le.toFixed(6)} mm edge`);
  const F: BrepAffine['matrix'] = [m[0], n[0], w[0], m[1], n[1], w[1], m[2], n[2], w[2]];
  const sec = hemSection(at, T, R, th, straight);
  const piece: Solid = affine(
    { kind: 'upright', solid: prismaticFromProfile({ outer: [...sec.segments], height: z1 - z0, from: z0, tag: at, names: { outer: [...sec.names], bottom: `${at}.start`, top: `${at}.end` } }) },
    F,
    A,
  );
  let out: Solid;
  try { out = boolean(part.solid, piece, 'union', at); }
  catch (cause) {
    if (cause instanceof Error && /not a manifold solid|touch along an edge/.test(cause.message)) {
      fail('GEOMETRY', `[FLANGES_COLLIDE] the hem on ${e.name} collides with another bend or wall of the sheet`);
    }
    throw cause;
  }
  const pieces = out!.kind === 'brep' ? out!.brep.bodies.length : 1;
  if (pieces > 1) fail('GEOMETRY', `[SHEET_IN_PIECES] the hem on ${e.name} left the sheet in ${pieces} pieces`);
  const vp = exactVolume(part.solid), vf = exactVolume(piece), vu = exactVolume(out!);
  if (vp + vf - vu > 1e-8 * (vp + vf)) fail('GEOMETRY', `[FLANGES_COLLIDE] the hem on ${e.name} overlaps the sheet by ${+(vp + vf - vu).toPrecision(6)} mm³`);
  const c = add(A, add(scale(m, sec.center[0]), scale(n, sec.center[1])));
  const bend = {
    authoredFlange: { featureId: at },
    name: `${at}.bend`,
    inner: `${at}.bend.inner`,
    outer: `${at}.bend.outer`,
    radius: R,
    angle: th * 180 / Math.PI,
    axis: { origin: c, direction: w },
    allowance: bendAllowance(th, R, T, K.kFactor),
    setback: 0,
    deduction: 0,
    kFactor: K.kFactor,
    ...(K.use ? { table: K.use } : {}),
  };
  return { kind: 'solid', parts: [{ solid: out!, sheet: { ...sheet, bends: [...sheet.bends, bend] } }] };
}
export function sheetJog(o: { part: Part; sheet: SheetReport; at: string; edge: string; T: number; K: { kFactor: number; use?: BendTableUse }; R: number; th: number; offset: number; length: number; off: [number, number]; flip?: boolean; fail: Tools['fail'] }): Result {
  const { part, sheet, at, T, K, R, th, offset, length, off, flip = false, fail } = o, brep = brepOf(part, 'target');
  const e = edgeNamed(brep, o.edge, fail);
  const ends = e.curve.controlPoints, rawA = ends[0], rawB = ends[ends.length - 1], Le = len(sub(rawB, rawA));
  const tol = 1e-9 * Math.max(1, ...rawA.map(Math.abs), ...rawB.map(Math.abs));
  if (!(e.curve.degree === 1 && ends.length === 2 && Le > tol)) fail('PARAMETER', `[EDGE_NOT_SHEET] ${e.name} is not straight: a jog goes on a straight edge`);
  const u = scale(sub(rawB, rawA), 1 / Le);
  const frame = resolveSheetEdgeFrame(brep, e, rawA, u, Le, T);
  if (!frame) return fail('PARAMETER', `[EDGE_NOT_SHEET] ${e.name} is not an edge between the sheet's skin and its ${T} mm thickness`);
  const A = flip ? add(rawA, scale(frame.n, -T)) : rawA;
  const B = flip ? add(rawB, scale(frame.n, -T)) : rawB;
  const n = flip ? scale(frame.n, -1) : frame.n;
  const m = frame.m, w = cross(m, n), zB = dot(sub(B, A), w), zlo = Math.min(0, zB), zhi = Math.max(0, zB);
  const z0 = zlo + (zB > 0 ? off[0] : off[1]), z1 = zhi - (zB > 0 ? off[1] : off[0]);
  if (!(z1 - z0 > 1e-6)) fail('PARAMETER', `[BEND_DOES_NOT_FIT] offsets ${off[0]} and ${off[1]} leave nothing of the ${+Le.toFixed(6)} mm edge`);
  const F: BrepAffine['matrix'] = [m[0], n[0], w[0], m[1], n[1], w[1], m[2], n[2], w[2]];
  const sec = jogSection(at, T, R, th, offset, length);
  const piece: Solid = affine(
    { kind: 'upright', solid: prismaticFromProfile({ outer: [...sec.segments], height: z1 - z0, from: z0, tag: at, names: { outer: [...sec.names], bottom: `${at}.start`, top: `${at}.end` } }) },
    F,
    A,
  );
  let out: Solid;
  try { out = boolean(part.solid, piece, 'union', at); }
  catch (cause) {
    if (cause instanceof Error && /not a manifold solid|touch along an edge/.test(cause.message)) {
      fail('GEOMETRY', `[FLANGES_COLLIDE] the jog on ${e.name} collides with another bend or wall of the sheet`);
    }
    throw cause;
  }
  const pieces = out!.kind === 'brep' ? out!.brep.bodies.length : 1;
  if (pieces > 1) fail('GEOMETRY', `[SHEET_IN_PIECES] the jog on ${e.name} left the sheet in ${pieces} pieces`);
  const vp = exactVolume(part.solid), vf = exactVolume(piece), vu = exactVolume(out!);
  if (vp + vf - vu > 1e-8 * (vp + vf)) fail('GEOMETRY', `[FLANGES_COLLIDE] the jog on ${e.name} overlaps the sheet by ${+(vp + vf - vu).toPrecision(6)} mm³`);
  const c1 = add(A, add(scale(m, sec.center1[0]), scale(n, sec.center1[1])));
  const c2 = add(A, add(scale(m, sec.center2[0]), scale(n, sec.center2[1])));
  const deg = th * 180 / Math.PI;
  const allowance = bendAllowance(th, R, T, K.kFactor);
  const setback = outsideSetback(th, R, T);
  const deduction = bendDeduction(th, R, T, K.kFactor);
  const bend1 = {
    authoredFlange: { featureId: at },
    name: `${at}.bend1`,
    inner: `${at}.bend1.inner`,
    outer: `${at}.bend1.outer`,
    radius: R,
    angle: deg,
    angleDeg: deg,
    includedAngleDeg: 180 - deg,
    classification: classifyBendDin6935(R, T, sheet.din6935RollThreshold ?? DIN_6935_ROLL_RATIO_THRESHOLD),
    axis: { origin: c1, direction: w },
    allowance,
    setback,
    deduction,
    kFactor: K.kFactor,
    ...(K.use ? { table: K.use } : {}),
  };
  const bend2 = {
    authoredFlange: { featureId: at },
    name: `${at}.bend2`,
    inner: `${at}.bend2.inner`,
    outer: `${at}.bend2.outer`,
    radius: R,
    angle: deg,
    angleDeg: deg,
    includedAngleDeg: 180 - deg,
    classification: classifyBendDin6935(R, T, sheet.din6935RollThreshold ?? DIN_6935_ROLL_RATIO_THRESHOLD),
    axis: { origin: c2, direction: scale(w, -1) },
    allowance,
    setback,
    deduction,
    kFactor: K.kFactor,
    ...(K.use ? { table: K.use } : {}),
  };
  return { kind: 'solid', parts: [{ solid: out!, sheet: { ...sheet, bends: [...sheet.bends, bend1, bend2] } }] };
}
export function sheetBend(o: { part: Part; sheet: SheetReport; at: string; edge: string; T: number; K: { kFactor: number; use?: BendTableUse }; R: number; th: number; distance: number; off: [number, number]; flip?: boolean; fail: Tools['fail'] }): Result {
  const { part, sheet, at, T, K, R, th, distance, off, flip = false, fail } = o, brep = brepOf(part, 'target');
  const e = edgeNamed(brep, o.edge, fail);
  const ends = e.curve.controlPoints, rawA = ends[0], rawB = ends[ends.length - 1], Le = len(sub(rawB, rawA));
  const tol = 1e-9 * Math.max(1, ...rawA.map(Math.abs), ...rawB.map(Math.abs));
  if (!(e.curve.degree === 1 && ends.length === 2 && Le > tol)) fail('PARAMETER', `[EDGE_NOT_SHEET] ${e.name} is not straight: a sheet bend references a straight edge`);
  const u = scale(sub(rawB, rawA), 1 / Le);
  const frame = resolveSheetEdgeFrame(brep, e, rawA, u, Le, T);
  if (!frame) return fail('PARAMETER', `[EDGE_NOT_SHEET] ${e.name} is not an edge between the sheet's skin and its ${T} mm thickness`);
  const A = flip ? add(rawA, scale(frame.n, -T)) : rawA;
  const B = flip ? add(rawB, scale(frame.n, -T)) : rawB;
  const n = flip ? scale(frame.n, -1) : frame.n;
  const m = frame.m, w = cross(m, n), zB = dot(sub(B, A), w), zlo = Math.min(0, zB), zhi = Math.max(0, zB);
  const z0 = zlo + (zB > 0 ? off[0] : off[1]), z1 = zhi - (zB > 0 ? off[1] : off[0]);
  if (!(z1 - z0 > 1e-6)) fail('PARAMETER', `[BEND_DOES_NOT_FIT] offsets ${off[0]} and ${off[1]} leave nothing of the ${+Le.toFixed(6)} mm edge`);

  const ba = bendAllowance(th, R, T, K.kFactor);
  const straight = distance - ba;
  if (!(straight > 0.05)) {
    fail('PARAMETER', `[BEND_DOES_NOT_FIT] bend distance ${distance} mm leaves no straight leg beyond bend allowance ${+ba.toFixed(2)} mm`);
  }

  // Cut the moving strip [−distance, +1] × [ya, yb] from the flat plate
  const pad0 = off[0] > tol && zB > 0 ? 0 : (off[1] > tol && zB <= 0 ? 0 : 1);
  const pad1 = off[1] > tol && zB > 0 ? 0 : (off[0] > tol && zB <= 0 ? 0 : 1);
  const ya = z0 - pad0, yb = z1 + pad1;
  const cutLoop: ProfileSegmentInput[] = [
    { kind: 'line', start: [1, ya] },
    { kind: 'line', start: [1, yb] },
    { kind: 'line', start: [-distance, yb] },
    { kind: 'line', start: [-distance, ya] },
  ];
  const G: BrepAffine['matrix'] = [m[0], w[0], -n[0], m[1], w[1], -n[1], m[2], w[2], -n[2]];
  const top = add(A, scale(n, 1));
  const cutter: Solid = affine(
    { kind: 'upright', solid: prismaticFromProfile({ outer: cutLoop, height: T + 2, from: 0, tag: `${at}.trim` }) },
    G,
    top,
  );
  let plate: Solid;
  try { plate = boolean(part.solid, cutter, 'difference', at); }
  catch (cause) {
    if (cause instanceof Error && /not a manifold solid|touch along an edge/.test(cause.message)) {
      fail('GEOMETRY', `[FLANGES_COLLIDE] the bend at ${distance} mm from ${e.name} intersects another bend or wall of the sheet`);
    }
    throw cause;
  }
  const origVol = exactVolume(part.solid), trimVol = exactVolume(plate);
  const wantCut = distance * (z1 - z0) * T;
  const platePieces = plate.kind === 'brep' ? plate.brep.bodies.length : 1;
  if (platePieces !== 1 || !(trimVol > 1e-4) || Math.abs((origVol - trimVol) - wantCut) > 1e-5 * Math.max(wantCut, origVol)) {
    fail('GEOMETRY', `[BEND_DOES_NOT_FIT] bend distance ${distance} mm reaches past the plate or crosses an existing feature on the moving side`);
  }

  const F: BrepAffine['matrix'] = [m[0], n[0], w[0], m[1], n[1], w[1], m[2], n[2], w[2]];
  const sec = flangeSection(at, T, R, th, distance, straight);
  const piece: Solid = affine(
    { kind: 'upright', solid: prismaticFromProfile({ outer: [...sec.segments], height: z1 - z0, from: z0, tag: at, names: { outer: [...sec.names], bottom: `${at}.start`, top: `${at}.end` } }) },
    F,
    A,
  );
  let out: Solid;
  try { out = boolean(plate, piece, 'union', at); }
  catch (cause) {
    if (cause instanceof Error && /not a manifold solid|touch along an edge/.test(cause.message)) {
      fail('GEOMETRY', `[FLANGES_COLLIDE] the bend on ${e.name} collides with another wall or flange of the sheet`);
    }
    throw cause;
  }
  const pieces = out!.kind === 'brep' ? out!.brep.bodies.length : 1;
  if (pieces > 1) fail('GEOMETRY', `[SHEET_IN_PIECES] the bend on ${e.name} left the sheet in ${pieces} pieces`);
  const vp = exactVolume(plate), vf = exactVolume(piece), vu = exactVolume(out!);
  if (vp + vf - vu > 1e-8 * (vp + vf)) fail('GEOMETRY', `[FLANGES_COLLIDE] the bend on ${e.name} overlaps the sheet by ${+(vp + vf - vu).toPrecision(6)} mm³`);

  const c = add(A, add(scale(m, sec.center[0]), scale(n, sec.center[1])));
  const bend = {
    authoredFlange: { featureId: at },
    name: `${at}.bend`,
    inner: `${at}.bend.inner`,
    outer: `${at}.bend.outer`,
    radius: R,
    angle: th * 180 / Math.PI,
    axis: { origin: c, direction: w },
    allowance: ba,
    setback: outsideSetback(th, R, T),
    deduction: bendDeduction(th, R, T, K.kFactor),
    kFactor: K.kFactor,
    ...(K.use ? { table: K.use } : {}),
  };
  return { kind: 'solid', parts: [{ solid: out!, sheet: { ...sheet, bends: [...sheet.bends, bend] } }] };
}
/** An edge of a B-rep by its name, else by its faces' names without their piece numbers (one such edge). */
export function edgeNamed(brep: Brep, name: string, fail: Tools['fail']): Brep['edges'][number] {
  let e = brep.edges.find(x => x.name === name);
  if (!e) {
    const want = name.split('|').map(n => n.replace(/#\d+$/, '')).sort().join('|');
    const like = brep.edges.filter(x => x.name && x.name.split('|').map(n => n.replace(/#\d+$/, '')).sort().join('|') === want);
    if (like.length > 1) fail('SELECTION', `${name} names ${like.length} edges: ${like.map(x => x.name).join(', ')}`);
    e = like[0];
  }
  if (!e) return fail('SELECTION', `no edge named ${name}; edges: ${brep.edges.slice(0, 12).map(x => x.name).join(', ')}${brep.edges.length > 12 ? ', …' : ''}`);
  return e;
}
/**
 * A corner relief on a sheet (R12.3b, D119; see the feature): the corner's frame (x and y into the plate along its two
 * edges, z along the thickness), the square or the quarter disc cut through it; refused unless exactly the plate's corner
 * goes (s² T or π s² T / 4) and the sheet stays one piece.
 */
export function sheetCornerRelief(part: Part, sheet: SheetReport, at: string, corner: string, shape: 'square' | 'round' | 'obround' | 'tear', s: number, fail: Tools['fail']): Result {
  const T = sheet.thickness, brep = brepOf(part, 'target'), e = edgeNamed(brep, corner, fail);
  const ends = e.curve.controlPoints, A = ends[0], B = ends[ends.length - 1], tol = 1e-9 * Math.max(1, ...A.map(Math.abs), ...B.map(Math.abs));
  const isStraightT = e.curve.degree === 1 && ends.length === 2 && Math.abs(len(sub(B, A)) - T) <= 1e-7 * Math.max(1, T);
  const loopFace = new Map(brep.loops.map(l => [l.id, l.face]));
  const faces = brep.coedges.filter(c => c.edge === e.id).map(c => brep.faces.find(x => x.id === loopFace.get(c.loop))!), geos = faces.map(x => faceGeometry(x));
  const isPlainPlateCorner = isStraightT
    && faces.length === 2
    && geos.every(g => g.kind === 'plane')
    && (() => {
      const d = scale(sub(B, A), 1 / len(sub(B, A)));
      if (geos.some(g => Math.abs(dot((g as { n: Point }).n, d)) > 1e-9)) return false;
      const m1 = (geos[0] as { n: Point }).n, m2 = (geos[1] as { n: Point }).n;
      return Math.abs(dot(m1, m2)) <= 1e-9;
    })();

  if (isPlainPlateCorner) {
    const m1 = (geos[0] as { n: Point }).n, m2 = (geos[1] as { n: Point }).n;
    // Convex: each face behind the other's plane.
    const behind = (face: string, n: Point) => faceVertices(brep, face).every(q => dot(sub(q, A), n) <= tol);
    if (behind(faces[1].id, m1) && behind(faces[0].id, m2)) {
      const X = scale(m1, -1), Y = scale(m2, -1), Z = cross(X, Y), zB = dot(sub(B, A), Z), z0 = Math.min(0, zB) - 1, z1 = Math.max(0, zB) + 1;
      const rOb = s / 2;
      const obBack = rOb * Math.SQRT2 + 2;
      const obD = rOb / Math.SQRT2;
      const outer: ProfileSegmentInput[] = shape === 'square'
        ? [{ kind: 'line', start: [-1, -1] }, { kind: 'line', start: [s, -1] }, { kind: 'line', start: [s, s] }, { kind: 'line', start: [-1, s] }]
        : shape === 'round'
          ? [{ kind: 'arc', start: [s, 0], center: [0, 0], direction: 'ccw' }]
          : shape === 'tear'
            ? [{ kind: 'line', start: [-1, -1] }, { kind: 'line', start: [s + 1, -1] }, { kind: 'line', start: [-1, s + 1] }]
            : [
                { kind: 'line', start: [rOb + obD - obBack, rOb - obD - obBack] },
                { kind: 'arc', start: [rOb + obD, rOb - obD], center: [rOb, rOb], direction: 'ccw' },
                { kind: 'line', start: [rOb - obD, rOb + obD] },
                { kind: 'line', start: [rOb - obD - obBack, rOb + obD - obBack] },
              ];
      const tool = affine({ kind: 'upright', solid: prismaticFromProfile({ outer, height: z1 - z0, from: z0, tag: at }) }, [X[0], Y[0], Z[0], X[1], Y[1], Z[1], X[2], Y[2], Z[2]], A);
      let out: Solid;
      try { out = boolean(part.solid, tool, 'difference', at); }
      catch (cause) { if (cause instanceof Error && /not a manifold solid|touch along an edge/.test(cause.message)) fail('GEOMETRY', `[CORNER_NOT_CLEAR] the relief at ${e.name} meets more than the plate's corner`); throw cause; }
      const areaWant = shape === 'square'
        ? s * s
        : shape === 'round'
          ? (Math.PI * s * s) / 4
          : shape === 'tear'
            ? (s * s) / 2
            : rOb * rOb * (2 * Math.SQRT2 - 1 + Math.PI / 2);
      const want = areaWant * T, took = exactVolume(part.solid) - exactVolume(out!), pieces = out!.kind === 'brep' ? out!.brep.bodies.length : 1;
      if (pieces === 1 && Math.abs(took - want) <= 1e-8 * Math.max(want, exactVolume(part.solid))) {
        return { kind: 'solid', parts: [{ solid: out!, sheet }] };
      }
      // If a folded 2-bend corner sits at this edge (e.g. root corner edge after two adjacent flanges), fall through to folded 2-bend relief.
      if (sheet.bends.length < 2) {
        fail('GEOMETRY', `[CORNER_NOT_CLEAR] the relief at ${e.name} would take ${+took.toPrecision(9)} mm³ (the plate's corner is ${+want.toPrecision(9)}): a flange or a cut is there already, or the size reaches past the plate`);
      }
    } else if (sheet.bends.length < 2) {
      fail('CAPABILITY', `[CORNER_NOT_SQUARE] the corner ${e.name} is not convex`);
    }
  } else if (sheet.bends.length < 2) {
    if (!isStraightT) fail('PARAMETER', `[EDGE_NOT_SHEET] ${e.name} is not a corner of the sheet: the straight edge, ${T} mm long, between two thickness faces`);
    const d = scale(sub(B, A), 1 / len(sub(B, A)));
    if (faces.length !== 2 || geos.some(g => g.kind !== 'plane') || geos.some(g => Math.abs(dot((g as { n: Point }).n, d)) > 1e-9)) {
      fail('PARAMETER', `[EDGE_NOT_SHEET] ${e.name} is not between two thickness faces of the sheet`);
    }
    const m1 = (geos[0] as { n: Point }).n, m2 = (geos[1] as { n: Point }).n;
    fail('CAPABILITY', `[CORNER_NOT_SQUARE] the corner ${e.name} is ${+(Math.acos(Math.max(-1, Math.min(1, -dot(m1, m2)))) * 180 / Math.PI).toFixed(6)}°: corner reliefs are made at square corners yet`);
  }

  // Post-flange 2-bend intersection corner relief: resolve the orthogonal bend-axis intersection on the base skin plane
  // and cut an analytic square or quarter-round relief through the bend-root corner.
  const folded = resolveFoldedTwoBendCorner(brep, sheet, e);
  if (!folded) {
    if (isPlainPlateCorner) {
      fail('GEOMETRY', `[CORNER_NOT_CLEAR] the relief at ${e.name} meets more than the plate's corner`);
    }
    fail('PARAMETER', `[EDGE_NOT_SHEET] ${e.name} is not a corner of the sheet: pick a flat plate corner edge (${T} mm) or an intersection edge of two orthogonal bends`);
  }
  const r = s / 2;
  if (!(r > 1e-6) || r >= folded.spanX - 1e-4 || r >= folded.spanY - 1e-4) {
    fail('GEOMETRY', `[CORNER_NOT_CLEAR] the relief size ${s} mm at ${e.name} reaches past the plate (${+folded.spanX.toFixed(3)} × ${+folded.spanY.toFixed(3)} mm)`);
  }
  const { origin, X, Y, Z, ext, zMin, zMax } = folded;
  // Keep the walls crossing the two orthogonal bend cylinders strictly normal (`x = r`, `y = r`),
  // shaping the `obround` rounded tip and `tear` 45° bevel strictly inside the flat base quadrant `{ x >= 0, y >= 0 }`
  // so `flatPattern` unfolds cleanly with zero `[NON_NORMAL_CUT]` violations (#5620).
  const rObF = r / 2;
  const outer: ProfileSegmentInput[] = shape === 'square'
    ? [
        { kind: 'line', start: [-ext, -ext] },
        { kind: 'line', start: [r, -ext] },
        { kind: 'line', start: [r, r] },
        { kind: 'line', start: [-ext, r] },
      ]
    : shape === 'round'
      ? [
          { kind: 'line', start: [-ext, -ext] },
          { kind: 'line', start: [r, -ext] },
          { kind: 'arc', start: [r, 0], center: [0, 0], direction: 'ccw' },
          { kind: 'line', start: [0, r] },
          { kind: 'line', start: [-ext, r] },
        ]
      : shape === 'tear'
        ? [
            { kind: 'line', start: [-ext, -ext] },
            { kind: 'line', start: [r, -ext] },
            { kind: 'line', start: [r, 0] },
            { kind: 'line', start: [0, r] },
            { kind: 'line', start: [-ext, r] },
          ]
        : [
            { kind: 'line', start: [-ext, -ext] },
            { kind: 'line', start: [r, -ext] },
            { kind: 'arc', start: [r, rObF], center: [rObF, rObF], direction: 'ccw' },
            { kind: 'line', start: [rObF, r] },
            { kind: 'line', start: [-ext, r] },
          ];
  const tool = affine(
    { kind: 'upright', solid: prismaticFromProfile({ outer, height: zMax - zMin, from: zMin, tag: at }) },
    [X[0], Y[0], Z[0], X[1], Y[1], Z[1], X[2], Y[2], Z[2]],
    origin,
  );
  let out: Solid;
  try { out = boolean(part.solid, tool, 'difference', at); }
  catch (cause) {
    if (cause instanceof Error && /not a manifold solid|touch along an edge/.test(cause.message)) {
      fail('GEOMETRY', `[CORNER_NOT_CLEAR] the folded corner relief at ${e.name} could not cut cleanly through the bend intersection`);
    }
    throw cause;
  }
  const pieces = out!.kind === 'brep' ? out!.brep.bodies.length : 1;
  const took = exactVolume(part.solid) - exactVolume(out!);
  if (pieces !== 1 || !(took > 1e-6) || (out!.kind === 'brep' && !checkBrep(out!.brep, { strict: true }).valid)) {
    fail('GEOMETRY', `[CORNER_NOT_CLEAR] the folded corner relief at ${e.name} left an invalid or disconnected sheet (${pieces} pieces)`);
  }
  return { kind: 'solid', parts: [{ solid: out!, sheet }] };
}

/** Exact minimum 2D bounding span of a closed profile loop (exact line endpoints + analytic arc cardinal extrema). */
function profileMinSpan2D(outer: readonly ProfileSegmentInput[]): number {
  if (!outer.length) return 0;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const include = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  for (let i = 0; i < outer.length; i++) {
    const seg = outer[i];
    const nxt = outer[(i + 1) % outer.length];
    include(seg.start[0], seg.start[1]);
    if (seg.kind === 'arc') {
      const [cx, cy] = seg.center;
      const r = Math.hypot(seg.start[0] - cx, seg.start[1] - cy);
      if (!(r > 0)) continue;
      if (outer.length === 1) {
        include(cx + r, cy); include(cx - r, cy); include(cx, cy + r); include(cx, cy - r);
        continue;
      }
      const a0 = Math.atan2(seg.start[1] - cy, seg.start[0] - cx);
      const a1 = Math.atan2(nxt.start[1] - cy, nxt.start[0] - cx);
      const ccw = seg.direction !== 'cw';
      let sweep = a1 - a0;
      if (ccw) { while (sweep <= 1e-12) sweep += 2 * Math.PI; }
      else { while (sweep >= -1e-12) sweep -= 2 * Math.PI; }
      for (const ca of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
        let d = ca - a0;
        if (ccw) {
          while (d < 0) d += 2 * Math.PI;
          while (d >= 2 * Math.PI) d -= 2 * Math.PI;
          if (d <= sweep + 1e-12) include(cx + r * Math.cos(ca), cy + r * Math.sin(ca));
        } else {
          while (d > 0) d -= 2 * Math.PI;
          while (d <= -2 * Math.PI) d += 2 * Math.PI;
          if (d >= sweep - 1e-12) include(cx + r * Math.cos(ca), cy + r * Math.sin(ca));
        }
      }
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return 0;
  return Math.min(maxX - minX, maxY - minY);
}

/**
 * Analytically resolves the bend-axis intersection frame `(origin, X, Y, Z)` of two orthogonal bends
 * meeting near edge `e` on a folded sheet-metal body.
 */
function resolveFoldedTwoBendCorner(
  brep: Brep,
  sheet: SheetReport,
  e: Brep['edges'][number],
): { origin: Point; X: Point; Y: Point; Z: Point; ext: number; zMin: number; zMax: number; spanX: number; spanY: number } | null {
  const bends = sheet.bends;
  if (bends.length < 2) return null;
  const fixedFace = brep.faces.find(f => f.name === sheet.fixedFace);
  const candidateSkins = fixedFace ? [fixedFace] : brep.faces;
  const ends = e.curve.controlPoints;
  const eA = ends[0], eB = ends[ends.length - 1];
  const T = sheet.thickness;

  let best: {
    dist: number;
    origin: Point;
    X: Point;
    Y: Point;
    Z: Point;
    ext: number;
    zMin: number;
    zMax: number;
    spanX: number;
    spanY: number;
  } | null = null;

  for (const skinFace of candidateSkins) {
    const sg = faceGeometry(skinFace);
    if (sg.kind !== 'plane') continue;
    const Z = sg.n, skinO = sg.o;
    const skinVerts = faceVertices(brep, skinFace.id);
    if (skinVerts.length < 3) continue;
    const projSkin = (p: Point): Point => sub(p, scale(Z, dot(sub(p, skinO), Z)));
    const pA = projSkin(eA), pB = projSkin(eB);

    for (let i = 0; i < bends.length; i++) {
      const b1 = bends[i];
      const l1 = len(b1.axis.direction);
      if (!(l1 > 1e-9)) continue;
      const w1 = scale(b1.axis.direction, 1 / l1);
      if (Math.abs(dot(w1, Z)) > 1e-4) continue;
      for (let j = i + 1; j < bends.length; j++) {
        const b2 = bends[j];
        const l2 = len(b2.axis.direction);
        if (!(l2 > 1e-9)) continue;
        const w2 = scale(b2.axis.direction, 1 / l2);
        if (Math.abs(dot(w2, Z)) > 1e-4 || Math.abs(dot(w1, w2)) > 1e-4) continue;
        const o1 = projSkin(b1.axis.origin), o2 = projSkin(b2.axis.origin);
        const P_ix = add(o1, scale(w1, dot(sub(o2, o1), w1)));
        const dA = len(sub(pA, P_ix)), dB = len(sub(pB, P_ix));
        const maxReach = Math.hypot(b1.setback, b2.setback) + T + 1.5;
        if (Math.max(dA, dB) > maxReach) continue;

        const orientInward = (w: Point): { u: Point; span: number } => {
          let lo = Infinity, hi = -Infinity;
          for (const v of skinVerts) {
            const p = dot(sub(v, P_ix), w);
            if (p < lo) lo = p;
            if (p > hi) hi = p;
          }
          return hi >= -lo ? { u: w, span: hi } : { u: scale(w, -1), span: -lo };
        };
        const r1 = orientInward(w1), r2 = orientInward(w2);
        if (!(r1.span > 1e-4 && r2.span > 1e-4)) continue;
        const rightHanded = dot(cross(r1.u, r2.u), Z) >= 0;
        const X = rightHanded ? r1.u : r2.u;
        const Y = rightHanded ? r2.u : r1.u;
        const spanX = rightHanded ? r1.span : r2.span;
        const spanY = rightHanded ? r2.span : r1.span;

        let zMin = Infinity, zMax = -Infinity;
        for (const v of brep.vertices) {
          const zv = dot(sub(v.point, P_ix), Z);
          if (zv < zMin) zMin = zv;
          if (zv > zMax) zMax = zv;
        }
        const dist = Math.min(dA, dB);
        if (!best || dist < best.dist) {
          best = {
            dist,
            origin: P_ix,
            X,
            Y,
            Z,
            ext: Math.max(b1.setback, b2.setback) + T + 2,
            zMin: zMin - 2,
            zMax: zMax + 2,
            spanX,
            spanY,
          };
        }
      }
    }
    if (best) break;
  }
  return best;
}
/**
 * Resolves the local skin/thickness frame `(n = skin outward normal, m = thickness outward normal)`
 * of a straight sheet edge using the exact local B-rep coedge dihedral convexity check
 * (`dot(cross(gs.n, t_s), ge.n) < -0.5`), supporting non-convex L/U/notched/holed blanks (#4438).
 */
export function resolveSheetEdgeFrame(
  brep: Brep,
  edge: Brep['edges'][number],
  rawA: Point,
  u: Point,
  Le: number,
  T: number,
): { n: Point; m: Point; S: number; faces: Brep['faces'][number][] } | null {
  const loopFace = new Map(brep.loops.map(l => [l.id, l.face]));
  const coedges = brep.coedges.filter(c => c.edge === edge.id);
  if (coedges.length !== 2) return null;
  const faces = coedges.map(c => brep.faces.find(x => x.id === loopFace.get(c.loop)!)!);
  const geos = faces.map(x => faceGeometry(x));
  for (const [s, k] of [[0, 1], [1, 0]] as const) {
    const gs = geos[s], ge = geos[k];
    if (
      gs.kind !== 'plane' || ge.kind !== 'plane'
      || Math.abs(dot(gs.n, ge.n)) > 1e-9
      || Math.abs(dot(gs.n, u)) > 1e-9
      || Math.abs(dot(ge.n, u)) > 1e-9
    ) continue;
    const tS = coedges[s].sense === 'forward' ? u : scale(u, -1);
    const inwardS = cross(gs.n, tS);
    if (dot(inwardS, ge.n) < -0.5 && hasEdgeBelow(brep, faces[k].id, rawA, u, Le, gs.n, T)) {
      return { n: gs.n, m: ge.n, S: s, faces };
    }
  }
  return null;
}

/** Whether a face has a straight edge along u at T below the plane through A (normal n), overlapping [A, A + Le·u]. */
export function hasEdgeBelow(brep: Brep, face: string, A: Point, u: Point, Le: number, n: Point, T: number): boolean {
  const loops = new Set(brep.loops.filter(l => l.face === face).map(l => l.id)), edges = new Map(brep.edges.map(x => [x.id, x])), tol = 1e-7 * Math.max(1, T);
  for (const c of brep.coedges) {
    if (!loops.has(c.loop)) continue;
    const p = edges.get(c.edge)!.curve.controlPoints, a = p[0], b = p[p.length - 1], d = sub(b, a), l = len(d);
    if (!(l > 0) || Math.abs(Math.abs(dot(d, u)) / l - 1) > 1e-9 || Math.abs(dot(sub(a, A), n) + T) > tol || Math.abs(dot(sub(b, A), n) + T) > tol) continue;
    const s0 = Math.min(dot(sub(a, A), u), dot(sub(b, A), u)), s1 = Math.max(dot(sub(a, A), u), dot(sub(b, A), u));
    if (Math.min(s1, Le) - Math.max(s0, 0) > tol) return true;
  }
  return false;
}
/** A sheet feature's result: its one part carrying the sheet's report. */
export const withSheet = (r: Result, sheet: SheetReport): Result => r.kind === 'solid' ? { kind: 'solid', parts: r.parts.map(p => ({ ...p, sheet })) } : r;
