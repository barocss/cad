import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Icon } from './atoms';
import { MouseGesturePreferencesPanel } from './MouseGesturePreferencesPanel';
import type { RepeatShortcutPreferenceState } from '../app/repeatCommand';
import type { MouseGesturePreferencesState } from '../viewport/mouseGestureRing';
import {
  NAVIGATION_PRESETS,
  buttonRuleKey,
  formatButtonRuleCombo,
  normalizeButtonRule,
  presetDefinitionOf,
  resolveEffectiveBindings,
  type ButtonMappingRule,
  type MouseButtonName,
  type NavigationAction,
  type NavigationPreferencesState,
  type OrbitAroundMode,
  type ViewAngleLock,
} from '../viewport/navigationPreferences';

import { NativeSelect } from '@/components/ui/native-select';

export type PreferencesDialogTab = 'navigation' | 'gestures';

export interface NavigationPreferencesDialogProps {
  open: boolean;
  onClose(): void;
  navigation: NavigationPreferencesState;
  reverseWheelZoom?: boolean;
  onReverseWheelZoomChange?: (reverse: boolean) => void;
  mouseGestures?: MouseGesturePreferencesState;
  repeatShortcut?: RepeatShortcutPreferenceState;
  initialTab?: PreferencesDialogTab;
}

const ACTION_OPTIONS: { value: NavigationAction; label: string }[] = [
  { value: 'orbit', label: 'Orbit' },
  { value: 'pan', label: 'Pan' },
  { value: 'zoom', label: 'Zoom' },
  { value: 'nothing', label: 'Nothing' },
];

const ORBIT_AROUND_OPTIONS: { value: OrbitAroundMode; label: string; hint: string }[] = [
  { value: 'view-center', label: 'View center', hint: 'Camera target' },
  { value: 'cursor-point', label: 'Cursor point', hint: 'Surface or point under pointer' },
  { value: 'origin', label: 'Origin', hint: 'World (0, 0, 0)' },
];

const VIEW_LOCK_AXES: { axis: keyof ViewAngleLock; label: string }[] = [
  { axis: 'yaw', label: 'Yaw' },
  { axis: 'pitch', label: 'Pitch' },
  { axis: 'roll', label: 'Roll' },
];

const STANDARD_BUTTON_COMBOS: readonly Pick<ButtonMappingRule, 'button' | 'shift' | 'ctrl' | 'alt'>[] = [
  { button: 'left', alt: true },
  { button: 'left', shift: true, alt: true },
  { button: 'middle' },
  { button: 'middle', shift: true },
  { button: 'middle', ctrl: true },
  { button: 'middle', alt: true },
  { button: 'right' },
  { button: 'right', shift: true },
  { button: 'right', alt: true },
];

export interface NavigationPreferencesPanelProps {
  navigation: NavigationPreferencesState;
  reverseWheelZoom?: boolean;
  onReverseWheelZoomChange?: (reverse: boolean) => void;
}

