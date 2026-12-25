// Pure, framework-free analytic 2D sketch parametric standard profile generators.
// Produces exact SketchShape primitives (analytic Circle, CCW Polygon with exact circular arc bulges
// `Math.tan(sweep / 4)`, and exact parametric involute tooth flanks) stamped with `parametricProfile`
// metadata for associative creation and re-editing.

import type {
  BoltCircleProfileParams,
  BoltCircleProfileSpec,
  HexNutProfileParams,
  HexNutProfileSpec,
  InvoluteGearProfileParams,
  InvoluteGearProfileSpec,
  KeywayShaftProfileParams,
  KeywayShaftProfileSpec,
  ParametricSketchProfileSpec,
  SketchParametricProfileMeta,
} from '../doc/sketchTypes';
import { refusal } from '../engine/refusal';
import type { SketchShape } from './types';

export type {
  BoltCircleProfileParams,
  BoltCircleProfileSpec,
  HexNutProfileParams,
  HexNutProfileSpec,
  InvoluteGearProfileParams,
  InvoluteGearProfileSpec,
  KeywayShaftProfileParams,
  KeywayShaftProfileSpec,
  ParametricSketchProfileKind,
  ParametricSketchProfileSpec,
  SketchParametricProfileMeta,
} from '../doc/sketchTypes';

export type Pt2 = readonly [number, number];

export type InvoluteGearProfileInput = InvoluteGearProfileParams & { readonly kind?: 'involute-gear' };
export type BoltCircleProfileInput = BoltCircleProfileParams & { readonly kind?: 'bolt-circle' };
export type KeywayShaftProfileInput = KeywayShaftProfileParams & { readonly kind?: 'keyway-shaft' };
export type HexNutProfileInput = HexNutProfileParams & { readonly kind?: 'hex-nut' };

export interface Din6885KeywayDimensions {
  readonly keyWidth: number;
  readonly shaftDepth: number;
  readonly hubDepth: number;
}

export interface InvoluteGearProfileSummary {
  readonly kind: 'involute-gear';
  readonly module: number;
  readonly teeth: number;
  readonly pressureAngleDeg: number;
  readonly profileShift: number;
  readonly pitchDiameter: number;
  readonly baseDiameter: number;
  readonly addendumDiameter: number;
  readonly rootDiameter: number;
  readonly boreDiameter: number;
  readonly hasKeyway: boolean;
  readonly keyway?: Din6885KeywayDimensions;
  readonly center: readonly [number, number];
  readonly rotationDeg: number;
}

export interface BoltCircleProfileSummary {
  readonly kind: 'bolt-circle';
  readonly pcd: number;
  readonly holeDiameter: number;
  readonly totalCount: number;
  readonly activeHoleCount: number;
  readonly skippedCount: number;
  readonly chordSpacing: number;
  readonly startAngleDeg: number;
  readonly centerHoleDiameter: number;
  readonly outerDiameter: number;
  readonly center: readonly [number, number];
}

export interface KeywayShaftProfileSummary {
  readonly kind: 'keyway-shaft';
  readonly diameter: number;
  readonly radius: number;
  readonly mode: 'shaft' | 'hub';
  readonly keyWidth: number;
  readonly keyDepth: number;
  readonly arcSweepRad: number;
  readonly exactArea: number;
  readonly center: readonly [number, number];
  readonly rotationDeg: number;
}

export interface HexNutProfileSummary {
  readonly kind: 'hex-nut';
  readonly acrossFlats: number;
  readonly acrossCorners: number;
  readonly circumradius: number;
  readonly boreDiameter: number;
  readonly exactArea: number;
  readonly center: readonly [number, number];
  readonly rotationDeg: number;
}

export type ParametricProfileSummary =
  | InvoluteGearProfileSummary
  | BoltCircleProfileSummary
  | KeywayShaftProfileSummary
  | HexNutProfileSummary;

export interface ParametricProfileBuildResult<
  S extends ParametricSketchProfileSpec = ParametricSketchProfileSpec,
  Summary extends ParametricProfileSummary = ParametricProfileSummary,
> {
  readonly shapes: SketchShape[];
  readonly summary: Summary;
  readonly spec: S;
}

// ---------------------------------------------------------------------------
// Validation & Transform Helpers
// ---------------------------------------------------------------------------

const DEG_TO_RAD = Math.PI / 180;
const CLEARANCE_EPS = 1e-3;
const INVOLUTE_FLANK_STEPS = 8;
const MAX_LOOP_SEGMENTS = 1024;

const cleanZero = (v: number): number => (Object.is(v, -0) || Math.abs(v) < 1e-15 ? 0 : v);

function requireFiniteNumber(name: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw refusal('VALUE', `${name} must be a finite number.`, { field: name, value });
  }
  return value;
}

