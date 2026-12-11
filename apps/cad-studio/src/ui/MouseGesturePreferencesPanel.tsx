import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Icon, Kbd } from './atoms';
import {
  DEFAULT_REPEAT_SHORTCUT,
  captureShortcutFromKeyEvent,
  formatShortcutBinding,
  formatShortcutKbd,
  type RepeatShortcutPreferenceState,
} from '../app/repeatCommand';
import {
  activeGestureSlots,
  describeActiveGestureTrigger,
  describeAnnularWedgePath,
  gestureCatalogForContext,
  gestureCommandDescriptorOf,
  gestureSectorDirections,
  sectorAngleBounds,
  sectorCenterPoint,
  type GestureActionId,
  type GestureCommandDescriptor,
  type GestureContextMode,
  type GestureTriggerMode,
  type MouseGesturePreferencesState,
} from '../viewport/mouseGestureRing';
import { presetDefinitionOf, type NavigationPreferencesState } from '../viewport/navigationPreferences';

import { NativeSelect } from '@/components/ui/native-select';

export interface MouseGesturePreferencesPanelProps {
  readonly mouseGestures: MouseGesturePreferencesState;
  readonly navigation: NavigationPreferencesState;
  readonly repeatShortcut?: RepeatShortcutPreferenceState;
}

const TRIGGER_OPTIONS: readonly { value: GestureTriggerMode; label: string; hint: string }[] = [
  {
    value: 'auto',
    label: 'Auto (Preset-safe)',
    hint: 'Right-drag when unbound (SolidWorks/Fusion); Alt+Right-drag when Right-drag orbits',
  },
  {
    value: 'right-drag',
    label: 'Right-drag',
    hint: 'Always open Gesture Ring on Right-drag (short right-click still opens Context Menu)',
  },
  {
    value: 'alt-right-drag',
    label: 'Alt + Right-drag',
    hint: 'Always open on Alt + Right-drag',
  },
  {
    value: 'shift-right-drag',
    label: 'Shift + Right-drag',
    hint: 'Always open on Shift + Right-drag (when unbound by preset)',
  },
];

function groupCatalogByCategory(items: readonly GestureCommandDescriptor[]): [string, GestureCommandDescriptor[]][] {
  const groups = new Map<string, GestureCommandDescriptor[]>();
  for (const item of items) {
    const list = groups.get(item.category);
    if (list) list.push(item);
    else groups.set(item.category, [item]);
  }
  return [...groups.entries()];
}

