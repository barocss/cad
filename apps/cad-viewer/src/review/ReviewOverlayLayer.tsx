import { memo, useMemo, useSyncExternalStore } from 'react';
import type {
  ProjectedMeasurementOverlay,
  ProjectedSpatialPin,
  ReviewOverlayController,
  ReviewOverlayProjectionCamera,
  ReviewProjectionOptions,
} from '@barocss/viewer/review';

export interface ReviewOverlayLayerProps {
  readonly controller: ReviewOverlayController;
  readonly camera: ReviewOverlayProjectionCamera | null;
  readonly width: number;
  readonly height: number;
  readonly projectionOptions?: ReviewProjectionOptions;
  readonly onSelectPin?: (pinId: string) => void;
}

const PIN_FILL: Record<ProjectedSpatialPin['pin']['severity'], string> = {
  info: '#38bdf8',
  warning: '#f59e0b',
  issue: '#f43f5e',
};

/**
 * Shared React overlay layer for `@barocss/viewer/review` (`ReviewOverlayController`).
 * Renders projected 3D spatial pins, multi-measurement leader lines, and Before/After ghost
 * split-screen dividers with zero coupling to any host shell.
 */
export const ReviewOverlayLayer = memo(function ReviewOverlayLayer({
  controller,
  camera,
  width,
  height,
  projectionOptions,
  onSelectPin,
}: ReviewOverlayLayerProps) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);

  const projectedPins = useMemo<readonly ProjectedSpatialPin[]>(() => {
    if (!camera || !snapshot.pins.length || width <= 0 || height <= 0) return [];
    return controller.projectPins(camera, width, height, projectionOptions);
  }, [controller, camera, snapshot.pins, snapshot.selectedPinId, width, height, projectionOptions]);

  const projectedMeasurements = useMemo<readonly ProjectedMeasurementOverlay[]>(() => {
    if (!camera || !snapshot.measurements.length || width <= 0 || height <= 0) return [];
    return controller.projectMeasurements(camera, width, height, projectionOptions);
  }, [controller, camera, snapshot.measurements, width, height, projectionOptions]);

  const showSplit = snapshot.ghostDiff.active && snapshot.ghostDiff.mode === 'split';
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  if (!projectedPins.length && !projectedMeasurements.length && !showSplit) return null;

  const splitX = Math.round(snapshot.ghostDiff.splitRatio * width);

  return (
    <svg
      className="review-overlay-layer"
      data-testid="review-overlay-layer"
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
      aria-label="3D Review Overlay"
    >
      {showSplit && (
        <g data-testid="review-ghost-split" data-split-ratio={snapshot.ghostDiff.splitRatio}>
          <line x1={splitX} y1={0} x2={splitX} y2={height} stroke="#e2e8f0" strokeWidth={1.5} strokeDasharray="6 4" />
          <rect x={Math.max(6, splitX - 66)} y={10} width={58} height={20} rx={4} fill={snapshot.ghostDiff.beforeColor} fillOpacity={0.9} />
          <text x={Math.max(35, splitX - 37)} y={24} textAnchor="middle" fill="#ffffff" fontSize={11} fontWeight={700}>Before</text>
          <rect x={Math.min(width - 64, splitX + 8)} y={10} width={56} height={20} rx={4} fill={snapshot.ghostDiff.afterColor} fillOpacity={0.9} />
          <text x={Math.min(width - 36, splitX + 36)} y={24} textAnchor="middle" fill="#ffffff" fontSize={11} fontWeight={700}>After</text>
        </g>
      )}

      {projectedMeasurements.map(item => {
        if (!item.first.inFront || !item.second.inFront) return null;
        return (
          <g
            key={item.measurement.id}
            data-review-measurement={item.measurement.id}
            data-occluded={item.lineOccluded}
            opacity={item.lineOccluded ? 0.48 : 1}
          >
            <line
              x1={item.first.xCss}
              y1={item.first.yCss}
              x2={item.second.xCss}
              y2={item.second.yCss}
              stroke="#0f172a"
              strokeWidth={3}
              strokeDasharray={item.lineOccluded ? '4 3' : undefined}
            />
            <line
              x1={item.first.xCss}
              y1={item.first.yCss}
              x2={item.second.xCss}
              y2={item.second.yCss}
              stroke="#38bdf8"
              strokeWidth={1.5}
              strokeDasharray={item.lineOccluded ? '4 3' : undefined}
            />
            <circle cx={item.first.xCss} cy={item.first.yCss} r={3.5} fill="#38bdf8" stroke="#0f172a" strokeWidth={1.2} />
            <circle cx={item.second.xCss} cy={item.second.yCss} r={3.5} fill="#38bdf8" stroke="#0f172a" strokeWidth={1.2} />
            <rect
              x={item.midXCss - 34}
              y={item.midYCss - 11}
              width={68}
              height={20}
              rx={5}
              fill="#0f172a"
              fillOpacity={0.88}
              stroke="#38bdf8"
              strokeWidth={1}
            />
            <text x={item.midXCss} y={item.midYCss + 3} textAnchor="middle" fill="#f8fafc" fontSize={11} fontWeight={700}>
              {item.formattedDistance}
            </text>
          </g>
        );
      })}

      {projectedPins.map((item, idx) => {
        if (!item.inFront) return null;
        const fill = item.pin.resolved ? '#64748b' : PIN_FILL[item.pin.severity];
        return (
          <g
            key={item.pin.id}
            data-review-pin={item.pin.id}
            data-selected={item.selected}
            data-resolved={item.pin.resolved}
            data-occluded={item.occluded}
            opacity={item.occluded ? 0.45 : 1}
            style={{ pointerEvents: onSelectPin ? 'auto' : 'none', cursor: onSelectPin ? 'pointer' : 'default' }}
            onClick={onSelectPin ? () => onSelectPin(item.pin.id) : undefined}
          >
            <circle
              cx={item.xCss}
              cy={item.yCss}
              r={item.selected ? 11 : 9}
              fill={fill}
              stroke={item.selected ? '#ffffff' : '#0f172a'}
              strokeWidth={item.selected ? 2.2 : 1.5}
            />
            <text x={item.xCss} y={item.yCss + 3.5} textAnchor="middle" fill="#ffffff" fontSize={10} fontWeight={800}>
              {idx + 1}
            </text>
          </g>
        );
      })}
    </svg>
  );
});
