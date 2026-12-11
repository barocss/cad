import { commandFieldLabel } from '../app/commandFieldLabel';
import { formatHudNumberValue } from './hudNumberFormat';
import type { FilletEndpoints } from '../app/filletEndpoints';
import { FilletEndpointNotice } from './FilletEndpointNotice';
import { extrudeDraftFeedback } from '../app/extrudeDraftFailure';
import { draftDependentHoleFeedback } from '../app/draftDependentHoleFeedback';
import { hasInlineFilletRadiusError } from '../app/filletRadiusNotice';
import { draftNeutralFeedback } from '../app/draftNeutralFeedback';
import { filletFaceSelectionFeedback } from '../app/filletFaceSelectionFeedback';
import { filletInteriorProblems, type FilletInteriorKey } from '../app/filletInteriorInput';
import { offsetCollapseFeedback } from '../app/offsetCollapseFeedback';
import { offsetPlanePickFeedback } from '../app/offsetPlanePickFeedback';
import { FilletTypeFields } from './FilletTypeFields';
import { FilletPickedEdges } from './FilletPickedEdges';
import type { FilletType, RadiusMode } from '../app/filletFamily';
import { commandIconName } from './commandIcons';
import { shownFields } from '@barocss/cad-model/app';
import { bodyName } from '@barocss/cad-model/app';
import { isReferencePlaneEdit } from '@barocss/cad-model/app/offsetPlanePick';
import { isExtrudeToFace } from '@barocss/cad-model/app';
import { REVOLVE_AXIS_EDIT } from '@barocss/cad-model/app';
import { PLACE_ON_FACE } from '@barocss/cad-model/app';
import type { PlaceOnFaceHudActions } from '../app/usePlaceOnFaceController';
import { useEffect, useRef, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import type { DimensionUnitKind } from '@barocss/cad-model/engine';
import {
  allocateNextDimensionSymbol,
  unitKindForFieldMeta,
  wouldReferenceCreateCycle,
} from '../app/inlineDimensionHelper';
import {
  registerActiveExpressionEditor,
  restoreInputCaret,
  spliceTokenAtSelection,
  type StagedDimensionPromotion,
} from '../app/expressionReferenceBridge';
import { evaluateExpressionDraft, activeHudExpressionDrafts, withHudExpressionDraft } from '../app/hudExpressionDraft';
import { isExpressionText, isFeatureExpressionTriggerKey } from '../app/mathExpression';
import { useStoreValue, type ValueStore } from '../state/valueStore';
import { heldAnswer, heldPreviewOf, pointerHeldOutsideHud, presentedActive } from '../state/heldPreview';
import type { Field, Values } from '@barocss/cad-model/app';
import { activeKey, awaitingMirrorPlane, currentIndependentExtrudePreview, extrudeJoinContext, selectedExtrudeJoin, type Active, type HudExpressionDraft } from '../app/commandState';
import { commandNumberRule, featureNumberBounds, featureNumberInvalid, featureNumberRange, filletSectionNumberProblem } from '../app/featureNumberInput';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Icon } from './atoms';
import { AuditDisclosure } from './AuditDisclosure';
import { cadContractAttrs } from './cadContract';
import { FillPatternHints } from './FillPatternHints';
import { FeatureFailureNotice } from './FeatureFailureNotice';
import type { ResolvedDiagnosticEntity, ResolvedFeatureDiagnostic, SafeLimitRepair } from '../app/featureDiagnostic';
import { HolePresets } from './HolePresets';
import { BoxPresets } from './BoxPresets';
import type { BoxDimensions } from '../app/boxPresets';
import { stepNativeSelect } from './stepNativeSelect';
import { cutPatternSourceLabel, isCutPattern, selectedCutPatternSource } from '../app/cutPatternSource';
import { LinearSpanSpacing } from './LinearSpanSpacing';
import { sweepPathFeedback } from '../app/sweepPathFeedback';
import { loftTwoGuideFeedback } from '../app/loftTwoGuideFeedback';
import { loftGuideFeedback } from '../app/loftGuideFeedback';
import { ContactStopHudRow } from './ContactStopControl';
import { awaitingSelectionGuidance } from '../app/useFeatureDiagnostic';
import type { ContactStopController } from '../viewport/useContactStopController';

/** The HUD's field box: unified 28 px height, recessed studio field surface, crisp focus ring. */
const FIELD = 'h-7! w-full px-2! text-[12px]! font-medium bg-[var(--studio-field)] border-[var(--studio-border)] focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35';

