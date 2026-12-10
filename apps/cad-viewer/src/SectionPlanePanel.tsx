import { memo, useEffect, useState } from 'react';
import type { ViewerSectionPlaneInputV0, ViewerSectionPlaneV0 } from '@barocss/viewer';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import { NativeSelect } from './components/ui/native-select';

export type SectionAxisId = '+x' | '-x' | '+y' | '-y' | '+z' | '-z';

interface SectionAxisPreset {
  readonly id: SectionAxisId;
  readonly label: string;
  readonly normal: readonly [number, number, number];
}

export const SECTION_AXIS_PRESETS: readonly SectionAxisPreset[] = [
  { id: '+x', label: '+X (Right)', normal: [1, 0, 0] },
  { id: '-x', label: '-X (Left)', normal: [-1, 0, 0] },
  { id: '+y', label: '+Y (Top)', normal: [0, 1, 0] },
  { id: '-y', label: '-Y (Bottom)', normal: [0, -1, 0] },
  { id: '+z', label: '+Z (Front)', normal: [0, 0, 1] },
  { id: '-z', label: '-Z (Back)', normal: [0, 0, -1] },
];

const DEFAULT_AXIS_ID: SectionAxisId = '+z';
const SLIDER_MIN_MM = -100;
const SLIDER_MAX_MM = 100;
const SLIDER_STEP_MM = 0.5;

export function sectionAxisIdForNormal(normal: readonly [number, number, number]): SectionAxisId {
  let best: SectionAxisId = DEFAULT_AXIS_ID;
  let bestDot = -Infinity;
  for (const preset of SECTION_AXIS_PRESETS) {
    const d = preset.normal[0] * normal[0] + preset.normal[1] * normal[1] + preset.normal[2] * normal[2];
    if (d > bestDot) {
      bestDot = d;
      best = preset.id;
    }
  }
  return best;
}

export function normalForSectionAxis(id: SectionAxisId): readonly [number, number, number] {
  const found = SECTION_AXIS_PRESETS.find(preset => preset.id === id);
  return found ? found.normal : SECTION_AXIS_PRESETS[4].normal;
}

export interface SectionPlanePanelProps {
  readonly plane: ViewerSectionPlaneV0 | null;
  readonly disabled: boolean;
  readonly error: string;
  readonly onApply: (plane: ViewerSectionPlaneInputV0) => void;
  readonly onClear: () => void;
}

