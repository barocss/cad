import { memo, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { Selection } from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';
import type { BodyResult } from '@barocss/cad-model/engine';
import type { Vec3 } from '@barocss/cad-model/engine';
import type { MeshAssemblyGpuDrivenStats } from '../viewport/meshAssembly';
import { GPU_DRIVEN_INSTANCE_THRESHOLD } from '../viewport/meshAssembly';
import { computeQuickMeasurement } from '../app/quickMeasurement';
import { useExclusivePopover } from '../app/popoverBus';
import { formatShortcutBinding, formatShortcutKbd, type RepeatableTarget } from '../app/repeatCommand';
import { Icon } from './atoms';
import { CursorReadout } from './CursorReadout';
import {
  resolveStatusBarReadout,
  type EvaluatedInstanceTiming,
  type RenderedInstanceBodies,
} from './studioBodyReadout';
import {
  NAVIGATION_PRESETS,
  type NavigationPresetId,
  type NavigationPreferencesState,
  type OrbitAroundMode,
} from '../viewport/navigationPreferences';

import { NativeSelect } from '@/components/ui/native-select';

export interface StatusBarNavigationControls {
  navigation: NavigationPreferencesState;
  spacePanActive?: boolean;
  onOpenPreferences?: () => void;
  onOpenGesturePreferences?: () => void;
  mouseGesturesEnabled?: boolean;
}

export interface StatusBarRepeatCommand {
  target: RepeatableTarget | null;
  shortcut: string;
  onRepeat(): void;
}

const ORBIT_PIVOT_ORDER: readonly OrbitAroundMode[] = ['view-center', 'cursor-point', 'origin'];
const ORBIT_PIVOT_LABEL: Record<OrbitAroundMode, string> = {
  'view-center': 'Center',
  'cursor-point': 'Cursor',
  origin: 'Origin',
};

export interface ViewportStatusBarProps {
  readonly ortho: boolean;
  readonly busy: boolean;
  readonly slow: boolean;
  readonly modelUnavailable: boolean;
  readonly fresh: boolean;
  readonly doc: StudioDoc;
  readonly bodies: readonly BodyResult[];
  readonly shownBodies: readonly BodyResult[];
  readonly selection: Selection;
  readonly lastMs: number;
  readonly hasInstances: boolean;
  readonly viewportInstances: readonly RenderedInstanceBodies[];
  readonly instanceEntries: ReadonlyMap<string, EvaluatedInstanceTiming>;
  readonly placedBusy: boolean;
  readonly meshOccurrences?: number;
  readonly getGpuDrivenStats?: () => MeshAssemblyGpuDrivenStats | null;
  readonly quickMeasurementEnabled: boolean;
  readonly hideQuickMeasurement?: boolean;
  readonly cursorSink: MutableRefObject<((p: Vec3 | null) => void) | null>;
  readonly navigationControls?: StatusBarNavigationControls;
  readonly repeatCommand?: StatusBarRepeatCommand;
  /** Collapse navigation controls behind a compact single-row `Nav ▾` popover to maximize 3D canvas area. */
  readonly compactNav?: boolean;
}

/** Bottom-left viewport status bar showing live Quick Measurement above projection/body/timing readout. */
export const ViewportStatusBar = memo(function ViewportStatusBar({
  ortho,
  busy,
  slow,
  modelUnavailable,
  fresh,
  doc,
  bodies,
  shownBodies,
  selection,
  lastMs,
  hasInstances,
  viewportInstances,
  instanceEntries,
  placedBusy, meshOccurrences, getGpuDrivenStats,
  quickMeasurementEnabled,
  hideQuickMeasurement = false,
  cursorSink,
  navigationControls,
  repeatCommand,
  compactNav = false,
}: ViewportStatusBarProps) {
  const [navOpen, setNavOpen] = useState(false);
  const navAnchorRef = useRef<HTMLDivElement>(null);
  useExclusivePopover('nav', compactNav && navOpen, () => setNavOpen(false));
  const quickReadout = useMemo(() => {
    if (!quickMeasurementEnabled || hideQuickMeasurement || modelUnavailable || !fresh || busy) {
      return null;
    }
    return computeQuickMeasurement({ doc, bodies, selection });
  }, [quickMeasurementEnabled, hideQuickMeasurement, modelUnavailable, fresh, busy, doc, bodies, selection]);

  const [gpuStats, setGpuStats] = useState<MeshAssemblyGpuDrivenStats | null>(null);
  const largeAssemblyActive = (meshOccurrences ?? 0) >= GPU_DRIVEN_INSTANCE_THRESHOLD;

  useEffect(() => {
    if (!largeAssemblyActive || !getGpuDrivenStats) {
      setGpuStats(null);
      return;
    }
    const sample = () => {
      const next = getGpuDrivenStats();
      setGpuStats(next && next.active ? next : null);
    };
    sample();
    const id = window.setInterval(sample, 250);
    return () => window.clearInterval(id);
  }, [largeAssemblyActive, getGpuDrivenStats]);

  const statusText = meshOccurrences ? `${ortho ? 'Orthographic' : 'Perspective'} · ${meshOccurrences.toLocaleString('en-US')} mesh occurrences` : resolveStatusBarReadout({
    ortho,
    busy,
    slow,
    modelUnavailable,
    rootBodiesCount: bodies.length,
    shownBodies,
    lastMs,
    hasInstances,
    viewportInstances,
    instanceEntries,
    placedBusy,
  });

  const nav = navigationControls?.navigation;
  const navPrefs = nav?.preferences;
  const lockedAxes = navPrefs
    ? (['yaw', 'pitch', 'roll'] as const).filter(axis => navPrefs.viewAngleLock[axis])
    : [];
  const activePresetLabel = navPrefs
    ? (NAVIGATION_PRESETS.find(p => p.id === navPrefs.preset)?.label ?? 'Default')
    : 'Default';

  const navControlsContent = nav && navPrefs ? (
    <>
      <NativeSelect
        className="nav-status-select"
        aria-label="Navigation preset"
        title="Switch CAD navigation preset"
        value={navPrefs.preset}
        onChange={e => nav.setPreset(e.target.value as NavigationPresetId)}
      >
        {NAVIGATION_PRESETS.map(p => (
          <option key={p.id} value={p.id}>
            {p.label}{p.id === navPrefs.preset && navPrefs.overrides.length > 0 ? ' *' : ''}
          </option>
        ))}
      </NativeSelect>
      <button
        type="button"
        className={navPrefs.freeOrbit ? 'nav-status-btn on' : 'nav-status-btn'}
        aria-pressed={navPrefs.freeOrbit}
        title="Toggle Free Orbit trackball mode"
        onClick={() => nav.setFreeOrbit(!navPrefs.freeOrbit)}
      >
        {navPrefs.freeOrbit ? 'Free Orbit' : 'Turntable'}
      </button>
      <button
        type="button"
        className={navPrefs.orbitAround !== 'view-center' ? 'nav-status-btn on' : 'nav-status-btn'}
        title="Cycle orbit pivot target"
        aria-label={`Orbit around ${ORBIT_PIVOT_LABEL[navPrefs.orbitAround]}`}
        onClick={() => {
          const idx = ORBIT_PIVOT_ORDER.indexOf(navPrefs.orbitAround);
          nav.setOrbitAround(ORBIT_PIVOT_ORDER[(idx + 1) % ORBIT_PIVOT_ORDER.length]);
        }}
      >
        Pivot: {ORBIT_PIVOT_LABEL[navPrefs.orbitAround]}
      </button>
      {navigationControls?.onOpenGesturePreferences && (
        <button
          type="button"
          className={navigationControls.mouseGesturesEnabled ? 'nav-status-btn on' : 'nav-status-btn'}
          aria-label="Mouse gesture preferences"
          title="Customize Mouse Gesture Ring & repeat shortcut"
          onClick={() => {
            setNavOpen(false);
            navigationControls.onOpenGesturePreferences?.();
          }}
        >
          <Icon name="gesture" small />
          <span>Gestures</span>
        </button>
      )}
      {navigationControls?.onOpenPreferences && (
        <button
          type="button"
          className="nav-status-btn"
          aria-label="Navigation preferences"
          title="Open navigation preferences"
          onClick={() => {
            setNavOpen(false);
            navigationControls.onOpenPreferences?.();
          }}
        >
          <Icon name="tune" small />
        </button>
      )}
    </>
  ) : null;

  return (
    <div className={compactNav ? 'corner-left corner-left-compact' : 'corner-left'}>
      {quickReadout && (
        <div
          className="quick-measure-bar"
          role="status"
          aria-label="Quick measurement"
          title={quickReadout.title}
          data-cad-scope="quick-measurement"
          data-cad-status="ready"
          data-quick-measure-kind={quickReadout.kind}
          data-quick-measure-unit={quickReadout.unit}
        >
          <Icon name="straighten" small />
          <span className="quick-measure-text">{quickReadout.text}</span>
        </div>
      )}
      {gpuStats && gpuStats.active && (
        <span
          className="mono"
          role="status"
          data-gpu-driven-status="true"
          data-memory-status={gpuStats.memoryStatus}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 5,
            fontSize: 10,
            padding: '2px 7px',
            borderRadius: 99,
            background: 'rgba(15, 23, 42, 0.9)',
            border: `1px solid ${gpuStats.memoryStatus === 'critical' ? 'rgba(248,113,113,0.55)' : gpuStats.memoryStatus === 'warning' ? 'rgba(251,191,36,0.5)' : 'rgba(74,222,128,0.45)'}`,
            color: '#e2e8f0',
            whiteSpace: 'nowrap',
            marginTop: 2,
          }}
        >
          <span style={{ color: '#4ade80', fontWeight: 600 }}>GPU-Driven</span>
          <span>
            {gpuStats.visibleParts.toLocaleString('en-US')}/{gpuStats.instanceCount.toLocaleString('en-US')} vis
          </span>
          <span>· {gpuStats.drawCallReductionPct.toFixed(2)}% saved</span>
          <span>· {gpuStats.fps} fps</span>
          <span>· {(gpuStats.gpuBufferBytes / (1024 * 1024)).toFixed(2)} MB</span>
          <span
            style={{
              color: gpuStats.memoryStatus === 'critical' ? '#f87171' : gpuStats.memoryStatus === 'warning' ? '#fbbf24' : '#4ade80',
              fontWeight: 600,
            }}
          >
            · MEM {gpuStats.memoryStatus.toUpperCase()}
          </span>
        </span>
      )}
      {compactNav ? (
        <>
          {!modelUnavailable && (
            <span className="mono muted corner-cursor-line">
              <CursorReadout sink={cursorSink} />
            </span>
          )}
          <div className="corner-left-row" ref={navAnchorRef}>
            <span className="mono muted corner-status-text" title={statusText}>
              {statusText.replace(/^Perspective\b/, 'Persp').replace(/^Orthographic\b/, 'Ortho')}
            </span>
          {nav && navPrefs && (
            <div className="nav-popover-anchor">
              <button
                type="button"
                className={navOpen || navPrefs.freeOrbit || navPrefs.orbitAround !== 'view-center' ? 'nav-status-btn on' : 'nav-status-btn'}
                data-nav-compact-trigger="true"
                aria-label="Viewport navigation controls"
                aria-haspopup="dialog"
                aria-expanded={navOpen}
                title={`Navigation: ${activePresetLabel} · ${navPrefs.freeOrbit ? 'Free Orbit' : 'Turntable'} · Pivot: ${ORBIT_PIVOT_LABEL[navPrefs.orbitAround]}`}
                onClick={() => setNavOpen(v => !v)}
              >
                <span>{activePresetLabel === 'Default' ? 'Nav' : activePresetLabel}</span>
                <Icon name={navOpen ? 'expand_more' : 'expand_less'} small />
              </button>
              {navOpen && (
                <div className="card nav-popover" role="dialog" aria-label="Viewport navigation menu">
                  <div className="nav-status-bar">{navControlsContent}</div>
                </div>
              )}
            </div>
          )}
          {lockedAxes.length > 0 && (
            <span className="nav-status-tag" title="Active view angle locks">
              Lock: {lockedAxes.map(a => a[0].toUpperCase()).join('')}
            </span>
          )}
          {navigationControls?.spacePanActive && (
            <span className="nav-status-tag on" role="status">
              Space Pan
            </span>
          )}
          {repeatCommand?.target && (
            <button
              type="button"
              className="nav-status-btn repeat-status-btn"
              aria-label={`Repeat ${repeatCommand.target.label} (${formatShortcutBinding(repeatCommand.shortcut)})`}
              title={`Repeat ${repeatCommand.target.label} (${formatShortcutBinding(repeatCommand.shortcut)})`}
              data-repeat-status={repeatCommand.target.label}
              onClick={repeatCommand.onRepeat}
            >
              <Icon name="restart_alt" small />
              <span>{repeatCommand.target.label}</span>
              <span className="mono repeat-status-key">{formatShortcutKbd(repeatCommand.shortcut)}</span>
            </button>
          )}
          </div>
        </>
      ) : (
        <>
          <span className="mono muted" title={statusText}>
            {statusText}
            {!modelUnavailable && <CursorReadout sink={cursorSink} />}
          </span>
          {nav && navPrefs && (
            <div className="nav-status-bar" role="group" aria-label="Viewport navigation controls">
              {navControlsContent}
              {lockedAxes.length > 0 && (
                <span className="nav-status-tag" title="Active view angle locks">
                  Lock: {lockedAxes.map(a => a[0].toUpperCase()).join('')}
                </span>
              )}
              {navigationControls?.spacePanActive && (
                <span className="nav-status-tag on" role="status">
                  Space Pan
                </span>
              )}
              {repeatCommand?.target && (
                <button
                  type="button"
                  className="nav-status-btn repeat-status-btn"
                  aria-label={`Repeat ${repeatCommand.target.label} (${formatShortcutBinding(repeatCommand.shortcut)})`}
                  title={`Repeat ${repeatCommand.target.label} (${formatShortcutBinding(repeatCommand.shortcut)})`}
                  data-repeat-status={repeatCommand.target.label}
                  onClick={repeatCommand.onRepeat}
                >
                  <Icon name="restart_alt" small />
                  <span>{repeatCommand.target.label}</span>
                  <span className="mono repeat-status-key">{formatShortcutKbd(repeatCommand.shortcut)}</span>
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
});
