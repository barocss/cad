import { encodeBinaryStl, readStl } from '@barocss/cad';
import type { BodyResult } from '@barocss/cad-model/engine';
import { MM_PER_INCH } from '@barocss/cad-model/util/units';

export type StlQualityPreset = 'automatic' | '8' | '16' | '32';
export type StlExportFormat = 'binary' | 'ascii-named-faces';
export type StlExportUnit = 'mm' | 'm' | 'in';
export type StlExportTargetScope = 'all' | 'visible' | `body:${string}`;

export const STL_EXPORT_UNITS: readonly { readonly value: StlExportUnit; readonly label: string; readonly scale: number }[] = [
  { value: 'mm', label: 'Millimetres (mm)', scale: 1 },
  { value: 'm', label: 'Metres (m)', scale: 0.001 },
  { value: 'in', label: 'Inches (in)', scale: 1 / MM_PER_INCH },
];

export function stlUnitScale(unit: StlExportUnit): number {
  return unit === 'm' ? 0.001 : unit === 'in' ? 1 / MM_PER_INCH : 1;
}

/** Rescale binary STL coordinates from mm into the requested export unit with Float32 collapse/range validation. */
export function rescaleBinaryStl(bytes: Uint8Array, unit: StlExportUnit, header?: string): Uint8Array {
  const scale = stlUnitScale(unit);
  if (scale === 1 && header === undefined) return bytes;
  const raw = readStl(bytes);
  const scaled = new Float64Array(raw.length);
  for (let i = 0; i < raw.length; i++) scaled[i] = raw[i] * scale;
  const indices = Uint32Array.from({ length: raw.length / 3 }, (_, i) => i);
  const baseHeader = header ?? new TextDecoder('ascii').decode(bytes.subarray(0, 80)).replace(/\0+$/, '');
  return encodeBinaryStl(scaled, indices, baseHeader, { normalsFromEncodedVertices: true });
}

export interface StlApproximationBounds {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly size: readonly [number, number, number];
}

export interface StlApproximationOptions {
  readonly unit?: StlExportUnit;
  readonly stlFormat?: StlExportFormat;
  readonly targetScope?: StlExportTargetScope;
  readonly targetLabel?: string;
  readonly omittedHiddenCount?: number;
  readonly omittedUnselectedCount?: number;
  readonly sourceRevision?: string;
}

export interface StlApproximationReport {
  readonly format: 'binary-stl' | 'ascii-stl';
  readonly coordinateType: 'float32' | 'ascii-decimal';
  readonly unit: StlExportUnit;
  readonly unitScaleFactor: number;
  readonly unitEmbedded: false;
  readonly targetScope: StlExportTargetScope;
  readonly quality: StlQualityPreset;
  readonly segmentsPerQuarter: 8 | 16 | 32;
  readonly angularStepDeg: number;
  readonly mayFallbackToDisplayMesh: boolean;
  readonly boundsMM: StlApproximationBounds | null;
  readonly boundsInUnit: StlApproximationBounds | null;
  readonly curvedFaceCount: number;
  readonly analyticRadiusCount: number;
  readonly maxRadiusMM: number | null;
  readonly minRadiusMM: number | null;
  readonly hasFreeformCurved: boolean;
  readonly hasFacetedBody: boolean;
  readonly maxCircularSagittaMM: number | null;
  readonly maxCircularSagittaInUnit: number | null;
  readonly float32HalfUlpMM: number;
  readonly float32HalfUlpInUnit: number;
  readonly compactSummary: string;
  readonly approximationLines: readonly string[];
}

/** Circular arc chord sagitta (mm) for radius R sampled at segmentsPerQuarter per 90 degrees. */
export function circularSagittaMM(radiusMM: number, segmentsPerQuarter: number): number {
  if (!(Number.isFinite(radiusMM) && radiusMM > 0 && Number.isFinite(segmentsPerQuarter) && segmentsPerQuarter > 0)) return 0;
  return radiusMM * (1 - Math.cos(Math.PI / (4 * segmentsPerQuarter)));
}