function requireRange(name: string, value: unknown, min: number, max: number): number {
  const n = requireFiniteNumber(name, value);
  if (n < min || n > max) {
    throw refusal('VALUE', `${name} must be between ${min} and ${max} (got ${n}).`, { field: name, value: n, min, max });
  }
  return n;
}

function requireIntRange(name: string, value: unknown, min: number, max: number): number {
  const n = requireRange(name, value, min, max);
  if (!Number.isInteger(n)) {
    throw refusal('VALUE', `${name} must be an integer (got ${n}).`, { field: name, value: n, min, max });
  }
  return n;
}

function parseCenter(center: Pt2 | undefined): [number, number] {
  if (center === undefined) return [0, 0];
  if (!Array.isArray(center) || center.length !== 2) {
    throw refusal('VALUE', 'center must be a 2D coordinate tuple [x, y].', { field: 'center' });
  }
  const x = requireFiniteNumber('center[0]', center[0]);
  const y = requireFiniteNumber('center[1]', center[1]);
  return [cleanZero(x), cleanZero(y)];
}

function parseRotationDeg(rotationDeg: number | undefined): number {
  if (rotationDeg === undefined) return 0;
  return cleanZero(requireFiniteNumber('rotationDeg', rotationDeg));
}

function makeTransform(center: readonly [number, number], rotationDeg: number): (p: readonly [number, number]) => [number, number] {
  const rad = rotationDeg * DEG_TO_RAD;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const [cx, cy] = center;
  return ([x, y]) => [cleanZero(cx + x * c - y * s), cleanZero(cy + x * s + y * c)];
}

// ---------------------------------------------------------------------------
// DIN 6885-1 Parallel Keyway Lookup (4..500 mm)
// ---------------------------------------------------------------------------

interface Din6885Row {
  readonly maxDia: number;
  readonly keyWidth: number;
  readonly shaftDepth: number;
  readonly hubDepth: number;
}

const DIN_6885_TABLE: readonly Din6885Row[] = [
  { maxDia: 6, keyWidth: 1.5, shaftDepth: 0.9, hubDepth: 0.7 },
  { maxDia: 8, keyWidth: 2, shaftDepth: 1.2, hubDepth: 1.0 },
  { maxDia: 10, keyWidth: 3, shaftDepth: 1.8, hubDepth: 1.4 },
  { maxDia: 12, keyWidth: 4, shaftDepth: 2.5, hubDepth: 1.8 },
  { maxDia: 17, keyWidth: 5, shaftDepth: 3.0, hubDepth: 2.3 },
  { maxDia: 22, keyWidth: 6, shaftDepth: 3.5, hubDepth: 2.8 },
  { maxDia: 30, keyWidth: 8, shaftDepth: 4.0, hubDepth: 3.3 },
  { maxDia: 38, keyWidth: 10, shaftDepth: 5.0, hubDepth: 3.3 },
  { maxDia: 44, keyWidth: 12, shaftDepth: 5.0, hubDepth: 3.3 },
  { maxDia: 50, keyWidth: 14, shaftDepth: 5.5, hubDepth: 3.8 },
  { maxDia: 58, keyWidth: 16, shaftDepth: 6.0, hubDepth: 4.3 },
  { maxDia: 65, keyWidth: 18, shaftDepth: 7.0, hubDepth: 4.4 },
  { maxDia: 75, keyWidth: 20, shaftDepth: 7.5, hubDepth: 4.9 },
  { maxDia: 85, keyWidth: 22, shaftDepth: 9.0, hubDepth: 5.4 },
  { maxDia: 95, keyWidth: 25, shaftDepth: 9.0, hubDepth: 5.4 },
  { maxDia: 110, keyWidth: 28, shaftDepth: 10.0, hubDepth: 6.4 },
  { maxDia: 130, keyWidth: 32, shaftDepth: 11.0, hubDepth: 7.4 },
  { maxDia: 150, keyWidth: 36, shaftDepth: 12.0, hubDepth: 8.4 },
  { maxDia: 170, keyWidth: 40, shaftDepth: 13.0, hubDepth: 9.4 },
  { maxDia: 200, keyWidth: 45, shaftDepth: 15.0, hubDepth: 10.4 },
  { maxDia: 230, keyWidth: 50, shaftDepth: 17.0, hubDepth: 11.4 },
  { maxDia: 260, keyWidth: 56, shaftDepth: 20.0, hubDepth: 12.4 },
  { maxDia: 290, keyWidth: 63, shaftDepth: 20.0, hubDepth: 12.4 },
  { maxDia: 330, keyWidth: 70, shaftDepth: 22.0, hubDepth: 14.4 },
  { maxDia: 380, keyWidth: 80, shaftDepth: 25.0, hubDepth: 15.4 },
  { maxDia: 440, keyWidth: 90, shaftDepth: 28.0, hubDepth: 17.4 },
  { maxDia: 500, keyWidth: 100, shaftDepth: 31.0, hubDepth: 19.5 },
];