interface Props {
  filletEndpoints?: FilletEndpoints | null;
  extraParameters?: Readonly<Record<string, number>>;
  /** The running command (R1d): the HUD subscribes to it — its values, preview state and error — not the App. */
  store: ValueStore<Active | null>;
  onChange(
    key: string,
    value: number | string,
    owner?: Active,
    binding?: {
      expr?: string | null;
      assignment?: { name: string; value: number; expr: string | null };
      usedPromotions?: readonly StagedDimensionPromotion[];
    } | null,
  ): void; onApply(owner: Active): void; onCancel(): void;
  onExpressionDraft?(key: string, draft: HudExpressionDraft | null, owner: Active): void;
  onFilletType?(type: FilletType): void; onRadiusMode?(mode: RadiusMode): void;
  onRemoveFilletEdge?(owner: Active, edge: Active['ctx']['selection']['edges'][number]): void;
  onLocateFilletEdge?(owner: Active, edge: Active['ctx']['selection']['edges'][number] | null): void;
  onFramePreview?(owner: Active): void;
  onFile?(key: string, file: File): void;
  onBoxPreset(owner: Active, patch: BoxDimensions): boolean;
  onHoleOptions(owner: Active, patch: Values): boolean;
  onLoadFastenerSizes?(owner: Active): void;
  placeOnFaceActions?: PlaceOnFaceHudActions;
  errorDiagnostic?: ResolvedFeatureDiagnostic | null;
  onApplySafeRepair?(repair: SafeLimitRepair, resolved: ResolvedFeatureDiagnostic): void;
  onAskAiRepair?(resolved: ResolvedFeatureDiagnostic): void;
  onFocusDiagnosticEntity?(entity: ResolvedDiagnosticEntity, resolved: ResolvedFeatureDiagnostic): void;
  contactStop?: ContactStopController;
}

/** The floating command HUD: few fields, keyboard-first, with the kernel’s answer inline. (G12f: its fields, choices and
 * actions shadcn's Input, NativeSelect and Button, at the HUD's 26 px in the studio's mono type.) */
