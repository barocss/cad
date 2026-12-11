import { useEffect, useId, useRef, useState } from 'react';
import type { SketchOffsetCornerStyle, SketchOffsetSide, SketchOffsetSpec } from '@barocss/cad-model/doc';
import type { SketchState } from '../viewport/Viewport';
import {
  formatSketchOffsetDimValue,
  parseOffsetInstancesOrExpr,
  parseOffsetMagnitudeOrExpr,
} from '../app/sketchOffsetDistance';
import { sketchOffsetReadiness, sketchOpenChainOffsetTarget } from '../app/sketchOffsetTarget';
import { MAKE_CURVES_HELP } from './sketchPresentation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

import { NativeSelect } from '@/components/ui/native-select';

export interface SketchOffsetCreateInput {
  distance: string | number;
  instances?: string | number;
  side: SketchOffsetSide;
  cornerStyle?: SketchOffsetCornerStyle;
  symmetric?: boolean;
}

export interface SketchOffsetEditInput {
  distance?: string | number;
  instances?: string | number;
  side?: SketchOffsetSide;
  cornerStyle?: SketchOffsetCornerStyle;
  symmetric?: boolean;
}

interface Props {
  sketch: SketchState;
  parameters?: Readonly<Record<string, number>>;
  /** Offsets the active/latest shape parametrically (`1` or multiple copies). Refusals stay local to this draft. */
  onOffset?(distanceOrOptions: number | SketchOffsetCreateInput): string | undefined;
  /** Edits an existing associative offset relation in place (1 undo step). */
  onEditOffset?(offsetId: string, patch: SketchOffsetEditInput): string | undefined;
  /** Removes an associative offset relation (or detaches its link while keeping contours). */
  onRemoveOffset?(offsetId: string, keepGeometry?: boolean): void;
  onUseOutline?(asReferences: boolean): void;
  onLinkedInset?(insetMM: number): string | undefined;
  onToCurves?(): void;
  onExplodeText?(): void;
}

