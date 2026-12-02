import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { clampCompareSplit, stepCompareSplit, type RenderCompareState, type RenderShot } from '../state/renderShots';
import { Icon } from './atoms';
import './renderCompare.css';

export interface RenderCompareOverlayProps {
  compare: RenderCompareState;
  shots: readonly RenderShot[];
  stripCollapsed?: boolean;
  labelsTop?: number;
  onSplitChange(split: number): void;
  onExit(): void;
}

/** Keyboard delta helper exported for deterministic unit testing. */
export function compareSliderSplitForKey(
  currentSplit: number,
  key: string,
  shiftKey = false,
): { handled: boolean; nextSplit?: number; exit?: boolean } {
  const step = shiftKey ? 0.01 : 0.05;
  switch (key) {
    case 'ArrowLeft':
    case 'ArrowDown':
      return { handled: true, nextSplit: stepCompareSplit(currentSplit, -step) };
    case 'ArrowRight':
    case 'ArrowUp':
      return { handled: true, nextSplit: stepCompareSplit(currentSplit, step) };
    case 'PageDown':
      return { handled: true, nextSplit: stepCompareSplit(currentSplit, -0.1) };
    case 'PageUp':
      return { handled: true, nextSplit: stepCompareSplit(currentSplit, 0.1) };
    case 'Home':
      return { handled: true, nextSplit: 0 };
    case 'End':
      return { handled: true, nextSplit: 1 };
    case 'Escape':
      return { handled: true, exit: true };
    default:
      return { handled: false };
  }
}

/**
 * Interactive A/B wipe compare overlay over the Render viewport.
 * - Shot A vs Live Viewport: passes pointer events outside the divider through to the live WebGPU canvas.
 * - Shot A vs Shot B: isolates pointer events from the hidden live viewport and allows scrubbing the wipe.
 */
export function RenderCompareOverlay({
  compare,
  shots,
  stripCollapsed = false,
  labelsTop,
  onSplitChange,
  onExit,
}: RenderCompareOverlayProps) {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const [dragging, setDragging] = useState(false);

  const targetB = compare.targetB;
  const shotA = compare.shotAId ? shots.find(s => s.id === compare.shotAId) ?? null : null;
  const shotB = targetB.kind === 'shot' ? shots.find(s => s.id === targetB.shotId) ?? null : null;

  const stopDrag = useCallback(() => {
    dragCleanupRef.current?.();
    dragCleanupRef.current = null;
    setDragging(false);
  }, []);

  useEffect(() => () => { stopDrag(); }, [stopDrag]);

  // Also ensure any active drag listeners are removed immediately if compare exits or shots disappear.
  useEffect(() => {
    if (!compare.active || !shotA) stopDrag();
  }, [compare.active, shotA, stopDrag]);

  if (!compare.active || !shotA) return null;

  const split = clampCompareSplit(compare.split);
  const pct = Math.round(split * 100);
  const pctExact = split * 100;
  const isLiveCompare = compare.targetB.kind === 'live' || !shotB;
  const targetBTitle = isLiveCompare ? 'Live Viewport' : shotB.label;
  const targetBSub = isLiveCompare ? 'Interactive WebGPU' : `${shotB.metadata.materialPreset} · ${shotB.metadata.environmentKind}`;

  const updateFromClientX = (clientX: number) => {
    const el = overlayRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (!(rect.width > 0)) return;
    onSplitChange(clampCompareSplit((clientX - rect.left) / rect.width, split));
  };

  const beginDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    stopDrag();
    setDragging(true);
    handleRef.current?.focus({ preventScroll: true });
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch { /* synthetic or unsupported capture */ }
    updateFromClientX(event.clientX);

    const onMove = (moveEvent: PointerEvent) => {
      updateFromClientX(moveEvent.clientX);
    };
    const onEnd = () => {
      stopDrag();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    dragCleanupRef.current = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
    };
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const outcome = compareSliderSplitForKey(split, event.key, event.shiftKey);
    if (!outcome.handled) return;
    event.preventDefault();
    event.stopPropagation();
    if (outcome.exit) onExit();
    else if (outcome.nextSplit !== undefined) onSplitChange(outcome.nextSplit);
  };

  return (
    <div
      ref={overlayRef}
      className="render-compare-overlay"
      data-compare-mode={isLiveCompare ? 'shot-vs-live' : 'shot-vs-shot'}
      data-compare-split={split.toFixed(4)}
      data-strip-collapsed={stripCollapsed ? 'true' : 'false'}
      onPointerDown={isLiveCompare ? undefined : beginDrag}
      aria-label="Render compare viewport overlay"
    >
      {!isLiveCompare && shotB && (
        <div className="render-compare-pane render-compare-pane-b" data-compare-side="B">
          <img
            className="render-compare-pane-img"
            src={shotB.imageUrl}
            alt={`Compare B: ${shotB.label}`}
            draggable={false}
          />
        </div>
      )}

      <div
        className="render-compare-pane render-compare-pane-a"
        data-compare-side="A"
        style={{ clipPath: `inset(0 ${(100 - pctExact).toFixed(4)}% 0 0)` }}
      >
        <img
          className="render-compare-pane-img"
          src={shotA.imageUrl}
          alt={`Compare A: ${shotA.label}`}
          draggable={false}
        />
      </div>

      <div
        className="render-compare-labels"
        style={labelsTop !== undefined ? { top: `${Math.max(150, labelsTop)}px` } : undefined}
        aria-hidden="true"
      >
        <div className="render-compare-label" data-compare-badge="A" data-dimmed={split < 0.08 ? 'true' : undefined}>
          <span className="render-compare-badge-dot slot-a">A</span>
          <span className="render-compare-label-text">
            <span className="render-compare-label-title">{shotA.label}</span>
            <span className="render-compare-label-sub">{shotA.metadata.materialPreset} · {shotA.metadata.environmentKind}</span>
          </span>
        </div>

        <div className="render-compare-label" data-compare-badge="B" data-dimmed={split > 0.92 ? 'true' : undefined}>
          <span className="render-compare-badge-dot slot-b">B</span>
          <span className="render-compare-label-text">
            <span className="render-compare-label-title">{targetBTitle}</span>
            <span className="render-compare-label-sub">{targetBSub}</span>
          </span>
        </div>
      </div>

      <div
        className="render-compare-divider"
        data-dragging={dragging ? 'true' : undefined}
        style={{ left: `${pctExact.toFixed(4)}%` }}
        onPointerDown={beginDrag}
      >
        <div className="render-compare-divider-line" aria-hidden="true" />
        <div
          ref={handleRef}
          className="render-compare-handle"
          role="slider"
          tabIndex={0}
          aria-label="Render compare wipe slider"
          aria-orientation="horizontal"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          aria-valuetext={`${pct}% ${shotA.label} vs ${100 - pct}% ${targetBTitle}`}
          title="Drag or use Left/Right arrow keys to wipe A/B comparison (Shift for 1% step)"
          onKeyDown={handleKeyDown}
        >
          <Icon name="swap_horiz" small />
          <span>{pct}%</span>
        </div>
      </div>
    </div>
  );
}