export function NavigationPreferencesPanel({
  navigation,
  reverseWheelZoom,
  onReverseWheelZoomChange,
}: NavigationPreferencesPanelProps) {
  const { preferences } = navigation;
  const [draftButton, setDraftButton] = useState<MouseButtonName>('middle');
  const [draftShift, setDraftShift] = useState(false);
  const [draftCtrl, setDraftCtrl] = useState(false);
  const [draftAlt, setDraftAlt] = useState(false);
  const [draftAction, setDraftAction] = useState<NavigationAction>('pan');

  const presetDef = presetDefinitionOf(preferences.preset);
  const overrideMap = new Map<string, ButtonMappingRule>(
    preferences.overrides.map(o => [buttonRuleKey(normalizeButtonRule(o)), normalizeButtonRule(o)]),
  );

  // Merge active preset bindings, custom overrides, and common CAD combos into one deduplicated table.
  const rowMap = new Map<string, ButtonMappingRule>();
  for (const combo of STANDARD_BUTTON_COMBOS) {
    const norm = normalizeButtonRule({ ...combo, action: 'nothing' });
    rowMap.set(buttonRuleKey(norm), norm);
  }
  for (const rule of resolveEffectiveBindings(preferences)) {
    const norm = normalizeButtonRule(rule);
    rowMap.set(buttonRuleKey(norm), norm);
  }
  const rows = [...rowMap.values()];

  return (
    <div className="nav-prefs-body">
      <section className="nav-prefs-section" aria-label="CAD navigation presets">
        <div className="nav-prefs-head">
          <h4>Mouse &amp; Trackpad Preset</h4>
          <span className="muted small">
            {presetDef.label}{preferences.overrides.length > 0 ? ` (${preferences.overrides.length} custom)` : ''}
          </span>
        </div>
        <div className="nav-preset-grid" role="radiogroup" aria-label="Navigation presets">
          {NAVIGATION_PRESETS.map(p => {
            const active = preferences.preset === p.id;
            return (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={active}
                className={active ? 'nav-preset-card on' : 'nav-preset-card'}
                onClick={() => navigation.setPreset(p.id)}
              >
                <span className="nav-preset-name">{p.label}</span>
                <span className="nav-preset-summary">{p.summary}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="nav-prefs-section nav-prefs-two-col" aria-label="Orbit and pan options">
        <div className="nav-prefs-panel">
          <h4>Orbit Style &amp; Pan</h4>
          <label className="nav-check-row">
            <input
              type="checkbox"
              checked={preferences.freeOrbit}
              onChange={e => navigation.setFreeOrbit(e.target.checked)}
            />
            <span>
              <b>Free Orbit</b>
              <small className="muted">Trackball rotation through poles without gimbal lock</small>
            </span>
          </label>
          <label className="nav-check-row">
            <input
              type="checkbox"
              checked={preferences.spaceToPan}
              onChange={e => navigation.setSpaceToPan(e.target.checked)}
            />
            <span>
              <b>Space-hold to Pan</b>
              <small className="muted">Hold Space + Left-drag outside text inputs</small>
            </span>
          </label>
          {onReverseWheelZoomChange && (
            <label className="nav-check-row">
              <input
                type="checkbox"
                checked={Boolean(reverseWheelZoom)}
                onChange={e => onReverseWheelZoomChange(e.target.checked)}
              />
              <span>
                <b>Reverse wheel zoom</b>
                <small className="muted">Invert scroll wheel zoom direction</small>
              </span>
            </label>
          )}
          {!navigation.persistent && (
            <p className="muted small">Browser storage blocked; changes apply for this session only.</p>
          )}
        </div>

        <div className="nav-prefs-panel">
          <h4>Orbit Around</h4>
          <div className="nav-segmented" role="radiogroup" aria-label="Orbit around">
            {ORBIT_AROUND_OPTIONS.map(opt => {
              const active = preferences.orbitAround === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={active ? 'chip on' : 'chip'}
                  title={opt.hint}
                  onClick={() => navigation.setOrbitAround(opt.value)}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <h4 style={{ marginTop: 10 }}>View Angle Lock</h4>
          <div className="nav-lock-row" role="group" aria-label="View angle lock">
            {VIEW_LOCK_AXES.map(item => (
              <label key={item.axis} className="nav-lock-pill">
                <input
                  type="checkbox"
                  checked={preferences.viewAngleLock[item.axis]}
                  onChange={e => navigation.setViewAngleLock(item.axis, e.target.checked)}
                />
                <span>{item.label}</span>
              </label>
            ))}
          </div>
        </div>
      </section>

      <section className="nav-prefs-section" aria-label="Custom button overrides">
        <div className="nav-prefs-head">
          <h4>Button Mappings &amp; Custom Overrides</h4>
          {preferences.overrides.length > 0 && (
            <Button variant="ghost" size="xs" onClick={navigation.resetOverrides}>
              Reset overrides
            </Button>
          )}
        </div>

        <div className="nav-bindings-list">
          {rows.map(rule => {
            const key = buttonRuleKey(rule);
            const overridden = overrideMap.has(key);
            const comboLabel = formatButtonRuleCombo(rule);
            return (
              <div key={key} className={overridden ? 'nav-binding-row overridden' : 'nav-binding-row'}>
                <span className="mono nav-binding-combo">
                  {comboLabel}
                  {overridden && <em className="nav-override-tag">Custom</em>}
                </span>
                <NativeSelect
                  className="nav-action-select"
                  aria-label={`Action for ${comboLabel}`}
                  value={rule.action}
                  onChange={e => navigation.setButtonOverride({
                    ...rule,
                    action: e.target.value as NavigationAction,
                  })}
                >
                  {ACTION_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </NativeSelect>
                <Button
                  type="button"
                  variant="outline" size="xs"
                  disabled={!overridden}
                  onClick={() => navigation.clearButtonOverride(rule)}
                  title="Revert to preset action"
                >
                  Reset
                </Button>
              </div>
            );
          })}
        </div>

        <div className="nav-override-builder" aria-label="Add custom button override">
          <NativeSelect
            aria-label="Override mouse button"
            value={draftButton}
            onChange={e => setDraftButton(e.target.value as MouseButtonName)}
          >
            <option value="left">Left</option>
            <option value="middle">Middle</option>
            <option value="right">Right</option>
          </NativeSelect>
          <label className="nav-mod-check">
            <input type="checkbox" checked={draftShift} onChange={e => setDraftShift(e.target.checked)} />
            <span>Shift</span>
          </label>
          <label className="nav-mod-check">
            <input type="checkbox" checked={draftCtrl} onChange={e => setDraftCtrl(e.target.checked)} />
            <span>Ctrl</span>
          </label>
          <label className="nav-mod-check">
            <input type="checkbox" checked={draftAlt} onChange={e => setDraftAlt(e.target.checked)} />
            <span>Alt</span>
          </label>
          <NativeSelect
            aria-label="Override action"
            value={draftAction}
            onChange={e => setDraftAction(e.target.value as NavigationAction)}
          >
            {ACTION_OPTIONS.map(opt => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </NativeSelect>
          <Button
            variant="outline"
            size="xs"
            onClick={() => navigation.setButtonOverride({
              button: draftButton,
              shift: draftShift,
              ctrl: draftCtrl,
              alt: draftAlt,
              action: draftAction,
            })}
          >
            Apply override
          </Button>
        </div>
      </section>
    </div>
  );
}

export function NavigationPreferencesDialog({
  open,
  onClose,
  navigation,
  reverseWheelZoom,
  onReverseWheelZoomChange,
  mouseGestures,
  repeatShortcut,
  initialTab = 'navigation',
}: NavigationPreferencesDialogProps) {
  const [activeTab, setActiveTab] = useState<PreferencesDialogTab>(initialTab);
  useEffect(() => {
    if (open) setActiveTab(mouseGestures ? initialTab : 'navigation');
  }, [open, initialTab, mouseGestures]);

  const showGestures = Boolean(mouseGestures) && activeTab === 'gestures';

  return (
    <Dialog open={open} onOpenChange={next => { if (!next) onClose(); }}>
      <DialogContent
        className="card help nav-prefs-dialog"
        aria-label="Navigation Preferences"
        overlayClassName="help-scrim bg-black/35"
      >
        <div className="card-title">
          <DialogTitle>{showGestures ? 'Mouse Gestures & Shortcuts' : 'Navigation Preferences'}</DialogTitle>
          <DialogDescription className="sr-only">
            Configure CAD mouse presets, mouse gesture ring sectors, repeat command shortcut, Space pan, Free Orbit, pivot mode, and angle locks.
          </DialogDescription>
          <Button
            variant="ghost"
            size="xs"
            onClick={onClose}
            aria-label="Close navigation preferences"
            title="Close preferences"
          >
            <Icon name="close" small />
          </Button>
        </div>
        {mouseGestures && (
          <div className="nav-segmented prefs-dialog-tabs" role="tablist" aria-label="Preferences sections">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'navigation'}
              className={activeTab === 'navigation' ? 'chip on' : 'chip'}
              onClick={() => setActiveTab('navigation')}
            >
              Navigation
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'gestures'}
              className={activeTab === 'gestures' ? 'chip on' : 'chip'}
              onClick={() => setActiveTab('gestures')}
            >
              Mouse Gestures &amp; Shortcuts
            </button>
          </div>
        )}
        {showGestures && mouseGestures ? (
          <MouseGesturePreferencesPanel
            mouseGestures={mouseGestures}
            navigation={navigation}
            repeatShortcut={repeatShortcut}
          />
        ) : (
          <NavigationPreferencesPanel
            navigation={navigation}
            reverseWheelZoom={reverseWheelZoom}
            onReverseWheelZoomChange={onReverseWheelZoomChange}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
