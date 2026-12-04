import type { Dispatch, SetStateAction } from 'react';
import { patchValues, type Values } from '@barocss/cad-model/app/commands';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { isExtrudeToFace } from '@barocss/cad-model/app/extrudeEndFacePick';
import { isReferencePlaneEdit } from '@barocss/cad-model/app/offsetPlanePick';
import { REVOLVE_AXIS_EDIT } from '@barocss/cad-model/app/revolveAxisEdit';
import { SWEEP_CURVE } from '@barocss/cad-model/app/profileCommands';
import { OFFSET_FACE_EDIT } from '@barocss/cad-model/app/offsetFaceEdit';
import { DRAFT_EDIT } from '@barocss/cad-model/app/draftEdit';
import type { ValueStore } from '../state/valueStore';
import { extrudeJoinContext, type Active, type HudExpressionDraft } from './commandState';
import type { StagedDimensionPromotion } from './expressionReferenceBridge';
import { currentExtrudeJoin } from '@barocss/cad-model/app/profileCommands';
import type { StudioNotice } from './studioNotice';
import { SHARED_HOLE_LAYOUT_EDIT } from './sharedHoleLayout';
import { filletApplyCurrent } from './filletFamily';
import { filletSectionNumberProblem } from './featureNumberInput';
import { hasFilletInteriorProblem } from './filletInteriorInput';
import { boxDimensions, type BoxDimensions } from './boxPresets';
import { canUseHolePresets } from './holePresets';
import { hasActiveHudExpressionDraft, withHudExpressionDraft } from './hudExpressionDraft';