/** Returns DIN 6885-1 proportional parallel keyway dimensions for a shaft/bore diameter in [4, 500] mm. */
export function din6885KeywayForDiameter(diameter: number): Din6885KeywayDimensions {
  const d = requireRange('diameter', diameter, 4, 500);
  for (const row of DIN_6885_TABLE) {
    if (d <= row.maxDia) {
      return { keyWidth: row.keyWidth, shaftDepth: row.shaftDepth, hubDepth: row.hubDepth };
    }
  }
  const last = DIN_6885_TABLE[DIN_6885_TABLE.length - 1];
  return { keyWidth: last.keyWidth, shaftDepth: last.shaftDepth, hubDepth: last.hubDepth };
}

// ---------------------------------------------------------------------------
// Internal Exact Analytic Keyway Polygon Builder
// ---------------------------------------------------------------------------

function buildKeywayPolygonCore(
  diameter: number,
  keyWidth: number,
  keyDepth: number,
  mode: 'shaft' | 'hub',
  center: readonly [number, number],
  rotationDeg: number,
  meta: SketchParametricProfileMeta,
): { polygon: Extract<SketchShape, { kind: 'polygon' }>; arcSweepRad: number; exactArea: number } {
  const r = diameter / 2;
  const w2 = keyWidth / 2;

  if (w2 >= r - CLEARANCE_EPS) {
    throw refusal('VALUE', `keyWidth (${keyWidth} mm) must be strictly less than diameter (${diameter} mm).`, {
      field: 'keyWidth',
      keyWidth,
      diameter,
    });
  }

  const yInt = Math.sqrt(r * r - w2 * w2);
  const ySlot = mode === 'shaft' ? r - keyDepth : r + keyDepth;

  if (mode === 'shaft') {
    const chordSagitta = r - yInt;
    if (ySlot >= yInt - 1e-4) {
      throw refusal(
        'VALUE',
        `shaft keyDepth (${keyDepth} mm) must exceed the chord sagitta (${chordSagitta.toFixed(4)} mm) to cut into the shaft.`,
        { field: 'keyDepth', keyDepth, minDepth: chordSagitta },
      );
    }
    if (keyDepth >= r - CLEARANCE_EPS) {
      throw refusal(
        'VALUE',
        `shaft keyDepth (${keyDepth} mm) must be strictly less than shaft radius (${r.toFixed(4)} mm).`,
        { field: 'keyDepth', keyDepth, maxDepth: r - CLEARANCE_EPS },
      );
    }
  } else {
    if (keyDepth > diameter) {
      throw refusal('VALUE', `hub keyDepth (${keyDepth} mm) must not exceed diameter (${diameter} mm).`, {
        field: 'keyDepth',
        keyDepth,
        diameter,
      });
    }
  }

  const alpha = Math.asin(w2 / r);
  const remainingSweep = 2 * Math.PI - 2 * alpha;
  const arcBulge = Math.tan(remainingSweep / 4);
  const xf = makeTransform(center, rotationDeg);

  // Exact 4-vertex CCW loop:
  // 0->1: exact circular arc from (-w2, yInt) CCW around bottom to (+w2, yInt)
  // 1->2: vertical wall (+w2, yInt) -> (+w2, ySlot)
  // 2->3: horizontal floor/ceiling (+w2, ySlot) -> (-w2, ySlot)
  // 3->0: vertical wall (-w2, ySlot) -> (-w2, yInt)
  const points: [number, number][] = [
    xf([-w2, yInt]),
    xf([w2, yInt]),
    xf([w2, ySlot]),
    xf([-w2, ySlot]),
  ];
  const bulges: number[] = [arcBulge, 0, 0, 0];

  const exactArea = r * r * (Math.PI - alpha) + w2 * (2 * ySlot - yInt);

  const polygon: Extract<SketchShape, { kind: 'polygon' }> = {
    kind: 'polygon',
    points,
    bulges,
    closed: true,
    parametricProfile: meta,
  };

  return { polygon, arcSweepRad: remainingSweep, exactArea };
}

// ---------------------------------------------------------------------------
// 1. Involute Gear Profile 2D
// ---------------------------------------------------------------------------

/**
 * Builds an exact analytic 2D involute spur gear profile (`Polygon` with exact involute flanks
 * `x(t) = r_b (cos t + t sin t)`, `y(t) = r_b (sin t - t cos t)` and exact circular arc bulges
 * `Math.tan(sweep / 4)` on addendum tips and root lands) plus optional concentric bore `Circle`
 * or DIN 6885 hub keyway `Polygon`.
 */
