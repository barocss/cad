// Selective per-opening vent cutout pinch relief and host-face material verification.
// Keeps slots that cross existing through-holes clean (no thin foil collars) while pulling
// tangentially grazing openings back from non-merged boundaries via a multi-step relief ladder.
import type { Brep } from '../brep/brep-core.js';
import {
  booleanCurveRegions,
  curveTolerance,
  regionArea,
  regionInteriorPoint,
  sampleRing,
  segReverse,
  type CurveRegion2,
  type CurveSegment2,
} from '../brep/curved-arrangement.js';
import { transformBrep } from '../brep/brep-transform.js';
import { CadNumericPolicy } from '../numeric-policy.js';
import type { Point } from '../types.js';
import {
  buildVentCutoutTools,
  extractFaceLoops2D,
  frameAffine,
  frameToWorld,
  measureWallThickness,
  type EnclosureFaceFrame,
  type EnclosureFail,
  type VentBuildResult,
  type VentParams,
} from './enclosure-features.js';
import {
  brepFromPrismatic,
  type PrismaticSolid,
} from './prismatic-solid.js';
import { erodeSection } from './section-offset.js';

export interface VentReliefCandidate {
  readonly reliefMM: number;
  readonly relieveCrossedHoles: boolean;
}

export const VENT_RELIEF_LADDER: readonly VentReliefCandidate[] = [
  { reliefMM: 0, relieveCrossedHoles: false },
  { reliefMM: 0.05, relieveCrossedHoles: false },
  { reliefMM: 0.09, relieveCrossedHoles: false },
  { reliefMM: 0.14, relieveCrossedHoles: false },
  { reliefMM: 0.05, relieveCrossedHoles: true },
  { reliefMM: 0.09, relieveCrossedHoles: true },
];

export interface PreparedVentCutoutPlan {
  buildCandidateTools(candidate: VentReliefCandidate): VentBuildResult | null;
}

function ringSignedArea(ring: readonly CurveSegment2[]): number {
  const pts = sampleRing(ring, Math.PI / 32);
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area / 2;
}

function ensureCCW(ring: readonly CurveSegment2[]): CurveSegment2[] {
  return ringSignedArea(ring) >= 0 ? [...ring] : [...ring].reverse().map(segReverse);
}

function ringsOf(regions: readonly CurveRegion2[]): CurveSegment2[][] {
  const out: CurveSegment2[][] = [];
  for (const r of regions) {
    out.push(ensureCCW(r.outer));
    for (const h of r.holes) {
      const ccw = ensureCCW(h);
      out.push([...ccw].reverse().map(segReverse));
    }
  }
  return out;
}

function retagRegions(regions: readonly CurveRegion2[], tag: string): CurveRegion2[] {
  return regions.map((r, ri) => ({
    outer: r.outer.map((s, si) => ({ ...s, tag: `${tag}.r${ri}.side${si}` })),
    holes: r.holes.map((h, hi) => h.map((s, si) => ({ ...s, tag: `${tag}.r${ri}.hole${hi}.side${si}` }))),
  }));
}

function prismaticFromRegions(regions: readonly CurveRegion2[], z0: number, z1: number, tag: string): PrismaticSolid {
  const tagged = regions.map(r => ({
    outer: r.outer.map((s, i) => ({ ...s, tag: s.tag || `${tag}.side${i}` })),
    holes: r.holes.map((h, hi) => h.map((s, si) => ({ ...s, tag: s.tag || `${tag}.hole${hi}.side${si}` }))),
  }));
  const lo = Math.min(z0, z1);
  const hi = Math.max(z0, z1);
  return {
    kind: 'prismatic-solid',
    slabs: [{ z0: lo, z1: hi, regions: tagged }],
    caps: [
      { z: lo, regions: tagged, tag: `${tag}.bottom` },
      { z: hi, regions: tagged, tag: `${tag}.top` },
    ],
  };
}

function ringToLocalFrame(ring: readonly CurveSegment2[], vSign: 1 | -1): CurveSegment2[] {
  if (vSign === 1) return [...ring];
  const mapped: CurveSegment2[] = ring.map(s => {
    if (s.kind === 'line') return { ...s, a: [s.a[0], -s.a[1]], b: [s.b[0], -s.b[1]] };
    if (s.kind === 'arc') return { ...s, c: [s.c[0], -s.c[1]], t0: -s.t0, sweep: -s.sweep };
    return s;
  });
  return mapped.reverse().map(segReverse);
}

