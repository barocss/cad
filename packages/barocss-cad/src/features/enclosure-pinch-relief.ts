// Analytic host-face tangent-pinch relief helpers for planar subtractive enclosure DFM cutouts.
// Erodes host face outer/hole loops inward by a small relief margin when a nominal (0 mm) cutout
// creates a non-manifold 0-thickness tangent pinch against an existing hole or face boundary.
import type { Brep } from '../brep/brep-core.js';
import { transformBrep } from '../brep/brep-transform.js';
import {
  booleanCurveRegions,
  curveTolerance,
  regionArea,
  sampleRing,
  segReverse,
  type CurveRegion2,
  type CurveSegment2,
} from '../brep/curved-arrangement.js';
import { dot, sub } from '../core/vec3.js';
import {
  extractFaceLoops2D,
  frameAffine,
  type EnclosureFaceFrame,
} from './enclosure-features.js';
import { brepFromPrismatic, type PrismaticSolid } from './prismatic-solid.js';
import { erodeSection } from './section-offset.js';

/** Ordered pinch-relief schedule (mm): always attempt exact nominal geometry (0 mm) first. */
export const ENCLOSURE_PINCH_RELIEF_SCHEDULE_MM: readonly number[] = [0, 0.05, 0.12];

const ringsOf = (regions: readonly CurveRegion2[]): CurveSegment2[][] =>
  regions.flatMap(r => [[...r.outer], ...r.holes.map(h => [...h])]);

function ringSignedArea(ring: readonly CurveSegment2[]): number {
  const pts = sampleRing(ring, Math.PI / 32);
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area / 2;
}

function ensureCCW(ring: readonly CurveSegment2[]): CurveSegment2[] {
  return ringSignedArea(ring) >= 0 ? [...ring] : [...ring].reverse().map(segReverse);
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
    outer: ringToLocalFrame(r.outer, vSign),
    holes: r.holes.map(h => ringToLocalFrame(h, vSign)),
  }));
}

function tagRegions(regions: readonly CurveRegion2[], tag: string): CurveRegion2[] {
  return regions.map((r, ri) => ({
    outer: r.outer.map((s, si) => ({ ...s, tag: s.tag || `${tag}.r${ri}.side${si}` })),
    holes: r.holes.map((h, hi) => h.map((s, si) => ({ ...s, tag: s.tag || `${tag}.r${ri}.hole${hi}.side${si}` }))),
  }));
}

/**
 * Extract the 2D planar host face regions and erode them inward by `reliefMM` away from both
 * outer boundaries and existing interior through-hole / pocket loops.
 */
export function buildErodedHostFaceRegions(
  brep: Brep,
  frame: EnclosureFaceFrame,
  reliefMM: number,
  tag: string,
): { regions: CurveRegion2[]; tol: number } {
  const loops = extractFaceLoops2D(brep, frame);
  if (!loops.outer.length) return { regions: [], tol: 1e-6 };
  const outer = loops.outer.map(ensureCCW);
  const inner = loops.inner.map(ensureCCW);
  const tol = curveTolerance([...outer, ...inner]);
  const faceRegions = booleanCurveRegions(outer, inner, 'difference', tol);
  if (!faceRegions.length) return { regions: [], tol };
  if (!(reliefMM > 1e-6)) return { regions: faceRegions, tol };
  const eroded = erodeSection(faceRegions, reliefMM, () => false, () => `${tag}.relief`, tol);
  return { regions: eroded, tol };
}

/**
 * Clip an upright Z-axis `PrismaticSolid` cutout tool against the inward-eroded host face
 * regions so tangent touches with existing holes or perimeter edges gain `reliefMM` clearance.
 */
export function relieveUprightCutoutTool(
  brep: Brep,
  frame: EnclosureFaceFrame,
  tool: PrismaticSolid,
  reliefMM: number,
  minAreaMM2: number,
  tag: string,
): PrismaticSolid | null {
  if (!(reliefMM > 1e-6)) return tool;
  const { regions: safeRegions, tol: safeTol } = buildErodedHostFaceRegions(brep, frame, reliefMM, tag);
  if (!safeRegions.length) return null;
  const safeRings = ringsOf(safeRegions);
  const slabs: PrismaticSolid['slabs'][number][] = [];
  for (let si = 0; si < tool.slabs.length; si++) {
    const slab = tool.slabs[si];
    const slabRings = ringsOf(slab.regions);
    if (!slabRings.length) continue;
    const tol = Math.max(safeTol, curveTolerance(slabRings));
    const clipped = booleanCurveRegions(slabRings, safeRings, 'intersection', tol)
      .filter(r => regionArea(r) >= minAreaMM2);
    if (!clipped.length) continue;
    slabs.push({
      z0: slab.z0,
      z1: slab.z1,
      regions: tagRegions(clipped, `${tag}.s${si}`),
    });
  }
  if (!slabs.length) return null;
  const loSlab = slabs[0];
  const hiSlab = slabs[slabs.length - 1];
  return {
    kind: 'prismatic-solid',
    slabs,
    caps: [
      { z: loSlab.z0, regions: loSlab.regions, tag: `${tag}.bottom` },
      { z: hiSlab.z1, regions: hiSlab.regions, tag: `${tag}.top` },
    ],
  };
}

/**
 * Build single-body 3D `Brep` safe-envelope prisms extruded normal to `frame` across the full
 * depth span of `brep` so general 3D subtractive cutters can be clipped away from host-face pinches.
 */
export function buildHostFaceSafeEnvelopeBreps(
  brep: Brep,
  frame: EnclosureFaceFrame,
  reliefMM: number,
  tag: string,
): Brep[] {
  const { regions: safeRegions } = buildErodedHostFaceRegions(brep, frame, reliefMM, tag);
  if (!safeRegions.length) return [];
  let maxNormalDist = 8;
  for (const v of brep.vertices) {
    const d = Math.abs(dot(sub(v.point, frame.origin), frame.normal));
    if (d > maxNormalDist) maxNormalDist = d;
  }
  const span = maxNormalDist + 8;
  const localRegions = regionsToLocalFrame(safeRegions, frame.vSign);
  const placement = frameAffine(frame, 0, 0, 0);
  return localRegions.map((region, idx) => {
    const tagged = tagRegions([region], `${tag}.env${idx}`);
    const prism: PrismaticSolid = {
      kind: 'prismatic-solid',
      slabs: [{ z0: -span, z1: span, regions: tagged }],
      caps: [
        { z: -span, regions: tagged, tag: `${tag}.env${idx}.bottom` },
        { z: span, regions: tagged, tag: `${tag}.env${idx}.top` },
      ],
    };
    const localBrep = brepFromPrismatic(prism, { id: `${tag}_env_${idx}` });
    return transformBrep(localBrep, placement);
  });
}
