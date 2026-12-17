import { brepMassProperties, faceGeometry } from '@barocss/cad/plugin';
import type { Brep, BrepFace } from '@barocss/cad/plugin';
import { cross, dot, len, scale, sub, unit } from '@barocss/cad/plugin';
import type { Point } from '@barocss/cad/plugin';
import {
  bendAllowance,
  bendDeduction,
  classifyBendDin6935,
  DIN_6935_ROLL_RATIO_THRESHOLD,
  isSheetMetalError,
  lookupBend,
  outsideSetback,
  resolvePressBrakeUnfoldRule,
  sheetMetalError,
  type BendTable,
  type BendTableUse,
  type PressBrakeUnfoldSpec,
  type SheetBendClassification,
  type SheetBendReport,
  type SheetReport,
  type SheetUnfoldMethod,
} from './sheet-metal.js';

const baseName = (s: string): string => s.split('/')[0];
const round6 = (x: number): number => {
  const r = Math.round(x * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
};

export interface SheetConvertInput {
  readonly targetBrep: Brep;
  readonly existingSheet?: SheetReport;
  readonly faceName: string;
  readonly thickness?: number;
  readonly bendRadius: number;
  readonly rules: { readonly kFactor: number } | { readonly bendTable: BendTable };
  readonly unfoldMethod?: SheetUnfoldMethod;
  readonly bendDeduction90?: number;
  readonly bendAllowance90?: number;
  readonly din6935RollCorrection?: boolean;
  readonly rollRatioThreshold?: number;
  readonly fail: (code: 'REFERENCE' | 'GEOMETRY' | 'PARAMETER' | 'CAPABILITY', msg: string) => never;
}

export interface SheetConvertResult {
  readonly sheet: SheetReport;
  readonly detectedThickness: number;
}

export interface MeasuredSheetBend {
  readonly inner: string;
  readonly outer: string;
  readonly radius: number;
  readonly radialThickness: number;
  readonly angleDeg: number;
  readonly includedAngleDeg: number;
  readonly classification: SheetBendClassification;
  readonly din6935Ratio: number;
}

export interface SheetBodyMeasurement {
  readonly uniform: boolean;
  readonly thickness: number | null;
  readonly conflictingThicknesses: readonly number[];
  readonly fixedFace: string;
  readonly oppositeFace: string | null;
  readonly bendRadii: readonly number[];
  readonly bends: readonly MeasuredSheetBend[];
  readonly rollRatioThreshold: number;
  readonly reason?: string;
  readonly suggestedRule: {
    readonly thickness: number;
    readonly bendRadius: number;
    readonly kFactor: number;
    readonly din6935RollCorrection: boolean;
    readonly rollRatioThreshold: number;
  } | null;
}

export interface SheetRecognizeNewRuleSpec extends PressBrakeUnfoldSpec {
  readonly bendRadius?: number;
  readonly rollRatioThreshold?: number;
}

export interface SheetRecognizeInput {
  readonly targetBrep: Brep;
  readonly existingSheet?: SheetReport;
  readonly faceName?: string;
  readonly thickness?: number;
  readonly bendRadius?: number;
  readonly rules?: ({ readonly kFactor: number } | { readonly bendTable: BendTable });
  readonly pressBrake?: PressBrakeUnfoldSpec;
  readonly newRule?: boolean | SheetRecognizeNewRuleSpec;
  readonly din6935RollCorrection?: boolean;
  readonly rollRatioThreshold?: number;
  readonly fail: (code: 'REFERENCE' | 'GEOMETRY' | 'PARAMETER' | 'CAPABILITY', msg: string) => never;
}

export interface SheetRecognizeResult {
  readonly sheet: SheetReport;
  readonly detectedThickness: number;
  readonly measurement: SheetBodyMeasurement;
  readonly generatedRule: boolean;
}

function collectFaceVertices(
  brep: Brep,
  face: BrepFace,
  loopById: ReadonlyMap<string, (typeof brep.loops)[number]>,
  coedgeById: ReadonlyMap<string, (typeof brep.coedges)[number]>,
  edgeById: ReadonlyMap<string, (typeof brep.edges)[number]>,
  vertexById: ReadonlyMap<string, Point>,
): Point[] {
  const pts: Point[] = [];
  const seen = new Set<string>();
  for (const loopId of face.loops) {
    const loop = loopById.get(loopId);
    if (!loop) continue;
    for (const coedgeId of loop.coedges) {
      const coedge = coedgeById.get(coedgeId);
      const edge = coedge ? edgeById.get(coedge.edge) : undefined;
      if (!edge) continue;
      for (const vid of edge.vertices) {
        if (seen.has(vid)) continue;
        seen.add(vid);
        const pt = vertexById.get(vid);
        if (pt) pts.push(pt);
      }
    }
  }
  return pts;
}

function facePlaneBox2D(
  brep: Brep,
  face: BrepFace,
  origin: Point,
  xAxis: Point,
  yAxis: Point,
): { minU: number; maxU: number; minV: number; maxV: number } | null {
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const vertexById = new Map(brep.vertices.map(v => [v.id, v.point]));
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  let count = 0;
  for (const loopId of face.loops) {
    const loop = loopById.get(loopId);
    if (!loop) continue;
    for (const coedgeId of loop.coedges) {
      const coedge = coedgeById.get(coedgeId);
      const edge = coedge ? edgeById.get(coedge.edge) : undefined;
      if (!edge) continue;
      for (const vid of edge.vertices) {
        const pt = vertexById.get(vid);
        if (!pt) continue;
        const rel = sub(pt, origin);
        const u = dot(rel, xAxis);
        const v = dot(rel, yAxis);
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
        count++;
      }
    }
  }
  return count >= 3 ? { minU, maxU, minV, maxV } : null;
}

function boxOverlapArea(
  a: { minU: number; maxU: number; minV: number; maxV: number },
  b: { minU: number; maxU: number; minV: number; maxV: number },
): number {
  const du = Math.min(a.maxU, b.maxU) - Math.max(a.minU, b.minU);
  const dv = Math.min(a.maxV, b.maxV) - Math.max(a.minV, b.minV);
  return du > 1e-6 && dv > 1e-6 ? du * dv : 0;
}

function validateBendRules(
  rules: { readonly kFactor: number } | { readonly bendTable: BendTable },
  fail?: (code: 'REFERENCE' | 'GEOMETRY' | 'PARAMETER' | 'CAPABILITY', msg: string) => never,
): void {
  if (!rules || typeof rules !== 'object' || (!('kFactor' in rules) && !('bendTable' in rules))) {
    const msg = 'bend rules must be an object with kFactor or bendTable';
    if (fail) fail('PARAMETER', msg);
    throw sheetMetalError('PARAMETER', msg);
  }
  if ('kFactor' in rules) {
    if (!Number.isFinite(rules.kFactor) || rules.kFactor < 0 || rules.kFactor > 1) {
      const msg = `kFactor (${rules.kFactor}) must be finite and in [0, 1]`;
      if (fail) fail('PARAMETER', msg);
      throw new RangeError(msg);
    }
  }
}

function resolveBendRule(
  rules: { readonly kFactor: number } | { readonly bendTable: BendTable },
  thickness: number,
  radius: number,
  angleRad: number,
  fail?: (code: 'REFERENCE' | 'GEOMETRY' | 'PARAMETER' | 'CAPABILITY', msg: string) => never,
): { readonly kFactor: number; readonly table?: BendTableUse } {
  validateBendRules(rules, fail);
  if ('kFactor' in rules) {
    return { kFactor: rules.kFactor };
  }
  const hit = lookupBend(rules.bendTable, thickness, radius, angleRad);
  if ('miss' in hit) {
    if (fail) fail('PARAMETER', `[BEND_TABLE_MISS] ${hit.miss}`);
    throw new Error(`[BEND_TABLE_MISS] ${hit.miss}`);
  }
  return { kFactor: hit.kFactor, table: hit.use };
}

/**
 * Recognizes coaxial concave/convex cylindrical bend pairs in a uniform-thickness B-rep solid
 * and preserves each bend's exact measured inner radius individually (SolidCraft #30717).
 * Unlike rule-flattening converters that overwrite mixed bend radii with a single default radius,
 * every recognized `SheetBendReport` carries its own measured `radius`, `angle`, `allowance`,
 * `setback`, `deduction`, and K-factor.
 */
export function recognizeSheetBends(
  brep: Brep,
  thickness: number,
  rules: { readonly kFactor: number } | { readonly bendTable: BendTable },
  fail?: (code: 'REFERENCE' | 'GEOMETRY' | 'PARAMETER' | 'CAPABILITY', msg: string) => never,
  options: { readonly din6935RollCorrection?: boolean; readonly rollRatioThreshold?: number } = {},
): readonly SheetBendReport[] {
  const b = brep as Partial<Brep> | null | undefined;
  if (
    !b
    || typeof b !== 'object'
    || !Array.isArray(b.faces)
    || !Array.isArray(b.loops)
    || !Array.isArray(b.coedges)
    || !Array.isArray(b.edges)
    || !Array.isArray(b.vertices)
  ) {
    const msg = 'recognizeSheetBends: expected a valid B-rep object';
    if (fail) fail('GEOMETRY', msg);
    throw sheetMetalError('GEOMETRY', msg);
  }
  validateBendRules(rules, fail);
  if (!Number.isFinite(thickness) || !(thickness > 0)) return [];
  const rollThreshold = options.rollRatioThreshold ?? DIN_6935_ROLL_RATIO_THRESHOLD;
  if (!Number.isFinite(rollThreshold) || !(rollThreshold > 0)) {
    const msg = `rollRatioThreshold (${rollThreshold}) must be finite and positive`;
    if (fail) fail('PARAMETER', msg);
    throw new RangeError(msg);
  }
  const applyDinRoll = options.din6935RollCorrection === true;

  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const vertexById = new Map(brep.vertices.map(v => [v.id, v.point]));

  // Map edgeId -> adjacent faces for exact bend-angle measurement from adjacent planar skin legs
  const edgeToFaces = new Map<string, BrepFace[]>();
  const faceGeomCache = new Map<string, ReturnType<typeof faceGeometry>>();

  interface CylInfo {
    readonly face: BrepFace;
    readonly c: Point;
    readonly a: Point;
    readonly r: number;
    readonly out: 1 | -1;
    readonly sMin: number;
    readonly sMax: number;
    readonly pts: readonly Point[];
  }

  const inners: CylInfo[] = [];
  const outers: CylInfo[] = [];

  for (const face of brep.faces) {
    const geom = faceGeometry(face);
    faceGeomCache.set(face.id, geom);
    for (const loopId of face.loops) {
      const loop = loopById.get(loopId);
      if (!loop) continue;
      for (const coedgeId of loop.coedges) {
        const coedge = coedgeById.get(coedgeId);
        if (!coedge) continue;
        let list = edgeToFaces.get(coedge.edge);
        if (!list) {
          list = [];
          edgeToFaces.set(coedge.edge, list);
        }
        if (!list.includes(face)) list.push(face);
      }
    }
    if (geom.kind !== 'cylinder') continue;
    const axis = unit(geom.a);
    const pts = collectFaceVertices(brep, face, loopById, coedgeById, edgeById, vertexById);
    if (pts.length < 2) continue;
    let sMin = Infinity;
    let sMax = -Infinity;
    for (const pt of pts) {
      const s = dot(sub(pt, geom.c), axis);
      if (s < sMin) sMin = s;
      if (s > sMax) sMax = s;
    }
    const info: CylInfo = {
      face,
      c: geom.c,
      a: axis,
      r: geom.r,
      out: geom.out,
      sMin,
      sMax,
      pts,
    };
    if (geom.out === -1) inners.push(info);
    else outers.push(info);
  }

  if (inners.length === 0 || outers.length === 0) return [];

  const tol = Math.max(1e-2, 2e-2 * thickness);
  const usedOuter = new Set<string>();
  const matchedPairs: { readonly inner: CylInfo; readonly outer: CylInfo }[] = [];

  for (const inn of inners) {
    let best: { readonly outer: CylInfo; readonly err: number } | null = null;
    for (const out of outers) {
      if (usedOuter.has(out.face.id)) continue;
      const axisDot = dot(inn.a, out.a);
      if (Math.abs(axisDot) < 0.9995) continue;
      const dc = sub(out.c, inn.c);
      const perp = sub(dc, scale(inn.a, dot(dc, inn.a)));
      if (len(perp) > tol) continue;

      const radialGap = out.r - inn.r;
      const err = Math.abs(radialGap - thickness);
      if (err > tol) continue;

      // Project outer axial span into inner's axis coordinate frame
      let oMin = Infinity;
      let oMax = -Infinity;
      for (const pt of out.pts) {
        const s = dot(sub(pt, inn.c), inn.a);
        if (s < oMin) oMin = s;
        if (s > oMax) oMax = s;
      }
      const spanIn = Math.max(1e-6, inn.sMax - inn.sMin);
      const spanOut = Math.max(1e-6, oMax - oMin);
      const overlap = Math.min(inn.sMax, oMax) - Math.max(inn.sMin, oMin);
      if (overlap / Math.min(spanIn, spanOut) < 0.5) continue;

      if (!best || err < best.err) {
        best = { outer: out, err };
      }
    }
    if (best) {
      usedOuter.add(best.outer.face.id);
      matchedPairs.push({ inner: inn, outer: best.outer });
    }
  }

  matchedPairs.sort((a, b) => (a.inner.face.name ?? a.inner.face.id).localeCompare(b.inner.face.name ?? b.inner.face.id));

  const measureBendAngleRad = (cyl: CylInfo): number => {
    // 1. Exact angle from the two adjacent tangent planar skin faces joined to the bend cylinder (#3852)
    const adjPlanes: Point[] = [];
    for (const loopId of cyl.face.loops) {
      const loop = loopById.get(loopId);
      if (!loop) continue;
      for (const coedgeId of loop.coedges) {
        const coedge = coedgeById.get(coedgeId);
        if (!coedge) continue;
        const edge = edgeById.get(coedge.edge);
        if (!edge || edge.vertices.length < 2) continue;
        const p0 = vertexById.get(edge.vertices[0]);
        const p1 = vertexById.get(edge.vertices[1]);
        if (!p0 || !p1) continue;
        const edgeVec = sub(p1, p0);
        const edgeLen = len(edgeVec);
        // A tangent join between a cylinder and a planar skin leg is a straight generator edge parallel to cyl.a.
        if (edgeLen <= 1e-6 || Math.abs(dot(scale(edgeVec, 1 / edgeLen), cyl.a)) < 0.995) continue;
        const edgeMid: Point = [0.5 * (p0[0] + p1[0]), 0.5 * (p0[1] + p1[1]), 0.5 * (p0[2] + p1[2])];
        const rel = sub(edgeMid, cyl.c);
        const radialVec = sub(rel, scale(cyl.a, dot(rel, cyl.a)));
        const radialLen = len(radialVec);
        if (radialLen <= 1e-6) continue;
        const cylOutNormal = scale(radialVec, cyl.out / radialLen);

        const adj = edgeToFaces.get(coedge.edge) ?? [];
        for (const other of adj) {
          if (other.id === cyl.face.id) continue;
          const og = faceGeomCache.get(other.id);
          if (!og || og.kind !== 'plane') continue;
          const on = unit(og.n);
          // Skip end-wall faces whose normal is parallel to the bend axis
          if (Math.abs(dot(on, cyl.a)) > 0.05) continue;
          // Require tangency to the cylinder outward normal at the shared generator edge
          // so perpendicular relief-notch / cut walls adjacent to the bend are excluded (#3852).
          if (dot(on, cylOutNormal) < 0.995) continue;
          if (!adjPlanes.some(n => dot(n, on) > 0.9999)) {
            adjPlanes.push(on);
          }
        }
      }
    }
    if (adjPlanes.length >= 2) {
      // Two planar skin faces meeting a bend cylinder: pick the pair with largest turn
      let bestAngle = 0;
      for (let i = 0; i < adjPlanes.length; i++) {
        for (let j = i + 1; j < adjPlanes.length; j++) {
          const d = Math.max(-1, Math.min(1, dot(adjPlanes[i], adjPlanes[j])));
          const ang = Math.acos(d);
          if (ang > bestAngle) bestAngle = ang;
        }
      }
      if (bestAngle > 1e-4) return bestAngle;
    }

    // 2. Fallback: angular sweep of cylinder boundary vertices about (c, a)
    const seed: Point = Math.abs(cyl.a[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
    const ex = unit(sub(seed, scale(cyl.a, dot(seed, cyl.a))));
    const ey = unit(cross(cyl.a, ex));
    const angles = cyl.pts
      .map(pt => {
        const rel = sub(pt, cyl.c);
        return Math.atan2(dot(rel, ey), dot(rel, ex));
      })
      .sort((a, b) => a - b);
    if (angles.length < 2) return Math.PI / 2;
    let maxGap = 0;
    for (let i = 0; i < angles.length; i++) {
      const next = i + 1 < angles.length ? angles[i + 1] : angles[0] + 2 * Math.PI;
      const gap = next - angles[i];
      if (gap > maxGap) maxGap = gap;
    }
    const sweep = 2 * Math.PI - maxGap;
    return sweep > 1e-4 && sweep < 2 * Math.PI - 1e-4 ? sweep : Math.PI / 2;
  };

  const reports: SheetBendReport[] = [];
  for (let i = 0; i < matchedPairs.length; i++) {
    const { inner, outer } = matchedPairs[i];
    const measuredRadius = round6(inner.r);
    const angleRad = measureBendAngleRad(inner);
    const angleDeg = round6((angleRad * 180) / Math.PI);
    const includedAngleDeg = round6(180 - angleDeg);
    const classification = classifyBendDin6935(measuredRadius, thickness, rollThreshold);
    const k = applyDinRoll && classification === 'roll'
      ? { kFactor: 0.5 as number }
      : resolveBendRule(rules, thickness, measuredRadius, angleRad, fail);
    const midS = 0.5 * (inner.sMin + inner.sMax);
    const axisOrigin: Point = [
      round6(inner.c[0] + inner.a[0] * midS),
      round6(inner.c[1] + inner.a[1] * midS),
      round6(inner.c[2] + inner.a[2] * midS),
    ];
    reports.push({
      name: `recognized.bend${i + 1}`,
      inner: inner.face.name ?? inner.face.id,
      outer: outer.face.name ?? outer.face.id,
      radius: measuredRadius,
      angle: angleDeg,
      angleDeg,
      includedAngleDeg,
      classification,
      axis: { origin: axisOrigin, direction: inner.a },
      allowance: bendAllowance(angleRad, measuredRadius, thickness, k.kFactor),
      setback: outsideSetback(angleRad, measuredRadius, thickness),
      deduction: bendDeduction(angleRad, measuredRadius, thickness, k.kFactor),
      kFactor: k.kFactor,
      ...(k.table ? { table: k.table } : {}),
    });
  }
  return reports;
}

/**
 * Convert a solid with parallel planar skin faces into a Sheet Metal body (#2612).
 * Auto-detects the plate thickness from the opposing parallel skin face when `thickness` is omitted,
 * or verifies that an opposing parallel skin face exists at the requested thickness.
 * Preserves each bend's individual measured inner radius across mixed-radius bends (SolidCraft #30717).
 */
export function buildSheetConvert(input: SheetConvertInput): SheetConvertResult {
  const { targetBrep, existingSheet, faceName, thickness, bendRadius, rules, fail } = input;
  if (thickness !== undefined && (typeof thickness !== 'number' || !Number.isFinite(thickness) || !(thickness > 0))) {
    return fail('PARAMETER', `thickness must be a finite positive number (got ${String(thickness)})`);
  }
  const rollThreshold = input.rollRatioThreshold ?? DIN_6935_ROLL_RATIO_THRESHOLD;
  if (typeof rollThreshold !== 'number' || !Number.isFinite(rollThreshold) || !(rollThreshold > 0)) {
    return fail('PARAMETER', `rollRatioThreshold (${String(rollThreshold)}) must be finite and positive`);
  }
  validateBendRules(rules, fail);
  const faceMatches = targetBrep.faces.filter(f => f.name === faceName || baseName(f.name ?? f.id) === faceName);
  if (!faceMatches.length) fail('REFERENCE', `no face named ${faceName}`);
  if (faceMatches.length > 1) fail('REFERENCE', `face name ${faceName} is ambiguous (${faceMatches.length} pieces)`);
  const face = faceMatches[0];
  const g = faceGeometry(face);
  if (g.kind !== 'plane') {
    return fail('GEOMETRY', `[SHEET_CONVERT_FACE] selected face ${faceName} must be planar to convert to sheet metal`);
  }

  const n = unit(g.n);
  const seed: Point = Math.abs(n[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  const xAxis = unit(sub(seed, scale(n, dot(seed, n))));
  const yAxis = unit(cross(n, xAxis));
  const topBox = facePlaneBox2D(targetBrep, face, g.o, xAxis, yAxis);

  const candidates: { face: BrepFace; sep: number; overlap: number }[] = [];
  for (const f of targetBrep.faces) {
    if (f.id === face.id) continue;
    const fg = faceGeometry(f);
    if (fg.kind !== 'plane') continue;
    if (dot(fg.n, n) > -0.9995) continue;
    const sep = dot(sub(g.o, fg.o), n);
    if (!(sep > 1e-4)) continue;
    const oppBox = facePlaneBox2D(targetBrep, f, g.o, xAxis, yAxis);
    const overlap = topBox && oppBox ? boxOverlapArea(topBox, oppBox) : 0;
    if (overlap > 1e-6) {
      candidates.push({ face: f, sep, overlap });
    }
  }

  if (!candidates.length) {
    fail('CAPABILITY', `[NO_OPPOSING_SKIN] could not find a parallel opposing skin face behind ${faceName}; pick a planar skin face of a uniform-thickness plate`);
  }

  let chosen = candidates[0];
  if (thickness !== undefined) {
    const tol = Math.max(1e-2, 1e-3 * thickness);
    const matched = candidates
      .filter(c => Math.abs(c.sep - thickness) <= tol)
      .sort((a, b) => b.overlap - a.overlap)[0];
    if (!matched) {
      candidates.sort((a, b) => a.sep - b.sep || b.overlap - a.overlap);
      fail(
        'PARAMETER',
        `[THICKNESS_MISMATCH] requested thickness ${thickness} mm does not match the detected plate thickness of ${+candidates[0].sep.toFixed(4)} mm on ${faceName}`,
      );
    }
    chosen = matched;
  } else {
    candidates.sort((a, b) => a.sep - b.sep || b.overlap - a.overlap);
    chosen = candidates[0];
  }

  const detectedThickness = Math.round(chosen.sep * 1e6) / 1e6;
  const resolvedFixedFace = face.name ?? faceName;

  const applyDinRoll = input.din6935RollCorrection === true;

  // Preserve distinct per-bend inner radii when re-converting an existing sheet-metal body,
  // or recognize coaxial cylindrical bends directly from the solid B-rep geometry (#30717).
  let bends: readonly SheetBendReport[];
  if (existingSheet && existingSheet.bends.length > 0) {
    bends = existingSheet.bends.map(b => {
      const angleRad = (b.angle * Math.PI) / 180;
      const classification = classifyBendDin6935(b.radius, detectedThickness, rollThreshold);
      const k = applyDinRoll && classification === 'roll'
        ? { kFactor: 0.5 as number }
        : resolveBendRule(rules, detectedThickness, b.radius, angleRad, fail);
      const { table: _droppedTable, ...base } = b;
      void _droppedTable;
      return {
        ...base,
        angleDeg: b.angle,
        includedAngleDeg: round6(180 - b.angle),
        classification,
        allowance: bendAllowance(angleRad, b.radius, detectedThickness, k.kFactor),
        setback: outsideSetback(angleRad, b.radius, detectedThickness),
        deduction: bendDeduction(angleRad, b.radius, detectedThickness, k.kFactor),
        kFactor: k.kFactor,
        ...(k.table ? { table: k.table } : {}),
      };
    });
  } else {
    bends = recognizeSheetBends(targetBrep, detectedThickness, rules, fail, {
      din6935RollCorrection: applyDinRoll,
      rollRatioThreshold: rollThreshold,
    });
  }

  const sheet: SheetReport = {
    thickness: detectedThickness,
    bendRadius,
    ...rules,
    ...(input.unfoldMethod !== undefined ? { unfoldMethod: input.unfoldMethod } : {}),
    ...(input.bendDeduction90 !== undefined ? { bendDeduction90: input.bendDeduction90 } : {}),
    ...(input.bendAllowance90 !== undefined ? { bendAllowance90: input.bendAllowance90 } : {}),
    ...(applyDinRoll ? { din6935RollCorrection: true, din6935RollThreshold: rollThreshold } : {}),
    fixedFace: resolvedFixedFace,
    bends,
    ...(existingSheet?.curvedBends ? { curvedBends: existingSheet.curvedBends } : {}),
    ...(existingSheet?.forms ? { forms: existingSheet.forms } : {}),
    ...(existingSheet?.perforations ? { perforations: existingSheet.perforations } : {}),
  };
  return { sheet, detectedThickness };
}

/**
 * Inspect a solid B-Rep (shelled part, bent solid, or STEP import) before sheet-metal recognition (#3868):
 * detects wall thickness from `faceName` (or the largest planar face), verifies uniform thickness across
 * all planar skin pairs and coaxial cylindrical bend pairs, surfaces any conflicting thicknesses, and
 * reports measured bend radii with DIN 6935 `'bend'` / `'roll'` classification.
 */
export function measureSheetBody(
  brep: Brep,
  options: { readonly faceName?: string; readonly rollRatioThreshold?: number } = {},
): SheetBodyMeasurement {
  const rollThreshold = options.rollRatioThreshold ?? DIN_6935_ROLL_RATIO_THRESHOLD;
  if (!Number.isFinite(rollThreshold) || !(rollThreshold > 0)) {
    throw new RangeError(`rollRatioThreshold (${rollThreshold}) must be finite and positive`);
  }
  if (brep.bodies.length !== 1) {
    return {
      uniform: false,
      thickness: null,
      conflictingThicknesses: [],
      fixedFace: options.faceName ?? '',
      oppositeFace: null,
      bendRadii: [],
      bends: [],
      rollRatioThreshold: rollThreshold,
      reason: `sheet recognition requires a single solid body (got ${brep.bodies.length})`,
      suggestedRule: null,
    };
  }
  if (brep.faces.some(f => f.surface.kind === 'facets')) {
    return {
      uniform: false,
      thickness: null,
      conflictingThicknesses: [],
      fixedFace: options.faceName ?? '',
      oppositeFace: null,
      bendRadii: [],
      bends: [],
      rollRatioThreshold: rollThreshold,
      reason: 'faceted mesh faces cannot be recognized as exact analytic sheet metal',
      suggestedRule: null,
    };
  }

  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const vertexById = new Map(brep.vertices.map(v => [v.id, v.point]));
  const faceById = new Map(brep.faces.map(f => [f.id, f]));
  const geoById = new Map(brep.faces.map(f => [f.id, faceGeometry(f)]));
  const edgeToFaces = new Map<string, BrepFace[]>();

  for (const face of brep.faces) {
    for (const loopId of face.loops) {
      const loop = loopById.get(loopId);
      if (!loop) continue;
      for (const coedgeId of loop.coedges) {
        const coedge = coedgeById.get(coedgeId);
        if (!coedge) continue;
        let list = edgeToFaces.get(coedge.edge);
        if (!list) {
          list = [];
          edgeToFaces.set(coedge.edge, list);
        }
        if (!list.includes(face)) list.push(face);
      }
    }
  }

  const planeBasis = (n: Point): readonly [Point, Point] => {
    const seed: Point = Math.abs(n[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
    const xAxis = unit(sub(seed, scale(n, dot(seed, n))));
    return [xAxis, unit(cross(n, xAxis))];
  };

  const planarBoxArea = (face: BrepFace): number => {
    const g = geoById.get(face.id);
    if (!g || g.kind !== 'plane') return 0;
    const [xAxis, yAxis] = planeBasis(unit(g.n));
    const b = facePlaneBox2D(brep, face, g.o, xAxis, yAxis);
    return b ? Math.max(0, (b.maxU - b.minU) * (b.maxV - b.minV)) : 0;
  };

  // Helper: find opposing anti-parallel overlapping planar faces behind planar face `f`.
  const opposingPlanesOf = (f: BrepFace) => {
    const fg = geoById.get(f.id);
    if (!fg || fg.kind !== 'plane') return [];
    const n = unit(fg.n);
    const [xAxis, yAxis] = planeBasis(n);
    const fBox = facePlaneBox2D(brep, f, fg.o, xAxis, yAxis);
    if (!fBox) return [];
    const out: { readonly face: BrepFace; readonly sep: number; readonly overlap: number; readonly box: { minU: number; maxU: number; minV: number; maxV: number } }[] = [];
    for (const o of brep.faces) {
      if (o.id === f.id) continue;
      const og = geoById.get(o.id);
      if (!og || og.kind !== 'plane') continue;
      if (dot(unit(og.n), n) > -0.9995) continue;
      const sep = dot(sub(fg.o, og.o), n);
      if (!(sep > 1e-4)) continue;
      const oBox = facePlaneBox2D(brep, o, fg.o, xAxis, yAxis);
      if (!oBox) continue;
      const overlap = boxOverlapArea(fBox, oBox);
      if (overlap > 1e-6) {
        out.push({ face: o, sep, overlap, box: oBox });
      }
    }
    return out;
  };

  let refFace: BrepFace | undefined;
  if (options.faceName !== undefined) {
    const matches = brep.faces.filter(f => f.name === options.faceName || baseName(f.name ?? f.id) === options.faceName);
    if (!matches.length) {
      return {
        uniform: false,
        thickness: null,
        conflictingThicknesses: [],
        fixedFace: options.faceName,
        oppositeFace: null,
        bendRadii: [],
        bends: [],
        rollRatioThreshold: rollThreshold,
        reason: `no face named ${options.faceName}`,
        suggestedRule: null,
      };
    }
    if (matches.length > 1) {
      return {
        uniform: false,
        thickness: null,
        conflictingThicknesses: [],
        fixedFace: options.faceName,
        oppositeFace: null,
        bendRadii: [],
        bends: [],
        rollRatioThreshold: rollThreshold,
        reason: `face name ${options.faceName} is ambiguous (${matches.length} pieces)`,
        suggestedRule: null,
      };
    }
    refFace = matches[0];
    const rg = geoById.get(refFace.id);
    if (!rg || rg.kind !== 'plane') {
      return {
        uniform: false,
        thickness: null,
        conflictingThicknesses: [],
        fixedFace: refFace.name ?? refFace.id,
        oppositeFace: null,
        bendRadii: [],
        bends: [],
        rollRatioThreshold: rollThreshold,
        reason: `selected face ${options.faceName} must be planar to recognize sheet metal`,
        suggestedRule: null,
      };
    }
  } else {
    // Auto-select the largest planar skin face among those with the thinnest opposing separation
    // (prevents picking an extruded contour's wide side profile cap whose separation is the sheet width, not thickness).
    const planarCandidates: { readonly face: BrepFace; readonly minSep: number; readonly area: number }[] = [];
    for (const f of brep.faces) {
      if (geoById.get(f.id)?.kind !== 'plane') continue;
      const opps = opposingPlanesOf(f).sort((a, b) => a.sep - b.sep);
      if (opps.length > 0) {
        planarCandidates.push({ face: f, minSep: opps[0].sep, area: planarBoxArea(f) });
      }
    }
    if (planarCandidates.length > 0) {
      const globalMinSep = Math.min(...planarCandidates.map(c => c.minSep));
      const sepTol = Math.max(1e-2, 5e-2 * globalMinSep);
      const skinCandidates = planarCandidates
        .filter(c => c.minSep <= globalMinSep + sepTol)
        .sort((a, b) => b.area - a.area || a.face.id.localeCompare(b.face.id));
      refFace = skinCandidates[0].face;
    } else {
      let bestArea = -1;
      for (const f of brep.faces) {
        if (geoById.get(f.id)?.kind !== 'plane') continue;
        const a = planarBoxArea(f);
        if (a > bestArea + 1e-9 || (Math.abs(a - bestArea) <= 1e-9 && refFace && f.id < refFace.id)) {
          bestArea = a;
          refFace = f;
        }
      }
    }
    if (!refFace) {
      return {
        uniform: false,
        thickness: null,
        conflictingThicknesses: [],
        fixedFace: '',
        oppositeFace: null,
        bendRadii: [],
        bends: [],
        rollRatioThreshold: rollThreshold,
        reason: 'body has no planar skin face to recognize as sheet metal',
        suggestedRule: null,
      };
    }
  }

  const refName = refFace.name ?? refFace.id;
  const refGeom = geoById.get(refFace.id)!;
  if (refGeom.kind !== 'plane') {
    return {
      uniform: false,
      thickness: null,
      conflictingThicknesses: [],
      fixedFace: refName,
      oppositeFace: null,
      bendRadii: [],
      bends: [],
      rollRatioThreshold: rollThreshold,
      reason: `selected face ${refName} is not planar`,
      suggestedRule: null,
    };
  }

  const refOpps = opposingPlanesOf(refFace).sort((a, b) => a.sep - b.sep || b.overlap - a.overlap);
  if (!refOpps.length) {
    return {
      uniform: false,
      thickness: null,
      conflictingThicknesses: [],
      fixedFace: refName,
      oppositeFace: null,
      bendRadii: [],
      bends: [],
      rollRatioThreshold: rollThreshold,
      reason: `could not find an opposing parallel skin face behind ${refName}`,
      suggestedRule: null,
    };
  }

  // Primary thickness: closest opposing face with substantial overlap (preferring smallest separation among overlapping pairs)
  const primaryOpp = refOpps[0];
  const T0 = round6(primaryOpp.sep);
  const tol = Math.max(1e-2, 2e-2 * T0);
  const distinctThicknesses: number[] = [];
  const addThickness = (val: number) => {
    const r = round6(val);
    if (!(r > 1e-4)) return;
    if (!distinctThicknesses.some(existing => Math.abs(existing - r) <= tol)) {
      distinctThicknesses.push(r);
    }
  };
  addThickness(T0);

  // Check if refFace itself directly faces multiple unshadowed opposing planes at differing thicknesses (e.g. bottom of a stepped plate)
  const acceptedRefBoxes = [primaryOpp.box];
  for (let i = 1; i < refOpps.length; i++) {
    const cand = refOpps[i];
    if (Math.abs(cand.sep - T0) <= tol) {
      acceptedRefBoxes.push(cand.box);
      continue;
    }
    const shadowed = acceptedRefBoxes.some(ab => boxOverlapArea(ab, cand.box) > 0.5 * cand.overlap);
    if (shadowed) continue;
    // Also make sure `cand.face` isn't part of a distant flange whose own closest opposing face is at T0
    const candOwnOpps = opposingPlanesOf(cand.face).sort((a, b) => a.sep - b.sep);
    if (candOwnOpps.length > 0 && Math.abs(candOwnOpps[0].sep - cand.sep) <= tol) {
      addThickness(cand.sep);
      acceptedRefBoxes.push(cand.box);
    }
  }

  // Walk smooth skin graph starting from a seed face (planar <-> tangent cylinder <-> planar)
  const normalOnFaceAt = (face: BrepFace, pt: Point): Point | null => {
    const g = geoById.get(face.id);
    if (!g) return null;
    if (g.kind === 'plane') return unit(g.n);
    if (g.kind === 'cylinder') {
      const a = unit(g.a);
      const rel = sub(pt, g.c);
      const radial = sub(rel, scale(a, dot(rel, a)));
      const rl = len(radial);
      return rl > 1e-9 ? scale(radial, g.out / rl) : null;
    }
    return null;
  };

  const walkSmoothSkin = (seed: BrepFace): Set<string> => {
    const visited = new Set<string>([seed.id]);
    const queue: BrepFace[] = [seed];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const loopId of cur.loops) {
        const loop = loopById.get(loopId);
        if (!loop) continue;
        for (const coedgeId of loop.coedges) {
          const coedge = coedgeById.get(coedgeId);
          if (!coedge) continue;
          const edge = edgeById.get(coedge.edge);
          if (!edge || edge.vertices.length < 2) continue;
          const p0 = vertexById.get(edge.vertices[0]);
          const p1 = vertexById.get(edge.vertices[1]);
          if (!p0 || !p1) continue;
          const mid: Point = [0.5 * (p0[0] + p1[0]), 0.5 * (p0[1] + p1[1]), 0.5 * (p0[2] + p1[2])];
          const nCur = normalOnFaceAt(cur, mid);
          if (!nCur) continue;
          const adj = edgeToFaces.get(coedge.edge) ?? [];
          for (const other of adj) {
            if (other.id === cur.id || visited.has(other.id)) continue;
            const nOth = normalOnFaceAt(other, mid);
            if (!nOth) continue;
            if (dot(nCur, nOth) > 1 - 1e-3) {
              visited.add(other.id);
              queue.push(other);
            }
          }
        }
      }
    }
    return visited;
  };

  const skinA = walkSmoothSkin(refFace);
  const skinB = walkSmoothSkin(primaryOpp.face);

  // Measure every planar face in Skin A against its closest opposing planar face
  for (const fid of skinA) {
    const f = faceById.get(fid)!;
    if (geoById.get(fid)?.kind !== 'plane') continue;
    const opps = opposingPlanesOf(f).sort((a, b) => a.sep - b.sep);
    if (opps.length > 0) {
      addThickness(opps[0].sep);
      const boxes = [opps[0].box];
      for (let i = 1; i < opps.length; i++) {
        const cand = opps[i];
        if (Math.abs(cand.sep - opps[0].sep) <= tol) { boxes.push(cand.box); continue; }
        const shadowed = boxes.some(ab => boxOverlapArea(ab, cand.box) > 0.5 * cand.overlap);
        if (shadowed) continue;
        const candOwn = opposingPlanesOf(cand.face).sort((a, b) => a.sep - b.sep);
        if (candOwn.length > 0 && Math.abs(candOwn[0].sep - cand.sep) <= tol) {
          addThickness(cand.sep);
          boxes.push(cand.box);
        }
      }
    }
  }

  // Check coaxial cylindrical pairs across the body for radial thickness consistency & bend measurements
  interface CylRec {
    readonly face: BrepFace;
    readonly c: Point;
    readonly a: Point;
    readonly r: number;
    readonly out: 1 | -1;
    readonly sMin: number;
    readonly sMax: number;
    readonly pts: readonly Point[];
  }
  const cylInners: CylRec[] = [];
  const cylOuters: CylRec[] = [];
  for (const face of brep.faces) {
    const g = geoById.get(face.id);
    if (!g || g.kind !== 'cylinder') continue;
    const a = unit(g.a);
    const pts = collectFaceVertices(brep, face, loopById, coedgeById, edgeById, vertexById);
    if (pts.length < 2) continue;
    let sMin = Infinity, sMax = -Infinity;
    for (const pt of pts) {
      const s = dot(sub(pt, g.c), a);
      if (s < sMin) sMin = s;
      if (s > sMax) sMax = s;
    }
    const rec: CylRec = { face, c: g.c, a, r: g.r, out: g.out, sMin, sMax, pts };
    if (g.out === -1) cylInners.push(rec);
    else cylOuters.push(rec);
  }
  const matchedOuters = new Set<string>();
  for (const inn of cylInners) {
    let best: { readonly out: CylRec; readonly gap: number } | null = null;
    for (const out of cylOuters) {
      if (matchedOuters.has(out.face.id)) continue;
      if (Math.abs(dot(inn.a, out.a)) < 0.9995) continue;
      const dc = sub(out.c, inn.c);
      const perp = sub(dc, scale(inn.a, dot(dc, inn.a)));
      if (len(perp) > Math.max(0.05, 0.05 * T0)) continue;
      const gap = out.r - inn.r;
      if (!(gap > 1e-4)) continue;
      let oMin = Infinity, oMax = -Infinity;
      for (const pt of out.pts) {
        const s = dot(sub(pt, inn.c), inn.a);
        if (s < oMin) oMin = s;
        if (s > oMax) oMax = s;
      }
      const overlap = Math.min(inn.sMax, oMax) - Math.max(inn.sMin, oMin);
      if (overlap / Math.min(Math.max(1e-6, inn.sMax - inn.sMin), Math.max(1e-6, oMax - oMin)) < 0.5) continue;
      if (!best || Math.abs(gap - T0) < Math.abs(best.gap - T0)) {
        best = { out, gap };
      }
    }
    if (best) {
      matchedOuters.add(best.out.face.id);
      addThickness(best.gap);
    }
  }

  // Inspect remaining faces (not in Skin A or Skin B):
  // - Any face parallel to a skin plane (stepped plate / boss top / pocket floor) checks its opposing distance.
  // - Any non-edge-rim wall (doesn't touch BOTH Skin A and Skin B across perpendicular edges — e.g. shell inner walls)
  //   checks its opposing wall thickness so non-uniform shelled boxes (e.g. 3mm floor + 2mm walls) are caught cleanly!
  const skinNormals: Point[] = [];
  for (const fid of [...skinA, ...skinB]) {
    const g = geoById.get(fid);
    if (g?.kind === 'plane') skinNormals.push(unit(g.n));
  }
  const touchesSkinSet = (face: BrepFace, skinSet: ReadonlySet<string>): boolean => {
    for (const loopId of face.loops) {
      const loop = loopById.get(loopId);
      if (!loop) continue;
      for (const coedgeId of loop.coedges) {
        const coedge = coedgeById.get(coedgeId);
        if (!coedge) continue;
        const adj = edgeToFaces.get(coedge.edge) ?? [];
        if (adj.some(o => o.id !== face.id && skinSet.has(o.id))) return true;
      }
    }
    return false;
  };

  const isWallEndRim = (face: BrepFace, faceNormal: Point): boolean => {
    // A thin wall end-rim (e.g. the 2 mm top opening rim of a uniform 2 mm shelled box) is adjacent to
    // pairs of opposing perpendicular wall faces separated by T0; bosses and stepped plates are not.
    const adjPlanes: { readonly o: Point; readonly n: Point }[] = [];
    const seen = new Set<string>();
    for (const loopId of face.loops) {
      const loop = loopById.get(loopId);
      if (!loop) continue;
      for (const coedgeId of loop.coedges) {
        const coedge = coedgeById.get(coedgeId);
        if (!coedge) continue;
        for (const other of edgeToFaces.get(coedge.edge) ?? []) {
          if (other.id === face.id || seen.has(other.id)) continue;
          seen.add(other.id);
          const og = geoById.get(other.id);
          if (!og || og.kind !== 'plane') continue;
          const on = unit(og.n);
          if (Math.abs(dot(on, faceNormal)) <= 1e-3) {
            adjPlanes.push({ o: og.o, n: on });
          }
        }
      }
    }
    for (let i = 0; i < adjPlanes.length; i++) {
      for (let j = i + 1; j < adjPlanes.length; j++) {
        if (dot(adjPlanes[i].n, adjPlanes[j].n) < -0.9995) {
          const sep = Math.abs(dot(sub(adjPlanes[i].o, adjPlanes[j].o), adjPlanes[i].n));
          if (Math.abs(sep - T0) <= tol) return true;
        }
      }
    }
    return false;
  };

  for (const face of brep.faces) {
    if (skinA.has(face.id) || skinB.has(face.id)) continue;
    const g = geoById.get(face.id);
    if (!g || g.kind !== 'plane') continue;
    const fn = unit(g.n);
    const parallelToSkin = skinNormals.some(sn => Math.abs(dot(fn, sn)) > 0.9995);
    if (parallelToSkin) {
      if (isWallEndRim(face, fn)) continue;
      const opps = opposingPlanesOf(face).sort((a, b) => a.sep - b.sep);
      if (opps.length > 0) addThickness(opps[0].sep);
      continue;
    }
    // Check non-rim planar wall (e.g. vertical walls of a shelled box that touch only one of Skin A / Skin B)
    const tA = touchesSkinSet(face, skinA);
    const tB = touchesSkinSet(face, skinB);
    if (!(tA && tB)) {
      const opps = opposingPlanesOf(face).sort((a, b) => a.sep - b.sep);
      if (opps.length > 0) {
        // Distinguish a thin shell wall pair (inner <-> outer wall) from the full box width across a cavity:
        // a shell wall's opposing face is adjacent to the opposite skin or closer than half the face's own span.
        const [xAxis, yAxis] = planeBasis(fn);
        const fBox = facePlaneBox2D(brep, face, g.o, xAxis, yAxis);
        const minSpan = fBox ? Math.min(fBox.maxU - fBox.minU, fBox.maxV - fBox.minV) : Infinity;
        if (opps[0].sep < minSpan - tol || Math.abs(opps[0].sep - T0) <= tol) {
          addThickness(opps[0].sep);
        }
      }
    }
  }

  distinctThicknesses.sort((a, b) => a - b);
  const conflictingThicknesses = distinctThicknesses.length > 1 ? distinctThicknesses : [];

  // Measure bends with DIN 6935 classification (using dummy K=0.5 only to measure geometry & radii)
  const rawBends = recognizeSheetBends(brep, T0, { kFactor: 0.5 }, undefined, {
    din6935RollCorrection: true,
    rollRatioThreshold: rollThreshold,
  });
  const bends: MeasuredSheetBend[] = rawBends.map(b => {
    const ratio = round6(b.radius / T0);
    const classification = classifyBendDin6935(b.radius, T0, rollThreshold);
    return {
      inner: b.inner,
      outer: b.outer,
      radius: b.radius,
      radialThickness: T0,
      angleDeg: b.angle,
      includedAngleDeg: round6(180 - b.angle),
      classification,
      din6935Ratio: ratio,
    };
  });
  const bendRadii = [...new Set(bends.map(b => b.radius))].sort((a, b) => a - b);

  // Additional volume sanity guard when solid has 0 bends and no conflicting planar thicknesses yet:
  // catches non-uniform pockets/bevels that didn't produce a parallel opposing plane pair.
  let reason: string | undefined;
  if (conflictingThicknesses.length > 0) {
    reason = `non-uniform wall thickness detected (${conflictingThicknesses.map(x => `${+x.toFixed(4)} mm`).join(' vs ')})`;
  } else if (brep.faces.some(f => {
    const fg = geoById.get(f.id);
    return fg?.kind !== 'plane' && fg?.kind !== 'cylinder';
  })) {
    // Non-planar, non-cylindrical faces (e.g. cone/torus/tapered draft) -> check volume consistency
    const vol = brepMassProperties(brep, 1).volume;
    if (!(vol > 0)) reason = 'degenerate solid volume';
  }

  const uniform = conflictingThicknesses.length === 0 && reason === undefined;
  const primaryBendRadius = bendRadii.length > 0 ? bendRadii[0] : T0;
  return {
    uniform,
    thickness: T0,
    conflictingThicknesses,
    fixedFace: refName,
    oppositeFace: primaryOpp.face.name ?? primaryOpp.face.id,
    bendRadii,
    bends,
    rollRatioThreshold: rollThreshold,
    ...(reason ? { reason } : {}),
    suggestedRule: uniform
      ? {
          thickness: T0,
          bendRadius: primaryBendRadius,
          kFactor: 0.44,
          din6935RollCorrection: true,
          rollRatioThreshold: rollThreshold,
        }
      : null,
  };
}

/**
 * Automatically recognize a uniform-thickness shell or imported STEP solid into a Sheet Metal body (#3868):
 * - Auto-pairs opposing skin faces & coaxial cylindrical bends
 * - Rejects non-uniform thickness bodies explicitly with `[NON_UNIFORM_THICKNESS]` listing conflicting thicknesses
 * - Applies DIN 6935 neutral-axis classification (`R/T < 5` -> Bend with K-factor, `R/T >= 5` -> Roll with K = 0.5)
 * - Supports `newRule` automatic rule generation from measured thickness and bend radius
 */
export function buildSheetRecognize(input: SheetRecognizeInput): SheetRecognizeResult {
  const { targetBrep, existingSheet, faceName, thickness, fail } = input;
  if (thickness !== undefined && (typeof thickness !== 'number' || !Number.isFinite(thickness) || !(thickness > 0))) {
    return fail('PARAMETER', `thickness must be a finite positive number (got ${String(thickness)})`);
  }
  const newRuleObj = typeof input.newRule === 'object' && input.newRule !== null ? input.newRule : undefined;
  const generateRule = input.newRule === true || newRuleObj !== undefined;
  if ((input.rules !== undefined || input.pressBrake !== undefined) && generateRule) {
    return fail('PARAMETER', 'give sheet-recognize either top-level unfold rules (rules/pressBrake) OR newRule (not both)');
  }
  const newRuleRefAlias = newRuleObj as (SheetRecognizeNewRuleSpec & { readonly referenceAngle?: number }) | undefined;
  if (
    newRuleRefAlias?.referenceAngle !== undefined
    && (typeof newRuleRefAlias.referenceAngle !== 'number' || !Number.isFinite(newRuleRefAlias.referenceAngle))
  ) {
    return fail('PARAMETER', `newRule.referenceAngle must be a finite number (got ${String(newRuleRefAlias.referenceAngle)})`);
  }
  if (
    newRuleRefAlias?.referenceAngleDeg !== undefined
    && (typeof newRuleRefAlias.referenceAngleDeg !== 'number' || !Number.isFinite(newRuleRefAlias.referenceAngleDeg))
  ) {
    return fail('PARAMETER', `newRule.referenceAngleDeg must be a finite number (got ${String(newRuleRefAlias.referenceAngleDeg)})`);
  }
  if (
    newRuleRefAlias?.referenceAngle !== undefined
    && newRuleRefAlias.referenceAngleDeg !== undefined
    && Math.abs(newRuleRefAlias.referenceAngle - newRuleRefAlias.referenceAngleDeg) > 1e-9
  ) {
    return fail('PARAMETER', 'newRule.referenceAngle and newRule.referenceAngleDeg conflict');
  }
  const normalizedNewRuleObj: SheetRecognizeNewRuleSpec | undefined = newRuleObj
    ? {
        ...newRuleObj,
        ...(newRuleObj.referenceAngleDeg === undefined && newRuleRefAlias?.referenceAngle !== undefined
          ? { referenceAngleDeg: newRuleRefAlias.referenceAngle }
          : {}),
      }
    : undefined;
  const rollThreshold = normalizedNewRuleObj?.rollRatioThreshold ?? input.rollRatioThreshold ?? DIN_6935_ROLL_RATIO_THRESHOLD;
  if (typeof rollThreshold !== 'number' || !Number.isFinite(rollThreshold) || !(rollThreshold > 0)) {
    return fail('PARAMETER', `rollRatioThreshold (${String(rollThreshold)}) must be finite and positive`);
  }
  const din6935RollCorrection = input.din6935RollCorrection ?? true;

  const measurement = measureSheetBody(targetBrep, {
    ...(faceName !== undefined ? { faceName } : {}),
    rollRatioThreshold: rollThreshold,
  });

  if (measurement.conflictingThicknesses.length > 0) {
    return fail(
      'GEOMETRY',
      `[NON_UNIFORM_THICKNESS] body does not have uniform sheet thickness: conflicting thicknesses ${measurement.conflictingThicknesses.map(x => `${+x.toFixed(4)} mm`).join(' vs ')}`,
    );
  }
  if (!measurement.uniform || measurement.thickness === null) {
    const msg = measurement.reason ?? 'could not recognize uniform-thickness sheet metal body';
    if (msg.startsWith('no face named') || msg.includes('is ambiguous')) {
      return fail('REFERENCE', msg);
    }
    if (msg.includes('must be planar') || msg.includes('not planar')) {
      return fail('GEOMETRY', `[SHEET_CONVERT_FACE] ${msg}`);
    }
    return fail('CAPABILITY', `[NO_OPPOSING_SKIN] ${msg}`);
  }

  const detectedThickness = measurement.thickness;
  if (thickness !== undefined) {
    const tol = Math.max(1e-2, 1e-3 * thickness);
    if (Math.abs(detectedThickness - thickness) > tol) {
      fail(
        'PARAMETER',
        `[THICKNESS_MISMATCH] requested thickness ${thickness} mm does not match detected thickness ${+detectedThickness.toFixed(4)} mm on ${measurement.fixedFace}`,
      );
    }
  }

  const resolvedBendRadius =
    normalizedNewRuleObj?.bendRadius
    ?? input.bendRadius
    ?? (measurement.bendRadii.length > 0 ? measurement.bendRadii[0] : detectedThickness);
  if (!Number.isFinite(resolvedBendRadius) || !(resolvedBendRadius > 0)) {
    fail('PARAMETER', `bendRadius must be finite and positive (got ${resolvedBendRadius})`);
  }

  let rules: { readonly kFactor: number } | { readonly bendTable: BendTable };
  let unfoldMethod: SheetUnfoldMethod | undefined;
  let bendDeduction90: number | undefined;
  let bendAllowance90: number | undefined;

  const pbSpec: PressBrakeUnfoldSpec | undefined = normalizedNewRuleObj && (
    normalizedNewRuleObj.unfoldMethod !== undefined
    || normalizedNewRuleObj.bendDeduction !== undefined
    || normalizedNewRuleObj.bendAllowance !== undefined
    || normalizedNewRuleObj.kFactor !== undefined
    || normalizedNewRuleObj.referenceAngleDeg !== undefined
  )
    ? normalizedNewRuleObj
    : input.pressBrake;

  if (input.rules) {
    rules = input.rules;
    if ('kFactor' in rules) unfoldMethod = 'k_factor';
  } else if (pbSpec) {
    let resolved: ReturnType<typeof resolvePressBrakeUnfoldRule>;
    try {
      resolved = resolvePressBrakeUnfoldRule(pbSpec, detectedThickness, resolvedBendRadius);
    } catch (cause) {
      if (isSheetMetalError(cause)) fail(cause.code, cause.message);
      throw cause;
    }
    rules = { kFactor: resolved.kFactor };
    unfoldMethod = resolved.unfoldMethod;
    if (resolved.unfoldMethod === 'deduction') {
      bendDeduction90 = bendDeduction(Math.PI / 2, resolvedBendRadius, detectedThickness, resolved.kFactor);
    }
    if (resolved.unfoldMethod === 'allowance') {
      bendAllowance90 = bendAllowance(Math.PI / 2, resolvedBendRadius, detectedThickness, resolved.kFactor);
    }
  } else if (generateRule) {
    rules = { kFactor: 0.44 };
    unfoldMethod = 'k_factor';
  } else {
    return fail('PARAMETER', 'give sheet-recognize a kFactor, bendTable, unfoldMethod (deduction/allowance), or newRule: true');
  }

  const converted = buildSheetConvert({
    targetBrep,
    existingSheet,
    faceName: measurement.fixedFace,
    thickness: detectedThickness,
    bendRadius: resolvedBendRadius,
    rules,
    ...(unfoldMethod !== undefined ? { unfoldMethod } : {}),
    ...(bendDeduction90 !== undefined ? { bendDeduction90 } : {}),
    ...(bendAllowance90 !== undefined ? { bendAllowance90 } : {}),
    din6935RollCorrection,
    rollRatioThreshold: rollThreshold,
    fail,
  });

  return {
    sheet: converted.sheet,
    detectedThickness: converted.detectedThickness,
    measurement,
    generatedRule: generateRule,
  };
}