function revealOffsetField(input: HTMLInputElement | null) {
  if (!input) return;
  requestAnimationFrame(() => {
    if (document.activeElement === input) input.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
}

function ParametricOffsetRow({
  spec,
  index,
  parameters,
  onEditOffset,
  onRemoveOffset,
}: {
  spec: SketchOffsetSpec;
  index: number;
  parameters: Readonly<Record<string, number>>;
  onEditOffset(offsetId: string, patch: SketchOffsetEditInput): string | undefined;
  onRemoveOffset?(offsetId: string, keepGeometry?: boolean): void;
}) {
  const num = index + 1;
  const specDistText = formatSketchOffsetDimValue(spec.distance, '2');
  const specInstText = formatSketchOffsetDimValue(spec.instances, '1');
  const [distText, setDistText] = useState(specDistText);
  const [instText, setInstText] = useState(specInstText);
  const [rowError, setRowError] = useState<string | null>(null);
  const errId = useId();

  useEffect(() => {
    setDistText(specDistText);
    setRowError(null);
  }, [spec.id, specDistText]);

  useEffect(() => {
    setInstText(specInstText);
    setRowError(null);
  }, [spec.id, specInstText]);

  const commitPatch = (patch: SketchOffsetEditInput) => {
    const err = onEditOffset(spec.id, patch);
    setRowError(err ?? null);
    return !err;
  };

  const commitDistance = () => {
    const parsed = parseOffsetMagnitudeOrExpr(distText, parameters);
    if ('error' in parsed) {
      setRowError(parsed.error);
      return;
    }
    if (distText.trim() !== specDistText) {
      commitPatch({ distance: distText });
    } else {
      setRowError(null);
    }
  };

  const commitInstances = () => {
    const parsed = parseOffsetInstancesOrExpr(instText, parameters);
    if ('error' in parsed) {
      setRowError(parsed.error);
      return;
    }
    if ((instText.trim() || '1') !== specInstText) {
      commitPatch({ instances: instText.trim() || '1' });
    } else {
      setRowError(null);
    }
  };

  return (
    <div role="listitem" className="sk-offset-item" style={{ borderTop: '1px solid var(--line, #2a2f3a)', paddingTop: 6, marginTop: 6 }}>
      <div className="sk-offset" style={{ alignItems: 'center', gap: 4 }}>
        <span style={{ fontSize: 11, opacity: 0.8 }}>#{num}</span>
        <span className="num">
          <Input
            aria-label={`Offset ${num} distance`}
            type="text"
            inputMode="decimal"
            value={distText}
            data-sketch-action
            aria-invalid={rowError ? true : undefined}
            aria-describedby={rowError ? errId : undefined}
            onChange={e => { setDistText(e.target.value); setRowError(null); }}
            onBlur={commitDistance}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.stopPropagation();
                commitDistance();
              }
            }}
          />
          <em>mm</em>
        </span>
        <span className="num">
          <Input
            aria-label={`Offset ${num} instances`}
            type="text"
            inputMode="numeric"
            value={instText}
            data-sketch-action
            onChange={e => { setInstText(e.target.value); setRowError(null); }}
            onBlur={commitInstances}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.stopPropagation();
                commitInstances();
              }
            }}
          />
          <em>×</em>
        </span>
      </div>
      <div className="sk-offset" style={{ marginTop: 4, gap: 4, flexWrap: 'wrap' }}>
        <NativeSelect
          aria-label={`Offset ${num} direction`}
          className="text-xs rounded border border-input bg-transparent px-1.5 py-1"
          value={spec.side}
          onChange={e => commitPatch({ side: e.target.value as SketchOffsetSide })}
        >
          <option value="out">Outward</option>
          <option value="in">Inward</option>
        </NativeSelect>
        <NativeSelect
          aria-label={`Offset ${num} corners`}
          className="text-xs rounded border border-input bg-transparent px-1.5 py-1"
          value={spec.cornerStyle ?? 'miter'}
          onChange={e => commitPatch({ cornerStyle: e.target.value as SketchOffsetCornerStyle })}
        >
          <option value="miter">Miter</option>
          <option value="round">Round</option>
          <option value="bevel">Bevel</option>
        </NativeSelect>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
          <input
            type="checkbox"
            aria-label={`Offset ${num} symmetric`}
            checked={Boolean(spec.symmetric)}
            onChange={e => commitPatch({ symmetric: e.target.checked })}
          />
          Symmetric
        </label>
        {onRemoveOffset && <>
          <Button type="button" variant="ghost" aria-label={`Detach offset ${num}`} onClick={() => onRemoveOffset(spec.id, true)}>Detach</Button>
          <Button type="button" variant="ghost" aria-label={`Remove offset ${num}`} onClick={() => onRemoveOffset(spec.id, false)}>Remove</Button>
        </>}
      </div>
      {rowError && <p id={errId} className="sk-band-err" role="alert">{rowError}</p>}
    </div>
  );
}

/** Owns outline-tool inputs, focus and draft-scoped refusals, not accepted-document changes.
 * Keep mounted for the sketch panel's whole lifetime, including temporarily unavailable tools. */
