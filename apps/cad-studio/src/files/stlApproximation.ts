import type { BodyResult } from '@barocss/cad-model/engine';

export type StlQualityPreset = 'automatic' | '8' | '16' | '32';

export interface StlApproximationBounds {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly size: readonly [number, number, number];
}

export interface StlApproximationReport {
  readonly format: 'binary-stl';
  readonly coordinateType: 'float32';
  readonly unit: 'mm';
  readonly unitEmbedded: false;
  readonly quality: StlQualityPreset;
  readonly segmentsPerQuarter: 8 | 16 | 32;
  readonly angularStepDeg: number;
  readonly mayFallbackToDisplayMesh: boolean;
  readonly boundsMM: StlApproximationBounds | null;
  readonly curvedFaceCount: number;
  readonly analyticRadiusCount: number;
  readonly maxRadiusMM: number | null;
  readonly minRadiusMM: number | null;
  readonly hasFreeformCurved: boolean;
  readonly hasFacetedBody: boolean;
  readonly maxCircularSagittaMM: number | null;
  readonly float32HalfUlpMM: number;
  readonly compactSummary: string;
  readonly approximationLines: readonly string[];
}

/** Circular arc chord sagitta (mm) for radius R sampled at segmentsPerQuarter per 90 degrees. */
export function circularSagittaMM(radiusMM: number, segmentsPerQuarter: number): number {
  if (!(Number.isFinite(radiusMM) && radiusMM > 0 && Number.isFinite(segmentsPerQuarter) && segmentsPerQuarter > 0)) return 0;
  return radiusMM * (1 - Math.cos(Math.PI / (4 * segmentsPerQuarter)));
}

/** Worst-case single-axis IEEE-754 binary32 rounding error (half-ULP, mm) at maxAbsCoord. */
export function float32HalfUlpMM(maxAbsCoord: number): number {
  if (!(Number.isFinite(maxAbsCoord) && maxAbsCoord > 0)) return 0;
  return 2 ** (Math.floor(Math.log2(maxAbsCoord)) - 24);
}

function fmtMM(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 1000) / 1000;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function fmtTolMM(value: number): string {
  if (!(Number.isFinite(value) && value > 0)) return '0';
  if (value >= 0.01) return value.toFixed(4).replace(/\.?0+$/, '');
  if (value >= 1e-4) return value.toFixed(5).replace(/\.?0+$/, '');
  return value.toExponential(2);
}

