import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import type { RenderShotsController } from '../state/useRenderShots';
import { exportShotFilename, formatShotMetaSummary, formatShotTimestamp } from '../state/renderShots';
import { Icon } from './atoms';
import './renderCompare.css';

export interface RenderShotsStripProps {
  controller: Pick<
    RenderShotsController,
    | 'shots'
    | 'maxShots'
    | 'selectedShotId'
    | 'selectedShot'
    | 'compare'
    | 'capturing'
    | 'copiedShotId'
    | 'captureLiveShot'
    | 'selectShot'
    | 'deleteShot'
    | 'exportShot'
    | 'copyShot'
    | 'applyShotCamera'
    | 'toggleCompare'
    | 'compareShotVsLive'
    | 'setCompareShotA'
    | 'setCompareTargetB'
    | 'swapCompareSides'
    | 'resetCompareSplit'
  >;
  available: boolean;
  geometryReady: boolean;
  fileName?: string;
  collapsed?: boolean;
  onCollapsedChange?(collapsed: boolean): void;
  onBottomChange?(bottomPx: number): void;
}

/**
 * Compact session render history strip (up to 8 FIFO shots) and Compare controls
 * positioned cleanly at the top-left of the Render workspace stage.
 */
export function RenderShotsStrip({
  controller,
  available,
  geometryReady,
  fileName = 'render',
  collapsed: controlledCollapsed,
  onCollapsedChange,
  onBottomChange,
}: RenderShotsStripProps) {
  const stripRef = useRef<HTMLElement | null>(null);
  const [uncontrolledCollapsed, setUncontrolledCollapsed] = useState(false);
  const [shotFeedback, setShotFeedback] = useState<string | null>(null);
  const feedbackTimer = useRef<number | null>(null);
  const prevShotCount = useRef(controller.shots.length);
  const showFeedback = (msg: string) => {
    setShotFeedback(msg);
    if (feedbackTimer.current !== null && typeof window !== 'undefined') window.clearTimeout(feedbackTimer.current);
    if (typeof window !== 'undefined') {
      feedbackTimer.current = window.setTimeout(() => { setShotFeedback(null); feedbackTimer.current = null; }, 4500);
    }
  };
  useEffect(() => () => {
    if (feedbackTimer.current !== null && typeof window !== 'undefined') window.clearTimeout(feedbackTimer.current);
  }, []);
  useEffect(() => {
    if (controller.shots.length > prevShotCount.current) {
      const latest = controller.shots[controller.shots.length - 1];
      if (latest) {
        showFeedback(`Captured ${latest.label} (${latest.metadata.width}×${latest.metadata.height})`);
      }
    }
    prevShotCount.current = controller.shots.length;
  }, [controller.shots]);
  const collapsed = controlledCollapsed ?? uncontrolledCollapsed;
  const setCollapsed = (next: boolean) => {
    setUncontrolledCollapsed(next);
    onCollapsedChange?.(next);
  };

  useEffect(() => {
    const el = stripRef.current;
    if (!el || !onBottomChange) return;
    const report = () => {
      onBottomChange(el.offsetTop + el.offsetHeight);
    };
    report();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [onBottomChange]);

  const {
    shots,
    maxShots,
    selectedShotId,
    selectedShot,
    compare,
    capturing,
    copiedShotId,
    captureLiveShot,
    selectShot,
    deleteShot,
    exportShot,
    copyShot,
    applyShotCamera,
    toggleCompare,
    compareShotVsLive,
    setCompareShotA,
    setCompareTargetB,
    swapCompareSides,
    resetCompareSplit,
  } = controller;

  const canCapture = available && geometryReady && !capturing;
  const splitPct = Math.round(compare.split * 100);
  const targetBValue = compare.targetB.kind === 'live' ? 'live' : `shot:${compare.targetB.shotId}`;
  const canSwap = compare.targetB.kind === 'shot' && compare.shotAId !== null && compare.targetB.shotId !== compare.shotAId;

  return (
    <section
      ref={stripRef}
      className="render-shots-strip"
      role="region"
      aria-label="Render shots history"
      data-shots-count={shots.length}
      data-compare-active={compare.active ? 'true' : 'false'}
    >
      <div className="render-shots-bar">
        <Button
          size="xs"
          variant="default"
          aria-label="Capture shot"
          title="Capture the current render into session shot history (up to 8)"
          disabled={!canCapture}
          onClick={() => { void captureLiveShot(); }}
        >
          <Icon name="photo_camera" small />
          <span>{capturing ? 'Capturing…' : 'Capture shot'}</span>
        </Button>

        <Button
          size="xs"
          variant={compare.active ? 'default' : 'outline'}
          aria-label="Compare renders"
          aria-pressed={compare.active}
          title={shots.length ? 'Toggle A/B compare wipe slider' : 'Capture at least one shot to compare'}
          disabled={shots.length === 0 && !compare.active}
          onClick={() => toggleCompare()}
        >
          <Icon name="compare" small />
          <span>Compare</span>
        </Button>

        <span className="render-shots-count" aria-label="Session shot count">
          {shots.length}/{maxShots}
        </span>

        {compare.active ? (
          <>
            <span className="render-shots-sep" aria-hidden="true" />
            <div className="render-compare-controls" role="group" aria-label="Compare A/B targets">
              <label className="render-compare-slot">
                <span className="render-compare-badge-dot slot-a" aria-hidden="true">A</span>
                <NativeSelect
                  className="render-compare-select"
                  aria-label="Compare source A"
                  value={compare.shotAId ?? ''}
                  onChange={e => { if (e.target.value) setCompareShotA(e.target.value); }}
                >
                  {shots.map(s => (
                    <option key={s.id} value={s.id}>
                      {s.label} ({s.metadata.materialPreset})
                    </option>
                  ))}
                </NativeSelect>
              </label>

              <Button
                size="xs"
                variant="ghost"
                aria-label="Swap A and B"
                title={canSwap ? 'Swap Shot A and Shot B' : 'Select a second stored shot as B to swap'}
                disabled={!canSwap}
                onClick={swapCompareSides}
              >
                <Icon name="swap_horiz" small />
              </Button>

              <label className="render-compare-slot">
                <span className="render-compare-badge-dot slot-b" aria-hidden="true">B</span>
                <NativeSelect
                  className="render-compare-select"
                  aria-label="Compare target B"
                  value={targetBValue}
                  onChange={e => {
                    const v = e.target.value;
                    if (v === 'live') setCompareTargetB({ kind: 'live' });
                    else if (v.startsWith('shot:')) setCompareTargetB({ kind: 'shot', shotId: v.slice(5) });
                  }}
                >
                  <option value="live">Live viewport</option>
                  {shots.map(s => (
                    <option key={s.id} value={`shot:${s.id}`}>
                      {s.label} ({s.metadata.materialPreset})
                    </option>
                  ))}
                </NativeSelect>
              </label>

              <Button
                size="xs"
                variant="ghost"
                aria-label="Reset compare split"
                title="Reset wipe divider to 50%"
                onClick={resetCompareSplit}
              >
                {splitPct}%
              </Button>

              <Button
                size="xs"
                variant="ghost"
                aria-label="Exit compare"
                title="Exit compare mode (Esc)"
                onClick={() => toggleCompare(false)}
              >
                <Icon name="close" small />
                <span>Exit</span>
              </Button>
            </div>
          </>
        ) : selectedShot ? (
          <>
            <span className="render-shots-sep" aria-hidden="true" />
            <span
              className="render-shots-meta"
              data-render-shot-meta
              title={`${selectedShot.label} · ${formatShotTimestamp(selectedShot.timestamp)} · ${formatShotMetaSummary(selectedShot.metadata)} · ${selectedShot.metadata.width}×${selectedShot.metadata.height}`}
            >
              {selectedShot.label} · {selectedShot.metadata.materialPreset} · {selectedShot.metadata.width}×{selectedShot.metadata.height}
            </span>
            {shotFeedback && (
              <span
                role="status"
                data-render-shot-feedback
                className="rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300"
              >
                {shotFeedback}
              </span>
            )}
            <div className="render-shots-actions" role="group" aria-label="Selected shot actions">
              <Button
                size="xs"
                variant="ghost"
                aria-label="Compare shot against live view"
                title="Compare this shot against the live viewport"
                onClick={() => compareShotVsLive(selectedShot.id)}
              >
                <Icon name="compare" small />
                <span>vs Live</span>
              </Button>
              <Button
                size="xs"
                variant="ghost"
                aria-label="Apply shot camera"
                title="Restore camera pose from this shot"
                onClick={() => applyShotCamera(selectedShot.id)}
              >
                <Icon name="filter_center_focus" small />
              </Button>
              <Button
                size="xs"
                variant="ghost"
                aria-label="Export shot PNG"
                title={`Download ${exportShotFilename(fileName, selectedShot)} (${selectedShot.metadata.width}×${selectedShot.metadata.height})`}
                onClick={() => {
                  const downloadName = exportShotFilename(fileName, selectedShot);
                  void exportShot(selectedShot.id);
                  showFeedback(`Saved ${downloadName} (${selectedShot.metadata.width}×${selectedShot.metadata.height})`);
                }}
              >
                <Icon name="download" small />
              </Button>
              <Button
                size="xs"
                variant="ghost"
                aria-label="Copy shot to clipboard"
                title={`Copy ${selectedShot.label} image to clipboard`}
                onClick={() => { void copyShot(selectedShot.id); }}
              >
                <Icon name={copiedShotId === selectedShot.id ? 'check' : 'file_copy'} small />
                {copiedShotId === selectedShot.id && <span>Copied</span>}
              </Button>
              <Button
                size="xs"
                variant="ghost"
                aria-label="Delete selected shot"
                title={`Delete ${selectedShot.label}`}
                onClick={() => deleteShot(selectedShot.id)}
              >
                <Icon name="delete" small />
              </Button>
            </div>
          </>
        ) : (
          <span className="render-shots-meta">Capture renders to compare against live view or another shot</span>
        )}

        {shots.length > 0 && (
          <Button
            size="xs"
            variant="ghost"
            aria-label={collapsed ? 'Expand render shots' : 'Collapse render shots'}
            title={collapsed ? 'Show shot thumbnails' : 'Hide shot thumbnails'}
            onClick={() => setCollapsed(!collapsed)}
          >
            <Icon name={collapsed ? 'expand_more' : 'expand_less'} small />
          </Button>
        )}
      </div>

      {shots.length > 0 && !collapsed && (
        <div className="render-shots-row" role="list" aria-label="Session render shots">
          {shots.map(shot => {
            const isSelected = shot.id === selectedShotId;
            const role = compare.active
              ? (compare.shotAId === shot.id ? 'A' : compare.targetB.kind === 'shot' && compare.targetB.shotId === shot.id ? 'B' : undefined)
              : undefined;
            const timeLabel = formatShotTimestamp(shot.timestamp);
            const tip = `${shot.label} · ${timeLabel} · ${formatShotMetaSummary(shot.metadata)} (${shot.metadata.width}×${shot.metadata.height})`;
            return (
              <div
                key={shot.id}
                role="listitem"
                className="render-shot-card"
                data-shot-id={shot.id}
                data-shot-index={shot.index}
                data-selected={isSelected ? 'true' : undefined}
                data-compare-role={role}
              >
                <button
                  type="button"
                  className="render-shot-thumb-btn"
                  aria-label={`${shot.label}, ${shot.metadata.materialPreset}, ${timeLabel}`}
                  aria-pressed={isSelected}
                  title={tip}
                  onClick={() => selectShot(shot.id)}
                >
                  <div className="render-shot-thumb-wrap">
                    <img className="render-shot-thumb-img" src={shot.thumbnailUrl} alt={shot.label} draggable={false} />
                    <span className="render-shot-index">#{shot.index}</span>
                    {role && <span className={`render-shot-role role-${role.toLowerCase()}`}>{role}</span>}
                  </div>
                  <div className="render-shot-foot">
                    <span className="render-shot-method">
                      {shot.metadata.method === 'path-tracing' ? `${shot.metadata.samples ?? ''}spp` : 'Raster'}
                    </span>
                    <span>{timeLabel.slice(0, 5)}</span>
                  </div>
                </button>
                <button
                  type="button"
                  className="render-shot-delete"
                  aria-label={`Delete ${shot.label}`}
                  title={`Delete ${shot.label}`}
                  onClick={e => {
                    e.stopPropagation();
                    deleteShot(shot.id);
                  }}
                >
                  <Icon name="close" small />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