function regionsToLocalFrame(regions: readonly CurveRegion2[], vSign: 1 | -1): CurveRegion2[] {
  if (vSign === 1) return [...regions];
  return regions.map(r => ({
    outer: ringToLocalFrame(r.outer, -1),
    holes: r.holes.map(h => ringToLocalFrame(h, -1)),
  }));
}

/**
 * Validate vent parameters, verify positive solid-material overlap with the host planar face,
 * probe local wall thickness on actual face material, and return a reusable candidate tool builder.
 */
export function prepareVentCutoutPlan(
  brep: Brep,
  targetIsUpright: boolean,
  frame: EnclosureFaceFrame,
  params: Omit<VentParams, 'pinchReliefMM'>,
  at: string,
  fail: EnclosureFail,
): PreparedVentCutoutPlan {
  if (params.depth !== null && !(params.depth >= 0.1)) {
    fail('PARAMETER', 'vent depth must be at least 0.1 mm when specified');
  }

  // Generate raw 2D cutout regions in face (u, v) coordinates via the canonical builder.
  const zProbeFrame: EnclosureFaceFrame = {
    ...frame,
    origin: [0, 0, 0],
    cardinalAxis: 'z',
    cardinalSign: 1,
  };
  const probe = buildVentCutoutTools(
    brep,
    true,
    zProbeFrame,
    { ...params, depth: 1, pinchReliefMM: 0 },
    at,
    fail,
  );
  const rawCutouts = probe.upright?.slabs[0]?.regions ?? [];
  const minArea = Math.max(1e-3, 0.05 * params.slotWidth * params.slotWidth);
  if (!rawCutouts.length) {
    fail(
      'PARAMETER',
      `vent (${params.pattern}) produced no openings inside the boundary with rimWidth=${params.rimWidth}, sparWidth=${params.sparWidth}, slotWidth=${params.slotWidth}`,
    );
  }

  // Extract 2D host face loops (outer boundary and existing inner hole loops).
  const loops = extractFaceLoops2D(brep, frame);
  if (!loops.outer.length) {
    fail('GEOMETRY', 'vent host face has no outer boundary loop');
  }
  const outerCCW = loops.outer.map(ensureCCW);
  const innerCCW = loops.inner.map(ensureCCW);
  const faceTol = curveTolerance([...outerCCW, ...innerCCW]);
  const faceRegions = booleanCurveRegions(outerCCW, innerCCW, 'difference', faceTol);
  if (!faceRegions.length) {
    fail('GEOMETRY', 'vent host face has zero area');
  }

  const cutoutTol = curveTolerance(rawCutouts.map(r => r.outer));
  const combTol = Math.max(faceTol, cutoutTol);
  const onFace = booleanCurveRegions(ringsOf(rawCutouts), ringsOf(faceRegions), 'intersection', combTol);
  const onFaceArea = onFace.reduce((sum, r) => sum + regionArea(r), 0);
  if (!onFace.length || onFaceArea < minArea) {
    fail('GEOMETRY', 'vent openings do not intersect any solid material on the selected face');
  }

  let cutDepth: number;
  if (params.depth !== null) {
    cutDepth = params.depth;
  } else {
    const probes: Point[] = [];
    for (const r of onFace.slice(0, 12)) {
      const pt = regionInteriorPoint(r);
      if (pt) probes.push(frameToWorld(frame, pt[0], pt[1], 0));
    }
    if (!probes.length) {
      fail('GEOMETRY', 'vent could not determine local wall thickness; specify an explicit cut depth');
    }
    const wallT = measureWallThickness(brep, probes[0], frame.normal, probes.slice(1));
    if (!Number.isFinite(wallT) || !(wallT > CadNumericPolicy.linearTolerance)) {
      fail('GEOMETRY', 'vent could not determine local wall thickness; specify an explicit cut depth');
    }
    cutDepth = wallT + 0.25;
  }

  const holeRegionsEach: CurveRegion2[][] = innerCCW.map(h => booleanCurveRegions([h], [], 'union', faceTol));
  const grazingArea = Math.min(0.05, 0.02 * params.slotWidth * params.slotWidth);
  const over = 0.25;

  const emitFromRegions = (regions: CurveRegion2[]): VentBuildResult => {
    if (targetIsUpright && frame.cardinalAxis === 'z') {
      const zFace = frame.origin[2];
      const sign = frame.cardinalSign;
      const z0 = sign > 0 ? zFace - cutDepth : zFace - over;
      const z1 = sign > 0 ? zFace + over : zFace + cutDepth;
      return { upright: prismaticFromRegions(regions, z0, z1, `${at}.vent`) };
    }
    const localRegions = regionsToLocalFrame(regions, frame.vSign);
    const placement = frameAffine(frame, 0, 0, 0);
    const cutters: Brep[] = localRegions.map((region, idx) => {
      const prism = prismaticFromRegions([region], -cutDepth, over, `${at}.vent${idx}`);
      const localBrep = brepFromPrismatic(prism, { id: `${at}_vent_${idx}` });
      return transformBrep(localBrep, placement);
    });
    return { general: cutters };
  };

  return {
    buildCandidateTools(candidate: VentReliefCandidate): VentBuildResult | null {
      const { reliefMM, relieveCrossedHoles } = candidate;
      let nextRegions: CurveRegion2[];

      if (reliefMM <= 1e-6) {
        nextRegions = retagRegions(rawCutouts.filter(r => regionArea(r) >= minArea), `${at}.vent`);
      } else if (relieveCrossedHoles || innerCCW.length === 0) {
        const erodedAll = erodeSection(faceRegions, reliefMM, () => false, () => `${at}.relief`, faceTol);
        if (!erodedAll.length) return null;
        const clipped = booleanCurveRegions(ringsOf(rawCutouts), ringsOf(erodedAll), 'intersection', combTol);
        nextRegions = retagRegions(clipped.filter(r => regionArea(r) >= minArea), `${at}.vent`);
      } else {
        // Selective per-opening relief: erode around holes that an opening grazes/avoids,
        // while omitting holes that the opening genuinely crosses so they merge without thin foil walls.
        const erodeCache = new Map<string, CurveRegion2[]>();
        const getErodedForMask = (keptIndices: readonly number[]): CurveRegion2[] => {
          const key = keptIndices.join(',');
          const cached = erodeCache.get(key);
          if (cached) return cached;
          const keptHoles = keptIndices.map(idx => innerCCW[idx]);
          const base = keptHoles.length === innerCCW.length
            ? faceRegions
            : booleanCurveRegions(outerCCW, keptHoles, 'difference', faceTol);
          const eroded = base.length
            ? erodeSection(base, reliefMM, () => false, () => `${at}.relief`, faceTol)
            : [];
          erodeCache.set(key, eroded);
          return eroded;
        };

        const collectedRings: CurveSegment2[][] = [];
        for (const opening of rawCutouts) {
          const openingRings = ringsOf([opening]);
          const keptIndices: number[] = [];
          for (let hi = 0; hi < innerCCW.length; hi++) {
            const hReg = holeRegionsEach[hi];
            if (!hReg.length) continue;
            const overlap = booleanCurveRegions(openingRings, ringsOf(hReg), 'intersection', combTol);
            const overlapArea = overlap.reduce((sum, r) => sum + regionArea(r), 0);
            if (overlapArea < grazingArea) {
              keptIndices.push(hi);
            }
          }
          const safe = getErodedForMask(keptIndices);
          if (!safe.length) continue;
          const clipped = booleanCurveRegions(openingRings, ringsOf(safe), 'intersection', combTol);
          for (const c of clipped) {
            if (regionArea(c) >= minArea) {
              for (const ring of ringsOf([c])) collectedRings.push(ring);
            }
          }
        }
        if (!collectedRings.length) return null;
        const merged = booleanCurveRegions(collectedRings, [], 'union', combTol);
        nextRegions = retagRegions(merged.filter(r => regionArea(r) >= minArea), `${at}.vent`);
      }

      if (!nextRegions.length) return null;
      return emitFromRegions(nextRegions);
    },
  };
}