export function MouseGesturePreferencesPanel({
  mouseGestures,
  navigation,
  repeatShortcut,
}: MouseGesturePreferencesPanelProps) {
  const { preferences } = mouseGestures;
  const [contextTab, setContextTab] = useState<GestureContextMode>('model');
  const [focusedSector, setFocusedSector] = useState<number>(0);
  const [capturingShortcut, setCapturingShortcut] = useState(false);

  const slots = activeGestureSlots(preferences, contextTab);
  const directions = gestureSectorDirections(preferences.sectorCount);
  const catalog = useMemo(() => gestureCatalogForContext(contextTab), [contextTab]);
  const groupedCatalog = useMemo(() => groupCatalogByCategory(catalog), [catalog]);
  const triggerSummary = describeActiveGestureTrigger(preferences, navigation.preferences);
  const navPresetLabel = presetDefinitionOf(navigation.preferences.preset).label;

  useEffect(() => {
    if (focusedSector >= preferences.sectorCount) setFocusedSector(0);
  }, [focusedSector, preferences.sectorCount]);

  useEffect(() => {
    if (!capturingShortcut || !repeatShortcut) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (event.key === 'Escape') {
        setCapturingShortcut(false);
        return;
      }
      const captured = captureShortcutFromKeyEvent(event);
      if (captured) {
        repeatShortcut.setShortcut(captured);
        setCapturingShortcut(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [capturingShortcut, repeatShortcut]);

  const previewSize = 188;
  const previewCenter = previewSize / 2;
  const previewInnerR = 24;
  const previewOuterR = 84;
  const previewLabelR = 54;

  return (
    <div className="nav-prefs-body gesture-prefs-body">
      <section className="nav-prefs-section nav-prefs-two-col" aria-label="Mouse gesture activation settings">
        <div className="nav-prefs-panel">
          <h4>Mouse Gesture Ring</h4>
          <label className="nav-check-row">
            <input
              type="checkbox"
              aria-label="Enable Mouse Gesture Ring"
              checked={preferences.enabled}
              onChange={e => mouseGestures.setEnabled(e.target.checked)}
            />
            <span>
              <b>Enable Mouse Gesture Ring</b>
              <small className="muted">Radial drag menu centered at pointer-down; release inside deadzone to cancel</small>
            </span>
          </label>

          <div className="gesture-field-row">
            <span className="muted small">Sectors</span>
            <div className="nav-segmented" role="radiogroup" aria-label="Gesture ring sector count">
              {([4, 8] as const).map(count => (
                <button
                  key={count}
                  type="button"
                  role="radio"
                  aria-checked={preferences.sectorCount === count}
                  className={preferences.sectorCount === count ? 'chip on' : 'chip'}
                  onClick={() => mouseGestures.setSectorCount(count)}
                >
                  {count} sectors
                </button>
              ))}
            </div>
          </div>

          <div className="gesture-field-row">
            <label htmlFor="gesture-trigger-select" className="muted small">Trigger</label>
            <NativeSelect
              id="gesture-trigger-select"
              className="nav-action-select gesture-trigger-select"
              aria-label="Gesture ring trigger"
              value={preferences.trigger}
              onChange={e => mouseGestures.setTrigger(e.target.value as GestureTriggerMode)}
            >
              {TRIGGER_OPTIONS.map(opt => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </NativeSelect>
          </div>
          {!mouseGestures.persistent && (
            <p className="muted small">Browser storage blocked; gesture settings apply for this session only.</p>
          )}
        </div>

        <div className="nav-prefs-panel">
          <h4>Preset Compatibility ({navPresetLabel})</h4>
          <div className="gesture-compat-status" role="status">
            <span className="muted small">Active trigger:</span>
            <strong className="mono">{triggerSummary.activeLabel}</strong>
          </div>
          {triggerSummary.conflictNote ? (
            <p className="muted small gesture-compat-note">{triggerSummary.conflictNote}</p>
          ) : (
            <p className="muted small gesture-compat-note">
              Right-drag opens the Gesture Ring; short right-click without drag opens the Context Menu.
            </p>
          )}
          {preferences.enabled && preferences.trigger === 'auto' && triggerSummary.rightDragBoundByNav && (
            <Button
              variant="outline"
              size="xs"
              onClick={() => navigation.setButtonOverride({ button: 'right', action: 'nothing' })}
            >
              Use Right-drag for Gesture Ring
            </Button>
          )}

          {repeatShortcut && (
            <div className="gesture-shortcut-box" aria-label="Repeat Last Command shortcut">
              <div className="nav-prefs-head">
                <h4>Repeat Last Command</h4>
                <Kbd>{formatShortcutKbd(repeatShortcut.shortcut)}</Kbd>
              </div>
              <div className="gesture-shortcut-controls">
                <Button
                  variant={capturingShortcut ? 'default' : 'outline'}
                  size="xs"
                  aria-pressed={capturingShortcut}
                  onClick={() => setCapturingShortcut(v => !v)}
                >
                  {capturingShortcut ? 'Press keys… (Esc cancels)' : `Rebind (${formatShortcutBinding(repeatShortcut.shortcut)})`}
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={repeatShortcut.shortcut === DEFAULT_REPEAT_SHORTCUT}
                  onClick={() => {
                    setCapturingShortcut(false);
                    repeatShortcut.resetShortcut();
                  }}
                >
                  Reset ({DEFAULT_REPEAT_SHORTCUT})
                </Button>
              </div>
            </div>
          )}
        </div>
      </section>

      <section className="nav-prefs-section" aria-label="Gesture sector customization">
        <div className="nav-prefs-head">
          <div className="nav-segmented" role="tablist" aria-label="Gesture context">
            <button
              type="button"
              role="tab"
              aria-selected={contextTab === 'model'}
              className={contextTab === 'model' ? 'chip on' : 'chip'}
              onClick={() => setContextTab('model')}
            >
              3D Modeling Ring
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={contextTab === 'sketch'}
              className={contextTab === 'sketch' ? 'chip on' : 'chip'}
              onClick={() => setContextTab('sketch')}
            >
              Sketch Mode Ring
            </button>
          </div>
          <Button variant="ghost" size="xs" onClick={mouseGestures.resetDefaults}>
            Reset to Defaults
          </Button>
        </div>

        <div className="gesture-customizer-grid">
          <div className="gesture-preview-card" aria-label="Radial gesture ring preview">
            <div className="gesture-preview-wrap" style={{ width: previewSize, height: previewSize }}>
              <svg width={previewSize} height={previewSize} viewBox={`0 0 ${previewSize} ${previewSize}`}>
                {slots.map((actionId, idx) => {
                  const { startDeg, endDeg } = sectorAngleBounds(idx, preferences.sectorCount);
                  const path = describeAnnularWedgePath(
                    previewCenter,
                    previewCenter,
                    previewInnerR,
                    previewOuterR,
                    startDeg,
                    endDeg,
                  );
                  return (
                    <path
                      key={`${contextTab}-preview-${idx}`}
                      d={path}
                      className={'gesture-preview-wedge' + (focusedSector === idx ? ' active' : '')}
                      onClick={() => setFocusedSector(idx)}
                    />
                  );
                })}
                <circle cx={previewCenter} cy={previewCenter} r={previewInnerR - 3} className="gesture-preview-hub" />
              </svg>
              {slots.map((actionId, idx) => {
                const desc = gestureCommandDescriptorOf(actionId);
                if (!desc) return null;
                const pt = sectorCenterPoint(idx, preferences.sectorCount, previewLabelR);
                return (
                  <button
                    key={`${contextTab}-pin-${idx}`}
                    type="button"
                    className={'gesture-preview-pin' + (focusedSector === idx ? ' active' : '')}
                    style={{ left: `${previewCenter + pt.x}px`, top: `${previewCenter + pt.y}px` }}
                    title={`${directions[idx].label}: ${desc.label}`}
                    onClick={() => setFocusedSector(idx)}
                  >
                    <Icon name={desc.icon} small />
                    <span>{desc.shortLabel}</span>
                  </button>
                );
              })}
            </div>
            <span className="muted small">
              {contextTab === 'model' ? '3D Modeling sectors' : 'Active Sketch sectors'}
            </span>
          </div>

          <div className="gesture-slots-list" role="list" aria-label="Gesture slot bindings">
            {directions.map(dir => {
              const boundId = slots[dir.index];
              const boundDesc = gestureCommandDescriptorOf(boundId);
              const isFocused = focusedSector === dir.index;
              return (
                <div
                  key={`${contextTab}-slot-${dir.index}`}
                  role="listitem"
                  className={'gesture-slot-row' + (isFocused ? ' active' : '')}
                  onFocus={() => setFocusedSector(dir.index)}
                  onClick={() => setFocusedSector(dir.index)}
                >
                  <span className="gesture-dir-badge mono">{dir.compass}</span>
                  <span className="gesture-dir-label">{dir.label}</span>
                  {boundDesc && <Icon name={boundDesc.icon} small />}
                  <NativeSelect
                    className="nav-action-select gesture-slot-select"
                    aria-label={`${dir.label} (${contextTab}) command`}
                    value={boundId}
                    onChange={e => mouseGestures.setSlot(contextTab, dir.index, e.target.value as GestureActionId)}
                  >
                    {groupedCatalog.map(([category, entries]) => (
                      <optgroup key={category} label={category}>
                        {entries.map(entry => (
                          <option key={entry.id} value={entry.id}>{entry.label}</option>
                        ))}
                      </optgroup>
                    ))}
                  </NativeSelect>
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}
