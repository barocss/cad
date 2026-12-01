import type { ChangeEvent, KeyboardEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Icon } from './atoms';
import { formatContactStopBadge } from '../viewport/gizmoContactStop';
import type { ContactStopController } from '../viewport/useContactStopController';

function keepToggleKeys(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
}

/**
 * Viewport bottom-right toolbar chip for toggling Collision-Aware Contact Stop
 * and setting minimum clearance margin (mm).
 */
export function ContactStopToolbarChip({ controller }: { controller: ContactStopController }) {
  const { enabled, clearanceMm, toggle, setClearanceMm } = controller;
  const onClearanceChange = (event: ChangeEvent<HTMLInputElement>) => {
    const raw = event.currentTarget.value;
    setClearanceMm(raw === '' ? 0 : Number(raw));
  };
  return (
    <div className={'contact-stop-group' + (enabled ? ' on' : '')} role="group" aria-label="Contact Stop">
      <Button
        size="sm"
        variant={enabled ? 'default' : 'secondary'}
        className={'chip snap contact-stop-toggle' + (enabled ? ' on' : '')}
        aria-label="Contact Stop"
        aria-pressed={enabled}
        data-contact-stop={enabled ? 'on' : 'off'}
        data-tip="Contact Stop"
        data-tip-desc="Stop gizmo drag cleanly on contact with scene walls/bodies without interpenetration"
        onKeyDown={keepToggleKeys}
        onClick={toggle}
      >
        <Icon name="gesture" small />
        Contact Stop
      </Button>
      {enabled && (
        <label className="contact-stop-clearance" title="Minimum clearance margin (mm)">
          <span className="sr">Contact clearance (mm)</span>
          <input
            type="number"
            min={0}
            step={0.5}
            aria-label="Contact clearance (mm)"
            data-contact-clearance="toolbar"
            className="contact-stop-clearance-input mono"
            value={String(clearanceMm)}
            onChange={onClearanceChange}
            onKeyDown={event => event.stopPropagation()}
          />
          <span className="contact-stop-clearance-unit mono">mm</span>
        </label>
      )}
    </div>
  );
}

/**
 * Inline Move HUD control row showing Contact Stop toggle, clearance margin input,
 * and live contact readout badge when stopped against a wall or part.
 */
export function ContactStopHudRow({ controller }: { controller: ContactStopController }) {
  const { enabled, clearanceMm, feedback, toggle, setClearanceMm } = controller;
  const onClearanceChange = (event: ChangeEvent<HTMLInputElement>) => {
    const raw = event.currentTarget.value;
    setClearanceMm(raw === '' ? 0 : Number(raw));
  };
  return (
    <div className="contact-stop-hud" role="group" aria-label="Move contact stop">
      <div className="contact-stop-hud-row">
        <span className="contact-stop-hud-label">Contact Stop</span>
        <Button
          size="sm"
          variant={enabled ? 'default' : 'ghost'}
          className={'contact-stop-hud-btn' + (enabled ? ' on' : '')}
          aria-pressed={enabled}
          data-hud-contact-stop={enabled ? 'on' : 'off'}
          onKeyDown={keepToggleKeys}
          onClick={toggle}
        >
          {enabled ? 'On' : 'Off'}
        </Button>
      </div>
      {enabled && (
        <label className="field contact-stop-hud-clearance">
          <span>Clearance</span>
          <span className="num">
            <span className="num-box">
              <Input
                className="h-[26px]! w-full px-1.5! pr-7! text-xs! font-medium [font-family:var(--mono)] bg-[var(--bg)] focus-visible:ring-1 focus-visible:ring-primary"
                type="number"
                min={0}
                step={0.5}
                aria-label="Clearance"
                data-contact-clearance="hud"
                value={String(clearanceMm)}
                onChange={onClearanceChange}
                onKeyDown={event => event.stopPropagation()}
              />
              <em>mm</em>
            </span>
          </span>
        </label>
      )}
      {enabled && feedback && (
        <div
          className={'contact-stop-hud-status' + (feedback.initiallyPenetrating ? ' overlap' : '')}
          role="status"
          data-hud-contact-status="stopped"
        >
          <span className="contact-stop-hud-dot" aria-hidden="true" />
          <span className="mono">{formatContactStopBadge(feedback)}</span>
        </div>
      )}
    </div>
  );
}
