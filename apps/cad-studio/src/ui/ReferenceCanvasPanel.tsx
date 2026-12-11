import { useRef } from 'react';
import type { CanvasTraceChannelSummary, ReferenceCanvasesController } from '../state/useReferenceCanvases';
import { Icon } from './atoms';

import { NativeSelect } from '@/components/ui/native-select';

import { Button } from '@/components/ui/button';
function traceChannelLabel(channel: 'alpha' | 'luminance'): string {
  return channel === 'alpha' ? 'Transparency' : 'Brightness';
}

function formatTraceLoops(outerCount: number, holeCount: number): string {
  return `${outerCount} outer, ${holeCount} hole${holeCount === 1 ? '' : 's'}`;
}

export function ReferenceCanvasPanel({
  controller,
  inSketch = false,
}: {
  controller: ReferenceCanvasesController;
  inSketch?: boolean;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const {
    canvases, selected, setSelectedId, planeChoices, planeKeyFor,
    calibrating, traceSession, addFromFile, previewPatch, commitPatch, commitDraftIfAny,
    setHidden, remove, setPlaneChoice, detachPlane, startCalibration, cancelCalibration,
    setCalibrationTargetText, applyCalibration, openTrace, closeTrace,
    updateTraceOptions, commitTraceToSketch,
  } = controller;

  const activeCanvas = selected ?? (inSketch ? canvases[0] ?? null : null);
  if (!activeCanvas) return null;

  const isCalibratingThis = calibrating?.canvasId === activeCanvas.id;
  const isTracingThis = traceSession?.canvasId === activeCanvas.id;
  const widthMm = activeCanvas.widthPx * activeCanvas.scale;
  const heightMm = activeCanvas.heightPx * activeCanvas.scale;
  const currentPlaneKey = planeKeyFor(activeCanvas);

  return (
    <aside className="card props" aria-label="Reference canvas inspector">
      <div className="card-title flex items-center justify-between gap-2">
        <span>REFERENCE CANVAS</span>
        <div className="flex items-center gap-1">
          <input
            ref={fileInput}
            type="file"
            accept=".png,.jpg,.jpeg,.svg,image/png,image/jpeg,image/svg+xml"
            className="sr-only"
            aria-label="Replace or add reference canvas image"
            onChange={e => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void addFromFile(file);
            }}
          />
          <Button type="button" variant="outline" size="sm" aria-label="Add reference image" onClick={() => fileInput.current?.click()}>
            Add image
          </Button>
          {!inSketch && (
            <Button type="button" variant="outline" size="sm" aria-label="Close reference canvas inspector" onClick={() => {
              cancelCalibration();
              closeTrace();
              setSelectedId(null);
            }}>
              <Icon name="close" small />
            </Button>
          )}
        </div>
      </div>

      {canvases.length > 1 && (
        <label className="text-xs">
          Canvas
          <NativeSelect
            aria-label="Active reference canvas"
            value={activeCanvas.id}
            onChange={e => setSelectedId(e.target.value)}
          >
            {canvases.map(c => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </NativeSelect>
        </label>
      )}

      <div className="kv">
        <strong className="truncate">{activeCanvas.name}</strong>
        <span className="muted small">{widthMm.toFixed(1)} × {heightMm.toFixed(1)} mm ({activeCanvas.widthPx}×{activeCanvas.heightPx} px)</span>
      </div>

      {!inSketch && (
        <label className="flex flex-col gap-1 text-xs">
          <span>Placement plane</span>
          <NativeSelect
            aria-label="Reference canvas plane"
            value={currentPlaneKey}
            onChange={e => setPlaneChoice(activeCanvas.id, e.target.value)}
          >
            {planeChoices.map(choice => (
              <option key={choice.key} value={choice.key}>{choice.label}</option>
            ))}
            {currentPlaneKey === 'detached-construction' && (
              <option value="detached-construction">Detached Plane</option>
            )}
            {currentPlaneKey === 'custom-face' && (
              <option value="custom-face">Saved Planar Face</option>
            )}
          </NativeSelect>
          {activeCanvas.planeRef !== undefined && (
            <Button
              type="button"
              variant="outline" size="sm"
              aria-label="Detach reference canvas from construction plane"
              onClick={() => detachPlane(activeCanvas.id)}
            >
              Detach Plane
            </Button>
          )}
        </label>
      )}

      <label className="flex flex-col gap-1 text-xs">
        <span className="flex justify-between">
          <span>Opacity</span>
          <span className="muted">{Math.round(activeCanvas.opacity * 100)}%</span>
        </span>
        <input
          type="range"
          aria-label="Reference canvas opacity"
          min={0.05}
          max={1}
          step={0.05}
          value={activeCanvas.opacity}
          onChange={e => {
            const val = Number(e.target.value);
            if (Number.isFinite(val)) previewPatch(activeCanvas.id, { opacity: val });
          }}
          onPointerUp={() => commitDraftIfAny(activeCanvas.id)}
          onBlur={() => commitDraftIfAny(activeCanvas.id)}
          onKeyUp={() => commitDraftIfAny(activeCanvas.id)}
        />
      </label>

      {!inSketch && (
        <div className="grid grid-cols-2 gap-1.5 text-xs">
          <label>
            X offset (mm)
            <input
              type="number"
              aria-label="Canvas offset X"
              step={1}
              value={Number(activeCanvas.offsetX.toFixed(3))}
              onChange={e => {
                const v = Number(e.target.value);
                if (Number.isFinite(v)) commitPatch(activeCanvas.id, { offsetX: v });
              }}
            />
          </label>
          <label>
            Y offset (mm)
            <input
              type="number"
              aria-label="Canvas offset Y"
              step={1}
              value={Number(activeCanvas.offsetY.toFixed(3))}
              onChange={e => {
                const v = Number(e.target.value);
                if (Number.isFinite(v)) commitPatch(activeCanvas.id, { offsetY: v });
              }}
            />
          </label>
          <label>
            Rotation (°)
            <input
              type="number"
              aria-label="Canvas rotation degrees"
              step={5}
              value={Number(activeCanvas.rotationDeg.toFixed(2))}
              onChange={e => {
                const v = Number(e.target.value);
                if (Number.isFinite(v)) commitPatch(activeCanvas.id, { rotationDeg: v });
              }}
            />
          </label>
          <label>
            Scale (mm/px)
            <input
              type="number"
              aria-label="Canvas scale mm per pixel"
              step={0.05}
              min={0.0001}
              value={Number(activeCanvas.scale.toFixed(5))}
              onChange={e => {
                const v = Number(e.target.value);
                if (Number.isFinite(v) && v > 0) commitPatch(activeCanvas.id, { scale: v });
              }}
            />
          </label>
        </div>
      )}

      <div className="row-actions flex-wrap">
        <button
          type="button"
          className={'ghost' + (activeCanvas.flipX ? ' sel' : '')}
          aria-pressed={!!activeCanvas.flipX}
          aria-label="Flip canvas horizontally"
          onClick={() => commitPatch(activeCanvas.id, { flipX: !activeCanvas.flipX })}
        >
          Flip H
        </button>
        <button
          type="button"
          className={'ghost' + (activeCanvas.flipY ? ' sel' : '')}
          aria-pressed={!!activeCanvas.flipY}
          aria-label="Flip canvas vertically"
          onClick={() => commitPatch(activeCanvas.id, { flipY: !activeCanvas.flipY })}
        >
          Flip V
        </button>
        <Button
          type="button"
          variant="outline" size="sm"
          aria-label={activeCanvas.hidden ? 'Show canvas' : 'Hide canvas'}
          onClick={() => setHidden(activeCanvas.id, !activeCanvas.hidden)}
        >
          {activeCanvas.hidden ? 'Show' : 'Hide'}
        </Button>
        {!inSketch && (
          <Button
            type="button"
            variant="outline" size="sm"
            aria-label="Remove reference canvas"
            onClick={() => remove(activeCanvas.id)}
          >
            Delete
          </Button>
        )}
      </div>

      {!inSketch && (
        <div className="border-t border-[var(--line)] pt-2">
          <div className="row-actions">
            <button
              type="button"
              className={'ghost' + (isCalibratingThis ? ' sel' : '')}
              aria-label="Calibrate canvas"
              onClick={() => (isCalibratingThis ? cancelCalibration() : startCalibration(activeCanvas.id))}
            >
              <Icon name="straighten" small />
              <span>{isCalibratingThis ? 'Cancel calibrate' : 'Calibrate 2 points'}</span>
            </button>
            <button
              type="button"
              className={'ghost' + (isTracingThis ? ' sel' : '')}
              aria-label="Canvas to sketch"
              onClick={() => (isTracingThis ? closeTrace() : openTrace(activeCanvas.id))}
            >
              <Icon name="gesture" small />
              <span>{isTracingThis ? 'Close trace' : 'Canvas to Sketch'}</span>
            </button>
          </div>
        </div>
      )}

      {inSketch && (
        <div className="border-t border-[var(--line)] pt-2">
          <button
            type="button"
            className={'ghost w-full justify-center' + (isTracingThis ? ' sel' : '')}
            aria-label="Trace canvas into active sketch"
            onClick={() => (isTracingThis ? closeTrace() : openTrace(activeCanvas.id))}
          >
            <Icon name="gesture" small />
            <span>{isTracingThis ? 'Close Trace Preview' : 'Canvas to Sketch'}</span>
          </button>
        </div>
      )}

      {isCalibratingThis && (
        <div className="mt-2 rounded border border-[var(--line)] bg-[var(--bg)] p-2 text-xs" aria-label="Calibrate canvas controls">
          <p className="muted small mb-1.5">
            {!calibrating.pointA
              ? 'Step 1/3: Click point A directly on the reference image.'
              : !calibrating.pointB
                ? 'Step 2/3: Click point B directly on the reference image.'
                : `Measured ${calibrating.currentDistanceMm?.toFixed(2)} mm. Enter true physical distance (mm):`}
          </p>
          <div className="flex items-center gap-1.5">
            <input
              type="number"
              aria-label="Calibration true distance mm"
              min={0.001}
              step={1}
              disabled={!calibrating.pointA || !calibrating.pointB}
              value={calibrating.targetDistanceText}
              onChange={e => setCalibrationTargetText(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  applyCalibration();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  cancelCalibration();
                }
              }}
            />
            <button
              type="button"
              className="primary shrink-0"
              aria-label="Apply calibration distance"
              disabled={!calibrating.pointA || !calibrating.pointB || !(Number(calibrating.targetDistanceText) > 0)}
              onClick={() => applyCalibration()}
            >
              Apply
            </button>
          </div>
        </div>
      )}

      {isTracingThis && traceSession && (
        <div className="mt-2 rounded border border-[var(--line)] bg-[var(--bg)] p-2 text-xs" aria-label="Canvas to sketch controls">
          <div className="grid grid-cols-2 gap-1.5">
            <label className="col-span-2 flex flex-col gap-0.5">
              <span>Channel</span>
              <NativeSelect
                aria-label="Trace channel"
                value={traceSession.options.channel}
                onChange={e => {
                  const val = e.target.value;
                  const channel = val === 'alpha' || val === 'luminance' ? val : 'auto';
                  updateTraceOptions({ channel });
                }}
              >
                <option value="auto">Auto</option>
                <option value="alpha">Transparency</option>
                <option value="luminance">Brightness</option>
              </NativeSelect>
            </label>
            <label>
              Curve mode
              <NativeSelect
                aria-label="Trace curve mode"
                value={traceSession.options.curveMode}
                onChange={e => updateTraceOptions({ curveMode: e.target.value === 'spline' ? 'spline' : 'polyline' })}
              >
                <option value="polyline">Polylines</option>
                <option value="spline">Splines</option>
              </NativeSelect>
            </label>
            <label>
              Simplify (px)
              <input
                type="number"
                aria-label="Trace simplify tolerance"
                min={0.25}
                max={12}
                step={0.25}
                value={traceSession.options.simplifyPx}
                onChange={e => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v) && v >= 0.1) updateTraceOptions({ simplifyPx: v });
                }}
              />
            </label>
            <label className="col-span-2">
              <span className="flex justify-between">
                <span>Threshold</span>
                <span className="muted">{traceSession.options.threshold}</span>
              </span>
              <input
                type="range"
                aria-label="Trace threshold"
                min={8}
                max={248}
                step={1}
                value={traceSession.options.threshold}
                onChange={e => updateTraceOptions({ threshold: Number(e.target.value) })}
              />
            </label>
            <label>
              Smoothing
              <input
                type="number"
                aria-label="Trace smoothing"
                min={0}
                max={3}
                step={1}
                value={traceSession.options.smoothing}
                onChange={e => updateTraceOptions({ smoothing: Math.max(0, Math.min(3, Math.round(Number(e.target.value)))) })}
              />
            </label>
            <label>
              Min area (px²)
              <input
                type="number"
                aria-label="Trace minimum area"
                min={4}
                max={5000}
                step={4}
                value={traceSession.options.minAreaPx}
                onChange={e => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v) && v >= 1) updateTraceOptions({ minAreaPx: v });
                }}
              />
            </label>
          </div>
          <div className="mt-1.5 flex flex-wrap gap-3">
            <label className="inline-flex items-center gap-1">
              <input
                type="checkbox"
                aria-label="Invert trace foreground"
                checked={traceSession.options.invert}
                onChange={e => updateTraceOptions({ invert: e.target.checked })}
              />
              <span>Invert</span>
            </label>
            <label className="inline-flex items-center gap-1">
              <input
                type="checkbox"
                aria-label="Include inner holes in trace"
                checked={traceSession.options.includeHoles}
                onChange={e => updateTraceOptions({ includeHoles: e.target.checked })}
              />
              <span>Include holes</span>
            </label>
          </div>

          <div className="mt-2 space-y-1.5">
            {traceSession.running && <p className="muted small">Tracing contours…</p>}
            {traceSession.error && (
              <div className="rounded border border-[var(--warn)] bg-[var(--warn-soft)] p-1.5 text-[11px] leading-snug" role="status">
                <p>{traceSession.error}</p>
                {traceSession.options.channel === 'luminance'
                  && traceSession.alphaSummary
                  && traceSession.alphaSummary.contourCount > 0 && (
                    <button
                      type="button"
                      className="ghost tiny mt-1"
                      aria-label="Use Transparency channel"
                      onClick={() => updateTraceOptions({ channel: 'alpha' })}
                    >
                      Use Transparency ({formatTraceLoops(traceSession.alphaSummary.outerCount, traceSession.alphaSummary.holeCount)})
                    </button>
                  )}
              </div>
            )}
            {traceSession.preview && !traceSession.error && (
              <p className="muted small" role="status">
                Preview ({traceSession.options.channel === 'auto'
                  ? `Auto · ${traceChannelLabel(traceSession.preview.channelUsed)}`
                  : traceChannelLabel(traceSession.preview.channelUsed)}): {traceSession.preview.outerCount} outer, {traceSession.preview.holeCount} hole loop{traceSession.preview.holeCount === 1 ? '' : 's'} ({traceSession.preview.shapes.length} total).
              </p>
            )}
            {!traceSession.running && traceSession.disagreement && (() => {
              const d = traceSession.disagreement;
              const holeDiff = d.alpha.holeCount !== d.luminance.holeCount;
              const badgeCount = (summary: CanvasTraceChannelSummary) =>
                holeDiff
                  ? `${summary.holeCount} hole${summary.holeCount === 1 ? '' : 's'}`
                  : `${summary.outerCount} outer`;
              return (
                <div
                  className={traceSession.options.channel === 'alpha'
                    ? 'rounded border border-[var(--line)] bg-[var(--panel-solid)] p-1.5 text-[11px] leading-snug'
                    : 'rounded border border-[var(--warn)] bg-[var(--warn-soft)] p-1.5 text-[11px] leading-snug'}
                  aria-label="Trace channel choice notice"
                >
                  <p>
                    {traceSession.options.channel === 'auto'
                      ? `Transparent artwork has light/dark regions: Transparency keeps ${formatTraceLoops(d.alpha.outerCount, d.alpha.holeCount)} (opaque art solid); Brightness cuts ${formatTraceLoops(d.luminance.outerCount, d.luminance.holeCount)}.`
                      : traceSession.options.channel === 'luminance'
                        ? `Brightness cuts ${formatTraceLoops(d.luminance.outerCount, d.luminance.holeCount)} (treats opaque light areas as openings). Transparency keeps ${formatTraceLoops(d.alpha.outerCount, d.alpha.holeCount)}.`
                        : `Tracing Transparency (${formatTraceLoops(d.alpha.outerCount, d.alpha.holeCount)}). Brightness cuts ${formatTraceLoops(d.luminance.outerCount, d.luminance.holeCount)}.`}
                  </p>
                  <div className="mt-1 flex flex-wrap gap-1">
                    <button
                      type="button"
                      className={'ghost tiny' + (traceSession.preview?.channelUsed === 'alpha' ? ' sel border-[var(--accent)]! text-[var(--accent)]!' : '')}
                      aria-label="Use Transparency channel"
                      aria-pressed={traceSession.options.channel === 'alpha'}
                      onClick={() => updateTraceOptions({ channel: 'alpha' })}
                    >
                      Transparency ({badgeCount(d.alpha)})
                    </button>
                    <button
                      type="button"
                      className={'ghost tiny' + (traceSession.preview?.channelUsed === 'luminance' ? ' sel border-[var(--accent)]! text-[var(--accent)]!' : '')}
                      aria-label="Use Brightness channel"
                      aria-pressed={traceSession.options.channel === 'luminance'}
                      onClick={() => updateTraceOptions({ channel: 'luminance' })}
                    >
                      Brightness ({badgeCount(d.luminance)})
                    </button>
                  </div>
                </div>
              );
            })()}
            {!traceSession.running && !traceSession.error && traceSession.options.channel === 'alpha' && !traceSession.hasTransparency && (
              <div className="rounded border border-[var(--line)] bg-[var(--panel-solid)] p-1.5 text-[11px] leading-snug" aria-label="Opaque image channel hint">
                <p className="muted">Image has no transparent pixels; Transparency traces its outer boundary.</p>
                <button
                  type="button"
                  className="ghost tiny mt-1"
                  aria-label="Use Brightness channel"
                  onClick={() => updateTraceOptions({ channel: 'luminance' })}
                >
                  Use Brightness
                </button>
              </div>
            )}
          </div>

          <div className="row-actions mt-2 flex-wrap">
            {inSketch ? (
              <Button
                type="button"
                variant="default" size="sm" className="primary"
                aria-label="Insert traced shapes into active sketch"
                disabled={!traceSession.preview?.shapes.length}
                onClick={() => commitTraceToSketch('active')}
              >
                Insert into Active Sketch
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="default" size="sm" className="primary"
                  aria-label="Create sketch from canvas trace"
                  disabled={!traceSession.preview?.shapes.length}
                  onClick={() => commitTraceToSketch('new')}
                >
                  Create Sketch
                </Button>
                <Button
                  type="button"
                  variant="outline" size="sm"
                  aria-label="Create and edit sketch from canvas trace"
                  disabled={!traceSession.preview?.shapes.length}
                  onClick={() => commitTraceToSketch('new-and-edit')}
                >
                  Create &amp; Edit
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