export function Hud({ filletEndpoints, extraParameters, store, onChange, onExpressionDraft, onApply, onCancel, onFile, onFilletType, onRadiusMode, onRemoveFilletEdge, onLocateFilletEdge, onHoleOptions, onLoadFastenerSizes, onBoxPreset, placeOnFaceActions, onFramePreview, errorDiagnostic, onApplySafeRepair, onAskAiRepair, onFocusDiagnosticEntity, contactStop }: Props) {
  const active = useStoreValue(store);
  // (Steady through a viewport handle drag: each move's brief 'busy' keeps showing the last answer, see holdHudPreview.)
  const hold = useStoreValue(heldPreviewOf(store));
  const first = useRef<HTMLInputElement | HTMLSelectElement | null>(null);
  // (A HUD opened by a viewport pointer drag — an idle handle — leaves focus where it is: the drag keeps the keyboard.)
  useEffect(() => { if (pointerHeldOutsideHud()) return; first.current?.focus(); if (first.current instanceof HTMLInputElement && first.current.type !== 'file') first.current.select(); }, [active?.cmd.id]);
  // (Ended before the App unmounts it.)
  if (!active) return null;
  // (The command as presented — the held preview and its answer's error — for what the HUD shows; handlers, owners and
  // guards keep `active`.)
  const view = presentedActive(active, hold), preview = view.preview;
  const exprDrafts = activeHudExpressionDrafts(active, extraParameters);
  const hasExprDraft = Object.keys(exprDrafts).length > 0;
  const hasVisibleExprError = Object.values(exprDrafts).some(entry => !!entry.error);
  const updateExprDraft = (key: string, draft: HudExpressionDraft | null) => {
    if (onExpressionDraft) {
      onExpressionDraft(key, draft, active);
    } else {
      store.set(current => current && current.cmd === active.cmd && current.ctx === active.ctx
        ? withHudExpressionDraft(current, key, draft)
        : current);
    }
  };
  const faceSelectionFeedback = filletFaceSelectionFeedback(view);
  const interiorProblems = filletInteriorProblems(active);
  const interiorInvalid = Object.keys(interiorProblems).length > 0;
  const sectionProblem = filletSectionNumberProblem(active);
  const draftAngleInvalid = commandNumberRule(active.cmd.id, 'deg') === 'draft-angle' && featureNumberInvalid(active.values.deg, 'draft-angle');
  const sectionRecovery = active.cmd.id === 'fillet' && preview === 'error' && view.error?.historyField === 'shape'
    && (active.values.shape === 'conic' || active.values.shape === 'g2') ? view.error : undefined;
  const guideFeedback = loftGuideFeedback(view);
  const twoGuideFeedback = loftTwoGuideFeedback(view);
  const pathFeedback = sweepPathFeedback(view);
  const planePickFeedback = offsetPlanePickFeedback(view);
  const collapseFeedback = offsetCollapseFeedback(view);
  const neutralFeedback = draftNeutralFeedback(view);
  const extrudeFeedback = extrudeDraftFeedback(view);
  const dependentHoleFeedback = draftDependentHoleFeedback(view);
  const edgeScope = preview === 'ok' ? active.filletScope ?? active.chamferScope : undefined;
  const flangeFlatWarning = active.cmd.id === 'sheet-flange' && preview === 'ok'
    && active.flangeFlatWarning?.ctx === active.ctx && active.flangeFlatWarning.values === active.values ? active.flangeFlatWarning : null;
  const shapedSourceScope = active.cmd.id === 'fillet' && active.fillet?.type === 'edge'
    && preview === 'ok' && !edgeScope && (active.values.shape === 'conic' || active.values.shape === 'g2');
  const replacingAxis = active.cmd.id === REVOLVE_AXIS_EDIT;
  const pickingMirrorPlane = awaitingMirrorPlane(active.cmd.id, active.values);
  const alignTargetBody = active.cmd.id === 'align' ? active.ctx.bodies[Number(active.values.targetBody)] : undefined;
  const alignTargetFace = active.cmd.id === 'align' ? active.values.tname : undefined;
  const alignTargetName = typeof alignTargetFace === 'string' && alignTargetFace
    ? alignTargetBody ? `${bodyName(active.ctx.doc, alignTargetBody)} · ${alignTargetFace}` : alignTargetFace
    : null;
  const cutSource = isCutPattern(active.cmd.id) ? cutPatternSourceLabel(active.ctx.doc.nodes,
    active.ctx.rectangularCutSource?.node ?? selectedCutPatternSource(active.ctx)) : null;
  const fields = shownFields(active.cmd.fields?.(extrudeJoinContext(active), active.values) ?? [], active.values).filter(f =>
    !(active.fillet?.type === 'edge' && active.fillet.radiusMode === 'constant' && (f.key === 'endRadius' || f.key.startsWith('station'))));
  const applyFieldsBlocked = interiorInvalid || !!sectionProblem || draftAngleInvalid || hasExprDraft;
  const independent = !!active.independentExtrude || selectedExtrudeJoin(active);
  const applyBlocked = active.preview !== 'ok' || applyFieldsBlocked || (independent && !currentIndependentExtrudePreview(active));
  // (What the button shows; its click still checks applyBlocked. While a busy is held, the independent Extrude preview is
  // the held answer's: it matches that answer's values, not the ones the drag just published.)
  const shownAnswer = heldAnswer(active, hold) ?? active;
  const applyShownBlocked = preview !== 'ok' || applyFieldsBlocked || (independent && !currentIndependentExtrudePreview(shownAnswer));
  const captureFirst = (element: HTMLInputElement | HTMLSelectElement | null) => { first.current = element; };
  const changeValue = (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const input = event.currentTarget, key = input.dataset.key;
    if (!key) return;
    onChange(key, input.dataset.kind === 'text' || input.dataset.kind === 'choice' ? input.value : input.value === '' ? '' : Number(input.value), active);
  };
  const chooseFile = (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget, key = input.dataset.key, file = input.files?.[0];
    input.value = '';
    if (file && key) onFile?.(key, file);
  };
  const renderField = (input: Field, index: number) => {
    const field = { ...input, label: commandFieldLabel(active.cmd.id, active.fillet, input.key, input.label) };
    const value = active.values[field.key], ref = index === 0 ? captureFirst : undefined;
    const showCountRange = field.kind === 'count' && ((active.cmd.id === 'circular-pattern' && field.key === 'count') || (active.cmd.id === 'hole' && field.key === 'pn'));
    const invalidCount = showCountRange && (!Number.isInteger(Number(value)) || Number(value) < (field.min ?? -Infinity) || Number(value) > (field.max ?? Infinity));
    const numberRule = commandNumberRule(active.cmd.id, field.key, active.values.op);
    const bounds = featureNumberBounds(numberRule);
    const radiusField = active.cmd.id === 'fillet' && field.key === 'radius';
    const range = showCountRange ? `Whole number from ${field.min} to ${field.max}` : numberRule && featureNumberInvalid(value, numberRule) ? featureNumberRange(numberRule) : null;
    const rangeId = range ? `hud-number-range-${field.key}` : undefined;
    const collapseError = field.key === 'd' ? collapseFeedback : field.key === 'neutral' ? neutralFeedback : field.key === 'draft' ? extrudeFeedback : undefined;
    const collapseId = field.key === 'neutral' ? 'hud-draft-neutral' : 'hud-offset-collapse';
    const invalidNumber = numberRule && featureNumberInvalid(value, numberRule);
    const interiorProblem = interiorProblems[field.key as FilletInteriorKey];
    const interiorId = `hud-fillet-interior-${field.key}`;
    const loftGuide = active.cmd.id === 'loft' && (field.key === 'guide' || field.key === 'guideB');
    const guideError = twoGuideFeedback?.field === field.key ? twoGuideFeedback.text : field.key === 'guide' ? guideFeedback : undefined;
    const guideErrorId = `hud-loft-guide-error-${field.key}`;
    const shapeError = field.key === 'shape' ? sectionRecovery : undefined;
    const shapeErrorId = 'hud-fillet-section-recovery';
    const independentOperation = field.key === 'op' && !!active.independentExtrude;
    const suggestion = independentOperation && value === 'new' && field.kind === 'choice'
      ? field.options.find(option => option.value.startsWith('join:'))?.label : undefined;
    const suggestionId = suggestion ? 'hud-extrude-join-suggestion' : undefined;
    const pendingExprs: Record<string, string> = {};
    const pendingParamVals: Record<string, number> = {};
    for (const promo of active.pendingPromotions ?? []) pendingParamVals[promo.symbol] = promo.value;
    for (const [k, entry] of Object.entries(active.pendingParameters ?? {})) {
      pendingParamVals[k] = entry.value;
      if (entry.expr) pendingExprs[k] = entry.expr;
    }
    const mergedExtraParams = extraParameters || Object.keys(pendingParamVals).length
      ? { ...(extraParameters ?? {}), ...pendingParamVals }
      : undefined;
    const fieldExpr = exprDrafts[field.key];
    const exprError = fieldExpr?.error ?? null;
    const exprErrorId = exprError ? `hud-expr-error-${field.key}` : undefined;
    const exprUnit = field.kind === 'mm' ? ' mm' : field.kind === 'deg' ? '°' : '';
    const exprHint = fieldExpr && fieldExpr.ok && fieldExpr.value !== null
      ? fieldExpr.assignment
        ? `${fieldExpr.assignment.name} = ${field.kind === 'count' ? Math.round(fieldExpr.value) : fieldExpr.value}${exprUnit} · press Enter`
        : `= ${field.kind === 'count' ? Math.round(fieldExpr.value) : fieldExpr.value}${exprUnit} · press Enter`
      : null;
    const exprHintId = exprHint ? `hud-expr-hint-${field.key}` : undefined;
    let control: ReactNode;
    if (field.kind === 'choice') control = <NativeSelect className={FIELD} ref={ref} aria-label={field.label} data-key={field.key} data-kind="choice" value={String(value)} onChange={changeValue}
      title={loftGuide ? 'Copies curve; source edits do not update Loft' : undefined}
      aria-invalid={guideError || shapeError ? true : undefined} aria-describedby={guideError ? guideErrorId : shapeError ? shapeErrorId : suggestionId}
      onKeyDown={independentOperation || (active.cmd.id === 'hole' && field.key === 'type') ? event => {
        if (independentOperation && (event.key === 'Enter' || event.key === ' ')) event.stopPropagation();
        stepNativeSelect(event, next => onChange(field.key, next, active));
      } : undefined}>
      {field.options.map(option => <option key={option.value} value={option.value}>
        {alignTargetName && field.key === 'target' && option.value === 'face' ? alignTargetName : option.label}
      </option>)}
    </NativeSelect>;
    else if (field.kind === 'text') control = <Input className={FIELD} ref={ref} type="text" aria-label={field.label} data-key={field.key} data-kind="text" maxLength={field.maxLength} value={String(value ?? '')} onChange={changeValue} />;
    else if (field.kind === 'file') control = <span className="min-w-0"><Input className={FIELD} ref={ref} type="file" aria-label={field.label} data-key={field.key} accept={field.accept} disabled={!onFile} onChange={chooseFile} /><span className="muted small">{field.filename(value ?? '') ?? (active.upload === 'busy' ? 'Loading font…' : 'No file prepared')}</span></span>;
    else {
      const docParams = mergedExtraParams ? { ...active.ctx.doc.parameters, ...mergedExtraParams } : active.ctx.doc.parameters;
      const paramNames = Object.keys(docParams);
      const editingExpr = !!fieldExpr;
      const unitKind = unitKindForFieldMeta(field);
      const committedBinding = active.fieldExprBindings?.[field.key] ?? null;
      const commitExpression = (raw: string, draftPromotions?: readonly StagedDimensionPromotion[]) => {
        const evaluated = evaluateExpressionDraft(
          { text: raw, attempted: true, ...(draftPromotions ? { promotions: draftPromotions } : {}) },
          active.ctx.doc,
          { unitKind, extraParameters: mergedExtraParams, extraExpressions: pendingExprs },
        );
        if (!evaluated.ok || evaluated.value === null) {
          updateExprDraft(field.key, {
            text: raw,
            attempted: true,
            ...(draftPromotions ? { promotions: draftPromotions } : {}),
          });
          return;
        }
        const nextVal = field.kind === 'count' ? Math.round(evaluated.value) : evaluated.value;
        onChange(
          field.key,
          nextVal,
          active,
          evaluated.assignment
            ? { assignment: evaluated.assignment, expr: evaluated.assignment.name, usedPromotions: evaluated.usedPromotions }
            : evaluated.boundExpr
              ? { expr: evaluated.boundExpr, usedPromotions: evaluated.usedPromotions }
              : { expr: null },
        );
        if (store.get()?.exprDrafts?.[field.key]) updateExprDraft(field.key, null);
      };
      const onNumberKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const rawCur = formatHudNumberValue(value);
        if (isFeatureExpressionTriggerKey(event.key, rawCur, event.currentTarget.selectionStart, event.currentTarget.selectionEnd)) {
          event.preventDefault();
          const base = event.key === '=' || /^[A-Za-z_]$/.test(event.key) ? '' : rawCur;
          updateExprDraft(field.key, { text: base + event.key });
        }
      };
      control = <span className="num"><span className="num-box">{editingExpr
        ? <HudExprInput
            inputRef={ref}
            field={field}
            doc={active.ctx.doc}
            unitKind={unitKind}
            draft={fieldExpr.draft}
            exprError={exprError}
            exprErrorId={exprErrorId}
            exprHintId={exprHintId}
            onUpdateDraft={next => updateExprDraft(field.key, next)}
            onCommit={(raw, promos) => commitExpression(raw, promos)}
          />
        : <Input className={FIELD + ' pr-7!'} ref={element => { if (ref) ref(element); element?.setCustomValidity(interiorProblem ?? ((radiusField || numberRule === 'scale-factor' || numberRule === 'open-unit' || numberRule === 'draft-angle' || numberRule === 'chamfer-angle' || active.cmd.id === 'chamfer' && numberRule === 'positive') && invalidNumber ? featureNumberRange(numberRule) + '.' : '')); }} type="number" aria-label={field.label} aria-invalid={invalidCount || invalidNumber || !!collapseError || !!interiorProblem || undefined} aria-describedby={[rangeId, interiorProblem ? interiorId : undefined, collapseError ? collapseId : undefined].filter(Boolean).join(' ') || undefined} data-key={field.key} data-kind={field.kind} step={field.kind === 'count' ? 1 : 'any'} min={numberRule === 'nonzero' ? undefined : bounds.min ?? field.min} max={bounds.max ?? field.max} value={formatHudNumberValue(value)} onChange={changeValue} onKeyDown={onNumberKeyDown}
            onPaste={e => {
              const pasted = e.clipboardData.getData('text');
              if (!isExpressionText(pasted)) return;
              e.preventDefault();
              commitExpression(pasted);
            }} />}
        {field.kind === 'mm' && <em>mm</em>}{field.kind === 'deg' && <em>°</em>}{field.kind === 'ratio' && numberRule !== 'open-unit' && <em>×</em>}</span>
        {!editingExpr && committedBinding && (
          <button
            type="button"
            className="text-[10px] font-mono text-primary hover:underline ml-0.5 shrink-0"
            title={`Edit expression binding (${committedBinding})`}
            onClick={() => updateExprDraft(field.key, { text: committedBinding })}
          >
            ={committedBinding}
          </button>
        )}
        {paramNames.length > 0 && <NativeSelect className="param-bind" aria-label={`${field.label} parameter`} data-tip="Use parameter" data-tip-desc="Fill or bind a parameter" value=""
          onChange={e => {
            const name = e.target.value;
            if (!name || !Object.hasOwn(docParams, name)) return;
            const pv = docParams[name];
            if (Number.isFinite(pv)) onChange(field.key, field.kind === 'count' ? Math.round(pv) : pv, active, { expr: name });
          }}>
          <option value="">ƒ</option>{paramNames.map(n => <option key={n} value={n}>{n} ({docParams[n]})</option>)}
        </NativeSelect>}</span>;
    }
    return <label key={field.key} className="field"><span>{field.label}</span>
      <span className="min-w-0">{control}{range && <span id={rangeId} role={(radiusField || numberRule === 'scale-factor' || numberRule === 'open-unit' || numberRule === 'draft-angle' || numberRule === 'chamfer-angle' || active.cmd.id === 'chamfer' && numberRule === 'positive') && invalidNumber ? 'status' : undefined} className={(radiusField || numberRule === 'scale-factor' || numberRule === 'open-unit' || numberRule === 'draft-angle' || numberRule === 'chamfer-angle' || active.cmd.id === 'chamfer' && numberRule === 'positive') && invalidNumber ? 'hud-error small block' : 'muted small block'}>{range}</span>}</span>
      {exprError && <span className="hud-error col-span-2" id={exprErrorId} role="status">{exprError}</span>}
      {!exprError && exprHint && <span className="muted small col-span-2" id={exprHintId}>{exprHint}</span>}
      {interiorProblem && <span className="hud-error col-span-2" id={interiorId} role="status">{interiorProblem}</span>}
      {shapeError && <span className="col-span-2"><FeatureFailureNotice error={shapeError} id={shapeErrorId} /></span>}
      {collapseError && <span className="col-span-2"><FeatureFailureNotice error={collapseError} id={collapseId} /></span>}
      {guideError && <span className="hud-error col-span-2" id={guideErrorId} role="status">{guideError}</span>}
      {suggestion && <span className="muted small col-span-2" id={suggestionId}>Suggested · {suggestion}</span>}
    </label>;
  };
  const selectionGuidance = awaitingSelectionGuidance(active.cmd.id, active.ctx.selection, active.ctx.direct?.length);
  const statusClass = hasVisibleExprError ? 'error' : hasExprDraft ? 'busy' : selectionGuidance ? 'input' : preview;
  const statusContract = hasVisibleExprError ? 'invalid' : hasExprDraft ? 'stale'
    : selectionGuidance ? 'empty' : preview === 'ok' ? 'ready' : preview === 'error' ? 'invalid' : preview === 'busy' ? 'busy' : 'empty';
  const statusLabel = hasVisibleExprError ? 'invalid' : hasExprDraft ? 'formula'
    : selectionGuidance ? selectionGuidance.badge
    : preview === 'busy' ? 'evaluating…' : preview === 'ok' ? 'preview' : preview === 'input' ? (replacingAxis ? 'pick edge' : active.cmd.id === 'snap-move' ? 'pick point/edge' : 'pick face') : 'refused';
  return (
    <div className="card hud" role="dialog" aria-label={active.fillet ? 'Fillet' : active.cmd.label}>
      <div className="hud-title"><Icon name={commandIconName(active.cmd.id, active.cmd.icon)} small className="accent" />{active.fillet ? 'Fillet' : active.cmd.label}
        <span className="grow" /><span className={'status ' + statusClass} {...cadContractAttrs({ status: statusContract })}>{statusLabel}</span></div>
      {active.cmd.place && <div className="hud-steps"><div className={'hud-step' + (active.placing ? '' : ' done')}>
        <Icon name={active.placing ? 'radio_button_unchecked' : 'check_circle'} small /><b>Place</b><span>{active.placing ? 'Click ground or face to place' : 'Drag arrows to size'}</span></div></div>}
      {active.cmd.steps && <div className="hud-steps">
        {active.cmd.steps(active.ctx, active.values).filter(step => {
          if (edgeScope && step.label === 'Edges') return false;
          if (active.cmd.id !== 'loft') return true;
          if (step.label === 'Guide' && step.done && active.values.guide) return false;
          if (step.label === 'Guides' && (twoGuideFeedback || (step.done && preview === 'ok'))) return false;
          return true;
        }).map(step => {
          const endFace = step.label === 'End face' && isExtrudeToFace(active.cmd.id, active.values);
          const guideStep = active.cmd.id === 'loft' && step.label === 'Guides';
          const requiresPreview = guideStep || endFace || (step.label === 'Move' && (active.cmd.id === 'offset-face' || active.cmd.id === 'offset-face-edit')) || (step.label === 'Reference plane' && isReferencePlaneEdit(active.cmd.id, active.values))
            || (step.label === 'Axis' && replacingAxis);
          const pathError = step.label === 'Faces' ? faceSelectionFeedback?.text : step.label === 'Path' ? pathFeedback : step.label === 'Reference plane' ? planePickFeedback : undefined;
          const done = step.done && !(pathError && step.label !== 'Faces') && (!requiresPreview || preview === 'ok');
          return <div key={step.label} className={'hud-step' + (done ? ' done' : '')}>
            <Icon name={done ? 'check_circle' : 'radio_button_unchecked'} small /><b>{shapedSourceScope && step.label === 'Edges' ? 'Selected source edges' : step.label}</b><span role={pathError ? 'status' : undefined}>{pathError ?? (guideStep && step.done && preview !== 'ok' ? preview === 'error' ? 'Guide geometry was not accepted. Review the error below.' : 'Validating guide geometry…' : step.text)}</span>
          </div>;
        })}
      </div>}
      {flangeFlatWarning && <div className="hud-error" role="status">No flat pattern for this Flange preview. The bend can still be applied. {flangeFlatWarning.reason}</div>}
      {shapedSourceScope && (
        <AuditDisclosure auditId="hud-fillet-scope-note" kind="scope" summary="Tangent scope unavailable">
          <p className="cad-audit-item">This count describes the source selection, not the complete fillet scope. Exact tangent scope unavailable.</p>
        </AuditDisclosure>
      )}
      {active.fillet?.radiusMode === 'varying' && <FilletEndpointNotice locations={filletEndpoints ?? {reason:'Original endpoint locations are unavailable for the current source.'}} />}
      {edgeScope && <div className="hud-steps" role="group" aria-label={active.filletScope ? 'Fillet scope' : 'Chamfer scope'}>
        <div className="field"><span>Picked native edges</span><span title={edgeScope.picked.join('\n')}>{edgeScope.picked.length}</span></div>
        {edgeScope.added
          ? <div className="field"><span>Tangent edges added</span><span title={edgeScope.added.join('\n')}>{edgeScope.added.length}</span></div>
          : <p className="small muted">Exact tangent scope unavailable</p>}

      </div>}
      {active.fillet?.type === 'edge' && onRemoveFilletEdge && active.ctx.selection.edges.length > 0
        && <FilletPickedEdges active={active} onRemove={onRemoveFilletEdge} onLocate={onLocateFilletEdge} />}
      {preview === 'ok' && active.extrudeResult && <div className="hud-steps" aria-label="Extrude result">
        <div className="field"><span>Target</span><span>{active.extrudeResult.target}</span></div>
        <div className="field"><span>Result</span><span>{active.extrudeResult.pieces}{active.extrudeResult.solid ? ' solid' : ''} piece{active.extrudeResult.pieces === 1 ? '' : 's'}</span></div>
      </div>}
      <div className="hud-fields">
        {cutSource && <div className="field"><span>Cut source</span><span>{cutSource}</span></div>}
        {active.fillet && <FilletTypeFields type={active.fillet.type} mode={active.fillet.radiusMode} onType={onFilletType} onMode={onRadiusMode} />}
        {fields.map(renderField)}
        {((active.cmd.id === 'linear-pattern' && active.values.result !== 'separate' && active.values.distanceMode === 'span')
          || (active.cmd.id === 'edit' && fields.some(field => field.key === 'span')))
          && <LinearSpanSpacing span={Number(active.values.span)} count={Number(active.values.count)} />}
      </div>
      {active.cmd.id === 'hole' && active.values.type === 'tapped' && onLoadFastenerSizes
        && fields.some(field => field.key === 'thread' && field.kind === 'choice' && field.options.length === 0) && (
        <div className="hud-steps" role="group" aria-label="Tapped hole fastener sizes">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button variant="secondary" size="xs" type="button"
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}
              onClick={() => onLoadFastenerSizes(active)}>
              Load sample fastener sizes
            </Button>
          </div>
        </div>
      )}
      {active.cmd.id === 'hole' ? <HolePresets key={activeKey(active, active.values)} values={active.values}
        onUse={options => onHoleOptions(active, options)} onReset={() => {
          const defaults = active.cmd.defaults?.(active.ctx);
          if (!defaults) return false;
          const { type, d, depth, cd, ch, csd } = defaults;
          return onHoleOptions(active, { type, d, depth, cd, ch, csd });
        }} /> : null}
      {active.cmd.id === 'box' ? <BoxPresets values={active.values} onUse={dimensions => onBoxPreset(active, dimensions)} /> : null}
      {active.cmd.id === 'move' && contactStop && <ContactStopHudRow controller={contactStop} />}
      {active.cmd.id === 'fill-feature-pattern' && <FillPatternHints />}
      {active.cmd.id === PLACE_ON_FACE && placeOnFaceActions && (
        <div className="hud-steps" role="group" aria-label="Place on face quick controls">
          <div className="flex flex-wrap items-center gap-1">
            <Button variant="ghost" size="xs" type="button" aria-label="Spin -90 degrees"
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}
              onClick={() => placeOnFaceActions.spinBy(-90)}>-90°</Button>
            <Button variant="ghost" size="xs" type="button" aria-label="Spin +90 degrees"
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}
              onClick={() => placeOnFaceActions.spinBy(90)}>+90°</Button>
            <Button variant="ghost" size="xs" type="button" aria-pressed={active.values.flip === 'yes'}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}
              onClick={() => placeOnFaceActions.toggleFlip()}>{active.values.flip === 'yes' ? 'Flipped' : 'Flip'}</Button>
            <Button variant="ghost" size="xs" type="button" aria-pressed={!!active.placing}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}
              onClick={() => placeOnFaceActions.toggleTracking()}>{active.placing ? 'Dragging…' : 'Pick surface'}</Button>
          </div>
          <div className="small muted">R: +90° · F: Flip · C: Clamp · Alt+Scroll: Spin</div>
        </div>
      )}
      {selectionGuidance ? (
        <div className="small muted" role="status" data-selection-guidance="true" data-selection-badge={selectionGuidance.badge} style={{ padding: '6px 8px', borderRadius: 6, background: 'rgba(255,255,255,0.035)', border: '1px solid var(--line-soft)' }}>
          {selectionGuidance.hint}
        </div>
      ) : (
        preview === 'error' && view.error && !faceSelectionFeedback?.hideError && !guideFeedback && !twoGuideFeedback && !pathFeedback && !collapseFeedback && !neutralFeedback && !extrudeFeedback && !sectionRecovery && !hasInlineFilletRadiusError(view) && !(active.cmd.id === 'scale' && featureNumberInvalid(active.values.factor, 'scale-factor') && view.error.title === 'Enter a valid Factor') && !(draftAngleInvalid && view.error.code === 'DRAFT_ANGLE') && !(view.error.historyField && (interiorProblems[view.error.historyField as FilletInteriorKey] || view.error.historyField === sectionProblem?.key)) && <FeatureFailureNotice error={dependentHoleFeedback ?? view.error} diagnostic={errorDiagnostic} onApplySafeRepair={onApplySafeRepair} onAskAi={errorDiagnostic?.safeRepair ? undefined : onAskAiRepair} onFocusEntity={onFocusDiagnosticEntity} />
      )}
      <div className="hud-actions">
        {active.cmd.id === 'align' && active.values.target === 'face' && (
          <>
            <Button variant="ghost" aria-label="Spin -90 degrees"
              onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}
              onClick={() => {
                const cur = Number(active.values.spinDeg ?? 0);
                const next = (((cur - 90) % 360) + 360) % 360;
                onChange('spinDeg', next, active);
              }}>−90°</Button>
            <Button variant="ghost" aria-label="Spin +90 degrees"
              onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}
              onClick={() => {
                const cur = Number(active.values.spinDeg ?? 0);
                const next = (((cur + 90) % 360) + 360) % 360;
                onChange('spinDeg', next, active);
              }}>+90°</Button>
            <Button variant="ghost" aria-label="Flip orientation"
              onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}
              onClick={() => {
                const next = active.values.orientation === 'coplanar' ? 'flush' : 'coplanar';
                onChange('orientation', next, active);
              }}>Flip</Button>
          </>
        )}
        {active.cmd.id === 'mirror' && <Button variant="ghost" aria-pressed={pickingMirrorPlane}
          onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}
          onClick={() => onChange('pickPlane', pickingMirrorPlane ? '' : 'yes')}>{pickingMirrorPlane ? 'Cancel plane pick' : 'Pick plane'}</Button>}
        <span className="grow" />
        {/* Keep native button activation from also reaching the window's Apply shortcut. */}
        {active.cmd.id === 'retaining-ring' && onFramePreview && <Button variant="ghost" disabled={preview !== 'ok'} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }} onClick={() => onFramePreview(active)}>View preview</Button>}
        <Button variant="secondary" onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }} onClick={onCancel}>Cancel</Button>
        <Button variant="default" disabled={applyShownBlocked} onClick={() => { if (!applyBlocked) onApply(active); }}>Apply</Button>
      </div>
    </div>
  );
}