/** Worst-case single-axis IEEE-754 binary32 rounding error (half-ULP) at maxAbsCoord. */
export function float32HalfUlpMM(maxAbsCoord: number): number {
  if (!(Number.isFinite(maxAbsCoord) && maxAbsCoord > 0)) return 0;
  return 2 ** (Math.floor(Math.log2(maxAbsCoord)) - 24);
}

function fmtDim(value: number, unit: StlExportUnit): string {
  if (!Number.isFinite(value)) return '0';
  const factor = unit === 'm' ? 10000 : 1000;
  const rounded = Math.round(value * factor) / factor;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function fmtTol(value: number): string {
  if (!(Number.isFinite(value) && value > 0)) return '0';
  if (value >= 0.01) return value.toFixed(4).replace(/\.?0+$/, '');
  if (value >= 1e-4) return value.toFixed(5).replace(/\.?0+$/, '');
  return value.toExponential(2);
}

/** Declared STL approximation, unit, sampling, target-scope and native-bounds report. */
export function computeStlApproximation(
  bodies: readonly BodyResult[],
  quality: StlQualityPreset,
  hasPlacedParts: boolean,
  options: StlApproximationOptions = {},
): StlApproximationReport {
  const unit: StlExportUnit = options.unit ?? 'mm';
  const unitScaleFactor = stlUnitScale(unit);
  const targetScope: StlExportTargetScope = options.targetScope ?? 'all';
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

  const boundsInUnit: StlApproximationBounds | null = boundsMM
    ? {
        min: [boundsMM.min[0] * unitScaleFactor, boundsMM.min[1] * unitScaleFactor, boundsMM.min[2] * unitScaleFactor],
        max: [boundsMM.max[0] * unitScaleFactor, boundsMM.max[1] * unitScaleFactor, boundsMM.max[2] * unitScaleFactor],
        size: [boundsMM.size[0] * unitScaleFactor, boundsMM.size[1] * unitScaleFactor, boundsMM.size[2] * unitScaleFactor],
      }
    : null;

  const maxAbsCoordMM = boundsMM
    ? Math.max(...boundsMM.min.map(Math.abs), ...boundsMM.max.map(Math.abs))
    : 0;
  const maxAbsCoordInUnit = boundsInUnit
    ? Math.max(...boundsInUnit.min.map(Math.abs), ...boundsInUnit.max.map(Math.abs))
    : 0;
  const f32StepMM = float32HalfUlpMM(maxAbsCoordMM);
  const f32StepInUnit = float32HalfUlpMM(maxAbsCoordInUnit);

  const maxCircularSagittaMM = maxRadiusMM !== null
    ? circularSagittaMM(maxRadiusMM, segmentsPerQuarter)
    : curvedFaceCount === 0 && !hasFacetedBody && bodies.length > 0
      ? 0
      : null;
  const maxCircularSagittaInUnit = maxCircularSagittaMM !== null ? maxCircularSagittaMM * unitScaleFactor : null;
  const maxRadiusInUnit = maxRadiusMM !== null ? maxRadiusMM * unitScaleFactor : null;

  const sizeText = boundsInUnit ? `${boundsInUnit.size.map(v => fmtDim(v, unit)).join(' × ')} ${unit}` : null;
  const samplingText = `${segmentsPerQuarter} seg/90° (${angularStepDeg}°)`;
  const chordShort = maxCircularSagittaInUnit !== null && maxRadiusInUnit !== null
    ? `chord ≤ ${fmtTol(maxCircularSagittaInUnit)} ${unit} (R ${fmtDim(maxRadiusInUnit, unit)} ${unit})`
    : maxCircularSagittaInUnit === 0
      ? `planar (0 ${unit} chord)`
      : hasFreeformCurved
        ? 'freeform curved (variable chord)'
        : hasFacetedBody
          ? 'faceted mesh'
          : 'no bodies';

  const stlFormat = options.stlFormat ?? 'binary';
  const formatLabel = stlFormat === 'ascii-named-faces' ? 'ASCII Named-Face STL' : 'Binary STL';
  const compactSummary = [
    `${formatLabel} (${unit}, unitless)`,
    samplingText,
    chordShort,
    sizeText,
  ].filter(Boolean).join(' · ');

  const approximationLines: string[] = [
    stlFormat === 'ascii-named-faces'
      ? `Format & units: ASCII STL with named \`solid <faceName>\` patches, coordinates in ${unit} (unitless file — readers must select ${unit}${unit !== 'mm' ? `; scaled from native mm by ×${fmtTol(unitScaleFactor)}` : ''}).`
      : `Format & units: Binary STL, Float32 coordinates in ${unit} (unitless file — readers must select ${unit}${unit !== 'mm' ? `; scaled from native mm by ×${fmtTol(unitScaleFactor)}` : ''}).`,
    mayFallbackToDisplayMesh
      ? `Sampling: Automatic (kernel default ${segmentsPerQuarter} seg/90°, ${angularStepDeg}°/step; falls back to screen mesh if kernel tessellation refuses).`
      : `Sampling: ${segmentsPerQuarter} segments per 90° (${4 * segmentsPerQuarter} per circle, ${angularStepDeg}°/step).`,
  ];

  if (options.targetLabel || targetScope !== 'all') {
    const omittedParts: string[] = [];
    if (options.omittedHiddenCount) omittedParts.push(`${options.omittedHiddenCount} hidden excluded`);
    if (options.omittedUnselectedCount) omittedParts.push(`${options.omittedUnselectedCount} unselected excluded`);
    approximationLines.push(
      `Export target: ${options.targetLabel ?? targetScope}${omittedParts.length ? ` (${omittedParts.join(', ')})` : ''}.`,
    );
  }

  if (maxCircularSagittaInUnit !== null && maxRadiusInUnit !== null) {
    approximationLines.push(
      `Curved chord sagitta: ≤ ${fmtTol(maxCircularSagittaInUnit)} ${unit} on analytic radius ${fmtDim(maxRadiusInUnit, unit)} ${unit} (${analyticRadiusCount} curved ${analyticRadiusCount === 1 ? 'face' : 'faces'}${hasFreeformCurved ? '; freeform surfaces have variable deviation' : ''}).`,
    );
  } else if (maxCircularSagittaInUnit === 0) {
    approximationLines.push(`Curved chord sagitta: 0 ${unit} (planar faces only; exact up to Float32 coordinate rounding).`);
  } else if (hasFreeformCurved) {
    approximationLines.push('Curved chord sagitta: variable across freeform curved surfaces (not bounded by a single circular radius).');
  } else if (hasFacetedBody) {
    approximationLines.push('Faceted mesh body: existing triangles are written without curved surface re-sampling.');
  }

  if (boundsInUnit) {
    approximationLines.push(
      `Native bounds: ${boundsInUnit.size.map(v => fmtDim(v, unit)).join(' × ')} ${unit} (Float32 coordinate half-ULP ≤ ${fmtTol(f32StepInUnit)} ${unit}).`,
    );
  }
  if (hasPlacedParts) {
    approximationLines.push(
      quality === 'automatic'
        ? 'Assembly scope: root bodies only; visible placed instances are omitted.'
        : 'Assembly scope: explicit quality presets refuse documents with visible placed instances.',
    );
  }
  if (options.sourceRevision) {
    approximationLines.push(`Source revision: ${options.sourceRevision} (written to sidecar .source.json; not embedded inside STL triangles).`);
  }
  approximationLines.push('Approximation estimate for exported triangles; not a watertightness or manufacturing certificate.');

  return {
    format: stlFormat === 'ascii-named-faces' ? 'ascii-stl' : 'binary-stl',
    coordinateType: stlFormat === 'ascii-named-faces' ? 'ascii-decimal' : 'float32',
    unit,
    unitScaleFactor,
    unitEmbedded: false,
    targetScope,
    quality,
    segmentsPerQuarter,
    angularStepDeg,
    mayFallbackToDisplayMesh,
    boundsMM,
    boundsInUnit,
    curvedFaceCount,
    analyticRadiusCount,
    maxRadiusMM,
    minRadiusMM,
    hasFreeformCurved,
    hasFacetedBody,
    maxCircularSagittaMM,
    maxCircularSagittaInUnit,
    float32HalfUlpMM: f32StepMM,
    float32HalfUlpInUnit: f32StepInUnit,
    compactSummary,
    approximationLines,
  };
}