export function SketchOutlineTools({
  sketch,
  parameters = {},
  onOffset,
  onEditOffset,
  onRemoveOffset,
  onUseOutline,
  onLinkedInset,
  onToCurves,
  onExplodeText,
}: Props) {
  const hasSketchText = sketch.shape?.kind === 'text' || (sketch.done ?? []).some(s => s.kind === 'text');
  const [offsetBy, setOffsetBy] = useState('2');
  const [instancesBy, setInstancesBy] = useState('1');
  const [cornerStyle, setCornerStyle] = useState<SketchOffsetCornerStyle>('miter');
  const [symmetric, setSymmetric] = useState(false);
  const [offsetRefusal, setOffsetRefusal] = useState<{ draft: SketchState; raw: string; instRaw: string; message: string } | null>(null);
  const offsetErrorId = useId();
  const [insetRefusal, setInsetRefusal] = useState<{ draft: SketchState; message: string } | null>(null);
  const offsetInput = useRef<HTMLInputElement>(null), insetErrorId = useId();
  // Linking adds rows above the field while it still has focus.
  useEffect(() => revealOffsetField(offsetInput.current), [sketch.association]);
  const insetError = onLinkedInset && insetRefusal?.draft === sketch ? insetRefusal : null;
  const { target: offsetTarget, canLinkInset, showDistance } = sketchOffsetReadiness(sketch, !!onLinkedInset);
  const openTarget = offsetTarget ? null : sketchOpenChainOffsetTarget(sketch);
  const activeTarget = offsetTarget ?? openTarget;
  const showOffsetFields = showDistance || !!openTarget;
  const parsedDist = activeTarget ? parseOffsetMagnitudeOrExpr(offsetBy, parameters) : null;
  const parsedInst = activeTarget ? parseOffsetInstancesOrExpr(instancesBy, parameters) : null;
  const invalidMagnitude = !!activeTarget && !!parsedDist && 'error' in parsedDist;
  const invalidInstances = !!activeTarget && !!parsedInst && 'error' in parsedInst;
  const offsetError = invalidMagnitude
    ? (parsedDist as { error: string }).error
    : invalidInstances
      ? (parsedInst as { error: string }).error
      : offsetRefusal?.draft === sketch && offsetRefusal.raw === offsetBy && offsetRefusal.instRaw === instancesBy
        ? offsetRefusal.message
        : null;

  useEffect(() => {
    offsetInput.current?.setCustomValidity(activeTarget ? offsetError ?? '' : '');
  }, [activeTarget, offsetError]);

  const applyOffset = (direction: 'in' | 'out') => {
    if (!onOffset) return;
    if (parsedDist && 'error' in parsedDist) {
      setOffsetRefusal({ draft: sketch, raw: offsetBy, instRaw: instancesBy, message: parsedDist.error });
      offsetInput.current?.focus();
      return;
    }
    if (parsedInst && 'error' in parsedInst) {
      setOffsetRefusal({ draft: sketch, raw: offsetBy, instRaw: instancesBy, message: parsedInst.error });
      return;
    }
    const instTrim = instancesBy.trim() || '1';
    const message = instTrim === '1' && cornerStyle === 'miter' && !symmetric && parsedDist && typeof parsedDist.dim === 'number'
      ? onOffset(direction === 'in' ? -parsedDist.dim : parsedDist.dim)
      : onOffset({
          distance: offsetBy,
          instances: instTrim,
          side: direction,
          cornerStyle,
          symmetric,
        });
    setOffsetRefusal(message ? { draft: sketch, raw: offsetBy, instRaw: instancesBy, message } : null);
    if (message) offsetInput.current?.focus();
  };

  const linkInset = () => {
    const message = onLinkedInset?.(Number(offsetBy));
    setInsetRefusal(message ? { draft: sketch, message } : null);
    if (message) offsetInput.current?.focus();
  };

  const activeOffsets = sketch.offsets ?? [];

  return <>
      {onUseOutline && <>
        <div className="card-title" style={{ marginTop: 10 }}>FACE</div>
        {sketch.anchor?.face?.linkSourceHint && <p>{sketch.anchor.face.linkSourceHint}</p>}
        <div className="sk-offset">
          <Button variant="ghost" aria-label="Use the face outline" data-tip="Use its outline" data-tip-desc="The face's edges (outline and holes) as shapes of this sketch" onClick={() => onUseOutline(false)}>Use its outline</Button>
          <Button variant="ghost" aria-label="Face outline as references" data-tip="As references" data-tip-desc="The face's edges as construction shapes: snapped to, not part of the profile" onClick={() => onUseOutline(true)}>As references</Button>
        </div>
      </>}
      {canLinkInset && <><Button type="button" variant="ghost" data-sketch-action onClick={linkInset}>Link face outline + inset</Button><p>Uses Offset distance below as the inward inset (mm).</p></>}
      {onOffset && (showOffsetFields || sketch.association || activeOffsets.length > 0) && <>
        <div className="card-title" style={{ marginTop: 10 }}>OFFSET</div>
        {sketch.association && <>
          <p role="status">Linked face outline and inset · {sketch.association.insetMM} mm</p>
          <p>{sketch.editNode === undefined
            ? 'To change the linked distance, finish the sketch and edit it in History.'
            : 'To change the linked distance, return to its History editor.'}</p>
          <p>Geometry or plane edits detach this link.</p>
        </>}
        {showOffsetFields && <>
          <div className="sk-offset">
            <span className="num"><Input ref={offsetInput} aria-label="Offset distance" type="text" inputMode="decimal" value={offsetBy}
              data-sketch-action
              className="scroll-my-1"
              onFocus={event => revealOffsetField(event.currentTarget)}
              aria-invalid={insetError || offsetError ? true : undefined} aria-describedby={insetError ? insetErrorId : offsetError ? offsetErrorId : undefined}
              onKeyDown={event => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.stopPropagation();
                if (canLinkInset && !event.repeat) linkInset();
              }}
              onChange={e => { setOffsetBy(e.target.value); setInsetRefusal(null); setOffsetRefusal(null); }} /><em>mm</em></span>
            {activeTarget && <Button variant="ghost" aria-label="Offset outward" data-tip="Offset out" data-tip-focus data-tip-desc={`A copy of Outline ${activeTarget.index + 1} this far outside it (the ring between them is the profile)`} disabled={invalidMagnitude || invalidInstances} onClick={() => applyOffset('out')}>Out</Button>}
            {activeTarget && <Button variant="ghost" aria-label="Offset inward" data-tip="Offset in" data-tip-focus data-tip-desc={`A copy of Outline ${activeTarget.index + 1} this far inside it (a wall)`} disabled={invalidMagnitude || invalidInstances} onClick={() => applyOffset('in')}>In</Button>}
          </div>
          {activeTarget && <div className="sk-offset" style={{ marginTop: 4, gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="num">
              <Input
                aria-label="Offset instances"
                type="text"
                inputMode="numeric"
                value={instancesBy}
                data-sketch-action
                aria-invalid={invalidInstances ? true : undefined}
                onChange={e => { setInstancesBy(e.target.value); setOffsetRefusal(null); }}
              />
              <em>×</em>
            </span>
            <NativeSelect
              aria-label="Offset corner style"
              className="text-xs rounded border border-input bg-transparent px-1.5 py-1"
              value={cornerStyle}
              onChange={e => setCornerStyle(e.target.value as SketchOffsetCornerStyle)}
            >
              <option value="miter">Miter</option>
              <option value="round">Round</option>
              <option value="bevel">Bevel</option>
            </NativeSelect>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
              <input
                type="checkbox"
                aria-label="Symmetric offset"
                checked={symmetric}
                onChange={e => setSymmetric(e.target.checked)}
              />
              Symmetric
            </label>
          </div>}
        </>}
        {insetError && <p id={insetErrorId} className="sk-band-err" role="alert">{insetError.message}</p>}
        {offsetError && <p id={offsetErrorId} className="sk-band-err" role="alert">{offsetError}</p>}
        {activeOffsets.length > 0 && onEditOffset && (
          <div role="list" aria-label="Parametric offsets">
            {activeOffsets.map((spec, idx) => (
              <ParametricOffsetRow
                key={spec.id}
                spec={spec}
                index={idx}
                parameters={parameters}
                onEditOffset={onEditOffset}
                onRemoveOffset={onRemoveOffset}
              />
            ))}
          </div>
        )}
      </>}
      {hasSketchText && onExplodeText && <>
        <div className="card-title" style={{ marginTop: 10 }}>TEXT</div>
        <Button variant="secondary" size="sm" className="w-full" aria-label="Explode text to curves" data-tip="Explode text" data-tip-focus data-tip-desc="Convert sketch text entities into editable closed curves (outer contours and holes)" onClick={onExplodeText}>Explode text to curves</Button>
      </>}
      {onToCurves && <>
        <div className="card-title" style={{ marginTop: 12 }}>CURVES</div>
        <Button variant="secondary" size="sm" className="w-full" aria-label="Make curves" data-tip="Make curves" data-tip-focus data-tip-desc={MAKE_CURVES_HELP} onClick={onToCurves}>Make curves of the sketch</Button>
      </>}
    </>;
}