export function buildInvoluteGearProfile2D(
  input: InvoluteGearProfileInput,
): ParametricProfileBuildResult<InvoluteGearProfileSpec, InvoluteGearProfileSummary> {
  if (!input || typeof input !== 'object') {
    throw refusal('VALUE', 'Involute gear spec must be an object.');
  }

  const m = requireRange('module', input.module, 0.2, 50);
  const z = requireIntRange('teeth', input.teeth, 6, 120);
  const pressureAngleDeg = input.pressureAngleDeg === undefined
    ? 20
    : requireRange('pressureAngleDeg', input.pressureAngleDeg, 14.5, 25);
  const profileShift = input.profileShift === undefined
    ? 0
    : requireRange('profileShift', input.profileShift, -0.5, 0.8);
  const boreDiameter = input.boreDiameter === undefined
    ? 0
    : requireFiniteNumber('boreDiameter', input.boreDiameter);
  if (boreDiameter < 0) {
    throw refusal('VALUE', `boreDiameter must be >= 0 (got ${boreDiameter}).`, { field: 'boreDiameter', value: boreDiameter });
  }
  const keyway = input.keyway === true;
  if (input.keyway !== undefined && typeof input.keyway !== 'boolean') {
    throw refusal('VALUE', 'keyway must be a boolean.', { field: 'keyway' });
  }
  const center = parseCenter(input.center);
  const rotationDeg = parseRotationDeg(input.rotationDeg);

  const alpha = pressureAngleDeg * DEG_TO_RAD;
  const rp = (m * z) / 2;
  const rb = rp * Math.cos(alpha);
  const ra = rp + (1 + profileShift) * m;
  const rf = rp - (1.25 - profileShift) * m;

  if (rf <= 0.2 * m) {
    throw refusal(
      'VALUE',
      `Gear root radius (${rf.toFixed(4)} mm) is too small for module=${m}, teeth=${z}, profileShift=${profileShift}.`,
      { field: 'rootRadius', rootRadius: rf },
    );
  }
  if (ra <= rb + 1e-6) {
    throw refusal(
      'VALUE',
      `Gear addendum radius (${ra.toFixed(4)} mm) must exceed base radius (${rb.toFixed(4)} mm).`,
      { field: 'addendumRadius', addendumRadius: ra, baseRadius: rb },
    );
  }

  const minRim = Math.max(0.5, 0.5 * m);
  let keywayDims: Din6885KeywayDimensions | undefined;
  if (keyway) {
    if (boreDiameter < 4) {
      throw refusal(
        'VALUE',
        `keyway requires boreDiameter >= 4 mm (got ${boreDiameter} mm).`,
        { field: 'boreDiameter', value: boreDiameter },
      );
    }
    keywayDims = din6885KeywayForDiameter(boreDiameter);
  }

  if (boreDiameter > 0) {
    const rootDiameter = 2 * rf;
    const maxBoreDiameter = rootDiameter - 2 * minRim;
    if (boreDiameter >= maxBoreDiameter) {
      throw refusal(
        'VALUE',
        `boreDiameter (${boreDiameter} mm) exceeds maximum allowable bore (${maxBoreDiameter.toFixed(4)} mm) for root diameter ${rootDiameter.toFixed(4)} mm.`,
        { field: 'boreDiameter', boreDiameter, maxBoreDiameter, rootDiameter },
      );
    }
    if (keywayDims) {
      const keywayCornerR = Math.hypot(keywayDims.keyWidth / 2, boreDiameter / 2 + keywayDims.hubDepth);
      if (keywayCornerR >= rf - minRim) {
        throw refusal(
          'VALUE',
          `Bore keyway corner radius (${keywayCornerR.toFixed(4)} mm) violates minimum rim thickness (${minRim.toFixed(4)} mm) under root radius (${rf.toFixed(4)} mm).`,
          { field: 'keyway', boreDiameter, keyWidth: keywayDims.keyWidth, hubDepth: keywayDims.hubDepth, keywayCornerR, rootRadius: rf, minRim },
        );
      }
    }
  }

  // Involute tooth angular geometry
  const invAlpha = Math.tan(alpha) - alpha;
  const psiPitch = (Math.PI / 2 + 2 * profileShift * Math.tan(alpha)) / z;
  const psiBase = psiPitch + invAlpha;
  const pitchAngle = (2 * Math.PI) / z;

  const tAddendum = Math.sqrt((ra / rb) * (ra / rb) - 1);
  const thetaAddendum = tAddendum - Math.atan(tAddendum);
  const psiAddendum = psiBase - thetaAddendum;

  if (psiAddendum <= 1e-4) {
    throw refusal(
      'VALUE',
      `Gear teeth become pointed or self-intersecting at the addendum circle (half-tip angle ${psiAddendum.toFixed(6)} rad) for teeth=${z}, profileShift=${profileShift}.`,
      { field: 'profileShift', teeth: z, profileShift, psiAddendum },
    );
  }

  const rootBelowBase = rf < rb - 1e-9;
  const tStart = rootBelowBase ? 0 : Math.sqrt(Math.max(0, (rf / rb) * (rf / rb) - 1));
  const thetaStart = tStart - Math.atan(tStart);
  const psiRoot = psiBase - thetaStart;
  const rootLandSweep = pitchAngle - 2 * psiRoot;

  if (rootLandSweep <= 1e-4) {
    throw refusal(
      'VALUE',
      `Adjacent gear teeth overlap at the root circle (root land sweep ${rootLandSweep.toFixed(6)} rad) for teeth=${z}, profileShift=${profileShift}.`,
      { field: 'profileShift', teeth: z, profileShift, rootLandSweep },
    );
  }

  const tipArcSweep = 2 * psiAddendum;
  const tipArcBulge = Math.tan(tipArcSweep / 4);
  const rootArcBulge = Math.tan(rootLandSweep / 4);

  const normalizedParams: InvoluteGearProfileParams = {
    module: m,
    teeth: z,
    pressureAngleDeg,
    profileShift,
    boreDiameter,
    keyway,
    center,
    rotationDeg,
  };
  const spec: InvoluteGearProfileSpec = { kind: 'involute-gear', ...normalizedParams };
  const meta: SketchParametricProfileMeta = { kind: 'involute-gear', params: normalizedParams };

  const xf = makeTransform(center, rotationDeg);
  const rotPt = (x: number, y: number, ang: number): [number, number] => {
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    return xf([x * ca - y * sa, x * sa + y * ca]);
  };

  // Dynamically adapt involute flank steps so total loop segments stay <= 1024 for all z in [6, 120].
  const fixedSegsPerTooth = rootBelowBase ? 4 : 2;
  const flankSteps = Math.max(
    2,
    Math.min(INVOLUTE_FLANK_STEPS, Math.floor((MAX_LOOP_SEGMENTS / z - fixedSegsPerTooth) / 2)),
  );

  // Precompute exact involute coordinates (x(t), y(t)) along [tStart, tAddendum].
  const flankCoords: [number, number][] = [];
  for (let s = 0; s <= flankSteps; s++) {
    const t = tStart + ((tAddendum - tStart) * s) / flankSteps;
    const ix = rb * (Math.cos(t) + t * Math.sin(t));
    const iy = rb * (Math.sin(t) - t * Math.cos(t));
    flankCoords.push([ix, iy]);
  }

  const points: [number, number][] = [];
  const bulges: number[] = [];

  for (let k = 0; k < z; k++) {
    const thetaCenter = k * pitchAngle;
    const rightBaseAngle = thetaCenter - psiBase;
    const leftBaseAngle = thetaCenter + psiBase;

    // 1. Optional radial segment from root circle to base circle on right flank
    if (rootBelowBase) {
      points.push(xf([rf * Math.cos(rightBaseAngle), rf * Math.sin(rightBaseAngle)]));
      bulges.push(0);
    }

    // 2. Right involute flank (from tStart up to tAddendum)
    for (let s = 0; s < flankSteps; s++) {
      const [ix, iy] = flankCoords[s];
      points.push(rotPt(ix, iy, rightBaseAngle));
      bulges.push(0);
    }

    // 3. Addendum tip arc from right tip to left tip (exact circular arc bulge)
    const [tipX, tipY] = flankCoords[flankSteps];
    points.push(rotPt(tipX, tipY, rightBaseAngle));
    bulges.push(tipArcBulge);

    // 4. Left involute flank (mirror: (x(t), -y(t)) rotated by leftBaseAngle, from tAddendum down to tStart)
    for (let s = flankSteps; s >= 1; s--) {
      const [ix, iy] = flankCoords[s];
      points.push(rotPt(ix, -iy, leftBaseAngle));
      bulges.push(0);
    }

    // 5. Left flank end at base/root + root land arc to next tooth
    if (rootBelowBase) {
      const [baseX, baseY] = flankCoords[0];
      points.push(rotPt(baseX, -baseY, leftBaseAngle));
      bulges.push(0);
      points.push(xf([rf * Math.cos(leftBaseAngle), rf * Math.sin(leftBaseAngle)]));
      bulges.push(rootArcBulge);
    } else {
      const [rootX, rootY] = flankCoords[0];
      points.push(rotPt(rootX, -rootY, leftBaseAngle));
      bulges.push(rootArcBulge);
    }
  }

  const gearPolygon: Extract<SketchShape, { kind: 'polygon' }> = {
    kind: 'polygon',
    points,
    bulges,
    closed: true,
    parametricProfile: meta,
  };

  const shapes: SketchShape[] = [gearPolygon];

  if (boreDiameter > 0) {
    if (keyway && keywayDims) {
      const boreKeyway = buildKeywayPolygonCore(
        boreDiameter,
        keywayDims.keyWidth,
        keywayDims.hubDepth,
        'hub',
        center,
        rotationDeg,
        meta,
      );
      shapes.push(boreKeyway.polygon);
    } else {
      shapes.push({
        kind: 'circle',
        c: [...center],
        r: boreDiameter / 2,
        parametricProfile: meta,
      });
    }
  }

  return {
    shapes,
    spec,
    summary: {
      kind: 'involute-gear',
      module: m,
      teeth: z,
      pressureAngleDeg,
      profileShift,
      pitchDiameter: 2 * rp,
      baseDiameter: 2 * rb,
      addendumDiameter: 2 * ra,
      rootDiameter: 2 * rf,
      boreDiameter,
      hasKeyway: keyway,
      ...(keywayDims ? { keyway: keywayDims } : {}),
      center,
      rotationDeg,
    },
  };
}