interface Options {
  commandDoc: StudioDoc;
  activeStore: ValueStore<Active | null>;
  preview: { retire(): void; typed(): void; publishValues(values: Values): void };
  pending: { clearApply(): void; clearRepeat(): void };
  canChangeDocument(): boolean;
  apply(): void;
  onNotice: Dispatch<SetStateAction<StudioNotice | null>>;
}
/** HUD event admission only: preview/queued actions are retired before command input changes. */
export function createCommandHudActions({ commandDoc, activeStore, preview, pending,
  canChangeDocument, apply, onNotice: setToast }: Options) {
  const setActive = activeStore.set;
  const { retire, typed, publishValues } = preview;
  const { clearApply, clearRepeat } = pending;
  const applyHoleOptions = (owner: Active, patch: Values) => {
    const current = activeStore.get();
    if (!current || current.cmd !== owner.cmd || current.ctx !== owner.ctx || current.ctx.doc !== commandDoc ||
        current.cmd.id !== 'hole' || !canUseHolePresets(current.values) || !canChangeDocument()) return false;
    clearApply();
    retire();
    const values = patchValues(current.cmd, current.ctx, current.values, patch);
    publishValues(values);
    setActive({ ...current, values, preview: 'busy', error: undefined });
    return true;
  };
  const applyBoxPreset = (owner: Active, patch: BoxDimensions) => {
    const current = activeStore.get(), dimensions = boxDimensions(patch);
    if (!current || !dimensions || current.cmd !== owner.cmd || current.ctx !== owner.ctx || current.values !== owner.values ||
        current.ctx.doc !== commandDoc || current.cmd.id !== 'box' || !canChangeDocument() ||
        hasActiveHudExpressionDraft(current) || Object.keys(dimensions).some(key => key in (current.fieldExprBindings ?? {}))) return false;
    clearApply();
    clearRepeat();
    retire();
    const values = patchValues(current.cmd, current.ctx, current.values, dimensions);
    publishValues(values);
    setActive({ ...current, values, preview: 'busy', error: undefined });
    return true;
  };
  // The HUD subscribes to values it edits without a parent render.
  const setHudExpressionDraft = (key: string, draft: HudExpressionDraft | null, owner?: Active) => {
    const current = activeStore.get();
    if (!current) return;
    if (owner && (current.cmd !== owner.cmd || current.ctx !== owner.ctx)) return;
    if (draft) { clearApply(); clearRepeat(); }
    const next = withHudExpressionDraft(current, key, draft);
    if (next !== current) setActive(next);
  };
  const changeHudValue = (
    key: string,
    value: number | string,
    owner?: Active,
    binding?: {
      expr?: string | null;
      assignment?: { name: string; value: number; expr: string | null };
      usedPromotions?: readonly StagedDimensionPromotion[];
    } | null,
  ) => {
    const current = activeStore.get();
    if (!current) return;
    if (current.independentExtrude && key === 'op') {
      if (!owner || current.cmd !== owner.cmd || current.ctx !== owner.ctx || current.values !== owner.values
        || !current.independentExtrude.ownsModel()) return;
      const target = currentExtrudeJoin(extrudeJoinContext(current), current.values);
      if (value !== 'new' && (!target || value !== `join:${target.targetKey}`)) return;
      clearApply();
      clearRepeat();
    }
    if ((current.cmd.id === 'mirror' && key === 'pickPlane') || (current.cmd.id === 'split' && ['axis', 'nx', 'ny', 'nz', 'at'].includes(key))) setToast(notice => notice?.inputPick === current.cmd ? null : notice);
    if (key === 'offsetMode' || current.cmd.id === 'split' || current.cmd.id === 'distribute' || (current.cmd.id === 'mirror' && key === 'pickPlane')
      || (current.cmd.id === 'place-on-face' && (key === 'clampToFace' || key === 'flip'))
      || (current.cmd.id === 'extrude' && (key === 'region'
      || (key === 'depth' && (isExtrudeToFace(current.cmd.id, current.values) || value === 'to-face'))))) {
      clearApply();
      clearRepeat();
      retire();
    }
    typed();
    let cleared = withHudExpressionDraft(current, key, null);
    if (binding !== undefined) {
      const nextExprs = { ...(cleared.fieldExprBindings ?? {}) };
      if (binding === null || binding.expr === null) {
        delete nextExprs[key];
      } else if (binding.expr) {
        nextExprs[key] = binding.expr;
      }
      const nextParams = { ...(cleared.pendingParameters ?? {}) };
      if (binding?.assignment) {
        nextParams[binding.assignment.name] = {
          value: binding.assignment.value,
          expr: binding.assignment.expr,
        };
      }
      const prevPromos = cleared.pendingPromotions ?? [];
      const promoMap = new Map(prevPromos.map(p => [p.symbol, p]));
      for (const promo of binding?.usedPromotions ?? []) {
        promoMap.set(promo.symbol, promo);
      }
      cleared = {
        ...cleared,
        fieldExprBindings: Object.keys(nextExprs).length ? nextExprs : undefined,
        pendingParameters: Object.keys(nextParams).length ? nextParams : undefined,
        pendingPromotions: promoMap.size ? Array.from(promoMap.values()) : undefined,
      };
    } else if (cleared.fieldExprBindings && key in cleared.fieldExprBindings) {
      const nextExprs = { ...cleared.fieldExprBindings };
      delete nextExprs[key];
      cleared = { ...cleared, fieldExprBindings: Object.keys(nextExprs).length ? nextExprs : undefined };
    }
    const values = patchValues(current.cmd, current.ctx, current.values, { [key]: value });
    if (hasFilletInteriorProblem({ ...cleared, values }) || filletSectionNumberProblem({ ...cleared, values })) { clearApply(); clearRepeat(); }
    publishValues(values);
    setActive({ ...cleared, values, preview: current.upload === 'error' ? 'error' : 'busy', ...(current.upload === 'error' ? {} : { error: undefined }) });
  };
  const applyHud = (owner: Active) => {
    const current = activeStore.get();
    if (!current || !filletApplyCurrent(owner, current)) return;
    if (hasActiveHudExpressionDraft(current)) return;
    if ((owner.independentExtrude || current.independentExtrude) &&
      (owner.cmd !== current.cmd || owner.ctx !== current.ctx || owner.values !== current.values)) return;
    if (owner !== current && (owner.ownsSource || current.ownsSource || owner.cmd.id === 'mirror' || current.cmd.id === 'mirror' || owner.cmd.id === 'distribute' || current.cmd.id === 'distribute' || owner.cmd.id === REVOLVE_AXIS_EDIT || current.cmd.id === REVOLVE_AXIS_EDIT
      || owner.cmd.id === SWEEP_CURVE || current.cmd.id === SWEEP_CURVE
      || owner.cmd.id === OFFSET_FACE_EDIT || current.cmd.id === OFFSET_FACE_EDIT
      || owner.cmd.id === DRAFT_EDIT || current.cmd.id === DRAFT_EDIT
      || owner.cmd.id === SHARED_HOLE_LAYOUT_EDIT || current.cmd.id === SHARED_HOLE_LAYOUT_EDIT
      || isExtrudeToFace(owner.cmd.id, owner.values) || isExtrudeToFace(current.cmd.id, current.values)
      || isReferencePlaneEdit(owner.cmd.id, owner.values) || isReferencePlaneEdit(current.cmd.id, current.values)
      || (current.cmd.id === 'extrude' && owner.values.region !== current.values.region))) return;
    apply();
  };
  return { applyHoleOptions, applyBoxPreset, changeHudValue, setHudExpressionDraft, applyHud };
}
