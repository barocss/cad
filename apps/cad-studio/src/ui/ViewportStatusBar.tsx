import { memo, useMemo, type MutableRefObject } from 'react';
import type { Selection } from '@barocss/cad-model/app/commands';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { Vec3 } from '@barocss/cad-model/engine/mesh';
import { computeQuickMeasurement } from '../app/quickMeasurement';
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
  readonly quickMeasurementEnabled: boolean;
  readonly hideQuickMeasurement?: boolean;
  readonly cursorSink: MutableRefObject<((p: Vec3 | null) => void) | null>;
  readonly navigationControls?: StatusBarNavigationControls;
  readonly repeatCommand?: StatusBarRepeatCommand;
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
  placedBusy, meshOccurrences,
  quickMeasurementEnabled,
  hideQuickMeasurement = false,
  cursorSink,
  navigationControls,
  repeatCommand,
}: ViewportStatusBarProps) {
  const quickReadout = useMemo(() => {
    if (!quickMeasurementEnabled || hideQuickMeasurement || modelUnavailable || !fresh || busy) {
      return null;
    }
    return computeQuickMeasurement({ doc, bodies, selection });
  }, [quickMeasurementEnabled, hideQuickMeasurement, modelUnavailable, fresh, busy, doc, bodies, selection]);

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

  return (
    <div className="corner-left">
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
      <span className="mono muted" title={statusText}>
        {statusText}
        {!modelUnavailable && <CursorReadout sink={cursorSink} />}
      </span>
      {nav && navPrefs && (
        <div className="nav-status-bar" role="group" aria-label="Viewport navigation controls">
          <select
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
          </select>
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
          {navigationControls?.onOpenGesturePreferences && (
            <button
              type="button"
              className={navigationControls.mouseGesturesEnabled ? 'nav-status-btn on' : 'nav-status-btn'}
              aria-label="Mouse gesture preferences"
              title="Customize Mouse Gesture Ring & repeat shortcut"
              onClick={navigationControls.onOpenGesturePreferences}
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
              onClick={navigationControls.onOpenPreferences}
            >
              <Icon name="tune" small />
            </button>
          )}
        </div>
      )}
    </div>
  );
});