// ---------------------------------------------------------------------------
// 2. Bolt Circle Profile 2D
// ---------------------------------------------------------------------------

/**
 * Builds an exact analytic 2D bolt circle pattern (`Circle[]`) with optional concentric flange
 * outer circle, center bore circle, and per-index skips, enforcing non-overlapping hole spacing
 * and inner/outer radial clearances.
 */
export function buildBoltCircleProfile2D(
  input: BoltCircleProfileInput,
): ParametricProfileBuildResult<BoltCircleProfileSpec, BoltCircleProfileSummary> {
  if (!input || typeof input !== 'object') {
    throw refusal('VALUE', 'Bolt circle spec must be an object.');
  }

  const pcd = requireRange('pcd', input.pcd, 2, 2000);
  const holeDiameter = requireRange('holeDiameter', input.holeDiameter, 0.2, 500);
  const count = requireIntRange('count', input.count, 2, 64);
  const startAngleDeg = input.startAngleDeg === undefined
    ? 0
    : cleanZero(requireFiniteNumber('startAngleDeg', input.startAngleDeg));
  const centerHoleDiameter = input.centerHoleDiameter === undefined
    ? 0
    : requireFiniteNumber('centerHoleDiameter', input.centerHoleDiameter);
  const outerDiameter = input.outerDiameter === undefined
    ? 0
    : requireFiniteNumber('outerDiameter', input.outerDiameter);
  const center = parseCenter(input.center);

  if (centerHoleDiameter < 0) {
    throw refusal('VALUE', `centerHoleDiameter must be >= 0 (got ${centerHoleDiameter}).`, {
      field: 'centerHoleDiameter',
      value: centerHoleDiameter,
    });
  }
  if (outerDiameter < 0) {
    throw refusal('VALUE', `outerDiameter must be >= 0 (got ${outerDiameter}).`, {
      field: 'outerDiameter',
      value: outerDiameter,
    });
  }

  const skipSet = new Set<number>();
  if (input.skipIndices !== undefined) {
    if (!Array.isArray(input.skipIndices)) {
      throw refusal('VALUE', 'skipIndices must be an array of integer hole indices.', { field: 'skipIndices' });
    }
    for (const idx of input.skipIndices) {
      const validIdx = requireIntRange('skipIndices[]', idx, 0, count - 1);
      skipSet.add(validIdx);
    }
  }
  if (skipSet.size >= count) {
    throw refusal('VALUE', 'skipIndices cannot skip every bolt hole in the pattern.', {
      field: 'skipIndices',
      count,
      skipped: skipSet.size,
    });
  }

  const chordSpacing = pcd * Math.sin(Math.PI / count);
  if (chordSpacing <= holeDiameter + CLEARANCE_EPS) {
    throw refusal(
      'VALUE',
      `Bolt holes overlap: chord spacing (${chordSpacing.toFixed(4)} mm) must exceed holeDiameter (${holeDiameter} mm) + ${CLEARANCE_EPS} mm.`,
      { field: 'holeDiameter', chordSpacing, holeDiameter, pcd, count },
    );
  }

  const rPcd = pcd / 2;
  const rHole = holeDiameter / 2;

  if (centerHoleDiameter > 0 && rPcd - rHole <= centerHoleDiameter / 2 + CLEARANCE_EPS) {
    throw refusal(
      'VALUE',
      `Center hole (${centerHoleDiameter} mm) overlaps bolt circle holes (inner bolt edge radius ${(rPcd - rHole).toFixed(4)} mm).`,
      { field: 'centerHoleDiameter', centerHoleDiameter, pcd, holeDiameter },
    );
  }

  if (outerDiameter > 0 && outerDiameter / 2 <= rPcd + rHole + CLEARANCE_EPS) {
    throw refusal(
      'VALUE',
      `Outer flange diameter (${outerDiameter} mm) is too small to enclose bolt holes (outer bolt edge radius ${(rPcd + rHole).toFixed(4)} mm).`,
      { field: 'outerDiameter', outerDiameter, pcd, holeDiameter },
    );
  }

  const sortedSkips = [...skipSet].sort((a, b) => a - b);
  const normalizedParams: BoltCircleProfileParams = {
    pcd,
    holeDiameter,
    count,
    startAngleDeg,
    centerHoleDiameter,
    outerDiameter,
    center,
    ...(sortedSkips.length > 0 ? { skipIndices: sortedSkips } : {}),
  };
  const spec: BoltCircleProfileSpec = { kind: 'bolt-circle', ...normalizedParams };
  const meta: SketchParametricProfileMeta = { kind: 'bolt-circle', params: normalizedParams };

  const shapes: SketchShape[] = [];

  if (outerDiameter > 0) {
    shapes.push({
      kind: 'circle',
      c: [...center],
      r: outerDiameter / 2,
      parametricProfile: meta,
    });
  }

  const startRad = startAngleDeg * DEG_TO_RAD;
  const stepRad = (2 * Math.PI) / count;
  for (let i = 0; i < count; i++) {
    if (skipSet.has(i)) continue;
    const ang = startRad + i * stepRad;
    shapes.push({
      kind: 'circle',
      c: [cleanZero(center[0] + rPcd * Math.cos(ang)), cleanZero(center[1] + rPcd * Math.sin(ang))],
      r: rHole,
      parametricProfile: meta,
    });
  }

  if (centerHoleDiameter > 0) {
    shapes.push({
      kind: 'circle',
      c: [...center],
      r: centerHoleDiameter / 2,
      parametricProfile: meta,
    });
  }

  return {
    shapes,
    spec,
    summary: {
      kind: 'bolt-circle',
      pcd,
      holeDiameter,
      totalCount: count,
      activeHoleCount: count - skipSet.size,
      skippedCount: skipSet.size,
      chordSpacing,
      startAngleDeg,
      centerHoleDiameter,
      outerDiameter,
      center,
    },
  };
}

