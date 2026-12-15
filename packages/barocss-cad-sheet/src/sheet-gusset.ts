import { faceGeometry } from '@barocss/cad/plugin';
import type { Brep, BrepFace } from '@barocss/cad/plugin';
import { add, cross, dot, len, scale, sub, unit } from '@barocss/cad/plugin';
import type { Point } from '@barocss/cad/plugin';
import type { SheetBendReport, SheetReport } from './sheet-metal.js';
import type { XY } from '@barocss/cad/plugin';

const baseName = (s: string): string => s.split('/')[0];

export type SheetGussetProfile = 'triangular' | 'flat';

export interface SheetGussetPrismPlan {
  readonly frameOrigin: Point;
  readonly uAxis: Point;
  readonly vAxis: Point;
  readonly axisDir: Point;
  readonly width: number;
  readonly outerPolygon: readonly XY[];
  readonly cavityWidth: number;
  readonly cavityPolygon: readonly XY[] | null;
  readonly stations: readonly number[];
  readonly bendName: string;
}

export interface SheetGussetPlanInput {
  readonly targetBrep: Brep;
  readonly targetSheet: SheetReport;
  readonly faceName: string;
  readonly width: number;
  readonly leg1: number;
  readonly leg2: number;
  readonly profile: SheetGussetProfile;
  readonly stamped: boolean;
  readonly count: number;
  readonly spacing: number;
  readonly offset: number;
  readonly fail: (code: 'REFERENCE' | 'GEOMETRY' | 'PARAMETER' | 'CAPABILITY', msg: string) => never;
}

