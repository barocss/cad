import { faceGeometry } from '@barocss/cad/plugin';
import type { Brep, BrepFace } from '@barocss/cad/plugin';
import { cross, dot, len, scale, sub, unit } from '@barocss/cad/plugin';
import type { Point } from '@barocss/cad/plugin';
import {
  bendAllowance,
  bendDeduction,
  lookupBend,
  outsideSetback,
  type BendTable,
  type BendTableUse,
  type SheetBendReport,
  type SheetReport,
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
  readonly fail: (code: 'REFERENCE' | 'GEOMETRY' | 'PARAMETER' | 'CAPABILITY', msg: string) => never;
}

export interface SheetConvertResult {
  readonly sheet: SheetReport;
  readonly detectedThickness: number;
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
  if ('kFactor' in rules) {
    if (!Number.isFinite(rules.kFactor) || rules.kFactor < 0 || rules.kFactor > 1) {
      const msg = `[INVALID_K_FACTOR] kFactor (${rules.kFactor}) must be finite and in [0, 1]`;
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
): readonly SheetBendReport[] {
  validateBendRules(rules, fail);
  if (!Number.isFinite(thickness) || !(thickness > 0)) return [];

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
    const k = resolveBendRule(rules, thickness, measuredRadius, angleRad, fail);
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
      candidates.sort((a, b) => b.overlap - a.overlap || a.sep - b.sep);
      fail(
        'PARAMETER',
        `[THICKNESS_MISMATCH] requested thickness ${thickness} mm does not match the detected plate thickness of ${+candidates[0].sep.toFixed(4)} mm on ${faceName}`,
      );
    }
    chosen = matched;
  } else {
    candidates.sort((a, b) => b.overlap - a.overlap || a.sep - b.sep);
    chosen = candidates[0];
  }

  const detectedThickness = Math.round(chosen.sep * 1e6) / 1e6;
  const resolvedFixedFace = face.name ?? faceName;

  // Preserve distinct per-bend inner radii when re-converting an existing sheet-metal body,
  // or recognize coaxial cylindrical bends directly from the solid B-rep geometry (#30717).
  let bends: readonly SheetBendReport[];
  if (existingSheet && existingSheet.bends.length > 0) {
    bends = existingSheet.bends.map(b => {
      const angleRad = (b.angle * Math.PI) / 180;
      const k = resolveBendRule(rules, detectedThickness, b.radius, angleRad, fail);
      const { table: _droppedTable, ...base } = b;
      void _droppedTable;
      return {
        ...base,
        allowance: bendAllowance(angleRad, b.radius, detectedThickness, k.kFactor),
        setback: outsideSetback(angleRad, b.radius, detectedThickness),
        deduction: bendDeduction(angleRad, b.radius, detectedThickness, k.kFactor),
        kFactor: k.kFactor,
        ...(k.table ? { table: k.table } : {}),
      };
    });
  } else {
    bends = recognizeSheetBends(targetBrep, detectedThickness, rules, fail);
  }

  const sheet: SheetReport = {
    thickness: detectedThickness,
    bendRadius,
    ...rules,
    fixedFace: resolvedFixedFace,
    bends,
    ...(existingSheet?.curvedBends ? { curvedBends: existingSheet.curvedBends } : {}),
    ...(existingSheet?.forms ? { forms: existingSheet.forms } : {}),
    ...(existingSheet?.perforations ? { perforations: existingSheet.perforations } : {}),
  };
  return { sheet, detectedThickness };
}