// ---------------------------------------------------------------------------
// 3. Keyway Shaft / Hub Profile 2D
// ---------------------------------------------------------------------------

/**
 * Builds an exact analytic 2D keyway shaft or hub bore profile using exact circle-line
 * intersection and exact circular arc bulge `Math.tan(remainingSweep / 4)` (zero polyline
 * approximation). Defaults `keyWidth` and `keyDepth` to DIN 6885-1 standard values.
 */
export function buildKeywayShaftProfile2D(
  input: KeywayShaftProfileInput,
): ParametricProfileBuildResult<KeywayShaftProfileSpec, KeywayShaftProfileSummary> {
  if (!input || typeof input !== 'object') {
    throw refusal('VALUE', 'Keyway shaft spec must be an object.');
  }

  const diameter = requireRange('diameter', input.diameter, 4, 500);
  if (input.mode !== 'shaft' && input.mode !== 'hub') {
    throw refusal('VALUE', `mode must be 'shaft' or 'hub' (got ${String(input.mode)}).`, {
      field: 'mode',
      value: input.mode,
    });
  }
  const mode = input.mode;
  const din = din6885KeywayForDiameter(diameter);
  const keyWidth = input.keyWidth === undefined
    ? din.keyWidth
    : requireFiniteNumber('keyWidth', input.keyWidth);
  const keyDepth = input.keyDepth === undefined
    ? (mode === 'shaft' ? din.shaftDepth : din.hubDepth)
    : requireFiniteNumber('keyDepth', input.keyDepth);

  if (keyWidth <= 0) {
    throw refusal('VALUE', `keyWidth must be > 0 (got ${keyWidth}).`, { field: 'keyWidth', value: keyWidth });
  }
  if (keyDepth <= 0) {
    throw refusal('VALUE', `keyDepth must be > 0 (got ${keyDepth}).`, { field: 'keyDepth', value: keyDepth });
  }

  const center = parseCenter(input.center);
  const rotationDeg = parseRotationDeg(input.rotationDeg);

  const normalizedParams: KeywayShaftProfileParams = {
    diameter,
    keyWidth,
    keyDepth,
    mode,
    center,
    rotationDeg,
  };
  const spec: KeywayShaftProfileSpec = { kind: 'keyway-shaft', ...normalizedParams };
  const meta: SketchParametricProfileMeta = { kind: 'keyway-shaft', params: normalizedParams };

  const { polygon, arcSweepRad, exactArea } = buildKeywayPolygonCore(
    diameter,
    keyWidth,
    keyDepth,
    mode,
    center,
    rotationDeg,
    meta,
  );

  return {
    shapes: [polygon],
    spec,
    summary: {
      kind: 'keyway-shaft',
      diameter,
      radius: diameter / 2,
      mode,
      keyWidth,
      keyDepth,
      arcSweepRad,
      exactArea,
      center,
      rotationDeg,
    },
  };
}