export const SectionPlanePanel = memo(function SectionPlanePanel({
  plane,
  disabled,
  error,
  onApply,
  onClear,
}: SectionPlanePanelProps) {
  const [axis, setAxis] = useState<SectionAxisId>(() => (plane ? sectionAxisIdForNormal(plane.normal) : DEFAULT_AXIS_ID));
  const [offsetDraft, setOffsetDraft] = useState<string>(() => (plane ? String(Number(plane.offsetMM.toFixed(3))) : '0'));
  const [validationError, setValidationError] = useState('');

  useEffect(() => {
    if (plane) {
      setAxis(sectionAxisIdForNormal(plane.normal));
      setOffsetDraft(String(Number(plane.offsetMM.toFixed(3))));
      setValidationError('');
    }
  }, [plane]);

  const active = plane !== null;
  const parsedOffset = Number(offsetDraft);
  const sliderValue = Number.isFinite(parsedOffset)
    ? Math.max(SLIDER_MIN_MM, Math.min(SLIDER_MAX_MM, parsedOffset))
    : 0;

  function applyWith(nextAxis: SectionAxisId, nextOffsetMM: number) {
    if (disabled) return;
    if (!Number.isFinite(nextOffsetMM)) {
      setValidationError('Enter a finite offset in millimetres.');
      return;
    }
    setValidationError('');
    onApply({ normal: [...normalForSectionAxis(nextAxis)] as [number, number, number], offsetMM: nextOffsetMM });
  }

  function handleToggle() {
    if (disabled) return;
    if (active) {
      setValidationError('');
      onClear();
      return;
    }
    const nextOffset = Number.isFinite(parsedOffset) ? parsedOffset : 0;
    applyWith(axis, nextOffset);
  }

  function handleAxisChange(nextAxis: SectionAxisId) {
    setAxis(nextAxis);
    if (active) {
      const nextOffset = Number.isFinite(parsedOffset) ? parsedOffset : 0;
      applyWith(nextAxis, nextOffset);
    }
  }

  function handleFlip() {
    if (disabled) return;
    const flippedNormal: [number, number, number] = active
      ? [-plane.normal[0], -plane.normal[1], -plane.normal[2]]
      : (() => {
        const n = normalForSectionAxis(axis);
        return [-n[0], -n[1], -n[2]];
      })();
    const nextAxis = sectionAxisIdForNormal(flippedNormal);
    const currentOffset = active ? plane.offsetMM : (Number.isFinite(parsedOffset) ? parsedOffset : 0);
    const flippedOffset = currentOffset === 0 ? 0 : -currentOffset;
    setAxis(nextAxis);
    setOffsetDraft(String(Number(flippedOffset.toFixed(3))));
    if (active) {
      setValidationError('');
      onApply({ normal: flippedNormal, offsetMM: flippedOffset });
    }
  }

  function handleSliderChange(nextValue: number) {
    setOffsetDraft(String(nextValue));
    setValidationError('');
    applyWith(axis, nextValue);
  }

  function handleOffsetCommit() {
    if (!active) return;
    const trimmed = offsetDraft.trim();
    if (trimmed === '' || !Number.isFinite(Number(trimmed))) {
      setValidationError('Enter a finite offset in millimetres.');
      return;
    }
    applyWith(axis, Number(trimmed));
  }

  const visibleError = validationError || error;

  return (
    <section className="inspector-section section-plane-section" aria-labelledby="section-plane-heading">
      <div className="section-heading">
        <h3 id="section-plane-heading">Display Cut</h3>
        <Button
          size="sm"
          variant={active ? 'secondary' : 'ghost'}
          disabled={disabled}
          aria-pressed={active}
          onClick={handleToggle}
        >
          {active ? 'Off' : 'Enable'}
        </Button>
      </div>

      <label className="field-label" htmlFor="section-plane-axis">Keep side normal</label>
      <div className="flex items-center gap-1.5">
        <NativeSelect
          id="section-plane-axis"
          className="h-8 flex-1 rounded px-2.5 text-xs"
          disabled={disabled}
          value={axis}
          onChange={event => handleAxisChange(event.target.value as SectionAxisId)}
        >
          {SECTION_AXIS_PRESETS.map(preset => (
            <option key={preset.id} value={preset.id}>{preset.label}</option>
          ))}
        </NativeSelect>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          title="Flip kept half-space"
          onClick={handleFlip}
        >
          Flip
        </Button>
      </div>

      <label className="field-label" htmlFor="section-plane-offset-range">
        Offset ({Number.isFinite(parsedOffset) ? parsedOffset.toFixed(1) : '0.0'} mm)
      </label>
      <input
        id="section-plane-offset-range"
        type="range"
        min={SLIDER_MIN_MM}
        max={SLIDER_MAX_MM}
        step={SLIDER_STEP_MM}
        disabled={disabled}
        value={sliderValue}
        onChange={event => handleSliderChange(Number(event.target.value))}
      />
      <div className="flex items-center gap-1.5">
        <Input
          id="section-plane-offset-mm"
          aria-label="Display cut offset in millimetres"
          type="number"
          step="any"
          disabled={disabled}
          value={offsetDraft}
          onChange={event => {
            setOffsetDraft(event.target.value);
            setValidationError('');
          }}
          onBlur={handleOffsetCommit}
          onKeyDown={event => {
            if (event.key === 'Enter') handleOffsetCommit();
          }}
        />
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled || !active}
          onClick={() => {
            setAxis(DEFAULT_AXIS_ID);
            setOffsetDraft('0');
            setValidationError('');
            onClear();
          }}
        >
          Reset
        </Button>
      </div>

      <p className="context-note">
        Display cut only — hides cut mesh without modifying CAD geometry or measurements.
      </p>
      {visibleError && (
        <p className="context-note error" role="alert">{visibleError}</p>
      )}
    </section>
  );
});
