export interface DatumSpec {
  readonly id: string;
  readonly axis: 'x' | 'y';
  readonly coordinate: number;
}

export type DimensionFeatureKind = 'hole' | 'slot' | 'boss' | 'edge';

export interface DimensionFeature2D {
  readonly id: string;
  readonly kind: DimensionFeatureKind;
  readonly centerX: number;
  readonly centerY: number;
  readonly diameter?: number;
  readonly width?: number;
  readonly height?: number;
}

export interface SheetBounds2D {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface AutoDimensionPlacement {
  readonly id: string;
  readonly axis: 'x' | 'y';
  readonly kind: 'baseline' | 'overall' | 'callout';
  readonly datumId?: string;
  readonly featureId: string;
  readonly value: number;
  readonly startCoord: number;
  readonly endCoord: number;
  readonly laneIndex: number;
  readonly offsetMM: number;
  readonly textX: number;
  readonly textY: number;
  readonly label: string;
}

export type DimensionDiagnosticCode =
  | 'DIM_UNDER_DEFINED'
  | 'DIM_REDUNDANT'
  | 'DIM_OVERLAP';

export interface DimensionCompletenessDiagnostic {
  readonly code: DimensionDiagnosticCode;
  readonly severity: 'warning' | 'error';
  readonly message: string;
  readonly featureId?: string;
  readonly dimensionIds?: readonly string[];
}

export interface AutoDimensionOptions {
  readonly bounds: SheetBounds2D;
  readonly datums: readonly DatumSpec[];
  readonly features: readonly DimensionFeature2D[];
  readonly baseOffsetMM?: number;
  readonly laneStepMM?: number;
  readonly minLabelGapMM?: number;
}

export interface AutoDimensionResult {
  readonly dimensions: readonly AutoDimensionPlacement[];
  readonly diagnostics: readonly DimensionCompletenessDiagnostic[];
  readonly complete: boolean;
}

const EPS = 1e-4;

function assertFinite(n: number, label: string): void {
  if (!Number.isFinite(n)) {
    throw new RangeError(`${label} must be finite`);
  }
}

export function assertFiniteDimensionPlacement(d: AutoDimensionPlacement): void {
  assertFinite(d.textX, `dimension(${d.id}).textX`);
  assertFinite(d.textY, `dimension(${d.id}).textY`);
  if (d.kind !== 'callout' || d.startCoord !== undefined) {
    assertFinite(d.startCoord, `dimension(${d.id}).startCoord`);
  }
  if (d.kind !== 'callout' || d.endCoord !== undefined) {
    assertFinite(d.endCoord, `dimension(${d.id}).endCoord`);
  }
}

function fmtDim(value: number): string {
  const abs = Math.abs(value);
  return Number.isInteger(Math.round(abs * 100) / 100)
    ? String(Math.round(abs))
    : abs.toFixed(2);
}

/**
 * Generates zero-overlap datum-driven baseline, overall, and callout 2D dimensions.
 * Shorter baseline spans occupy inner lanes so extension lines do not cross.
 */
export function solveZeroOverlapDimensions(
  options: AutoDimensionOptions,
): AutoDimensionResult {
  const { bounds, datums, features } = options;
  assertFinite(bounds.minX, 'bounds.minX');
  assertFinite(bounds.minY, 'bounds.minY');
  assertFinite(bounds.maxX, 'bounds.maxX');
  assertFinite(bounds.maxY, 'bounds.maxY');
  if (bounds.maxX <= bounds.minX || bounds.maxY <= bounds.minY) {
    throw new RangeError('bounds must have positive width and height');
  }

  const baseOffsetMM = options.baseOffsetMM ?? 12;
  const laneStepMM = options.laneStepMM ?? 8;
  const minLabelGapMM = options.minLabelGapMM ?? 6;
  if (
    !Number.isFinite(baseOffsetMM) || !(baseOffsetMM > 0)
    || !Number.isFinite(laneStepMM) || !(laneStepMM > 0)
    || !Number.isFinite(minLabelGapMM) || !(minLabelGapMM >= 0)
  ) {
    throw new RangeError('dimension spacing parameters must be valid finite positive numbers');
  }

  for (const d of datums) {
    assertFinite(d.coordinate, `datum(${d.id}).coordinate`);
  }

  const datumX = datums.find(d => d.axis === 'x') ?? {
    id: 'A',
    axis: 'x' as const,
    coordinate: bounds.minX,
  };
  const datumY = datums.find(d => d.axis === 'y') ?? {
    id: 'B',
    axis: 'y' as const,
    coordinate: bounds.minY,
  };
  assertFinite(datumX.coordinate, 'datumX.coordinate');
  assertFinite(datumY.coordinate, 'datumY.coordinate');

  const dimensions: AutoDimensionPlacement[] = [];
  const seenX = new Set<string>();
  const seenY = new Set<string>();

  const xItems: Array<{ feature: DimensionFeature2D; value: number; start: number; end: number }> = [];
  const yItems: Array<{ feature: DimensionFeature2D; value: number; start: number; end: number }> = [];

  for (const f of features) {
    assertFinite(f.centerX, `feature(${f.id}).centerX`);
    assertFinite(f.centerY, `feature(${f.id}).centerY`);
    if (f.diameter !== undefined) {
      assertFinite(f.diameter, `feature(${f.id}).diameter`);
    }
    if (f.width !== undefined) {
      assertFinite(f.width, `feature(${f.id}).width`);
    }
    if (f.height !== undefined) {
      assertFinite(f.height, `feature(${f.id}).height`);
    }

    const dx = Math.abs(f.centerX - datumX.coordinate);
    if (dx > EPS) {
      const key = `${Math.round(Math.min(datumX.coordinate, f.centerX) * 100)}:${Math.round(Math.max(datumX.coordinate, f.centerX) * 100)}`;
      if (!seenX.has(key)) {
        seenX.add(key);
        xItems.push({
          feature: f,
          value: dx,
          start: datumX.coordinate,
          end: f.centerX,
        });
      }
    }

    const dy = Math.abs(f.centerY - datumY.coordinate);
    if (dy > EPS) {
      const key = `${Math.round(Math.min(datumY.coordinate, f.centerY) * 100)}:${Math.round(Math.max(datumY.coordinate, f.centerY) * 100)}`;
      if (!seenY.has(key)) {
        seenY.add(key);
        yItems.push({
          feature: f,
          value: dy,
          start: datumY.coordinate,
          end: f.centerY,
        });
      }
    }
  }

  xItems.sort((a, b) => a.value - b.value || a.feature.id.localeCompare(b.feature.id));
  yItems.sort((a, b) => a.value - b.value || a.feature.id.localeCompare(b.feature.id));

  for (let lane = 0; lane < xItems.length; lane++) {
    const item = xItems[lane];
    const offsetMM = baseOffsetMM + lane * laneStepMM;
    const textY = bounds.minY - offsetMM;
    dimensions.push({
      id: `dim-x-${item.feature.id}`,
      axis: 'x',
      kind: 'baseline',
      datumId: datumX.id,
      featureId: item.feature.id,
      value: item.value,
      startCoord: item.start,
      endCoord: item.end,
      laneIndex: lane,
      offsetMM,
      textX: (item.start + item.end) / 2,
      textY,
      label: fmtDim(item.value),
    });
  }

  const overallW = bounds.maxX - bounds.minX;
  const overallXLane = xItems.length;
  const overallXOffset = baseOffsetMM + overallXLane * laneStepMM;
  dimensions.push({
    id: 'dim-x-overall',
    axis: 'x',
    kind: 'overall',
    featureId: 'overall',
    value: overallW,
    startCoord: bounds.minX,
    endCoord: bounds.maxX,
    laneIndex: overallXLane,
    offsetMM: overallXOffset,
    textX: (bounds.minX + bounds.maxX) / 2,
    textY: bounds.minY - overallXOffset,
    label: fmtDim(overallW),
  });

  for (let lane = 0; lane < yItems.length; lane++) {
    const item = yItems[lane];
    const offsetMM = baseOffsetMM + lane * laneStepMM;
    const textX = bounds.minX - offsetMM;
    dimensions.push({
      id: `dim-y-${item.feature.id}`,
      axis: 'y',
      kind: 'baseline',
      datumId: datumY.id,
      featureId: item.feature.id,
      value: item.value,
      startCoord: item.start,
      endCoord: item.end,
      laneIndex: lane,
      offsetMM,
      textX,
      textY: (item.start + item.end) / 2,
      label: fmtDim(item.value),
    });
  }

  const overallH = bounds.maxY - bounds.minY;
  const overallYLane = yItems.length;
  const overallYOffset = baseOffsetMM + overallYLane * laneStepMM;
  dimensions.push({
    id: 'dim-y-overall',
    axis: 'y',
    kind: 'overall',
    featureId: 'overall',
    value: overallH,
    startCoord: bounds.minY,
    endCoord: bounds.maxY,
    laneIndex: overallYLane,
    offsetMM: overallYOffset,
    textX: bounds.minX - overallYOffset,
    textY: (bounds.minY + bounds.maxY) / 2,
    label: fmtDim(overallH),
  });

  let calloutIdx = 0;
  for (const f of features) {
    if ((f.kind === 'hole' || f.kind === 'boss') && f.diameter !== undefined && f.diameter > 0) {
      const offsetMM = baseOffsetMM + calloutIdx * laneStepMM;
      dimensions.push({
        id: `callout-${f.id}`,
        axis: 'x',
        kind: 'callout',
        featureId: f.id,
        value: f.diameter,
        startCoord: f.centerX,
        endCoord: f.centerX,
        laneIndex: 100 + calloutIdx,
        offsetMM,
        textX: bounds.maxX + baseOffsetMM,
        textY: bounds.maxY - calloutIdx * laneStepMM,
        label: `Ø${fmtDim(f.diameter)}`,
      });
      calloutIdx++;
    }
  }

  const diagnostics = checkDimensionCompleteness(features, datums, dimensions, minLabelGapMM);
  const complete = !diagnostics.some(d => d.severity === 'error');
  return { dimensions, diagnostics, complete };
}

/**
 * Checks a set of 2D dimensions for under-defined features, redundant spans, and lane overlaps.
 */
export function checkDimensionCompleteness(
  features: readonly DimensionFeature2D[],
  datums: readonly DatumSpec[],
  dimensions: readonly AutoDimensionPlacement[],
  minLabelGapMM = 6,
): readonly DimensionCompletenessDiagnostic[] {
  if (!Number.isFinite(minLabelGapMM) || minLabelGapMM < 0) {
    throw new RangeError('minLabelGapMM must be a finite non-negative number');
  }
  const diagnostics: DimensionCompletenessDiagnostic[] = [];
  const datumX = datums.find(d => d.axis === 'x');
  const datumY = datums.find(d => d.axis === 'y');

  const spanMap = new Map<string, string[]>();
  for (const dim of dimensions) {
    if (dim.kind === 'callout') continue;
    const lo = Math.min(dim.startCoord, dim.endCoord);
    const hi = Math.max(dim.startCoord, dim.endCoord);
    const key = `${dim.axis}:${Math.round(lo * 100)}:${Math.round(hi * 100)}`;
    const list = spanMap.get(key) ?? [];
    list.push(dim.id);
    spanMap.set(key, list);
  }
  for (const ids of spanMap.values()) {
    if (ids.length > 1) {
      diagnostics.push({
        code: 'DIM_REDUNDANT',
        severity: 'warning',
        message: `Redundant dimensions share the same span: ${ids.join(', ')}`,
        dimensionIds: ids,
      });
    }
  }

  const byLane = new Map<string, AutoDimensionPlacement[]>();
  for (const dim of dimensions) {
    if (dim.kind === 'callout') continue;
    const key = `${dim.axis}:${dim.laneIndex}`;
    const list = byLane.get(key) ?? [];
    list.push(dim);
    byLane.set(key, list);
  }
  for (const laneDims of byLane.values()) {
    if (laneDims.length === 1) {
      const only = laneDims[0];
      if (!Number.isFinite(only.textX) || !Number.isFinite(only.textY)) {
        diagnostics.push({
          code: 'DIM_OVERLAP',
          severity: 'error',
          message: `Dimension label ${only.id} has non-finite coordinates`,
          dimensionIds: [only.id],
        });
      }
      continue;
    }
    for (let i = 0; i < laneDims.length; i++) {
      for (let j = i + 1; j < laneDims.length; j++) {
        const a = laneDims[i];
        const b = laneDims[j];
        const dist = Math.hypot(a.textX - b.textX, a.textY - b.textY);
        if (!Number.isFinite(dist) || dist < minLabelGapMM) {
          diagnostics.push({
            code: 'DIM_OVERLAP',
            severity: 'error',
            message: Number.isFinite(dist)
              ? `Dimension labels ${a.id} and ${b.id} overlap (${dist.toFixed(2)} mm < ${minLabelGapMM} mm)`
              : `Dimension labels ${a.id} and ${b.id} have non-finite coordinates`,
            dimensionIds: [a.id, b.id],
          });
        }
      }
    }
  }

  for (const f of features) {
    const onDatumX = datumX ? Math.abs(f.centerX - datumX.coordinate) <= EPS : false;
    const onDatumY = datumY ? Math.abs(f.centerY - datumY.coordinate) <= EPS : false;
    const hasX =
      onDatumX
      || dimensions.some(
        d =>
          d.axis === 'x'
          && d.kind !== 'callout'
          && (Math.abs(d.startCoord - f.centerX) <= EPS || Math.abs(d.endCoord - f.centerX) <= EPS),
      );
    const hasY =
      onDatumY
      || dimensions.some(
        d =>
          d.axis === 'y'
          && d.kind !== 'callout'
          && (Math.abs(d.startCoord - f.centerY) <= EPS || Math.abs(d.endCoord - f.centerY) <= EPS),
      );
    if (!hasX || !hasY) {
      diagnostics.push({
        code: 'DIM_UNDER_DEFINED',
        severity: 'error',
        message: `Feature ${f.id} is missing ${!hasX ? 'X' : ''}${!hasX && !hasY ? ' and ' : ''}${!hasY ? 'Y' : ''} location dimension`,
        featureId: f.id,
      });
    }
    if ((f.kind === 'hole' || f.kind === 'boss') && !dimensions.some(d => d.kind === 'callout' && d.featureId === f.id)) {
      diagnostics.push({
        code: 'DIM_UNDER_DEFINED',
        severity: 'warning',
        message: `Feature ${f.id} (${f.kind}) is missing a diameter callout`,
        featureId: f.id,
      });
    }
  }

  return diagnostics;
}

/**
 * Renders computed 2D dimensions as a deterministic SVG group element.
 */
export function renderDimensionsSvg(dimensions: readonly AutoDimensionPlacement[]): string {
  const parts: string[] = ['<g class="auto-dimensions" font-family="sans-serif" font-size="3.5">'];
  for (const d of dimensions) {
    assertFiniteDimensionPlacement(d);
    if (d.kind === 'callout') {
      parts.push(
        `  <text x="${d.textX.toFixed(2)}" y="${d.textY.toFixed(2)}" data-dim-id="${d.id}">${d.label}</text>`,
      );
    } else if (d.axis === 'x') {
      parts.push(
        `  <line x1="${d.startCoord.toFixed(2)}" y1="${d.textY.toFixed(2)}" x2="${d.endCoord.toFixed(2)}" y2="${d.textY.toFixed(2)}" stroke="#111" stroke-width="0.25" />`,
        `  <text x="${d.textX.toFixed(2)}" y="${(d.textY - 1).toFixed(2)}" text-anchor="middle" data-dim-id="${d.id}">${d.label}</text>`,
      );
    } else {
      parts.push(
        `  <line x1="${d.textX.toFixed(2)}" y1="${d.startCoord.toFixed(2)}" x2="${d.textX.toFixed(2)}" y2="${d.endCoord.toFixed(2)}" stroke="#111" stroke-width="0.25" />`,
        `  <text x="${(d.textX - 1).toFixed(2)}" y="${d.textY.toFixed(2)}" text-anchor="end" data-dim-id="${d.id}">${d.label}</text>`,
      );
    }
  }
  parts.push('</g>');
  return parts.join('\n');
}