// ---------------------------------------------------------------------------
// 4. Hex Nut Profile 2D
// ---------------------------------------------------------------------------

/**
 * Builds an exact regular hexagon profile with circumradius `R = acrossFlats / Math.sqrt(3)`
 * and optional concentric bore `Circle`.
 */
export function buildHexNutProfile2D(
  input: HexNutProfileInput,
): ParametricProfileBuildResult<HexNutProfileSpec, HexNutProfileSummary> {
  if (!input || typeof input !== 'object') {
    throw refusal('VALUE', 'Hex nut spec must be an object.');
  }

  const acrossFlats = requireRange('acrossFlats', input.acrossFlats, 2, 500);
  const boreDiameter = input.boreDiameter === undefined
    ? 0
    : requireFiniteNumber('boreDiameter', input.boreDiameter);

  if (boreDiameter < 0) {
    throw refusal('VALUE', `boreDiameter must be >= 0 (got ${boreDiameter}).`, {
      field: 'boreDiameter',
      value: boreDiameter,
    });
  }
  if (boreDiameter > 0 && boreDiameter >= acrossFlats - 0.5) {
    throw refusal(
      'VALUE',
      `boreDiameter (${boreDiameter} mm) must be strictly less than acrossFlats - 0.5 (${(acrossFlats - 0.5).toFixed(4)} mm).`,
      { field: 'boreDiameter', boreDiameter, acrossFlats },
    );
  }

  const center = parseCenter(input.center);
  const rotationDeg = parseRotationDeg(input.rotationDeg);

  const circumradius = acrossFlats / Math.sqrt(3);
  const xf = makeTransform(center, rotationDeg);

  const points: [number, number][] = [];
  for (let k = 0; k < 6; k++) {
    const angle = (k * Math.PI) / 3;
    points.push(xf([circumradius * Math.cos(angle), circumradius * Math.sin(angle)]));
  }

  const normalizedParams: HexNutProfileParams = {
    acrossFlats,
    boreDiameter,
    center,
    rotationDeg,
  };
  const spec: HexNutProfileSpec = { kind: 'hex-nut', ...normalizedParams };
  const meta: SketchParametricProfileMeta = { kind: 'hex-nut', params: normalizedParams };

  const hexPolygon: Extract<SketchShape, { kind: 'polygon' }> = {
    kind: 'polygon',
    points,
    closed: true,
    parametricProfile: meta,
  };

  const shapes: SketchShape[] = [hexPolygon];
  if (boreDiameter > 0) {
    shapes.push({
      kind: 'circle',
      c: [...center],
      r: boreDiameter / 2,
      parametricProfile: meta,
    });
  }

  const hexArea = (Math.sqrt(3) / 2) * acrossFlats * acrossFlats;
  const boreArea = boreDiameter > 0 ? Math.PI * (boreDiameter / 2) * (boreDiameter / 2) : 0;

  return {
    shapes,
    spec,
    summary: {
      kind: 'hex-nut',
      acrossFlats,
      acrossCorners: 2 * circumradius,
      circumradius,
      boreDiameter,
      exactArea: hexArea - boreArea,
      center,
      rotationDeg,
    },
  };
}

// ---------------------------------------------------------------------------
// Unified SSOT Dispatcher (Create + Re-Edit)
// ---------------------------------------------------------------------------

/**
 * Unified single-source-of-truth dispatcher for creating and re-editing any parametric 2D sketch
 * standard profile (`involute-gear`, `bolt-circle`, `keyway-shaft`, `hex-nut`).
 */
export function buildParametricSketchProfile2D(
  spec: ParametricSketchProfileSpec,
): ParametricProfileBuildResult {
  if (!spec || typeof spec !== 'object' || !('kind' in spec)) {
    throw refusal('VALUE', 'Parametric profile spec must be an object with a valid kind.');
  }
  switch (spec.kind) {
    case 'involute-gear':
      return buildInvoluteGearProfile2D(spec);
    case 'bolt-circle':
      return buildBoltCircleProfile2D(spec);
    case 'keyway-shaft':
      return buildKeywayShaftProfile2D(spec);
    case 'hex-nut':
      return buildHexNutProfile2D(spec);
    default: {
      const unknownKind = (spec as { kind?: unknown }).kind;
      throw refusal('VALUE', `Unknown parametric sketch profile kind: ${String(unknownKind)}.`, {
        field: 'kind',
        value: unknownKind,
      });
    }
  }
}
