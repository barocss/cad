import { faceGeometry } from '@barocss/cad/internal/part-kernel';
import type { Brep, BrepFace } from '@barocss/cad/internal/part-kernel';
import { cross, dot, scale, sub, unit } from '@barocss/cad/internal/part-kernel';
import type { Point } from '@barocss/cad/internal/part-kernel';
import type { BendTable, SheetReport } from './sheet-metal.js';

const baseName = (s: string): string => s.split('/')[0];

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

/**
 * Convert a solid with parallel planar skin faces into a Sheet Metal body (#2612).
 * Auto-detects the plate thickness from the opposing parallel skin face when `thickness` is omitted,
 * or verifies that an opposing parallel skin face exists at the requested thickness.
 */
export function buildSheetConvert(input: SheetConvertInput): SheetConvertResult {
  const { targetBrep, existingSheet, faceName, thickness, bendRadius, rules, fail } = input;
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
  const sheet: SheetReport = {
    thickness: detectedThickness,
    bendRadius,
    ...rules,
    fixedFace: resolvedFixedFace,
    bends: existingSheet?.bends ?? [],
    ...(existingSheet?.curvedBends ? { curvedBends: existingSheet.curvedBends } : {}),
    ...(existingSheet?.forms ? { forms: existingSheet.forms } : {}),
    ...(existingSheet?.perforations ? { perforations: existingSheet.perforations } : {}),
  };
  return { sheet, detectedThickness };
}
