// Plastic -> Enclosure -> Crush Rib (#2808):
// Generates exact watertight 2-manifold axial press-fit crush ribs equally spaced around
// any internal cylindrical bore (for dowel pins, shafts, bushings, or bearings), with
// pointed (triangular) or flat (trapezoidal) crests and tapered entry lead-in ramps.
import { KernelError } from '../core/barocss-error.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import {
  buildBrep, checkBrep, lineCurve, type Brep, type BrepBuildInput, type BrepFaceInput,
} from '../brep/brep-core.js';
import { buildPlaneSurface, normalizeBrepEdgeNames } from '../brep/freeform-surface-utils.js';
import type { Curve, Point } from '../types.js';

export type CrushRibProfile = 'pointed' | 'flat';

export interface CrushRibBrepOptions {
  readonly id?: string;
  /** Bore inner radius R in mm. */
  readonly boreRadius: number;
  /** Radial inward protrusion height h from bore wall toward bore axis (mm). */
  readonly height: number;
  /** Base chord width w of each rib at the bore wall (mm). */
  readonly width: number;
  /** Radial embed depth behind the bore wall for clean non-tangent Boolean union (mm). */
  readonly embed: number;
  /** Axial start z0 in local cylinder coordinates (mm). */
  readonly z0: number;
  /** Axial end z1 in local cylinder coordinates (mm). */
  readonly z1: number;
  /** Entry chamfer lead-in ramp length at the entry end (mm; 0 = square end). */
  readonly leadIn: number;
  /** Which end ('+' = z1, '-' = z0) is the pin entry mouth for the lead-in ramp. */
  readonly end: '+' | '-';
  /** Rib cross-section profile ('pointed' triangular or 'flat' trapezoidal). */
  readonly profile: CrushRibProfile;
  /** Azimuth angle of this rib in radians. */
  readonly theta: number;
}

export interface CrushRibReport {
  readonly count: number;
  readonly profile: CrushRibProfile;
  readonly height: number;
  readonly width: number;
  readonly leadIn: number;
  readonly boreDiameter: number;
  readonly effectivePinDiameter: number;
  readonly length: number;
  readonly startOffset: number;
  readonly angle: number;
  readonly end: '+' | '-';
}

export class CrushRibError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'GEOMETRY' | 'CAPABILITY', detail: string) {
    super(`crush rib: ${detail}`, { code: refusal });
    this.name = 'CrushRibError';
  }
}

