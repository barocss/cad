import type { HeldFinishEdgeEditor } from '../state/useHeldFinishEdge';
import type { HeldDraftFaceEditor } from '../state/heldDraftFaceSession';
import type { HeldShellFaceEditor } from '../state/useHeldShellFace';
import { blindDrillPointHeight } from '@barocss/cad';
import { oppositeFlangeOwnRadiusField } from '../state/oppositeFlangeRadiusHistory';
import type { useOppositeFlangeRadiusPreview } from '../app/useOppositeFlangeRadiusPreview';
import { heldFinishRadiusText } from '../state/heldFinishReplacement';
import { SewSourceList } from './SewSourceList';
import { splitPlaneProblem } from '@barocss/cad-model/app/splitPlaneInput';
import type { FilletEndpoints, FilletStationDraft } from '../app/filletEndpoints';
import { FilletEndpointNotice } from './FilletEndpointNotice';
import { sharedHoleLayoutPair } from '../app/sharedHoleLayout';
import { extrudeDraftFailure, extrudeDraftDependentFilletFailure } from '../app/extrudeDraftFailure';
import { varyingFilletFailure } from '../app/varyingFilletFailure';
import { historyFilletInteriorProblems, type FilletInteriorKey } from '../app/filletInteriorInput';
import { countersinkHistoryProblem } from '../app/countersinkHistoryInput';
import { nodeFilletType } from '../app/filletFamily';
import { FilletTypeFields } from './FilletTypeFields';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { dimNumber, featureLabel, type ModelNode, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { featureId } from '@barocss/cad-model/engine/ids';
import { detachFaceEndExtrude } from '@barocss/cad-model/engine/faceEndExtrude';
import type { FaceEndDistanceReply } from '../engine/client';
import { convertLinearPatternDistance, type LinearPatternDistanceMode } from '@barocss/cad-model/engine/linearSpanPattern';
import { isJoinedBossPatternSource } from '@barocss/cad-model/engine/joinedBossPattern';
import type { BearingAssemblyInput } from '@barocss/cad-model/engine/bearingContext';
import { editFields, isSketchAnchoredCut, type BindableField } from '@barocss/cad-model/app/editFields';
import { sweepFixedAxes } from '@barocss/cad-model/app/profileCommands';
import { pairedRacetrackCavityDepthField, rectangularSweepCavityWidthField } from '@barocss/cad-model/app/rectangularSweepCavityEdit';
import { smoothLoftHeightKey } from '@barocss/cad-model/app/smoothLoftHeight';
import { smoothScrewAngleField, smoothScrewAngleKey, smoothScrewPitchField } from '@barocss/cad-model/app/smoothLoftTurn';
import { ToolIconButton } from '@/components/ui/tool-button';
import { Icon } from './atoms';
import { AuditDisclosure } from './AuditDisclosure';
import { InfoTip } from './InfoTip';
import { splitFieldLabel } from './fieldLabel';
import { collectNodeEditorNotes } from './nodeEditorNotes';
import { FillPatternHints } from './FillPatternHints';
import { FeatureFailureNotice } from './FeatureFailureNotice';
import { applyDiagnosticSafeRepairToNode, type ResolvedFeatureDiagnostic, type SafeLimitRepair } from '../app/featureDiagnostic';
import { savedCutPatternSource } from '../app/cutPatternSource';
import { AlignHistoryTarget, type AlignTargetOption } from './AlignHistoryTarget';
import type { useAlignHistoryPreview } from '../app/useAlignHistoryPreview';
import { LinearSpanSpacing } from './LinearSpanSpacing';
import { SweepHistoryInputs } from './SweepHistoryInputs';
import { HoleHistoryInputs } from './HoleHistoryInputs';
import { editExtrudeTriangleLength, type FeatureTriangleRecoveries } from '../sketch/fixedTriangleEditor';
import { inspectHistoryOpposingLength } from '../sketch/historyOpposingLength';
import type { FeatureFailure } from '../app/failedFeature';
import { featureNumberBounds, featureNumberInvalid, featureNumberRange, historyNumberRule } from '../app/featureNumberInput';
import { isExpressionText, isFeatureExpressionTriggerKey } from '../app/mathExpression';
import { evaluateExpressionDraft } from '../app/hudExpressionDraft';
import type { HudExpressionDraft } from '../app/commandState';
import {
  allocateNextDimensionSymbol,
  evaluateInlineFieldInput,
  unitKindForFieldMeta,
  wouldReferenceCreateCycle,
} from '../app/inlineDimensionHelper';
import {
  registerActiveExpressionEditor,
  restoreInputCaret,
  spliceTokenAtSelection,
  type StagedDimensionPromotion,
} from '../app/expressionReferenceBridge';
import type { DimensionUnitKind } from '@barocss/cad-model/engine';
import { detachNodeToFixedPlane, inspectPlaneAttachment } from '@barocss/cad-model/engine';

import { NativeSelect } from '@/components/ui/native-select';

import { Button } from '@/components/ui/button';
export interface InlineParameterBatchItem {
  assignments: { name: string; value: number; expr: string | null }[];
  promotions: StagedDimensionPromotion[];
}
function invalidInteger(value: number, range: { min: number; max: number }): boolean {
  return !Number.isInteger(value) || value < range.min || value > range.max;
}

export function NodeEditor({ onFilletStations, filletEndpoints, nodes, index, onApply, onClose, onEditSketch, onRelinkInset, insetRelinkProblem, onDetachInset, insetSourceWidth, onDelete, readFaceEndDistance, onPickEndFace, onReplaceAxis, onEditOffset, onEditDraft, onEditSharedHoleLayout, savedFeatureEdit, savedPathEdit, savedReliefShapeEdit, savedPartialRadiusSourceEdit, readAlignTargets, alignPreview, oppositeRadiusPreview, edgeReplacement, draftFaceReplacement, shellFaceReplacement, parameters, onRefuse, bearingAssembly, doc, onDraft, onAskAiRepair, onDiagnosticError, pending = false, pendingLabel = 'Checking the current bearing and housing…' }: { onFilletStations?(draft: FilletStationDraft): () => void; filletEndpoints?: FilletEndpoints | null; nodes: ModelNode[]; index: number; onApply(nodes: ModelNode[], ownsDraft: () => boolean, sourceWidth?: number, inlineParams?: InlineParameterBatchItem): void | Promise<FeatureFailure | undefined>; onClose(): void; onEditSketch?(): void; onRelinkInset?: { start(opener: HTMLButtonElement): void; cancel(): void; reviewing: boolean }; insetRelinkProblem?: string; onDetachInset?(): void; insetSourceWidth?: number; onDelete?(opener: HTMLElement): void; readFaceEndDistance?(): Promise<FaceEndDistanceReply>; onPickEndFace?(): void; onReplaceAxis?(): void; onEditOffset?(): void; onEditDraft?(): void; onEditSharedHoleLayout?(): void; savedFeatureEdit?: { label: string; start(): void }; savedPathEdit?: { label: string; start(): void }; savedReliefShapeEdit?: { label: string; start(): void }; savedPartialRadiusSourceEdit?: { label: string; start(): void }; readAlignTargets?(): Promise<AlignTargetOption[]>; alignPreview?: ReturnType<typeof useAlignHistoryPreview>; oppositeRadiusPreview?: ReturnType<typeof useOppositeFlangeRadiusPreview>; edgeReplacement?: HeldFinishEdgeEditor; draftFaceReplacement?: HeldDraftFaceEditor; shellFaceReplacement?: HeldShellFaceEditor; parameters: Record<string, number>; onRefuse(message: string): void; bearingAssembly?: BearingAssemblyInput; doc?: StudioDoc; onDraft?(owner: object | null): void; onAskAiRepair?(resolved: ResolvedFeatureDiagnostic): void; onDiagnosticError?(failure: FeatureFailure | null, node?: ModelNode, featureIndex?: number): void; pending?: boolean; pendingLabel?: string }) {
  // The draft is the whole node list: a sketch dimension changes the sketch the feature is made from.
  const [draft, setDraft] = useState<ModelNode[]>(nodes);
  const [stationDraftOrigin, setStationDraftOrigin] = useState({nodes,index});
  // What is typed in a number box until it reads as a number (so a box can be cleared and retyped).
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [exprDrafts, setExprDrafts] = useState<Record<string, HudExpressionDraft>>({});
  const [pendingParams, setPendingParams] = useState<Record<string, { value: number; expr: string | null }>>({});
  const [pendingPromos, setPendingPromos] = useState<StagedDimensionPromotion[]>([]);
  const [lengthProblem, setLengthProblem] = useState<string | null>(null);
  const recoveredLengths = useRef<FeatureTriangleRecoveries>(new WeakMap());
  const [modeProblem, setModeProblem] = useState<string | null>(null);
  const [loftGuideChoice, setLoftGuideChoice] = useState<string | null>(null);
  const historyErrorId = useId();
  const guideDescriptionId = useId();
  const countersinkErrorId = useId();
  const opposedLengthErrorId = useId();
  const [readingEnd, setReadingEnd] = useState(false);
  const ordinaryLocked = pending || !!edgeReplacement?.draft || !!draftFaceReplacement?.view || !!shellFaceReplacement?.draft;
  const request = useRef<object | null>(null);
  const applyButton = useRef<HTMLButtonElement>(null), resetButton = useRef<HTMLButtonElement>(null);
  const failureArea = useRef<HTMLDivElement>(null);
  const draftScope = useRef({ nodes, index });
  const sameDraftScope = draftScope.current.nodes === nodes && draftScope.current.index === index;
  const sameOpposedLengthScope = sameDraftScope && stationDraftOrigin.nodes === nodes && stationDraftOrigin.index === index;
  const [evaluation, setEvaluation] = useState<{ nodes: ModelNode[]; index: number; error?: FeatureFailure; opener?: HTMLElement } | null>(null);
  useLayoutEffect(() => {
    draftScope.current = { nodes, index };
    recoveredLengths.current = new WeakMap();
    return () => { request.current = null; };
  }, [nodes, index]);
  useEffect(() => { setStationDraftOrigin({nodes,index}); setDraft(nodes); setTyped({}); setExprDrafts({}); setPendingParams({}); setPendingPromos([]); setEvaluation(null); setModeProblem(null); setLengthProblem(null); setReadingEnd(false); setLoftGuideChoice(null); }, [nodes, index]);
  const current = evaluation?.nodes === nodes && evaluation.index === index ? evaluation : null;
  useLayoutEffect(() => {
    const opener = current?.opener, error = current?.error;
    if (!opener?.isConnected || !error?.linkedInsetFeature) return;
    const focused = document.activeElement;
    if (focused !== opener && !(focused === document.body && opener === applyButton.current)) return;
    if (opener === applyButton.current) resetButton.current?.focus({ preventScroll: true });
    failureArea.current?.scrollIntoView({ block: 'end', inline: 'nearest' });
  }, [current]);
  const retireEvaluation = () => {
    onRelinkInset?.cancel();
    request.current = null;
    setReadingEnd(false);
    setEvaluation(null);
    setModeProblem(null);
  };
  const original = nodes[index], originalLoft = original?.kind === 'loft' ? original : undefined;
  const sharedHolePair = onEditSharedHoleLayout ? sharedHoleLayoutPair(nodes, index) : null;
  const ownRadiusField = oppositeRadiusPreview?.enabled && sameDraftScope ? oppositeFlangeOwnRadiusField(doc, draft, index) : null;
  const effectiveParameters: Record<string, number> = { ...parameters };
  for (const promo of pendingPromos) effectiveParameters[promo.symbol] = promo.value;
  for (const [k, entry] of Object.entries(pendingParams)) effectiveParameters[k] = entry.value;
  const effectiveExpressions: Record<string, string> = { ...(doc?.parameterExpressions ?? {}) };
  for (const [k, entry] of Object.entries(pendingParams)) {
    if (entry.expr) effectiveExpressions[k] = entry.expr;
    else delete effectiveExpressions[k];
  }
  const effectiveDoc = {
    parameters: effectiveParameters,
    parameterExpressions: Object.keys(effectiveExpressions).length ? effectiveExpressions : undefined,
    drivenDimensions: doc?.drivenDimensions,
    nodes: draft,
  };
  const screwPitch = smoothScrewPitchField(draft, index), screwAngle = smoothScrewAngleField(draft, index);
  const editable = editFields(draft, index, effectiveParameters, bearingAssembly, { doc: doc ?? (effectiveDoc as StudioDoc), originalLoft });
  const cavityDimension = rectangularSweepCavityWidthField(nodes, index) ?? pairedRacetrackCavityDepthField(nodes, index);
  const fields = [
    ...editable.map(field => screwPitch && field.key === smoothLoftHeightKey ? screwPitch : field),
    ...(screwAngle ? [screwAngle] : []),
    ...(ownRadiusField ? [ownRadiusField] : []),
    ...(cavityDimension ? [cavityDimension] : []),
  ].filter(f => f.kind !== 'number' || !Number.isNaN(f.get(draft)));
  const changeNumber = (field: Extract<(typeof fields)[number], { kind: 'number' }>, text: string) => {
    retireEvaluation();
    setTyped(values => ({ ...values, [field.key]: text }));
    const value = text.trim() ? Number(text) : NaN;
    if (field.key === 'olen2') {
      const edit = editExtrudeTriangleLength(nodes, draft, index, value, parameters, recoveredLengths.current);
      if (edit) {
        if ('reason' in edit) setLengthProblem(edit.reason);
        else { setLengthProblem(null); setDraft(edit.nodes); }
        return;
      }
    }
    if (sameOpposedLengthScope && inspectHistoryOpposingLength(nodes, draft, index, field.key, value)) return;
    const rule = historyNumberRule(draft, index, field.key);
    if (Number.isFinite(value) && (!rule || !featureNumberInvalid(value, rule)) && (!field.integerRange || !invalidInteger(value, field.integerRange))) {
      const anchored = isSketchAnchoredCut(draft, index);
      const clear = anchored && (field.key === 'h' || field.key === 'draft') ? 'from'
        : field.key === 'from' && anchored !== isSketchAnchoredCut(field.set(draft, value), index) ? 'h' : null;
      if (clear) setTyped(values => {
        const next = { ...values };
        delete next[clear];
        return next;
      });
      const skipUnchanged = field.key === smoothScrewAngleKey || field === cavityDimension;
      setDraft(current => skipUnchanged && value === field.get(current) ? current : field.set(current, value));
    }
  };
  const node = draft[index];
  const drillTotalDepth = node?.kind === 'blind-drill-hole' ? (() => {
    const radius = dimNumber(node.radius, parameters);
    const depth = dimNumber(node.depth, parameters);
    return radius > 0 && depth > 0 ? depth + blindDrillPointHeight(radius) : null;
  })() : null;
  const loftGuides = originalLoft?.guides;
  const guideGapError = current?.error?.feature === originalLoft?.id
    && current?.error?.detail.includes('loft: two guides require guide 2 to stay to the right');
  const cutSource = node ? savedCutPatternSource(node, draft) : null;
  const linearPattern = (node?.kind === 'linear-pattern' || node?.kind === 'linear-span-pattern') &&
    !isJoinedBossPatternSource(draft, index) ? node : null;
  const changeDistanceMode = (mode: LinearPatternDistanceMode) => {
    if (!linearPattern) return;
    retireEvaluation();
    const conversion = convertLinearPatternDistance(linearPattern, mode, index);
    if ('message' in conversion) { setModeProblem(conversion.message); return; }
    if (conversion.node === linearPattern) return;
    setDraft(draft.map((node, i) => i === index ? conversion.node : node));
    setTyped(values => {
      const next = { ...values };
      delete next.spacing;
      delete next.span;
      return next;
    });
  };
  const planeAttachment = doc ? inspectPlaneAttachment({ ...doc, nodes: draft }, index) : null;
  const applyFixedPlane = (explicitPlane?: { origin: [number, number, number]; normal: [number, number, number]; xAxis: [number, number, number] }) => {
    if (!doc || pending || request.current) return;
    retireEvaluation();
    const res = detachNodeToFixedPlane({ ...doc, nodes: draft }, index, explicitPlane);
    if ('error' in res) { setModeProblem(res.error); return; }
    setDraft(res.doc.nodes);
    const ticket = {};
    request.current = ticket;
    const ownsDraft = () => request.current === ticket;
    const result = onApply(res.doc.nodes, ownsDraft);
    if (!result) { retireEvaluation(); return; }
    setEvaluation({ nodes, index });
    void result.then(error => {
      if (!ownsDraft()) return;
      request.current = null;
      setEvaluation(error ? { nodes, index, error } : null);
    });
  };
  const detach = async () => {
    if (node?.kind !== 'face-end-extrude' || !readFaceEndDistance || pending || request.current) return;
    retireEvaluation();
    const ticket = {};
    request.current = ticket;
    setReadingEnd(true);
    try {
      const reply = await readFaceEndDistance();
      if (request.current !== ticket) return;
      if ('error' in reply) { setModeProblem(reply.error); return; }
      const replacement = detachFaceEndExtrude(node, reply.distance);
      setDraft(draft.map((item, i) => i === index ? replacement : item));
    } catch (error) {
      if (request.current === ticket) setModeProblem(error instanceof Error ? error.message : String(error));
    } finally {
      if (request.current === ticket) { request.current = null; setReadingEnd(false); }
    }
  };
  const names = Object.keys(effectiveParameters), filletType = nodeFilletType(draft[index]);
  const sourceWidth = typed.sourceWidth === undefined ? insetSourceWidth : Number(typed.sourceWidth);
  const changed = draft !== nodes || sourceWidth !== insetSourceWidth || Object.keys(pendingParams).length > 0 || pendingPromos.length > 0;
  const hasInsetDraft = !!onRelinkInset && Object.keys(typed).length > 0;
  const insetSketch = original?.kind === 'extrude' ? nodes[original.sketch] : original;
  const insetBinding = insetSketch?.kind === 'sketch' ? insetSketch.association : undefined;
  const insetField = fields.find(field => field.key === 'linkedInsetMM');
  const typedInset = typed.linkedInsetMM;
  const draftingInsetDistance = typedInset !== undefined && (!typedInset.trim() || Number(typedInset) !== insetBinding?.insetMM);
  const insetTarget = insetSketch?.kind === 'sketch' ? insetSketch.on?.node : undefined;
  const insetTargetNode = insetTarget === undefined ? undefined : nodes[insetTarget];
  const incompleteInset = typed.insetMM === '' || typed.sourceWidth === '';
  const interiorProblems = historyFilletInteriorProblems(node, typed);
  const missingNumbers = fields.flatMap(field => field.kind === 'number' && typed[field.key]?.trim() === '' && historyNumberRule(draft, index, field.key) !== 'open-unit' && !interiorProblems[field.key as FilletInteriorKey] ? [field] : []);
  const hasMissingNumber = missingNumbers.length > 0;
  const invalidCounts = fields.flatMap(field => field.kind === 'number' && field.integerRange && typed[field.key]?.trim()
    && invalidInteger(Number(typed[field.key]), field.integerRange) ? [field] : []);
  const invalidDimensions = fields.flatMap(field => {
    const value = typed[field.key], rule = historyNumberRule(draft, index, field.key);
    if (field.kind !== 'number' || !rule) return [];
    const invalid = rule === 'open-unit' ? featureNumberInvalid(value ?? field.get(draft), rule) : value?.trim() && featureNumberInvalid(value, rule);
    return invalid ? [{ field, rule }] : [];
  });
  const diameterField = fields.find(field => field.kind === 'number' && field.key === 'dia');
  const countersinkField = fields.find(field => field.kind === 'number' && field.key === 'csk');
  const depthField = fields.find(field => field.kind === 'number' && field.key === 'depth');
  const countersinkProblem = node?.kind === 'hole' && diameterField?.kind === 'number' && countersinkField?.kind === 'number'
    ? countersinkHistoryProblem(
      typed.dia ?? diameterField.get(draft),
      typed.csk ?? countersinkField.get(draft),
      depthField?.kind === 'number' ? (typed.depth ?? depthField.get(draft)) : undefined,
    ) : null;
  const opposedLengths = new Map(sameOpposedLengthScope ? fields.flatMap(field => {
    const raw = typed[field.key];
    const problem = raw?.trim() ? inspectHistoryOpposingLength(nodes, draft, index, field.key, Number(raw)) : undefined;
    if (problem?.kind !== 'conflict') return [];
    return [[field.key, `${field.label} conflicts with the locked length of edge ${problem.opposite + 1} (${problem.locked} mm). ${onEditSketch ? 'Use Edit sketch to review the opposite lock, or correct this value.' : 'Correct this value.'}`] as const];
  }) : []);
  // The passive reset clears typed and draft together. Until it runs, do not let a
  // previously proven opposed-length draft apply under the newly selected owner.
  const staleOpposedLength = !sameOpposedLengthScope && Object.entries(typed).some(([field, raw]) => raw.trim()
    && inspectHistoryOpposingLength(stationDraftOrigin.nodes, draft, stationDraftOrigin.index, field, Number(raw))?.kind === 'conflict');
  const splitProblem = splitPlaneProblem(node);
  const visibleExprDrafts = Object.fromEntries(
    fields.flatMap(field => {
      const entry = exprDrafts[field.key];
      return entry ? [[field.key, evaluateExpressionDraft(entry, effectiveDoc, { unitKind: field.kind === 'number' ? unitKindForFieldMeta({ ...field, integerRange: field.integerRange }) : 'linear' })] as const] : [];
    }),
  );
  const hasExprDraft = Object.keys(visibleExprDrafts).length > 0;
  const hasInvalidNumber = staleOpposedLength || opposedLengths.size > 0 || !!splitProblem || hasMissingNumber || invalidCounts.length > 0 || invalidDimensions.length > 0 || !!countersinkProblem || Object.keys(interiorProblems).length > 0 || hasExprDraft;
  useLayoutEffect(() => {
    if (!onDraft || (!changed && !Object.keys(typed).length && !hasExprDraft)) return;
    onDraft({});
    return () => onDraft(null);
  }, [onDraft, changed, draft, typed, hasExprDraft, nodes, index]);
  useLayoutEffect(() => {
    if(!onFilletStations || !sameDraftScope || stationDraftOrigin.nodes !== nodes || stationDraftOrigin.index !== index || node?.kind !== 'fillet' || !node.radii)return;
    const fractions=node.radii.slice(1,-1).map((point,i)=>{
      const raw=typed[i===0?'stationAt':'station2At'];
      return raw===undefined ? point.fraction ?? NaN : raw.trim() ? Number(raw)/100 : NaN;
    });
    return onFilletStations({nodes,index,original:nodes[index],fractions});
  }, [onFilletStations, sameDraftScope, stationDraftOrigin, node, typed, nodes, index]);
  const readAlignPreview = alignPreview?.read;
  const previewAlignDraft = sameDraftScope && node?.kind === 'align' && !node.suppressed && nodes !== draft && !ordinaryLocked && !hasInvalidNumber;
  useLayoutEffect(() => {
    if (previewAlignDraft && draft[index]?.kind === 'align' && nodes[index]?.kind === 'align') return readAlignPreview?.(draft);
  }, [readAlignPreview, previewAlignDraft, draft, nodes, index]);
  const alignResult = previewAlignDraft ? alignPreview?.result : null;
  const oppositeRadiusChanged = index === 3 && nodes.length === 4 && original?.kind === 'sheet-flange'
    && node?.kind === 'sheet-flange' && original.bendRadius !== node.bendRadius;
  const readOppositeRadius = oppositeRadiusPreview?.read;
  const canPreviewOppositeRadius = oppositeRadiusChanged && !!ownRadiusField && !ordinaryLocked && !hasInvalidNumber;
  useLayoutEffect(() => {
    if (canPreviewOppositeRadius) return readOppositeRadius?.(draft);
  }, [readOppositeRadius, canPreviewOppositeRadius, draft]);
  const oppositeRadiusResult = canPreviewOppositeRadius && oppositeRadiusPreview?.result?.nodes === draft
    ? oppositeRadiusPreview.result.result : null;
  const blockOppositeRadiusApply = oppositeRadiusChanged && oppositeRadiusResult?.kind !== 'ready';

  const apply = (opener?: HTMLElement) => {
    if (!changed || ordinaryLocked || blockOppositeRadiusApply || incompleteInset || hasInvalidNumber || lengthProblem || request.current
      || node?.kind === 'extrude' && current?.error?.historyField === 'draft') return;
    setModeProblem(null);
    const ticket = {};
    request.current = ticket;
    const ownsDraft = () => request.current === ticket;
    const inlineBatch: InlineParameterBatchItem | undefined =
      Object.keys(pendingParams).length > 0 || pendingPromos.length > 0
        ? {
            assignments: Object.entries(pendingParams).map(([name, e]) => ({ name, value: e.value, expr: e.expr })),
            promotions: pendingPromos,
          }
        : undefined;
    const result = onApply(draft, ownsDraft, sourceWidth, inlineBatch);
    if (!result) { retireEvaluation(); return; }
    setEvaluation({ nodes, index });
    void result.then(error => {
      if (!ownsDraft()) return;
      request.current = null;
      setEvaluation(error ? { nodes, index, error: extrudeDraftDependentFilletFailure(error, nodes, draft, index) ?? extrudeDraftFailure(error, draft, index) ?? varyingFilletFailure(error, draft, index), opener } : null);
    });
  };
  const close = () => { retireEvaluation(); onClose(); };
  const remove = (opener: HTMLElement) => { retireEvaluation(); onDelete?.(opener); };
  const fieldKeySet = new Set(fields.map(field => field.key));
  const editorNotes = collectNodeEditorNotes(node, fieldKeySet, index, nodes.length);
  return (
    <div className="node-editor" onKeyDown={event => {
      if (event.key === 'Enter' && event.target instanceof HTMLElement && !event.target.closest('button')) {
        apply(event.target);
      }
      else if (event.key === 'Escape' && draftFaceReplacement?.view) {
        event.preventDefault(); event.stopPropagation(); draftFaceReplacement.cancel();
      } else if (event.key === 'Escape' && shellFaceReplacement?.draft) {
        event.preventDefault(); event.stopPropagation(); shellFaceReplacement.cancel();
      } else if (event.key === 'Escape') close();
      else if (event.key === 'Delete' && onDelete && !ordinaryLocked && event.target instanceof HTMLElement
        && !(event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement)) {
        event.preventDefault();
        event.stopPropagation();
        remove(event.target);
      }
    }}>
      <div className="card-title" style={{ marginTop: 10 }}>EDIT FEATURE <ToolIconButton size="tiny" aria-label="Close editor" onClick={close}><Icon name="close" small /></ToolIconButton></div>
      {node?.kind === 'revolve' && !fieldKeySet.has('sketchAxis') && <div className="field"><span>Axis</span><span>{node.axisRef
        ? `Linked edge ${node.axisRef.edge}` : node.dir ? 'Fixed edge' : `Sketch ${node.axis.toUpperCase()}`}</span></div>}
      {node?.kind === 'loft' && node.sections.length === 2 && !node.guide && <div className="field"><span>Mode</span><span>{node.guides ? 'Two guides' : 'Ruled · 2 sections'}</span></div>}
      {node?.kind === 'sweep-curve' && <SweepHistoryInputs sweep={node} profile={draft[node.sketch]} parameters={parameters} />}
      {sharedHolePair && <div role="group" aria-label="Shared hole layout">
        <div className="small">{sharedHolePair.first.id} · Ø{Number(sharedHolePair.first.radius) * 2} through + {sharedHolePair.second.id} · Ø{Number(sharedHolePair.second.radius) * 2}, depth {String(sharedHolePair.second.depth)} mm.</div>
        <div className="small">Centre [{sharedHolePair.first.center.map(String).join(', ')}] · {sharedHolePair.first.pattern ? <>Copies {sharedHolePair.first.pattern.count} · {'step' in sharedHolePair.first.pattern ? 'Step [' + sharedHolePair.first.pattern.step.join(', ') + ']' : 'Circle centre [' + sharedHolePair.first.pattern.about.join(', ') + ']'}</> : 'One hole'}</div>
        <div className="cad-scope-row">
          <Button type="button" variant="outline" size="sm" disabled={ordinaryLocked || changed || hasInvalidNumber || Object.keys(typed).length > 0 || !sameDraftScope}
            onClick={onEditSharedHoleLayout}>Edit shared layout…</Button>
          <InfoTip title="Shared layout" desc="One-time edit of both centres/patterns; diameters and depths stay independent." auditId="shared-hole-layout-help" />
        </div>
      </div>}
      {node?.kind === 'hole' && <HoleHistoryInputs hole={node} doc={doc} index={index} editableEnds={fieldKeySet.has('end')}
        drillDiameter={typed.dia ?? (diameterField?.kind === 'number' ? diameterField.get(draft) : undefined)} />}
      {node?.kind === 'extrude' && node.cutDepth === 'through' && !fieldKeySet.has('cutDepthMode') && <div className="field"><span>Depth</span><span>Through all</span></div>}
      {node?.kind === 'fillet' && node.radii && <FilletEndpointNotice locations={filletEndpoints ?? {reason:'Endpoint locations are unavailable in this editing context.'}} />}
      {filletType && <FilletTypeFields type={filletType} mode={draft[index]?.kind === 'fillet' && draft[index].radii ? 'varying' : 'constant'} section={node?.kind === 'fillet' ? node.section : undefined} hideSection={fieldKeySet.has('filletSection')} hideMode={fieldKeySet.has('filletRadiusMode')} fixed />}
      {onEditSketch && <Button variant="outline" size="sm" aria-label="Edit sketch" title="Reopen source sketch" onClick={() => { retireEvaluation(); onEditSketch(); }}><Icon name="draw" small /> Edit sketch</Button>}
      {insetBinding && insetTarget !== undefined && insetTargetNode && <div role="group" aria-label="Linked inset">
        <div className="field"><span>Inset source face</span><span className="break-all">{insetBinding.face}</span></div>
        <div className="field"><span>Sketch target</span><span>{featureLabel(insetTargetNode, insetTarget, nodes)} ({featureId(nodes, insetTarget)})</span></div>
        {(!insetField || draftingInsetDistance) && <div className="field"><span>Applied inset distance</span><span>{insetBinding.insetMM} mm</span></div>}
        {insetRelinkProblem && !draftingInsetDistance && <p className="small muted">{insetRelinkProblem}</p>}
        {onRelinkInset && <p className="small muted">Replace the source with an earlier planar face. Shape edits in Edit sketch detach the link.</p>}
      </div>}
      {onRelinkInset && <Button variant="outline" size="sm" type="button" disabled={pending || changed || hasInsetDraft || onRelinkInset.reviewing}
        onClick={event => { retireEvaluation(); onRelinkInset.start(event.currentTarget); }}>Replace inset source</Button>}
      {onDetachInset && <Button variant="outline" size="sm" type="button" disabled={pending || changed || incompleteInset}
        onClick={() => { retireEvaluation(); onDetachInset(); }}>Detach inset</Button>}
      {insetSourceWidth !== undefined && <div className="field"><span>Source width</span><span className="num">
        <input type="number" step="any" aria-label="Source width" value={typed.sourceWidth ?? insetSourceWidth} disabled={pending}
          onChange={event => { retireEvaluation(); setTyped(values => ({ ...values, sourceWidth: event.target.value })); }} /><em>mm</em>
      </span></div>}
      {linearPattern && <div className="field"><span>Distance mode</span>
        <NativeSelect aria-label="Distance mode" value={linearPattern.kind === 'linear-pattern' ? 'spacing' : 'span'} disabled={pending}
          onChange={event => changeDistanceMode(event.target.value as LinearPatternDistanceMode)}>
          <option value="spacing">Spacing</option>
          <option value="span">Total span</option>
        </NativeSelect>
      </div>}
      {node?.kind === 'sew' && <SewSourceList names={node.names} />}
      {splitProblem && <p role="status" className="hud-error">{splitProblem}</p>}
      {node?.kind === 'face-end-extrude' && <div className="field">
        <span>End face</span><span>{node.target.face}</span>
      </div>}
      {node?.kind === 'face-end-extrude' && readFaceEndDistance && <Button variant="outline" size="sm" type="button" disabled={pending || readingEnd || !!node.suppressed}
        onClick={() => void detach()}>Detach to Distance</Button>}
      {planeAttachment && <div role="group" aria-label="Plane attachment" data-plane-attachment-status={planeAttachment.status}>
        <div className="field"><span>Plane</span><span>{planeAttachment.sourceLabel}</span></div>
        {planeAttachment.status !== 'ok' && <div className="hud-error" role="status">{planeAttachment.reason}</div>}
        <div className="row-actions">
          {planeAttachment.canFreezeFixedPlane && <Button variant="outline" size="sm" type="button" data-action="use-fixed-plane" disabled={ordinaryLocked || changed}
            onClick={() => applyFixedPlane()}>Use fixed plane</Button>}
          {planeAttachment.status !== 'ok' && !planeAttachment.canFreezeFixedPlane && <Button variant="outline" size="sm" type="button" data-action="rebind-xy-plane" disabled={ordinaryLocked || changed}
            onClick={() => applyFixedPlane({ origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] })}>Use XY fixed plane</Button>}
        </div>
      </div>}
      {savedFeatureEdit && <Button variant="outline" size="sm" type="button" disabled={pending || changed}
        onClick={() => { retireEvaluation(); savedFeatureEdit.start(); }}>{savedFeatureEdit.label}</Button>}
      {savedPathEdit && <Button variant="outline" size="sm" type="button" disabled={pending || changed}
        onClick={() => { retireEvaluation(); savedPathEdit.start(); }}>{savedPathEdit.label}</Button>}
      {savedPartialRadiusSourceEdit && <Button variant="outline" size="sm" type="button" disabled={pending || changed}
        onClick={() => { retireEvaluation(); savedPartialRadiusSourceEdit.start(); }}>{savedPartialRadiusSourceEdit.label}</Button>}
      {savedReliefShapeEdit && <Button variant="outline" size="sm" type="button" disabled={pending || changed}
        onClick={() => { retireEvaluation(); savedReliefShapeEdit.start(); }}>{savedReliefShapeEdit.label}</Button>}
      {onEditDraft && <Button variant="outline" size="sm" type="button" disabled={pending || changed}
        onClick={() => { retireEvaluation(); onEditDraft(); }}>{node?.kind === 'draft' && node.hingeEdge !== undefined ? 'Edit pivot face' : 'Edit draft'}</Button>}
      {onEditOffset && <Button variant="outline" size="sm" type="button" disabled={pending || changed}
        onClick={() => { retireEvaluation(); onEditOffset(); }}>Edit offset</Button>}
      {onReplaceAxis && <Button variant="outline" size="sm" type="button" disabled={pending || changed}
        onClick={() => { retireEvaluation(); onReplaceAxis(); }}>Replace axis</Button>}
      {onPickEndFace && <Button variant="outline" size="sm" type="button" disabled={pending || changed}
        onClick={() => { retireEvaluation(); onPickEndFace(); }}>{nodes[index]?.kind === 'face-end-extrude' ? 'Change end face' : 'Set end face'}</Button>}
      {draftFaceReplacement && (draftFaceReplacement.view ? <>
        <div role="status" className="small break-all">{draftFaceReplacement.view.kind === 'picking'
          ? draftFaceReplacement.view.error ?? 'Select the cut face on the held Draft body. If it is hidden behind the other half, cancel, hide that half, and restart.'
          : draftFaceReplacement.view.kind === 'pending' ? 'Checking the replacement Draft preview…'
          : `Draft replacement preview: ${draftFaceReplacement.view.name}`}</div>
        <div className="row-actions">
          <Button type="button" variant="default" size="sm" className="primary" disabled={draftFaceReplacement.view.kind !== 'ready'}
            onClick={() => draftFaceReplacement.apply()}>Apply face replacement</Button>
          <Button type="button" variant="outline" size="sm" onClick={draftFaceReplacement.repick}>Choose face again</Button>
          <Button type="button" variant="outline" size="sm" onClick={draftFaceReplacement.cancel}>Cancel face replacement</Button>
        </div>
      </> : <Button type="button" variant="outline" size="sm" disabled={ordinaryLocked || changed || hasInvalidNumber || Object.keys(typed).length > 0 || !sameDraftScope}
        onClick={() => { retireEvaluation(); draftFaceReplacement.start(); }}>Replace face</Button>)}
      {shellFaceReplacement && (shellFaceReplacement.draft ? <>
        <div role="status" className="small break-all">
          {shellFaceReplacement.draft.error
            ?? (shellFaceReplacement.draft.name
              ? `Selected opening face: ${shellFaceReplacement.draft.name}`
              : 'Select the verified planar candidate opening face on this feature’s body.')}
        </div>
        <div className="row-actions">
          <Button type="button" variant="default" size="sm" className="primary" aria-label="Apply face replacement"
            disabled={changed || shellFaceReplacement.draft.pending || !shellFaceReplacement.draft.name}
            onClick={shellFaceReplacement.apply}>Apply face</Button>
          <Button type="button" variant="outline" size="sm" aria-label="Cancel face replacement"
            onClick={shellFaceReplacement.cancel}>Cancel</Button>
        </div>
      </> : <Button type="button" variant="outline" size="sm" disabled={ordinaryLocked || changed || hasInvalidNumber || !sameDraftScope}
        onClick={() => { retireEvaluation(); shellFaceReplacement.start(); }}>Replace face</Button>)}
      {edgeReplacement && (edgeReplacement.draft ? <>
        {edgeReplacement.group ? <div role="group" aria-label={node?.kind === 'chamfer' ? 'Chamfer edge replacements' : 'Fillet edge replacements'}>
          {edgeReplacement.group.references.map((name, slot) => <div className="row-actions" key={name}>
            <Button variant="outline" size="sm" type="button" aria-pressed={edgeReplacement.group?.slot === slot}
              disabled={edgeReplacement.draft?.pending} onClick={() => edgeReplacement.selectSlot?.(slot)}>
              {['Pick first edge', 'Pick second edge', 'Pick third edge'][slot]}
            </Button>
            <span className="small break-all" role="status">{edgeReplacement.group?.picks[slot] ?? name}</span>
          </div>)}
        </div> : <span className="small break-all" role="status">{edgeReplacement.draft.name ?? 'Select an edge on the feature body.'}</span>}
        {edgeReplacement.draft.endpoints && node?.kind === 'fillet' && node.radii && <div className="small" role="status">
          <div>This choice assigns the saved Start/End radii to the new edge in the displayed direction. Interior positions keep their saved fractions.</div>
          <div>Start R{heldFinishRadiusText(node.radii[0].radius,parameters)} → ({edgeReplacement.draft.endpoints.start.join(', ')})</div>
          {edgeReplacement.draft.endpoints.stations?.map((station,i)=><div key={station.label}>{station.label} {station.fraction*100}% R{heldFinishRadiusText(node.radii![i+1].radius,parameters)} → ({station.at.join(', ')})</div>)}
          <div>End R{heldFinishRadiusText(node.radii.at(-1)!.radius,parameters)} → ({edgeReplacement.draft.endpoints.end.join(', ')})</div>
        </div>}
        <div className="row-actions">
          <Button variant="default" size="sm" className="primary" type="button" aria-label={edgeReplacement.grouped ? 'Apply edge replacements' : 'Apply edge replacement'}
            disabled={changed || edgeReplacement.draft.pending || (edgeReplacement.group
              ? !edgeReplacement.group.picks.every(Boolean) : !edgeReplacement.draft.name)}
            onClick={edgeReplacement.apply}>{edgeReplacement.grouped ? 'Apply edges' : 'Apply edge'}</Button>
          <Button variant="outline" size="sm" type="button" aria-label="Cancel edge replacement" onClick={edgeReplacement.cancel}>Cancel</Button>
        </div>
      </> : <Button variant="outline" size="sm" type="button" disabled={pending || changed || hasInvalidNumber || !sameDraftScope} onClick={() => { retireEvaluation(); edgeReplacement.start(); }}>{edgeReplacement.grouped ? 'Replace edges' : 'Replace edge'}</Button>)}
      {readingEnd && <div className="empty" role="status">Reading exact distance…</div>}
      {node?.kind === 'shaft' && node.steps.some(step => (step.grooves?.length ?? 0) > 1) && <p className="empty" role="status">Groove positions are editable only on steps with one groove. Moving multiple grooves past one another can change named references.</p>}
      {hasMissingNumber && <div className="hud-error" role="status">Enter a number for {missingNumbers.map(field => field.label).join(', ')}.</div>}
      {invalidCounts.map(field => <div key={field.key} className="hud-error" role="status">{field.label} must be a whole number from {field.integerRange!.min} to {field.integerRange!.max}.</div>)}
      {invalidDimensions.filter(({ rule }) => rule !== 'open-unit').map(({ field, rule }) => <div key={field.key} id={`history-invalid-${field.key}`} className="hud-error" role="status">{field.label} · {featureNumberRange(rule)}.</div>)}
      {lengthProblem && <div className="hud-error" role="status">{lengthProblem}</div>}
      {modeProblem && <div className="hud-error" role="status">{modeProblem}</div>}
      {node?.kind === 'align' && <>
        <div className="field"><span>Source face</span><span>{node.source.face}</span></div>
        {readAlignTargets ? <AlignHistoryTarget key={index} value={node.target} disabled={ordinaryLocked || !!node.suppressed} read={readAlignTargets}
          onChange={target => {
            retireEvaluation();
            setDraft(current => current.map((item, k) => k === index && item.kind === 'align' ? { ...item, target } : item));
          }} /> : <div className="field"><span>{'plane' in node.target ? 'Target plane' : 'Target face'}</span><span>{'plane' in node.target ? `Plane #${node.target.plane + 1}` : node.target.face}</span></div>}
      </>}
      {drillTotalDepth !== null && Number.isFinite(drillTotalDepth) && <div className="field"><span>Total depth</span><span>{drillTotalDepth.toFixed(3)} mm · 118° point</span></div>}
      {cutSource && <div className="field"><span>Cut source</span><span>{cutSource}</span></div>}
      {fields.length ? fields.map(f => {
        const rule = f.kind === 'number' ? historyNumberRule(draft, index, f.key) : undefined;
        const numberBounds = featureNumberBounds(rule);
        const invalidDimension = invalidDimensions.some(item => item.field === f);
        const range = rule === 'open-unit' ? featureNumberRange(rule) : f.kind === 'number' && f.integerRange
          ? `Whole number from ${f.integerRange.min} to ${f.integerRange.max}` : rule && !invalidDimension ? featureNumberRange(rule) : null;
        const rangeId = invalidDimension && rule !== 'open-unit' ? `history-invalid-${f.key}` : range ? `history-range-${f.key}` : undefined;
        const guideField = loftGuides && /^loftGuideControl([01])([01])$/.exec(f.key);
        const guide = guideField && loftGuides?.[guideField[1] === '0' ? 0 : 1];
        const guideId = guideField ? `${guideDescriptionId}-${guideField[1]}` : undefined;
        const guideX = guideField?.[2] === '0';
        const failedGuideX = !!guideGapError && guideX;
        const interiorProblem = interiorProblems[f.key as FilletInteriorKey];
        const interiorId = `history-fillet-interior-${f.key}`;
        const opposedLength = opposedLengths.get(f.key);
        const opposedId = `${opposedLengthErrorId}-${f.key}`;
        const countersinkFieldInvalid = (f.key === 'csk' && !!countersinkProblem) || (f.key === 'depth' && !!countersinkProblem?.startsWith('Depth'));
        const description = [opposedLength && opposedId, rangeId, guideId, interiorProblem && interiorId, countersinkFieldInvalid && countersinkErrorId, failedGuideX && `${guideDescriptionId}-gap`].filter(Boolean).join(' ') || undefined;
        const selectedGuide = f.kind === 'choice' && f.key === 'loftGuide' && sameDraftScope
          ? f.options.find(option => option.value === loftGuideChoice)?.value : undefined;
        const refusedHistoryField = current?.error?.historyField === f.key;
        const extrudeFailure = node?.kind === 'extrude' && f.key === 'draft' && refusedHistoryField ? current?.error : undefined;
        const parsedLabel = splitFieldLabel(f.label);
        const currentNumeric = f.kind === 'number' ? Number(typed[f.key] ?? f.get(draft)) : NaN;
        const isZeroAuto = f.kind === 'number' && !!parsedLabel.zeroMeaning && currentNumeric === 0;
        return (
        <div key={f.key} className="field">
          {f.key === 'csk' && countersinkProblem && <div id={countersinkErrorId} role="status" className="col-span-2 hud-error">{countersinkProblem}</div>}
          {guideX && guide && <div id={guideId} className="col-span-2 small mono break-words">
            Guide {Number(guideField[1]) + 1} · ({guide.controlPoints[0].join(', ')}) → ({guide.controlPoints[2].join(', ')}) mm
          </div>}
          {opposedLength && <div id={opposedId} role="status" className="col-span-2 hud-error">{opposedLength}</div>}
          {extrudeFailure && <span className="col-span-2"><FeatureFailureNotice id={historyErrorId} error={extrudeFailure} /></span>}
          <span className="cad-scope-row">
            <span>{parsedLabel.displayLabel}</span>
            {(parsedLabel.zeroMeaning || parsedLabel.hint) && (
              <InfoTip
                title={parsedLabel.displayLabel}
                desc={parsedLabel.zeroMeaning ? `0 = ${parsedLabel.zeroMeaning}` : parsedLabel.hint!}
                auditId={`field-hint-${f.key}`}
              />
            )}
          </span>
          {f.kind === 'number' ? (() => {
            const fieldExpr = visibleExprDrafts[f.key];
            const exprError = fieldExpr?.error ?? null;
            const exprErrorId = exprError ? `history-expr-error-${f.key}` : undefined;
            const exprHint = fieldExpr && fieldExpr.ok && fieldExpr.value !== null
              ? fieldExpr.assignment
                ? `${fieldExpr.assignment.name} = ${f.integerRange ? Math.round(fieldExpr.value) : fieldExpr.value}${f.unit ? ` ${f.unit}` : ''} · press Enter`
                : `= ${f.integerRange ? Math.round(fieldExpr.value) : fieldExpr.value}${f.unit ? ` ${f.unit}` : ''} · press Enter`
              : null;
            const exprHintId = exprHint ? `history-expr-hint-${f.key}` : undefined;
            const unitKind = unitKindForFieldMeta({ key: f.key, kind: f.kind, unit: f.unit, integerRange: f.integerRange });
            const boundParamName = (f as BindableField).param?.(draft) ?? null;
            const boundExprText = f.expr?.(draft) ?? null;
            const setFieldExpr = (next: HudExpressionDraft | null) => {
              setExprDrafts(prev => {
                if (!next) {
                  if (!(f.key in prev)) return prev;
                  const copy = { ...prev };
                  delete copy[f.key];
                  return copy;
                }
                return { ...prev, [f.key]: next };
              });
            };
            const commitFieldExpr = (raw: string, draftPromos?: readonly StagedDimensionPromotion[]) => {
              const promoMap = new Map<string, StagedDimensionPromotion>();
              for (const p of draftPromos ?? []) promoMap.set(p.symbol, p);
              const evalDraft = evaluateInlineFieldInput({
                raw,
                doc: effectiveDoc,
                unitKind,
                targetParameterName: boundParamName,
                stagedPromotions: promoMap,
                allowZero: true,
                allowNegative: true,
              });
              if (evalDraft.parsed.kind === 'empty' || evalDraft.parsed.kind === 'error') {
                setFieldExpr({ text: raw, attempted: true, ...(draftPromos?.length ? { promotions: draftPromos } : {}) });
                return;
              }
              const parsed = evalDraft.parsed;
              const numVal = f.integerRange ? Math.round(parsed.value) : parsed.value;
              const nextPending = { ...pendingParams };
              const nextPromos = [...pendingPromos];
              const nextParamsScope = { ...effectiveParameters };
              for (const promo of evalDraft.usedPromotions) {
                if (!nextPromos.some(x => x.symbol === promo.symbol)) nextPromos.push(promo);
                nextParamsScope[promo.symbol] = promo.value;
              }
              if (parsed.kind === 'assign') {
                nextPending[parsed.name] = { value: parsed.value, expr: parsed.expr };
                nextParamsScope[parsed.name] = parsed.value;
              }
              if (parsed.kind === 'assign' || parsed.kind === 'expr') {
                const targetExpr = parsed.kind === 'assign' ? parsed.name : parsed.expr;
                const freshField = editFields(draft, index, nextParamsScope, bearingAssembly, { doc: doc ?? (effectiveDoc as StudioDoc), originalLoft })
                  .find(x => x.key === f.key);
                let boundNodes: ModelNode[] | null = null;
                if (freshField?.kind === 'number') {
                  if (freshField.bindExpr) {
                    boundNodes = freshField.bindExpr(draft, targetExpr);
                  } else if (parsed.kind === 'assign' && 'bind' in freshField) {
                    boundNodes = (freshField as BindableField).bind(draft, parsed.name);
                  }
                }
                if (!boundNodes) {
                  onRefuse(`${f.label} cannot take a parameter expression.`);
                  setFieldExpr({ text: raw, attempted: true, ...(draftPromos?.length ? { promotions: draftPromos } : {}) });
                  return;
                }
                retireEvaluation();
                setPendingParams(nextPending);
                setPendingPromos(nextPromos);
                setDraft(boundNodes);
                setTyped(m => Object.fromEntries(Object.entries(m).filter(([k]) => k !== f.key)));
                setFieldExpr(null);
                return;
              }
              setFieldExpr(null);
              if (f.bindExpr) {
                const unbound = f.bindExpr(draft, null);
                if (unbound) {
                  setDraft(unbound);
                  changeNumber({ ...f, get: () => numVal } as typeof f, String(numVal));
                  return;
                }
              }
              changeNumber(f, String(numVal));
            };
            return <><span className="num" data-cad-zero-mode={parsedLabel.zeroMeaning ? (isZeroAuto ? 'auto' : 'explicit') : undefined}><span className="num-box">{fieldExpr
            ? <HistoryExprInput
                fieldKey={f.key}
                label={f.label}
                doc={effectiveDoc}
                unitKind={unitKind}
                targetParameterName={boundParamName}
                draft={fieldExpr.draft}
                exprError={exprError}
                exprErrorId={exprErrorId}
                exprHintId={exprHintId}
                onUpdateDraft={setFieldExpr}
                onCommit={(raw, promos) => commitFieldExpr(raw, promos)}
              />
            : <input ref={element => element?.setCustomValidity(interiorProblem ?? ((rule === 'scale-factor' || rule === 'open-unit' || rule === 'chamfer-angle' || node?.kind === 'chamfer' && rule === 'positive') && invalidDimension ? featureNumberRange(rule) + '.' : ''))} type="number" step={f.integerRange ? 1 : "any"} min={f.integerRange?.min ?? numberBounds.min} max={f.integerRange?.max ?? numberBounds.max} aria-label={f.label} aria-describedby={extrudeFailure ? historyErrorId : description} aria-invalid={!!extrudeFailure || !!opposedLength || typed[f.key]?.trim() === '' || invalidCounts.includes(f) || invalidDimension || !!interiorProblem || failedGuideX || countersinkFieldInvalid || (f.key === 'olen2' && !!lengthProblem) || undefined} data-loft-guide-gap={failedGuideX || undefined} value={typed[f.key] ?? f.get(draft)} disabled={ordinaryLocked || !!boundParamName} onChange={e => changeNumber(f, e.target.value)}
                onKeyDown={e => {
                  if (e.metaKey || e.ctrlKey || e.altKey) return;
                  const curVal = String(typed[f.key] ?? f.get(draft));
                  if (isFeatureExpressionTriggerKey(e.key, curVal, e.currentTarget.selectionStart, e.currentTarget.selectionEnd)) {
                    e.preventDefault();
                    const base = e.key === '=' || /^[A-Za-z_]$/.test(e.key) ? '' : curVal;
                    setFieldExpr({ text: base + e.key });
                  }
                }}
                onPaste={e => {
                  const pasted = e.clipboardData.getData('text');
                  if (!isExpressionText(pasted)) return;
                  e.preventDefault();
                  commitFieldExpr(pasted);
                }} />}
            {f.unit && <em>{f.unit}</em>}</span>
            {!fieldExpr && boundExprText && !ordinaryLocked && (
              <button
                type="button"
                className="text-[10px] font-mono text-primary hover:underline ml-0.5 shrink-0"
                title={`Edit formula or parameter (${boundExprText})`}
                onClick={() => setFieldExpr({ text: boundExprText })}
              >
                ={boundExprText}
              </button>
            )}
            {parsedLabel.zeroMeaning && !ordinaryLocked && !boundParamName && !isZeroAuto && (
              <Button
                type="button"
                variant="outline" size="xs"
                title={`Reset to 0 (${parsedLabel.zeroMeaning})`}
                aria-label={`Reset ${parsedLabel.displayLabel} to ${parsedLabel.zeroMeaning}`}
                onClick={() => { setFieldExpr(null); changeNumber(f, '0'); }}
              >
                {parsedLabel.zeroMeaning === 'none' ? 'None' : 'Auto'}
              </Button>
            )}
            {names.length > 0 && 'bind' in f && <NativeSelect className="param-bind" disabled={ordinaryLocked} aria-label={`${f.label} parameter`} data-tip="Parameter" data-tip-desc="Bind this value to a named parameter (Parameters panel)" value={boundParamName ?? ''}
              onChange={e => {
                retireEvaluation();
                setFieldExpr(null);
                const b = f as BindableField, name = e.target.value;
                try {
                  const next = name ? b.bind(draft, name) : b.set(draft, b.get(draft));
                  if (next) {
                    setDraft(next);
                    setTyped(m => Object.fromEntries(Object.entries(m).filter(([k]) => k !== f.key)));
                    if (f.key === 'olen2') setLengthProblem(null);
                  }
                  else onRefuse(`${f.label} is not stored as it is shown, so it cannot take a parameter.`);
                } catch (error) { onRefuse(error instanceof Error ? error.message.replace(/^\[\w+\] /, '') : String(error)); }
              }}>
              <option value="">ƒ</option>{names.map(n => <option key={n} value={n}>{n}</option>)}</NativeSelect>}</span>
            {exprError && <div id={exprErrorId} role="status" className="col-span-2 hud-error">{exprError}</div>}
            {!exprError && exprHint && <span id={exprHintId} className="muted small col-span-2">{exprHint}</span>}
            </>;
          })()
            : f.kind === 'choice' ? <NativeSelect disabled={ordinaryLocked} aria-label={f.label}
                aria-invalid={refusedHistoryField || undefined} aria-describedby={refusedHistoryField ? historyErrorId : undefined}
                value={selectedGuide ?? f.get(draft)} onChange={e => {
                retireEvaluation();
                try {
                  const next = f.set(draft, e.target.value);
                  if (f.key === 'sweepFrame' && next[index] !== draft[index]) {
                    setTyped(values => Object.fromEntries(Object.entries(values).filter(([key]) => !sweepFixedAxes.some(axis => axis.key === key))));
                  }
                  if (f.key === 'patternAxis' && next[index] !== draft[index]) setTyped(values => Object.fromEntries(Object.entries(values).filter(([key]) => key !== 'span' && key !== 'axisAt0' && key !== 'axisAt1')));
                  if (f.key === 'filletRadiusMode' && next[index] !== draft[index]) setTyped(values => Object.fromEntries(Object.entries(values).filter(([key]) => key !== 'r' && key !== 'r1')));
                  if (f.key === 'filletSection' && next[index] !== draft[index]) setTyped(values => Object.fromEntries(Object.entries(values).filter(([key]) => key !== 'rho' && key !== 'tension')));
                  if (f.key === 'chamferProfile' && next[index] !== draft[index]) setTyped(values => Object.fromEntries(Object.entries(values).filter(([key]) => key !== 'd' && key !== 'd2' && key !== 'angle')));
                  if (f.key === 'end' && node?.kind === 'hole' && next[index] !== draft[index]) {
                    setTyped(values => Object.fromEntries(Object.entries(values).filter(([key]) => key !== 'depth')));
                  }
                  if (f.key === 'cutDepthMode' && node?.kind === 'extrude' && next[index] !== draft[index]) {
                    setTyped(values => Object.fromEntries(Object.entries(values).filter(([key]) => key !== 'h' && key !== 'from' && key !== 'draft')));
                  }
                  if (f.key === 'thread') {
                    if (next[index] === draft[index]) return;
                    setTyped(values => Object.fromEntries(Object.entries(values).filter(([key]) => key !== 'dia')));
                  }
                  if (f.key === 'loftGuide') {
                    setLoftGuideChoice(e.target.value);
                    if (next[index] === draft[index]) return;
                  }
                  if (f.key.startsWith('loftSource')) {
                    const section = 'Section ' + (Number(f.key.slice('loftSource'.length)) + 1) + ' · ';
                    const keys = new Set(fields.filter(field => field.label.startsWith(section)).map(field => field.key));
                    setTyped(values => Object.fromEntries(Object.entries(values).filter(([key]) => !keys.has(key))));
                  }
                  setDraft(next);
                } catch (error) {
                  onRefuse(error instanceof Error ? error.message.replace(/^\[\w+\] /, '') : String(error));
                }
              }}>{f.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</NativeSelect>
            : <input type="checkbox" className="check" disabled={ordinaryLocked} aria-label={f.label} checked={f.get(draft)} onChange={e => { retireEvaluation(); setDraft(d => f.set(d, e.target.checked)); }} />}
          {interiorProblem && <div id={interiorId} role="status" className="col-span-2 hud-error">{interiorProblem}</div>}
          {range && <span id={rangeId} role={(rule === 'scale-factor' || rule === 'open-unit' || rule === 'chamfer-angle' || node?.kind === 'chamfer' && rule === 'positive') && invalidDimension ? 'status' : undefined} className={(rule === 'scale-factor' || rule === 'open-unit' || rule === 'chamfer-angle' || node?.kind === 'chamfer' && rule === 'positive') && invalidDimension ? 'hud-error small col-span-2' : 'muted small col-span-2'}>{range}</span>}
        </div>
      ); }) : node?.kind !== 'face-end-extrude' && <div className="empty">{node?.kind === 'sweep-curve' && onEditSketch ? 'Edit the profile dimensions with Edit sketch.' : savedFeatureEdit ? `Use ${savedFeatureEdit.label} to edit the saved group.` : 'This feature has no editable dimensions.'}</div>}
      {node?.kind === 'linear-span-pattern' && <LinearSpanSpacing span={node.span} count={node.count} />}
      {draft[index]?.kind === 'fill-feature-pattern' && <FillPatternHints />}
      {editorNotes.length > 0 && (
        <AuditDisclosure
          auditId="node-editor-notes"
          kind="scope"
          summary="Editing rules"
          count={editorNotes.length}
          compatIds={editorNotes.map(note => note.id)}
          ariaLabel="Feature editing rules"
        >
          {editorNotes.map(note => (
            <div key={note.id} className="cad-audit-item" role="note" aria-label={note.ariaLabel}>
              <strong>{note.label}:</strong>
              <span>{note.detail}</span>
            </div>
          ))}
        </AuditDisclosure>
      )}
      {onDelete && <button className="ghost danger" disabled={ordinaryLocked} aria-label="Delete feature" title="Delete feature (Undo restores)" onClick={event => remove(event.currentTarget)}><Icon name="delete" small /> Delete feature</button>}
      {pending && <div className="empty" role="status">{pendingLabel}</div>}
      {!current && oppositeRadiusResult?.kind === 'pending' && <div role="status">Checking bend radius preview…</div>}
      {!current && oppositeRadiusResult?.kind === 'ready' && <div role="status">Bend radius preview</div>}
      {!current && oppositeRadiusChanged && (!canPreviewOppositeRadius || oppositeRadiusResult?.kind === 'refused') && <div role="status">The bend radius preview is unavailable. {canPreviewOppositeRadius ? 'Check the radius and flange length, or reset the draft.' : 'Edit only the second Flange’s own radius, or reset the draft.'}</div>}
      {!current && alignResult?.kind === 'pending' && <div className="empty" role="status">Checking Align preview…</div>}
      {!current && alignResult?.kind === 'ready' && <div className="small" role="status">Align preview</div>}
      {!current && alignResult?.kind === 'error' && <FeatureFailureNotice error={alignResult.error} onAskAi={onAskAiRepair} />}
      <div ref={failureArea} className={current?.error?.linkedInsetFeature ? 'scroll-mb-2' : undefined}>
        {current?.error && !(node?.kind === 'extrude' && current.error.historyField === 'draft') && <FeatureFailureNotice id={guideGapError ? `${guideDescriptionId}-gap` : current.error.historyField ? historyErrorId : undefined} error={current.error} onAskAi={onAskAiRepair} onApplySafeRepair={(repair: SafeLimitRepair) => {
          const targetNode = draft[index];
          if (!targetNode) return;
          const patched = applyDiagnosticSafeRepairToNode(targetNode, repair);
          if (!patched) return;
          retireEvaluation();
          setDraft(prev => prev.map((n, i) => (i === index ? patched : n)));
          setTyped({});
          onDiagnosticError?.(null);
        }} />}
        {fields.length > 0 && <div className="row-actions"><Button ref={applyButton} variant="default" size="sm" className="primary" disabled={!changed || ordinaryLocked || blockOppositeRadiusApply || incompleteInset || hasInvalidNumber || !!lengthProblem || (current !== null && (!current.error || node?.kind === 'extrude' && current.error.historyField === 'draft'))} onClick={event => apply(event.currentTarget)}>Apply</Button><Button ref={resetButton} variant="outline" size="sm" disabled={(!changed && !hasInsetDraft && !incompleteInset && !hasInvalidNumber && !lengthProblem && !loftGuideChoice) || ordinaryLocked} onClick={() => { retireEvaluation(); setDraft(nodes); setTyped({}); setExprDrafts({}); setPendingParams({}); setPendingPromos([]); setLengthProblem(null); setLoftGuideChoice(null); }}>Reset</Button></div>}
      </div>
    </div>
  );
}

function HistoryExprInput({
  fieldKey,
  label,
  doc,
  unitKind,
  targetParameterName,
  draft,
  exprError,
  exprErrorId,
  exprHintId,
  onUpdateDraft,
  onCommit,
}: {
  fieldKey: string;
  label: string;
  doc: Pick<StudioDoc, 'parameters' | 'parameterExpressions' | 'drivenDimensions' | 'nodes'>;
  unitKind: DimensionUnitKind;
  targetParameterName: string | null;
  draft: HudExpressionDraft;
  exprError: string | null;
  exprErrorId: string | undefined;
  exprHintId: string | undefined;
  onUpdateDraft: (next: HudExpressionDraft | null) => void;
  onCommit: (raw: string, promos?: readonly StagedDimensionPromotion[]) => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  useEffect(() => {
    const editorId = `history:${fieldKey}`;
    return registerActiveExpressionEditor({
      editorId,
      editingSourceId: null,
      targetParameterName,
      targetUnitKind: unitKind,
      getInput: () => inputRef.current,
      isCycleDependency: (symbol, deps) => wouldReferenceCreateCycle(doc, targetParameterName, symbol, deps),
      resolveOrAllocateSymbol: source => {
        const existing = draftRef.current.promotions?.find(p => p.sourceId === source.sourceId);
        if (existing) return existing.symbol;
        const map = new Map((draftRef.current.promotions ?? []).map(p => [p.symbol, p]));
        return allocateNextDimensionSymbol(doc, map);
      },
      insertReference: (token, promotion) => {
        const el = inputRef.current;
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
  }, [fieldKey, unitKind, targetParameterName, doc, onUpdateDraft]);

  return (
    <input
      ref={inputRef}
      autoFocus
      type="text"
      inputMode="text"
      aria-label={label}
      aria-invalid={exprError ? true : undefined}
      aria-describedby={exprErrorId ?? exprHintId}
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