function collectFaceVertexPoints(brep: Brep, face: BrepFace): Point[] {
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const vertexById = new Map(brep.vertices.map(v => [v.id, v.point]));
  const seen = new Set<string>();
  const pts: Point[] = [];
  for (const loopId of face.loops) {
    const loop = loopById.get(loopId);
    if (!loop) continue;
    for (const coedgeId of loop.coedges) {
      const ce = coedgeById.get(coedgeId);
      const edge = ce ? edgeById.get(ce.edge) : undefined;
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

function faceEdgeIdSet(brep: Brep, face: BrepFace): Set<string> {
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const ids = new Set<string>();
  for (const loopId of face.loops) {
    const loop = loopById.get(loopId);
    if (!loop) continue;
    for (const coedgeId of loop.coedges) {
      const ce = coedgeById.get(coedgeId);
      if (ce) ids.add(ce.edge);
    }
  }
  return ids;
}

function polygonSignedArea2D(pts: readonly XY[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    a += x0 * y1 - x1 * y0;
  }
  return a / 2;
}

function ensureCCW(pts: readonly XY[]): XY[] {
  const out = pts.map(([x, y]): XY => [x, y]);
  if (polygonSignedArea2D(out) < 0) out.reverse();
  return out;
}

/**
 * Plans exact 3D placement and 2D cross-section polygons (solid rib + optional stamped outer pocket)
 * for one or more sheet-metal bend gussets across a cylindrical bend (#2652).
 */
export function planSheetGusset(input: SheetGussetPlanInput): SheetGussetPrismPlan {
  const { targetBrep, targetSheet, faceName, width, leg1, leg2, profile, stamped, count, spacing, offset, fail } = input;
  const T = targetSheet.thickness;

  const bend: SheetBendReport | undefined = targetSheet.bends.find(
    b => b.inner === faceName || b.outer === faceName || baseName(b.inner) === faceName || baseName(b.outer) === faceName,
  );
  if (!bend) {
    return fail('REFERENCE', `[GUSSET_BEND_FACE] face ${faceName} is not a cylindrical bend face of this sheet-metal body`);
  }

  const innerFace = targetBrep.faces.find(f => f.name === bend.inner || baseName(f.name ?? f.id) === baseName(bend.inner));
  if (!innerFace) {
    return fail('REFERENCE', `[GUSSET_BEND_FACE] could not locate inner bend face ${bend.inner}`);
  }

  const axisOrigin = bend.axis.origin;
  const axisDir = unit(bend.axis.direction);
  const innerPts = collectFaceVertexPoints(targetBrep, innerFace);
  if (innerPts.length < 2) {
    return fail('GEOMETRY', `inner bend face ${bend.inner} has insufficient vertices`);
  }

  let sMin = Infinity, sMax = -Infinity;
  for (const pt of innerPts) {
    const s = dot(sub(pt, axisOrigin), axisDir);
    if (s < sMin) sMin = s;
    if (s > sMax) sMax = s;
  }
  const bendSpan = sMax - sMin;
  if (!Number.isFinite(T) || !(T > 0)) return fail('PARAMETER', 'sheet thickness must be finite and positive');
  if (profile !== 'triangular' && profile !== 'flat') {
    return fail('PARAMETER', `gusset profile must be triangular or flat (got "${String(profile)}")`);
  }
  if (!Number.isFinite(width) || !(width > 0.5)) return fail('PARAMETER', 'gusset width must be finite and above 0.5 mm');
  if (!Number.isFinite(leg1) || !Number.isFinite(leg2) || !(leg1 > 0.5 && leg2 > 0.5)) {
    return fail('PARAMETER', 'gusset leg lengths must be finite and above 0.5 mm');
  }
  if (!Number.isFinite(count) || !(count >= 1)) return fail('PARAMETER', 'gusset count must be finite and at least 1');
  if (!Number.isFinite(offset)) return fail('PARAMETER', 'gusset offset must be finite');

  const nCount = Math.max(1, Math.min(8, Math.round(count)));
  if (nCount > 1 && (!Number.isFinite(spacing) || !(spacing > width))) {
    return fail('PARAMETER', `gusset spacing (${spacing} mm) must be finite and exceed width (${width} mm)`);
  }
  const totalSpan = nCount > 1 ? (nCount - 1) * spacing + width : width;
  if (totalSpan >= bendSpan - 0.2) {
    return fail('PARAMETER', `[GUSSET_FIT] gusset span (${+totalSpan.toFixed(2)} mm) exceeds bend width (${+bendSpan.toFixed(2)} mm)`);
  }
  const sMid = (sMin + sMax) / 2 + offset;
  const stations: number[] = [];
  for (let i = 0; i < nCount; i++) {
    const s = nCount === 1 ? sMid : sMid + (i - (nCount - 1) / 2) * spacing;
    if (s - width / 2 <= sMin + 0.1 || s + width / 2 >= sMax - 0.1) {
      return fail('PARAMETER', `[GUSSET_FIT] gusset at offset ${+offset.toFixed(2)} mm extends past the bend edge`);
    }
    stations.push(s);
  }

  // Find the two planar inner-skin faces sharing edges with the inner bend cylinder.
  const innerEdges = faceEdgeIdSet(targetBrep, innerFace);
  const adjacentSkins: { face: BrepFace; n: Point; o: Point }[] = [];
  for (const f of targetBrep.faces) {
    if (f.id === innerFace.id) continue;
    const g = faceGeometry(f);
    if (g.kind !== 'plane') continue;
    if (Math.abs(dot(unit(g.n), axisDir)) > 0.05) continue;
    const fEdges = faceEdgeIdSet(targetBrep, f);
    let shares = false;
    for (const eid of fEdges) {
      if (innerEdges.has(eid)) { shares = true; break; }
    }
    if (shares) {
      adjacentSkins.push({ face: f, n: unit(g.n), o: g.o });
    }
  }
  if (adjacentSkins.length < 2) {
    return fail('GEOMETRY', `could not find two planar leg faces adjacent to bend ${bend.name}`);
  }

  // Pick the pair with distinct normals (two distinct legs of the bend).
  let skinA = adjacentSkins[0];
  let skinB = adjacentSkins.find(s => dot(s.n, skinA.n) < 0.99);
  if (!skinB) {
    return fail('GEOMETRY', `adjacent faces of bend ${bend.name} are coplanar`);
  }

  const nA = skinA.n;
  const nB = skinB.n;
  const bisectorRaw = add(nA, nB);
  if (len(bisectorRaw) < 1e-4) {
    return fail('CAPABILITY', `[GUSSET_ANGLE] cannot place a gusset across a 180° fold (${bend.name})`);
  }
  const uAxis = unit(bisectorRaw);
  const vAxis = unit(cross(axisDir, uAxis));

  // Ensure skinA sits on the -v side and skinB on the +v side for clean canonical ordering.
  if (dot(nA, vAxis) < dot(nB, vAxis)) {
    const tmp = skinA; skinA = skinB; skinB = tmp;
  }
  const na = skinA.n;
  const nb = skinB.n;

  // Tangent directions pointing away from the bend along leg A and leg B.
  let tA = unit(cross(na, axisDir));
  if (dot(tA, nb) < 0) tA = scale(tA, -1);
  let tB = unit(cross(nb, axisDir));
  if (dot(tB, na) < 0) tB = scale(tB, -1);

  const rIn = bend.radius;
  const frameOrigin = add(axisOrigin, scale(axisDir, 0));
  const toUV = (p: Point): XY => {
    const d = sub(p, frameOrigin);
    return [dot(d, uAxis), dot(d, vAxis)];
  };

  // Exact tangent points on the inner skin planes (signed distance from cylinder axis to each plane).
  const distA = dot(sub(skinA.o, frameOrigin), na);
  const distB = dot(sub(skinB.o, frameOrigin), nb);
  const pTanA = add(frameOrigin, scale(na, distA));
  const pTanB = add(frameOrigin, scale(nb, distB));

  // Inner foot points along each leg.
  const aIn = add(pTanA, scale(tA, leg1));
  const bIn = add(pTanB, scale(tB, leg2));

  // Mid-thickness backing points embedded safely inside the sheet legs & bend (zero outer-skin grazing).
  const embed = Math.min(T * 0.55, Math.max(0.25, T * 0.5));
  const aMid = sub(aIn, scale(na, embed));
  const bMid = sub(bIn, scale(nb, embed));
  const tanAMid = sub(pTanA, scale(na, embed));
  const tanBMid = sub(pTanB, scale(nb, embed));
  const bendMid = sub(frameOrigin, scale(uAxis, rIn + embed));

  // Build front contour of the gusset between aIn and bIn.
  const outerPts3: Point[] = [aMid, tanAMid, bendMid, tanBMid, bMid, bIn];
  if (profile === 'flat') {
    // Flat-back / chamfered gusset: plateau centered on the inner diagonal chord.
    const chord = sub(aIn, bIn);
    const p1 = add(bIn, scale(chord, 0.28));
    const p2 = add(bIn, scale(chord, 0.72));
    const bulge = Math.min(leg1, leg2) * 0.14;
    outerPts3.push(sub(p1, scale(uAxis, bulge)), sub(p2, scale(uAxis, bulge)));
  }
  outerPts3.push(aIn);

  const outerPolygon = ensureCCW(outerPts3.map(toUV));

  // Optional constant-thickness stamped die cavity subtracted from the outside of the bend.
  let cavityPolygon: XY[] | null = null;
  const cavityWidth = width - 2 * T;
  if (stamped && cavityWidth > 0.5) {
    // Offset the diagonal chord (aIn -> bIn) outward toward the bend exterior by T so the gusset web keeps thickness T.
    const chordDir = unit(sub(aIn, bIn));
    let webOutNormal = unit(cross(chordDir, axisDir));
    if (dot(webOutNormal, uAxis) > 0) webOutNormal = scale(webOutNormal, -1);

    // Intersect the offset web line with the inner-shifted leg lines (shortened by T / sin(angle)).
    const aCav = add(sub(aIn, scale(tA, T * 1.15)), scale(webOutNormal, T));
    const bCav = add(sub(bIn, scale(tB, T * 1.15)), scale(webOutNormal, T));
    // Only carve cavity if it genuinely lies inside the gusset footprint (positive span).
    if (len(sub(aCav, bCav)) > 0.8) {
      const overshoot = rIn + T + Math.max(leg1, leg2) + 8;
      const aBack = add(aCav, scale(webOutNormal, overshoot));
      const bBack = add(bCav, scale(webOutNormal, overshoot));
      cavityPolygon = ensureCCW([aCav, bCav, bBack, aBack].map(toUV));
    }
  }

  return {
    frameOrigin,
    uAxis,
    vAxis,
    axisDir,
    width,
    outerPolygon,
    cavityWidth,
    cavityPolygon,
    stations,
    bendName: bend.name,
  };
}