interface HudExprInputProps {
  inputRef?: (el: HTMLInputElement | HTMLSelectElement | null) => void;
  field: Field;
  doc: StudioDoc;
  unitKind: DimensionUnitKind;
  draft: HudExpressionDraft;
  exprError: string | null;
  exprErrorId: string | undefined;
  exprHintId: string | undefined;
  onUpdateDraft: (next: HudExpressionDraft | null) => void;
  onCommit: (raw: string, promos?: readonly StagedDimensionPromotion[]) => void;
}

function HudExprInput({
  inputRef,
  field,
  doc,
  unitKind,
  draft,
  exprError,
  exprErrorId,
  exprHintId,
  onUpdateDraft,
  onCommit,
}: HudExprInputProps) {
  const localRef = useRef<HTMLInputElement | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  useEffect(() => {
    const editorId = `hud:${field.key}`;
    return registerActiveExpressionEditor({
      editorId,
      editingSourceId: null,
      targetParameterName: null,
      targetUnitKind: unitKind,
      getInput: () => localRef.current,
      isCycleDependency: (symbol, deps) => wouldReferenceCreateCycle(doc, null, symbol, deps),
      resolveOrAllocateSymbol: source => {
        const existing = draftRef.current.promotions?.find(p => p.sourceId === source.sourceId);
        if (existing) return existing.symbol;
        const map = new Map((draftRef.current.promotions ?? []).map(p => [p.symbol, p]));
        return allocateNextDimensionSymbol(doc, map);
      },
      insertReference: (token, promotion) => {
        const el = localRef.current;
        const currentText = draftRef.current.text;
        const { nextText, nextCaret } = spliceTokenAtSelection(
          currentText,
          el?.selectionStart ?? currentText.length,
          el?.selectionEnd ?? currentText.length,
          token,
        );
        const nextPromos = promotion
          ? [...(draftRef.current.promotions ?? []).filter(p => p.symbol !== promotion.symbol), promotion]
          : draftRef.current.promotions;
        onUpdateDraft({
          ...draftRef.current,
          text: nextText,
          ...(nextPromos?.length ? { promotions: nextPromos } : {}),
        });
        restoreInputCaret(el, nextCaret);
      },
      reportError: () => {
        onUpdateDraft({ ...draftRef.current, attempted: true });
      },
    });
  }, [field.key, unitKind, doc, onUpdateDraft]);

  return (
    <Input
      className={FIELD + ' pr-7!'}
      ref={el => {
        localRef.current = el;
        if (inputRef) inputRef(el);
      }}
      autoFocus
      type="text"
      inputMode="text"
      aria-label={field.label}
      aria-invalid={exprError ? true : undefined}
      aria-describedby={exprErrorId ?? exprHintId}
      data-key={field.key}
      data-kind={field.kind}
      data-expression-input="true"
      value={draft.text}
      onChange={e => onUpdateDraft({ ...draft, text: e.target.value })}
      onBlur={() => onCommit(draft.text, draft.promotions)}
      onKeyDown={e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          onCommit(draft.text, draft.promotions);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onUpdateDraft(null);
        }
      }}
    />
  );
}