/** Declared STL approximation, unit, sampling and native-bounds report for root bodies. */
export function computeStlApproximation(
  bodies: readonly BodyResult[],
  quality: StlQualityPreset,
  hasPlacedParts: boolean,
): StlApproximationReport {
  const segmentsPerQuarter: 8 | 16 | 32 = quality === '8' ? 8 : quality === '32' ? 32 : 16;
  const angularStepDeg = 90 / segmentsPerQuarter;
  const mayFallbackToDisplayMesh = quality === 'automatic';

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let hasBounds = false;
  let curvedFaceCount = 0;
  let analyticRadiusCount = 0;
  let maxRadiusMM: number | null = null;
  let minRadiusMM: number | null = null;
  let hasFreeformCurved = false;
  let hasFacetedBody = false;

  for (const body of bodies) {
    if (body.family === 'faceted') hasFacetedBody = true;
    const b = body.mesh.bounds;
    if (b && b.min.every(Number.isFinite) && b.max.every(Number.isFinite)) {
      hasBounds = true;
      minX = Math.min(minX, b.min[0]); minY = Math.min(minY, b.min[1]); minZ = Math.min(minZ, b.min[2]);
      maxX = Math.max(maxX, b.max[0]); maxY = Math.max(maxY, b.max[1]); maxZ = Math.max(maxZ, b.max[2]);
    }
    for (const face of body.mesh.faces) {
      if (face.kind !== 'curved' || face.facet) continue;
      curvedFaceCount++;
      const radius = face.exact?.kind === 'cylinder' ? face.exact.r : face.radius;
      if (typeof radius === 'number' && Number.isFinite(radius) && radius > 0) {
        analyticRadiusCount++;
        maxRadiusMM = maxRadiusMM === null ? radius : Math.max(maxRadiusMM, radius);
        minRadiusMM = minRadiusMM === null ? radius : Math.min(minRadiusMM, radius);
      } else {
        hasFreeformCurved = true;
      }
      if (face.freeform?.length) hasFreeformCurved = true;
    }
  }

  const boundsMM: StlApproximationBounds | null = hasBounds
    ? {
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
        size: [maxX - minX, maxY - minY, maxZ - minZ],
      }
    : null;

  const maxAbsCoord = boundsMM
    ? Math.max(...boundsMM.min.map(Math.abs), ...boundsMM.max.map(Math.abs))
    : 0;
  const f32Step = float32HalfUlpMM(maxAbsCoord);

  const maxCircularSagittaMM = maxRadiusMM !== null
    ? circularSagittaMM(maxRadiusMM, segmentsPerQuarter)
    : curvedFaceCount === 0 && !hasFacetedBody && bodies.length > 0
      ? 0
      : null;

  const sizeText = boundsMM ? `${boundsMM.size.map(fmtMM).join(' × ')} mm` : null;
  const samplingText = `${segmentsPerQuarter} seg/90° (${angularStepDeg}°)`;
  const chordShort = maxCircularSagittaMM !== null && maxRadiusMM !== null
    ? `chord ≤ ${fmtTolMM(maxCircularSagittaMM)} mm (R ${fmtMM(maxRadiusMM)} mm)`
    : maxCircularSagittaMM === 0
      ? 'planar (0 mm chord)'
      : hasFreeformCurved
        ? 'freeform curved (variable chord)'
        : hasFacetedBody
          ? 'faceted mesh'
          : 'no bodies';

  const compactSummary = [
    'Binary STL (mm, unitless)',
    samplingText,
    chordShort,
    sizeText,
  ].filter(Boolean).join(' · ');

  const approximationLines: string[] = [
    'Format & units: Binary STL, Float32 coordinates in mm (unitless file — readers must select mm).',
    mayFallbackToDisplayMesh
      ? `Sampling: Automatic (kernel default ${segmentsPerQuarter} seg/90°, ${angularStepDeg}°/step; falls back to screen mesh if kernel tessellation refuses).`
      : `Sampling: ${segmentsPerQuarter} segments per 90° (${4 * segmentsPerQuarter} per circle, ${angularStepDeg}°/step).`,
  ];

  if (maxCircularSagittaMM !== null && maxRadiusMM !== null) {
    approximationLines.push(
      `Curved chord sagitta: ≤ ${fmtTolMM(maxCircularSagittaMM)} mm on analytic radius ${fmtMM(maxRadiusMM)} mm (${analyticRadiusCount} curved ${analyticRadiusCount === 1 ? 'face' : 'faces'}${hasFreeformCurved ? '; freeform surfaces have variable deviation' : ''}).`,
    );
  } else if (maxCircularSagittaMM === 0) {
    approximationLines.push('Curved chord sagitta: 0 mm (planar faces only; exact up to Float32 coordinate rounding).');
  } else if (hasFreeformCurved) {
    approximationLines.push('Curved chord sagitta: variable across freeform curved surfaces (not bounded by a single circular radius).');
  } else if (hasFacetedBody) {
    approximationLines.push('Faceted mesh body: existing triangles are written without curved surface re-sampling.');
  }

  if (boundsMM) {
    approximationLines.push(
      `Native bounds: ${boundsMM.size.map(fmtMM).join(' × ')} mm (Float32 coordinate half-ULP ≤ ${fmtTolMM(f32Step)} mm).`,
    );
  }
  if (hasPlacedParts) {
    approximationLines.push(
      quality === 'automatic'
        ? 'Assembly scope: root bodies only; visible placed instances are omitted.'
        : 'Assembly scope: explicit quality presets refuse documents with visible placed instances.',
    );
  }
  approximationLines.push('Approximation estimate for exported triangles; not a watertightness or manufacturing certificate.');

  return {
    format: 'binary-stl',
    coordinateType: 'float32',
    unit: 'mm',
    unitEmbedded: false,
    quality,
    segmentsPerQuarter,
    angularStepDeg,
    mayFallbackToDisplayMesh,
    boundsMM,
    curvedFaceCount,
    analyticRadiusCount,
    maxRadiusMM,
    minRadiusMM,
    hasFreeformCurved,
    hasFacetedBody,
    maxCircularSagittaMM,
    float32HalfUlpMM: f32Step,
    compactSummary,
    approximationLines,
  };
}