/** Build a single closed watertight crush-rib prism (with optional tapered entry ramp) in local Z-axis coordinates. */
export function buildSingleCrushRibBrep(opts: CrushRibBrepOptions): Brep {
  const id = opts.id ?? 'crush_rib';
  const { boreRadius: R, height: h, width: w, embed, z0, z1, leadIn, end, profile, theta } = opts;

  if (profile !== 'pointed' && profile !== 'flat') {
    throw new CrushRibError('PARAMETER', 'profile must be "pointed" or "flat"');
  }
  if (end !== '+' && end !== '-') {
    throw new CrushRibError('PARAMETER', 'crush rib end must be "+" or "-"');
  }
  if (
    !Number.isFinite(R) || !Number.isFinite(h) || !Number.isFinite(w) ||
    !Number.isFinite(embed) || !Number.isFinite(z0) || !Number.isFinite(z1) ||
    !Number.isFinite(leadIn) || !Number.isFinite(theta)
  ) {
    throw new CrushRibError('PARAMETER', 'crush rib dimensions and orientation must be finite numbers');
  }
  if (!(R > 0.5)) throw new CrushRibError('PARAMETER', 'bore radius must exceed 0.5 mm');
  if (!(h >= 0.1 && h <= R * 0.45)) {
    throw new CrushRibError('PARAMETER', `crush rib height (${h} mm) must be between 0.1 and ${(R * 0.45).toFixed(2)} mm`);
  }
  if (!(w >= 0.3 && w <= R * 1.2)) {
    throw new CrushRibError('PARAMETER', `crush rib base width (${w} mm) must be between 0.3 and ${(R * 1.2).toFixed(2)} mm`);
  }
  const L = z1 - z0;
  if (!(L >= 1.0 - 1e-9)) throw new CrushRibError('PARAMETER', 'crush rib length must be at least 1.0 mm');
  if (!(leadIn >= 0 && leadIn <= L * 0.5 + 1e-9)) {
    throw new CrushRibError('PARAMETER', `lead-in length (${leadIn} mm) must be between 0 and ${(L * 0.5).toFixed(2)} mm`);
  }

  const tol = linearToleranceMM(Math.max(R * 2, L, 10));
  const useRamp = leadIn > 0.05;
  const minEmbed = useRamp ? 0.05 : 1e-3;
  if (!(embed >= minEmbed)) {
    throw new CrushRibError(
      'PARAMETER',
      useRamp
        ? `crush rib embed (${embed} mm) must be at least ${minEmbed} mm when lead-in ramp is enabled`
        : `crush rib embed (${embed} mm) must be positive (>= ${minEmbed} mm)`,
    );
  }
  const er: Point = [Math.cos(theta), Math.sin(theta), 0];
  const et: Point = [-Math.sin(theta), Math.cos(theta), 0];
  const ptRTZ = (r: number, t: number, z: number): Point =>
    add(scale(er, r), add(scale(et, t), [0, 0, z]));

  const rBack = R + embed;

  // Compute strictly convex cross-section vertices with constant embedded root width `w` behind the
  // bore wall (no `(h + embed) / h` linear flare that pierces thin boss walls or collides with
  // neighboring ribs, #3739). Ordering is CCW when viewed from +Z in (er, et) plane (er x et = +Z).
  const sectionPoints = (z: number, protrusion: number): Point[] => {
    const rTip = R - protrusion;
    // Full-body shoulder sits on bore wall R; entry nose (rTip = R + 0.02) places shoulder strictly
    // between rTip and rBack so every cross-section ring remains convex and non-degenerate.
    const rShoulder = protrusion > 0 ? R : (rTip + rBack) * 0.5;
    if (profile === 'pointed') {
      return [
        ptRTZ(rBack, -w / 2, z),
        ptRTZ(rBack, w / 2, z),
        ptRTZ(rShoulder, w / 2, z),
        ptRTZ(rTip, 0, z),
        ptRTZ(rShoulder, -w / 2, z),
      ];
    }
    const wTop = Math.min(w * 0.85, Math.max(0.15, w * 0.35));
    return [
      ptRTZ(rBack, -w / 2, z),
      ptRTZ(rBack, w / 2, z),
      ptRTZ(rShoulder, w / 2, z),
      ptRTZ(rTip, wTop / 2, z),
      ptRTZ(rTip, -wTop / 2, z),
      ptRTZ(rShoulder, -w / 2, z),
    ];
  };

  // Build axial stations from z0 to z1 with exact protrusion at each station.
  const stations: { z: number; protrusion: number }[] = [];
  const noseProtrusion = -0.02; // slightly inside bore wall so entry chamfer merges cleanly with zero step
  if (useRamp && end === '+') {
    stations.push({ z: z0, protrusion: h });
    stations.push({ z: z1 - leadIn, protrusion: h });
    stations.push({ z: z1, protrusion: noseProtrusion });
  } else if (useRamp && end === '-') {
    stations.push({ z: z0, protrusion: noseProtrusion });
    stations.push({ z: z0 + leadIn, protrusion: h });
    stations.push({ z: z1, protrusion: h });
  } else {
    stations.push({ z: z0, protrusion: h });
    stations.push({ z: z1, protrusion: h });
  }

  const vertices: { id: string; point: Point; tolerance: number }[] = [];
  const edges: { id: string; curve: Curve; vertices: [string, string]; tolerance: number }[] = [];
  const edgeMap = new Map<string, { id: string; v0: string; v1: string }>();
  const faces: BrepFaceInput[] = [];

  const addVertex = (p: Point): number => {
    const idx = vertices.length;
    vertices.push({ id: `${id}_v${idx}`, point: p, tolerance: tol });
    return idx;
  };

  const getEdge = (a: number, b: number): { edge: string; sense: 'forward' | 'reversed' } => {
    const va = vertices[a].id;
    const vb = vertices[b].id;
    const kFwd = `${va}>${vb}`;
    const foundFwd = edgeMap.get(kFwd);
    if (foundFwd) return { edge: foundFwd.id, sense: 'forward' };
    const kRev = `${vb}>${va}`;
    const foundRev = edgeMap.get(kRev);
    if (foundRev) return { edge: foundRev.id, sense: 'reversed' };
    const eid = `${id}_e${edges.length}`;
    edges.push({
      id: eid,
      curve: lineCurve(eid, vertices[a].point, vertices[b].point),
      vertices: [va, vb],
      tolerance: tol,
    });
    edgeMap.set(kFwd, { id: eid, v0: va, v1: vb });
    return { edge: eid, sense: 'forward' };
  };

  const addPolyFace = (name: string, idxs: readonly number[]) => {
    const pts = idxs.map(i => vertices[i].point);
    const p0 = pts[0];
    let nx = 0; let ny = 0; let nz = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      nx += (a[1] - b[1]) * (a[2] + b[2]);
      ny += (a[2] - b[2]) * (a[0] + b[0]);
      nz += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-12) return;
    const n: Point = [nx / nLen, ny / nLen, nz / nLen];

    let xAxis = unit(sub(pts[1], p0));
    if (len(xAxis) < 1e-12) {
      xAxis = unit(cross(Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], n));
    }
    const yAxis = unit(cross(n, xAxis));

    let minU = Infinity; let maxU = -Infinity;
    let minV = Infinity; let maxV = -Infinity;
    for (const p of pts) {
      const d = sub(p, p0);
      const u = dot(d, xAxis);
      const v = dot(d, yAxis);
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const pad = Math.max(0.5, (maxU - minU + maxV - minV) * 0.2);
    const fid = `${id}_f${faces.length}`;
    const { surface, analytic } = buildPlaneSurface(
      `${fid}_s`,
      p0,
      xAxis,
      yAxis,
      minU - pad,
      maxU + pad,
      minV - pad,
      maxV + pad,
    );
    const uses = idxs.map((vi, k) => getEdge(vi, idxs[(k + 1) % idxs.length]));
    faces.push({
      id: fid,
      name,
      surface,
      analytic,
      sense: 'forward',
      loops: [{ kind: 'outer', uses }],
    });
  };

  const rings = stations.map(st => sectionPoints(st.z, st.protrusion).map(addVertex));
  const K = rings[0].length;

  // Bottom cap at z0 (outward normal = -Z -> reverse CCW ring)
  addPolyFace(`${id}.cap_bot`, [...rings[0]].reverse());
  // Top cap at z1 (outward normal = +Z -> CCW ring)
  addPolyFace(`${id}.cap_top`, rings[rings.length - 1]);

  // Side walls between consecutive axial stations
  for (let s = 0; s < rings.length - 1; s++) {
    const r0 = rings[s];
    const r1 = rings[s + 1];
    const sameProtrusion = Math.abs(stations[s].protrusion - stations[s + 1].protrusion) < 1e-9;
    for (let j = 0; j < K; j++) {
      const jNext = (j + 1) % K;
      if (sameProtrusion) {
        addPolyFace(`${id}.side_${s}_${j}`, [r0[j], r0[jNext], r1[jNext], r1[j]]);
      } else {
        // Tapered lead-in faces: split quads into exact planar triangles
        addPolyFace(`${id}.rampA_${s}_${j}`, [r0[j], r0[jNext], r1[jNext]]);
        addPolyFace(`${id}.rampB_${s}_${j}`, [r0[j], r1[jNext], r1[j]]);
      }
    }
  }

  const input: BrepBuildInput = {
    source: { family: 'crush-rib', id },
    vertices,
    edges,
    bodies: [{
      id: `${id}_body`,
      kind: 'solid',
      shells: [{ id: `${id}_shell`, closed: true, faces }],
    }],
    tolerance: tol,
  };
  const brep = buildBrep(input);
  normalizeBrepEdgeNames(brep);
  const check = checkBrep(brep, { strict: true });
  if (!check.valid) {
    throw new CrushRibError(
      'GEOMETRY',
      `crush rib produced invalid B-rep (${check.issues.slice(0, 3).join('; ')})`,
    );
  }
  return brep;
}
