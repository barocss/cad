import { useEffect, useRef, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { BASE } from '@barocss/cad-model/assembly/mates';
import { MAX_STEP_EXPLODE, resolveOccurrence, stepsOf } from '@barocss/cad-model/assembly/steps';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { DockSection } from '../layout/DockSection';
import { Icon } from './atoms';
import { FIELD, TICK } from './panelStyles';
import {
  canSelectStepPart, type StepBatchTakeOutOffer, type StepBatchTransferOffer,
  type StepConnection, type StepOffer,
} from '../app/assemblySteps';
import { stepExplodeOptions, stepExplodeValue } from '../app/stepExplodeDraft';

// Roadmap 10 ⑥: the Steps panel — an ordered explanation of the assembly, part by part. The primary controls are the step list, Prev and
// Next, the shown step's parts and its explode scale, the view; the note, the faded-waiting-parts toggle and the notes about missing
// parts are under Details, closed. Presentation only: the parts are never moved (the viewer hides, highlights and explodes them for display).
// Every edit is one undo step (the App's); the position (which step is shown) is the session's.

function StepExplodeInput({ value, onCommit }: { value: number; onCommit(value: number): void }) {
  const [draft, setDraft] = useState(String(value)), [error, setError] = useState(false);
  useEffect(() => { setDraft(String(value)); setError(false); }, [value]);
  const apply = () => {
    const next = stepExplodeValue(draft);
    if (next === undefined) { setError(true); return; }
    setError(false);
    if (next !== value) onCommit(next);
  };
  return <div className="flex flex-col gap-1">
    <div className="flex items-center gap-1"><label className={FIELD}><span>Scale</span><Input aria-label="Step explode scale" type="number" min="0" max={MAX_STEP_EXPLODE} step="any" className="w-24" value={draft} aria-invalid={error} onChange={e => { setDraft(e.target.value); setError(false); }} onKeyDown={e => {
      if (e.key === 'Enter') { e.preventDefault(); apply(); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setDraft(String(value)); setError(false); }
    }} /></label><Button size="xs" variant="ghost" aria-label="Set step explode scale" onClick={apply}>Set scale</Button></div>
    {error && <span role="status" aria-label="Step explode refused" className="hud-error">Enter a scale from 0 to {MAX_STEP_EXPLODE}. 0 turns explode off.</span>}
  </div>;
}

/** A text box that keeps what is typed and commits it (one undo step) when it is left or Enter is pressed; an empty value is not committed when `required`. */
function CommitText({ value, onCommit, required, multiline, owner, onDraftChange, ...rest }: { owner?: object; onDraftChange?(pending: boolean): void; value: string; onCommit(v: string): void; required?: boolean; multiline?: boolean; 'aria-label': string; className?: string; maxLength?: number }) {
  const [stored, setStored] = useState({ owner, value, draft: value });
  const currentText = useRef({ owner, value }); currentText.current = { owner, value };
  const draft = stored.owner === owner && stored.value === value ? stored.draft : value;
  if (stored.owner !== owner || stored.value !== value) setStored({ owner, value, draft: value });
  const setDraft = (next: string) => setStored({ owner, value, draft: next });
  const current = () => currentText.current.owner === owner && currentText.current.value === value;
  const draftChanged = useRef(onDraftChange); draftChanged.current = onDraftChange;
  useEffect(() => {
    // Capture this owner's field callback: unmounting a collapsed Note discards
    // its draft, and must not leave the batch action blocked or clear a new owner.
    const changed = draftChanged.current;
    changed?.(false);
    return () => { changed?.(false); };
  }, [value, owner]);
  const change = (next: string) => { if (!current()) return; draftChanged.current?.(next !== value); setDraft(next); };
  const done = () => { if (!current() || draft === value) return; if (required && !draft.trim()) { setDraft(value); draftChanged.current?.(false); return; } onCommit(draft); };
  if (multiline) return <textarea {...rest} className={'rounded-md border border-input bg-transparent px-1 text-[11px] ' + (rest.className ?? '')} value={draft} onChange={e => change(e.target.value)} onBlur={done} />;
  return <Input {...rest} type="text" value={draft} onChange={e => change(e.target.value)} onBlur={done} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />;
}

const PARTNER_STATE_LABEL: Record<StepConnection['partnerState'], string> = {
  base: 'to base',
  installed: 'to installed',
  active: 'in this step',
  waiting: 'waiting',
  missing: 'partner missing',
};

const MATE_STATUS_LABEL: Record<StepConnection['mateStatus'], string> = {
  solved: 'Solved',
  conflict: 'Conflict',
  'missing-part': 'Missing ref',
  'missing-face': 'Missing face',
  pending: 'Pending',
};

export function AssemblyStepsPanel({ doc, index, offer, batchOffer, takeOutOffer, textDraftScope, onTextDraftChange, faded, problems, connections = [], onSelectPart, onSelectConnectionPartner, selectedParts = [], selectionDisabled = false, onGo, onFaded, onNew, onRename, onNote, onExplode, onAddSelected, onTransfer, onTransferSelected, onTakeOut, onTakeOutSelected, onCaptureView, onResetView, onClearView, onMove, onDelete, onClose }: {
  doc: StudioDoc; index: number;
  /** The one selected part's step (to go to) or that it is in none. */
  offer: StepOffer;
  batchOffer?: StepBatchTransferOffer | null;
  takeOutOffer?: StepBatchTakeOutOffer | null;
  textDraftScope?: object;
  onTextDraftChange?(pending: boolean): void;
  onTakeOutSelected?(id: string): void;
  /** Non-additive session selection, never a Show/Fit or document edit. */
  onSelectPart?(stepId: string, partId: string): void;
  onSelectConnectionPartner?(partId: string): void;
  selectedParts?: readonly string[];
  selectionDisabled?: boolean;
  faded: boolean;
  /** The steps' notes about parts that are gone or in no step, in words. */
  problems: readonly string[];
  connections?: readonly StepConnection[];
  onGo(index: number): void; onFaded(on: boolean): void;
  onNew(): void; onRename(id: string, name: string): void; onNote(id: string, note: string): void; onExplode(id: string, scale: number): void;
  onAddSelected(id: string): void; onTransfer(id: string, part: string): void; onTransferSelected?(id: string): void; onTakeOut(id: string, part: string): void;
  onCaptureView(id: string): void; onResetView(): void; onClearView(id: string): void; onMove(id: string, to: number): void; onDelete(id: string): void; onClose(): void;
}) {
  const steps = stepsOf(doc), n = steps.length, step = steps[index];
  const nameOf = (id: string) => {
    if (id === BASE) return 'Base';
    const r = resolveOccurrence(doc, id);
    return r ? r.chain.map(c => c.name).join(' › ') : id;
  };
  const placed = (id: string) => { const r = resolveOccurrence(doc, id); return !!r && !r.nestedHidden; };
  // Name/Note retain their existing value/step lifetime; unrelated document edits do not discard drafts.
  const drafts = useRef({ owner: textDraftScope, step: step?.id, name: false, note: false });
  const [, refreshDrafts] = useState(0);
  if (drafts.current.owner !== textDraftScope || drafts.current.step !== step?.id) drafts.current = { owner: textDraftScope, step: step?.id, name: false, note: false };
  const ownedDrafts = drafts.current;
  const draftChange = (field: 'name' | 'note', pending: boolean) => {
    if (drafts.current !== ownedDrafts) return;
    if (ownedDrafts[field] !== pending) { ownedDrafts[field] = pending; refreshDrafts(n => n + 1); }
    onTextDraftChange?.(ownedDrafts.name || ownedDrafts.note);
  };
  const textPending = ownedDrafts.name || ownedDrafts.note;

  return <aside className="card props" aria-label="Assembly steps panel"><DockSection id="steps" title="Steps" summaryCollapsedOnly summary={n ? `${index + 1}/${n}` : '0'}
    actions={<Button size="xs" variant="ghost" aria-label="Close steps" title="Close the steps: all parts are shown again" onClick={onClose}><Icon name="close" small /></Button>}>
    <div className="flex flex-col gap-1.5">
      <Button variant="default" aria-label="New step from selection" title="The selected parts become a new last step (a part is in one step only)" onClick={onNew}><Icon name="add" small />New step from selection</Button>
      {!n && <div className="empty" role="status">No steps yet. Select the parts a step adds, in the Browser or the view, then New step from selection.</div>}
      {step && <>
        <div className="flex items-center justify-between gap-1">
          <Button size="xs" variant="ghost" aria-label="Previous step" title="Previous step" disabled={index <= 0} onClick={() => onGo(index - 1)}>Prev</Button>
          <span role="status" aria-label="Step position" className="text-[11px] font-medium">Step {index + 1} of {n}</span>
          <Button size="xs" variant="ghost" aria-label="Next step" title="Next step" disabled={index >= n - 1} onClick={() => onGo(index + 1)}>Next<Icon name="chevron_right" small /></Button>
        </div>
        <ul className="m-0 flex list-none flex-col gap-px p-0" role="list" aria-label="Steps">
          {steps.map((s, k) => <li key={s.id}><button className={'ol' + (k === index ? ' sel' : '')} aria-label={`Go to step ${k + 1}: ${s.name}`} aria-current={k === index ? 'step' : undefined} data-step={s.id} onClick={() => onGo(k)}>
            <span className="min-w-0 flex-1 truncate">{k + 1}. {s.name}</span><span className="muted">{s.add.length}</span></button></li>)}
        </ul>
        {offer?.kind === 'go' && <Button size="xs" variant="secondary" aria-label="Go to its step" title={offer.via ? `${nameOf(offer.part)} is shown as part of ${nameOf(offer.via)} in step ${offer.index + 1}` : `${nameOf(offer.part)} is introduced in step ${offer.index + 1}`} onClick={() => onGo(offer.index)}>Go to its step: {offer.name}</Button>}
        {offer?.kind === 'go' && !offer.via && <Button size="xs" variant="ghost" aria-label="Move selected part to this step" title={`Move ${nameOf(offer.part)} from ${offer.name} to ${step.name} in one undoable edit. Only its instruction-step membership changes.`} onClick={() => onTransfer(step.id, offer.part)}>Move {nameOf(offer.part)} here</Button>}
        {batchOffer?.target === step.id && onTransferSelected && <Button size="xs" variant="ghost" aria-label="Move selected parts to this step" title={`Move all ${batchOffer.parts.length} selected parts to ${step.name} in one undoable edit. Only instruction-step membership changes.`} onClick={() => onTransferSelected(step.id)}>Move {batchOffer.parts.length} selected parts here</Button>}
        {offer?.kind === 'none' && <div className="text-[11px] text-muted-foreground" role="status">{nameOf(offer.part)} is in no step. {index === n - 1 ? 'Shown at this last step.' : faded ? 'Shown faded until the last step.' : 'Hidden until the last step.'} Use Add selected to include it here.</div>}
        <label className={FIELD}><span>Name</span><CommitText key={step.id} owner={textDraftScope} onDraftChange={pending => draftChange('name', pending)} aria-label="Step name" className="w-36" maxLength={60} required value={step.name} onCommit={v => onRename(step.id, v)} /></label>
        {onTakeOutSelected && <div onPointerDownCapture={event => {
          // Do not blur/commit a dirty text field and activate the newly enabled action in the same gesture.
          if (drafts.current.name || drafts.current.note) event.preventDefault();
        }}>
          <Button size="xs" variant="ghost" aria-label="Take selected parts out of this step"
            title="Select at least two exact members of this step. Take them out in one undoable edit; parts and placements stay unchanged"
            disabled={selectionDisabled || textPending || takeOutOffer?.target !== step.id} aria-describedby={textPending ? 'step-takeout-pending-text' : undefined}
            onClick={() => { if (drafts.current === ownedDrafts && !ownedDrafts.name && !ownedDrafts.note && !selectionDisabled && takeOutOffer?.target === step.id) onTakeOutSelected(step.id); }}>Take selected out</Button>
          {textPending && <span id="step-takeout-pending-text" role="status" className="muted small">Finish or revert the step name and note edits before taking selected parts out.</span>}
        </div>}
        <div className="flex flex-col gap-0.5" role="group" aria-label="Parts of this step">
          <div className="flex items-center justify-between text-[11px]"><span className="text-muted-foreground">Parts</span>
            <Button size="xs" variant="ghost" aria-label="Add selected parts to this step" title="Add the parts selected in the Browser or the view to this step" onClick={() => onAddSelected(step.id)}>Add selected</Button></div>
          <div className="flex flex-wrap gap-1">
            {step.add.length ? step.add.map(id => <span key={id} data-part={id} className={'inline-flex items-center gap-0.5 rounded-full border px-1.5 py-px text-[11px]' + (placed(id) ? ' border-border' : ' border-[var(--warn,#d19a3b)]')}
              title={placed(id) ? undefined : `${id} is not placed now: the step keeps it`}>{nameOf(id)}{onSelectPart && <span className="muted"> ({id})</span>}{!placed(id) && ' (missing)'}
              {onSelectPart && <Button type="button" size="xs" variant="ghost" aria-label={`Select step part ${nameOf(id)} (${id})`}
                aria-pressed={selectedParts.includes(id)} disabled={selectionDisabled || !canSelectStepPart(doc, index, step.id, id)}
                title="Select this exact occurrence without changing its visibility or camera"
                onClick={() => { if (!selectionDisabled && canSelectStepPart(doc, index, step.id, id)) onSelectPart(step.id, id); }}>Select</Button>}
              <button className="tool tiny" aria-label={`Take ${nameOf(id)} out of this step`} onClick={() => onTakeOut(step.id, id)}><Icon name="close" small /></button></span>)
              : <span className="text-[11px] text-muted-foreground">None: select a part, then Add selected.</span>}
          </div>
        </div>
        <div className="flex flex-col gap-0.5" role="group" aria-label="Connections of this step">
          <div className="flex items-center justify-between text-[11px]"><span className="text-muted-foreground">Connections</span><span className="muted">{connections.length}</span></div>
          {connections.length ? <ul className="m-0 flex list-none flex-col gap-1 p-0" aria-label="Step connections">
            {connections.map(conn => {
              const partnerText = conn.partnerState === 'waiting' && conn.partnerStepIndex !== undefined
                ? `waiting · Step ${conn.partnerStepIndex + 1}`
                : PARTNER_STATE_LABEL[conn.partnerState];
              const canSelectPartner = !!onSelectConnectionPartner && conn.to.part !== BASE
                && (conn.partnerState === 'installed' || conn.partnerState === 'active') && placed(conn.to.part);
              const healthyMate = conn.mateStatus === 'solved';
              return <li key={conn.mateId} data-step-connection={conn.mateId} data-partner-state={conn.partnerState} data-mate-status={conn.mateStatus}
                className={'flex flex-col gap-0.5 rounded border px-1.5 py-1 text-[10px] ' + (healthyMate ? 'border-border' : 'border-[var(--warn,#d19a3b)]')}>
                <div className="flex items-center justify-between gap-1">
                  <span className="font-medium truncate">{conn.kindLabel} ({conn.mateId})</span>
                  <span className={healthyMate ? 'text-muted-foreground' : 'text-[var(--warn,#d19a3b)] font-medium'} title={conn.mateReason}>{MATE_STATUS_LABEL[conn.mateStatus]}</span>
                </div>
                <div className="text-muted-foreground truncate" title={`${conn.from.part}${conn.from.face ? ` · ${conn.from.face}` : ''} ↔ ${conn.to.part}${conn.to.face ? ` · ${conn.to.face}` : ''}`}>
                  {nameOf(conn.from.part)}{conn.from.face ? ` · ${conn.from.face}` : ''} → {nameOf(conn.to.part)}{conn.to.face ? ` · ${conn.to.face}` : ''}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="muted">{partnerText}</span>
                  <span className="flex items-center gap-1">
                    {conn.partnerStepIndex !== undefined && conn.partnerStepIndex !== index && (
                      <Button type="button" size="xs" variant="ghost" aria-label={`Go to partner step for ${conn.mateId}`} onClick={() => onGo(conn.partnerStepIndex!)}>Step {conn.partnerStepIndex + 1}</Button>
                    )}
                    {canSelectPartner && (
                      <Button type="button" size="xs" variant="ghost" aria-label={`Select partner ${nameOf(conn.to.part)} (${conn.to.part})`}
                        disabled={selectionDisabled} onClick={() => onSelectConnectionPartner(conn.to.part)}>Select partner</Button>
                    )}
                  </span>
                </div>
                {!healthyMate && conn.mateReason && <div className="text-[10px] text-[var(--warn,#d19a3b)]" role="status">{conn.mateReason}</div>}
              </li>;
            })}
          </ul> : <span className="text-[11px] text-muted-foreground">No mates on this step’s parts.</span>}
        </div>
        <label className={FIELD}><span>Explode</span>
          <NativeSelect aria-label="Step explode" className="w-24" value={String(step.explode ?? 0)} onChange={e => onExplode(step.id, Number(e.target.value))}>
            {stepExplodeOptions(step.explode ?? 0).map(k => <option key={k} value={k}>{k ? `×${k}` : 'Off'}</option>)}</NativeSelect></label>
        <StepExplodeInput key={step.id} value={step.explode ?? 0} onCommit={v => onExplode(step.id, v)} />
        <div className="flex flex-wrap gap-1">
          <Button size="xs" aria-label="Capture view" title={step.view ? 'Record the camera as this step\'s recommended view (replacing the last one)' : 'Record the camera as this step\'s recommended view'} onClick={() => onCaptureView(step.id)}>Capture view{step.view ? ' ·' : ''}</Button>
          <Button size="xs" aria-label="Reset view" disabled={!step.view} title={step.view ? 'Back to the recommended view' : 'No view recorded for this step'} onClick={onResetView}>Reset view</Button>
          <Button size="xs" variant="ghost" aria-label="Clear saved step view" disabled={!step.view} title="Remove the recommended camera from this step. Keep the current camera; entering this step no longer resets it." onClick={() => onClearView(step.id)}>Clear saved view</Button>
        </div>
        <div className="flex gap-1">
          <Button size="xs" variant="ghost" aria-label="Move step up" title="Earlier in the order" disabled={index <= 0} onClick={() => onMove(step.id, index - 1)}><Icon name="expand_less" small /></Button>
          <Button size="xs" variant="ghost" aria-label="Move step down" title="Later in the order" disabled={index >= n - 1} onClick={() => onMove(step.id, index + 1)}><Icon name="expand_more" small /></Button>
          <Button size="xs" variant="ghost" aria-label="Delete step" title="Delete this step: its parts are in no step, nothing is moved" onClick={() => onDelete(step.id)}><Icon name="delete" small /></Button>
        </div>
        <Collapsible>
          <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-1 bg-transparent p-0 text-left text-[11px] text-foreground hover:text-[var(--accent)] [&[data-state=open]_.ui-icon]:rotate-90" aria-label={problems.length ? `Details: ${problems.length} notice${problems.length === 1 ? '' : 's'}` : 'Details'}><Icon name="chevron_right" small />Details{problems.length ? ` · ${problems.length} notice${problems.length === 1 ? '' : 's'}` : ''}</CollapsibleTrigger>
          <CollapsibleContent className="flex flex-col gap-1 pt-1">
            <label className={FIELD}><span>Note</span><CommitText key={step.id} owner={textDraftScope} onDraftChange={pending => draftChange('note', pending)} multiline aria-label="Step note" className="h-12 w-40 min-w-0" maxLength={500} value={step.note ?? ''} onCommit={v => onNote(step.id, v)} /></label>
            <label className={FIELD}><span>Show waiting parts faded</span><input type="checkbox" className={TICK} aria-label="Show waiting parts faded" checked={faded} onChange={e => onFaded(e.target.checked)} /></label>
            {problems.map(p => <div key={p} className="text-[10px] text-muted-foreground" role="status">{p}</div>)}
            <div className="text-[10px] text-muted-foreground">Display only: parts, mates, BOM and exports stay unchanged. Current-step parts are highlighted; explode and camera apply while Steps is open. Waiting parts are {faded ? 'faded, including the base part' : 'hidden'}.</div>
          </CollapsibleContent>
        </Collapsible>
      </>}
    </div>
  </DockSection></aside>;
}
