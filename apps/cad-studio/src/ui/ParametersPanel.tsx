// The part's named parameters (H1 = 20 …), derived expressions, reverse "Used by" lookup,
// expression-aware filter, optional batch Apply mode, and saved configurations.
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { newParameterInput, type NewParameterInput } from './newParameterInput';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { expressionParameterNames } from '@barocss/cad-model/engine';
import {
  getActiveExpressionEditorId,
  subscribeActiveExpressionEditor,
  tryInsertDimensionReference,
} from '../app/expressionReferenceBridge';
import {
  evaluateDrivenDimensionsFromBodies,
  type DrivenBodyInput,
  type DrivenDimensionEntry,
} from '@barocss/cad-model/engine';
import {
  addParameters,
  applyParameterBatch,
  buildParameterUsedByIndex,
  filterParametersByQuery,
  findParameterUsages,
  removeDrivenDimension,
  removeParameter,
  renameDrivenDimension,
  renameParameter as renamedDoc,
  setParameterExpression,
  withParameters,
  type ParameterFilterMatch,
  type ParameterReader,
  type ParameterUsage,
  type ParameterUsageReport,
} from '@barocss/cad-model/engine';
import { resolveSketchDims } from '@barocss/cad-model/sketch';
import { isExpressionTriggerKey } from '../app/mathExpression';
import { formatParameterDelta } from '../app/editChangeDiffHelpers';
import { parameterUnit, sliderBoundsForParameter, type ParameterSliderBounds } from '../app/quickstartTemplates';
import { Icon } from './atoms';
import { InfoTip } from './InfoTip';
import { cadContractAttrs } from './cadContract';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

import { ToolIconButton } from '@/components/ui/tool-button';
const without = <T,>(o: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

/** (The parameters' functions are cad-model's core, engine/parameters.ts, O21: the agent's features.parameters calls them too.) */
export { parameterUses, referencesRenamed as renameParameter } from '@barocss/cad-model/engine';

export interface HighlightedParameterReaders {
  readonly parameter: string;
  readonly nodeIndices: readonly number[];
  readonly instanceIds: readonly string[];
  readonly bodyKeys: readonly string[];
}

export type ParameterChangePatch = Pick<StudioDoc, 'parameters' | 'nodes' | 'configurations'> &
  Partial<Pick<StudioDoc, 'parameterExpressions' | 'instances' | 'mates' | 'assemblyCuts' | 'instancePatterns' | 'robot'>>;

function cleanErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message.replace(/^\[\w+\] /, '') : String(error);
}

function normalizeFormulaInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '=') return null;
  return (trimmed.startsWith('=') ? trimmed.slice(1) : trimmed).trim() || null;
}

function exprSyncFields(next: StudioDoc): Partial<ParameterChangePatch> {
  const patch: Partial<ParameterChangePatch> = {
    parameters: next.parameters,
    parameterExpressions: next.parameterExpressions,
  };
  if (next.instances !== undefined) patch.instances = next.instances;
  if (next.mates !== undefined) patch.mates = next.mates;
  if (next.assemblyCuts !== undefined) patch.assemblyCuts = next.assemblyCuts;
  if (next.instancePatterns !== undefined) patch.instancePatterns = next.instancePatterns;
  if (next.robot !== undefined) patch.robot = next.robot;
  return patch;
}

function readerKindTag(kind: ParameterReader['kind']): string {
  switch (kind) {
    case 'parameter': return 'Param';
    case 'sketch': return 'Sketch';
    case 'feature': return 'Feature';
    case 'joint': return 'Joint';
    case 'assembly': return 'Assembly';
    case 'frame-section': return 'Section';
    case 'driven-dimension': return 'Driven';
  }
}

export function ParametersPanel({
  doc,
  onChange,
  onError,
  onClose,
  bodies,
  busy = false,
  resetScopeKey = 0,
  showEditDiff,
  onToggleEditDiff,
  drivenValues,
  selectedParameter,
  onSelectParameter,
  highlightedUsage,
  highlightedReaders,
  onSelectUsage,
  onSelectAllUsages,
  onDrivenChange,
}: {
  doc: StudioDoc;
  onChange(next: ParameterChangePatch): void;
  onError(message: string): void;
  onClose(): void;
  bodies?: readonly DrivenBodyInput[];
  busy?: boolean;
  resetScopeKey?: number | string;
  showEditDiff?: boolean;
  onToggleEditDiff?(enabled: boolean): void;
  drivenValues?: Readonly<Record<string, number>>;
  selectedParameter?: string | null;
  onSelectParameter?(name: string | null): void;
  highlightedUsage?: { parameter: string; nodeIndex: number } | null;
  highlightedReaders?: HighlightedParameterReaders | null;
  onSelectUsage?(usage: ParameterUsage | ParameterReader, parameterName: string): void;
  onSelectAllUsages?(report: ParameterUsageReport): void;
  onDrivenChange?(next: Pick<StudioDoc, 'drivenDimensions' | 'nodes'>): void;
}) {
  const params = doc.parameters;
  const exprs = doc.parameterExpressions ?? {};
  const configs = doc.configurations ?? {};
  const activeExprEditorId = useSyncExternalStore(
    subscribeActiveExpressionEditor,
    getActiveExpressionEditorId,
    () => null,
  );

  const [draft, setDraft] = useState<Record<string, string>>({});
  const [exprDraft, setExprDraft] = useState<Record<string, string | null>>({});
  const [editingExpr, setEditingExpr] = useState<Record<string, boolean>>({});
  const [batchMode, setBatchMode] = useState(false);
  const [showSliders, setShowSliders] = useState(true);
  const [sliderDrafts, setSliderDrafts] = useState<Record<string, number>>({});
  const [lockedBounds, setLockedBounds] = useState<Record<string, ParameterSliderBounds>>({});
  const [initialSnapshot, setInitialSnapshot] = useState<Record<string, number>>(() => ({ ...params }));
  const lastScopeKeyRef = useRef<number | string>(resetScopeKey);
  const draggingNameRef = useRef<string | null>(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const pendingSliderCommitRef = useRef<{ name: string; value: number } | null>(null);
  const [filterQuery, setFilterQuery] = useState('');

  const [adding, setAdding] = useState({ name: '', value: '10' });
  const [configName, setConfigName] = useState('');
  const [addError, setAddError] = useState<Extract<NewParameterInput, { ok: false }> | null>(null);
  const [formulaErrors, setFormulaErrors] = useState<Record<string, string>>({});
  const [batchError, setBatchError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [localSelected, setLocalSelected] = useState<string | null>(null);
  const [localHighlight, setLocalHighlight] = useState<{ parameter: string; nodeIndex: number } | null>(null);
  const [localReaders, setLocalReaders] = useState<HighlightedParameterReaders | null>(null);

  const addErrorId = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const valueInput = useRef<HTMLInputElement>(null);
  const exprInputs = useRef<Record<string, HTMLInputElement | null>>({});
  const focusExprNext = useRef<string | null>(null);

  useEffect(() => {
    const target = focusExprNext.current;
    if (!target) return;
    const el = exprInputs.current[target];
    if (el) {
      el.focus();
      const end = el.value.length;
      el.setSelectionRange?.(end, end);
      focusExprNext.current = null;
    }
  });

  const set = (patch: Partial<ParameterChangePatch>) =>
    onChange({ parameters: params, nodes: doc.nodes, configurations: doc.configurations, ...patch });

  const evaluatedDriven = drivenValues
    ? { ...evaluateDrivenDimensionsFromBodies(doc, bodies ?? [], resolveSketchDims), values: drivenValues }
    : evaluateDrivenDimensionsFromBodies(doc, bodies ?? [], resolveSketchDims);
  const drivenEntries: readonly DrivenDimensionEntry[] = evaluatedDriven.entries;

  const usedBy = useMemo(() => buildParameterUsedByIndex(doc), [doc]);
  const filterMatches = useMemo(
    () => filterParametersByQuery(doc, filterQuery, drivenEntries.map(e => e.name)),
    [doc, filterQuery, drivenEntries],
  );
  const matchByName = useMemo(() => {
    const map = new Map<string, ParameterFilterMatch>();
    for (const m of filterMatches) map.set(m.name, m);
    return map;
  }, [filterMatches]);

  const activeParam = selectedParameter !== undefined ? selectedParameter : localSelected;
  const activeHighlight = highlightedUsage !== undefined ? highlightedUsage : localHighlight;
  const activeReaders = highlightedReaders !== undefined ? highlightedReaders : localReaders;

  const setActiveParam = (name: string | null) => {
    setLocalSelected(name);
    onSelectParameter?.(name);
  };

  const pendingValueNames = useMemo(
    () => Object.entries(draft).filter(([k, text]) => k in params && text !== String(params[k])).map(([k]) => k),
    [draft, params],
  );
  const pendingExprNames = useMemo(
    () => Object.entries(exprDraft).filter(([k, raw]) => {
      const prev = exprs[k] ?? null;
      const next = raw === null ? null : normalizeFormulaInput(raw);
      return next !== prev;
    }).map(([k]) => k),
    [exprDraft, exprs],
  );
  const pendingCount = new Set([...pendingValueNames, ...pendingExprNames]).size;

  const commitSingleValue = (name: string, text: string) => {
    const v = Number(text);
    if (text.trim() === '' || !Number.isFinite(v)) {
      onError(`${name} takes a number.`);
      return;
    }
    if (v !== params[name] || exprs[name]) {
      try {
        const next = withParameters(doc, { [name]: v }, { drivenValues: evaluatedDriven.values });
        set(exprSyncFields(next));
      } catch (error) {
        onError(cleanErrorMessage(error));
      }
    }
  };

  // Initialize stable locked slider bounds & baseline snapshot per document scope (resetScopeKey).
  const paramKeysSig = Object.keys(params).join('|');
  useEffect(() => {
    const scopeChanged = lastScopeKeyRef.current !== resetScopeKey;
    if (scopeChanged) lastScopeKeyRef.current = resetScopeKey;
    setInitialSnapshot(prev => {
      const next: Record<string, number> = scopeChanged ? {} : { ...prev };
      let changed = scopeChanged;
      for (const [name, val] of Object.entries(params)) {
        if (!Number.isFinite(val)) continue;
        if (!(name in next)) {
          next[name] = val;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    if (scopeChanged) {
      setLockedBounds({});
      setSliderDrafts({});
      pendingSliderCommitRef.current = null;
      setAdding({ name: '', value: '10' });
      setConfigName('');
      setFilterQuery('');
      setAddError(null);
      setDraft({});
      setExprDraft({});
      setEditingExpr({});
    }
  }, [resetScopeKey, paramKeysSig, params]);

  useEffect(() => {
    setLockedBounds(prev => {
      let changed = false;
      const next = { ...prev };
      for (const [name, val] of Object.entries(params)) {
        if (!Number.isFinite(val)) continue;
        const existing = next[name];
        if (!existing) {
          next[name] = sliderBoundsForParameter(name, val);
          changed = true;
        } else if (val < existing.min || val > existing.max) {
          next[name] = {
            ...existing,
            min: Math.min(existing.min, val),
            max: Math.max(existing.max, val),
          };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [params, paramKeysSig]);

  // Keep active drag / queued commit drafts alive across external doc updates so sliders never snap back.
  useEffect(() => {
    setSliderDrafts(prev => {
      const active = draggingNameRef.current;
      const pending = pendingSliderCommitRef.current?.name ?? null;
      if (!active && !pending) return {};
      const kept: Record<string, number> = {};
      if (active && active in prev) kept[active] = prev[active];
      if (pending && pending in prev) kept[pending] = prev[pending];
      return kept;
    });
  }, [params]);

  // Flush queued slider commit automatically when worker evaluation finishes (`busy: true -> false`).
  useEffect(() => {
    if (busy) return;
    const pending = pendingSliderCommitRef.current;
    if (!pending) return;
    if (draggingNameRef.current === pending.name) return;
    pendingSliderCommitRef.current = null;
    if (params[pending.name] !== pending.value) {
      commitSingleValue(pending.name, String(pending.value));
    } else {
      setSliderDrafts(prev => {
        if (!(pending.name in prev)) return prev;
        const copy = { ...prev };
        delete copy[pending.name];
        return copy;
      });
    }
  }, [busy, params]);

  const flushSliderCommit = (name: string, nextValue: number) => {
    if (batchMode) {
      setDraft(d => ({ ...d, [name]: String(nextValue) }));
      setSliderDrafts(prev => without(prev, name));
      return;
    }
    if (busyRef.current) {
      pendingSliderCommitRef.current = { name, value: nextValue };
      return;
    }
    pendingSliderCommitRef.current = null;
    if (params[name] !== nextValue) {
      commitSingleValue(name, String(nextValue));
    } else {
      setSliderDrafts(prev => without(prev, name));
    }
  };

  const modifiedParamNames = useMemo(
    () => Object.entries(params)
      .filter(([name, value]) => !exprs[name] && formatParameterDelta(sliderDrafts[name] ?? value, initialSnapshot[name], '') !== null)
      .map(([name]) => name),
    [params, exprs, sliderDrafts, initialSnapshot],
  );

  const resetSingleParameter = (name: string) => {
    const initial = initialSnapshot[name];
    if (typeof initial !== 'number' || !Number.isFinite(initial)) return;
    setDraft(d => without(d, name));
    setSliderDrafts(d => without(d, name));
    if (params[name] !== initial) {
      commitSingleValue(name, String(initial));
    }
  };

  const resetAllParameters = () => {
    if (!modifiedParamNames.length) return;
    const patchValues: Record<string, number> = {};
    for (const name of modifiedParamNames) {
      const initial = initialSnapshot[name];
      if (typeof initial === 'number' && Number.isFinite(initial)) {
        patchValues[name] = initial;
      }
    }
    if (!Object.keys(patchValues).length) return;
    try {
      const next = withParameters(doc, patchValues, { drivenValues: evaluatedDriven.values });
      setDraft({});
      setSliderDrafts({});
      set(exprSyncFields(next));
    } catch (error) {
      onError(cleanErrorMessage(error));
    }
  };

  const commitSingleFormula = (name: string, rawText: string) => {
    const normalized = normalizeFormulaInput(rawText);
    const prev = exprs[name] ?? null;
    if (normalized === prev) {
      setEditingExpr(s => without(s, name));
      setExprDraft(d => without(d, name));
      setFormulaErrors(errs => without(errs, name));
      return;
    }
    try {
      const next = setParameterExpression(doc, name, normalized, { drivenValues: evaluatedDriven.values });
      set(exprSyncFields(next));
      setEditingExpr(s => without(s, name));
      setExprDraft(d => without(d, name));
      setDraft(d => without(d, name));
      setFormulaErrors(errs => without(errs, name));
    } catch (error) {
      const msg = cleanErrorMessage(error);
      setFormulaErrors(errs => ({ ...errs, [name]: msg }));
      onError(msg);
    }
  };

  const discardBatch = () => {
    setDraft({});
    setExprDraft({});
    setEditingExpr({});
    setFormulaErrors({});
    setBatchError(null);
  };

  const applyBatch = () => {
    const values: Record<string, number> = {};
    const expressions: Record<string, string | null> = {};

    for (const [k, raw] of Object.entries(draft)) {
      if (!(k in params)) continue;
      if (raw === String(params[k])) continue;
      const num = Number(raw);
      if (raw.trim() === '' || !Number.isFinite(num)) {
        const msg = `${k} takes a number.`;
        setBatchError(msg);
        onError(msg);
        return;
      }
      values[k] = num;
    }
    for (const [k, raw] of Object.entries(exprDraft)) {
      const normalized = raw === null ? null : normalizeFormulaInput(raw);
      const prev = exprs[k] ?? null;
      if (normalized === prev) continue;
      expressions[k] = normalized;
    }
    if (!Object.keys(values).length && !Object.keys(expressions).length) return;

    try {
      const next = applyParameterBatch(doc, { values, expressions }, { drivenValues: evaluatedDriven.values });
      set(exprSyncFields(next));
      discardBatch();
    } catch (error) {
      const msg = cleanErrorMessage(error);
      setBatchError(msg);
      onError(msg);
    }
  };

  const rename = (from: string, to: string) => {
    to = to.trim();
    if (to === from) return false;
    try {
      const next = renamedDoc(doc, from, to);
      set({
        ...exprSyncFields(next),
        nodes: next.nodes,
        configurations: next.configurations,
      });
      if (activeParam === from) setActiveParam(to);
      return true;
    } catch (error) {
      onError(cleanErrorMessage(error));
      return false;
    }
  };

  const remove = (name: string) => {
    try {
      const next = removeParameter(doc, name);
      set({
        ...exprSyncFields(next),
        nodes: next.nodes,
      });
      if (activeParam === name) setActiveParam(null);
      setDraft(d => without(d, name));
      setExprDraft(d => without(d, name));
      setEditingExpr(s => without(s, name));
    } catch (error) {
      onError(cleanErrorMessage(error));
    }
  };

  const renameDriven = (from: string, to: string) => {
    to = to.trim();
    if (to === from) return false;
    try {
      const next = renameDrivenDimension(doc, from, to);
      onDrivenChange?.({ drivenDimensions: next.drivenDimensions, nodes: next.nodes });
      if (activeParam === from) setActiveParam(to);
      return true;
    } catch (error) {
      onError(cleanErrorMessage(error));
      return false;
    }
  };

  const removeDriven = (name: string) => {
    try {
      const val = evaluatedDriven.values[name];
      const next = removeDrivenDimension(doc, name, val);
      onDrivenChange?.({ drivenDimensions: next.drivenDimensions, nodes: next.nodes });
      if (activeParam === name) setActiveParam(null);
    } catch (error) {
      onError(cleanErrorMessage(error));
    }
  };

  const add = () => {
    const checked = newParameterInput(adding.name, adding.value, params);
    if (!checked.ok) {
      setAddError(checked);
      (checked.field === 'name' ? nameInput : valueInput).current?.focus();
      return;
    }
    try {
      const nextParams = addParameters(doc, { [checked.name]: checked.value }).parameters;
      setAddError(null);
      set({ parameters: nextParams });
      setAdding({ name: '', value: '10' });
    } catch (error) {
      setAddError({ ok: false, field: 'name', message: cleanErrorMessage(error) });
      nameInput.current?.focus();
    }
  };

  const openFormulaEditor = (name: string, initialText?: string) => {
    setActiveParam(name);
    focusExprNext.current = name;
    setEditingExpr(s => ({ ...s, [name]: true }));
    if (initialText !== undefined) {
      setExprDraft(d => ({ ...d, [name]: initialText }));
    } else if (exprDraft[name] === undefined) {
      setExprDraft(d => ({ ...d, [name]: exprs[name] ?? '' }));
    }
  };

  const isReaderHighlighted = (paramName: string, r: ParameterReader): boolean => {
    if (activeHighlight?.parameter === paramName && r.nodeIndex !== undefined && activeHighlight.nodeIndex === r.nodeIndex) {
      return true;
    }
    if (activeReaders?.parameter === paramName) {
      if (r.nodeIndex !== undefined && activeReaders.nodeIndices.includes(r.nodeIndex)) return true;
      if (r.instanceId && activeReaders.instanceIds.includes(r.instanceId)) return true;
      if (r.bodyKey && activeReaders.bodyKeys.includes(r.bodyKey)) return true;
    }
    return false;
  };

  const isAllHighlighted = (paramName: string, report: ParameterUsageReport): boolean => {
    if (activeReaders?.parameter !== paramName || !report.all.length) return false;
    const nodeMatch = report.affectedNodeIndices.every(i => activeReaders.nodeIndices.includes(i));
    const instMatch = report.affectedInstanceIds.every(id => activeReaders.instanceIds.includes(id));
    const hasTargets = report.affectedNodeIndices.length > 0 || report.affectedInstanceIds.length > 0;
    return hasTargets && nodeMatch && instMatch;
  };

  const triggerHighlightAll = (paramName: string, report: ParameterUsageReport) => {
    setActiveParam(paramName);
    const readersState: HighlightedParameterReaders = {
      parameter: paramName,
      nodeIndices: report.affectedNodeIndices,
      instanceIds: report.affectedInstanceIds,
      bodyKeys: report.affectedBodyKeys,
    };
    setLocalReaders(readersState);
    if (report.affectedNodeIndices.length) {
      setLocalHighlight({ parameter: paramName, nodeIndex: report.affectedNodeIndices[0] });
    }
    if (onSelectAllUsages) {
      onSelectAllUsages(report);
      return;
    }
    const firstSelectable = report.all.find(r => r.nodeIndex !== undefined || r.instanceId !== undefined || r.bodyKey !== undefined);
    if (firstSelectable) onSelectUsage?.(firstSelectable, paramName);
  };

  const triggerSelectReader = (paramName: string, r: ParameterReader) => {
    setActiveParam(paramName);
    if (r.kind === 'parameter') {
      setLocalReaders(null);
      setLocalHighlight(null);
      setActiveParam(r.name);
      setExpanded(e => ({ ...e, [r.name]: true }));
      return;
    }
    if (r.nodeIndex !== undefined) {
      setLocalHighlight({ parameter: paramName, nodeIndex: r.nodeIndex });
    }
    const bodyKeys = r.affectedBodyKeys?.length ? r.affectedBodyKeys : (r.bodyKey ? [r.bodyKey] : []);
    const instanceIds = r.affectedInstanceIds?.length ? r.affectedInstanceIds : (r.instanceId ? [r.instanceId] : []);
    setLocalReaders({
      parameter: paramName,
      nodeIndices: r.nodeIndex !== undefined ? [r.nodeIndex] : [],
      instanceIds,
      bodyKeys,
    });
    onSelectUsage?.(r, paramName);
  };

  const renderReaderChip = (paramName: string, r: ParameterReader) => {
    const highlighted = isReaderHighlighted(paramName, r);
    const detail = r.direct
      ? (r.expression ? `= ${r.expression}` : r.fields.join(', '))
      : `via ${r.via.join(' → ')} · ${r.expression ? `= ${r.expression}` : r.fields.join(', ')}`;
    return (
      <button
        key={`${paramName}:${r.id}`}
        type="button"
        aria-pressed={highlighted}
        data-reader-scope={r.direct ? 'direct' : 'transitive'}
        data-reader-kind={r.kind}
        className={'param-used-chip' + (highlighted ? ' is-highlighted' : '')}
        title={`Select & highlight ${r.label} (${detail})`}
        onClick={() => triggerSelectReader(paramName, r)}
      >
        <span className="param-used-chip-main">
          <span className={'param-scope-tag ' + (r.direct ? 'direct' : 'transitive')}>{r.direct ? 'Direct' : 'Transitive'}</span>
          <span className="param-kind-tag">{readerKindTag(r.kind)}</span>
          <span className="param-reader-label truncate">{r.label}</span>
        </span>
        <span className="param-used-chip-detail mono truncate">{detail}</span>
      </button>
    );
  };

  const renderUsedBy = (paramName: string, report: ParameterUsageReport, openByDefault: boolean) => {
    const isExpanded = expanded[paramName] ?? (openByDefault && report.all.length > 0);
    if (!isExpanded || !report.all.length) return null;
    const allSelected = isAllHighlighted(paramName, report);
    const hasTreeTargets = report.affectedNodeIndices.length > 0 || report.affectedInstanceIds.length > 0 || report.affectedBodyKeys.length > 0;
    return (
      <div className="param-used-by" role="group" aria-label={`Used by references for ${paramName}`}>
        <div className="param-used-by-header">
          <div className="param-used-by-title">
            Used by · {report.direct.length} direct{report.transitive.length > 0 ? ` · ${report.transitive.length} transitive` : ''}
            {report.hasCycle ? ' · cycle!' : ''}
          </div>
          {hasTreeTargets && (
            <button
              type="button"
              className={'param-select-all-btn' + (allSelected ? ' is-active' : '')}
              aria-label={`Highlight all readers of ${paramName}`}
              aria-pressed={allSelected}
              title={`Select and highlight all ${report.all.length} readers in Tree and Viewport`}
              onClick={() => triggerHighlightAll(paramName, report)}
            >
              Highlight all
            </button>
          )}
        </div>
        <div className="param-used-by-list">
          {report.direct.map(r => renderReaderChip(paramName, r))}
          {report.transitive.map(r => renderReaderChip(paramName, r))}
        </div>
      </div>
    );
  };

  // The configuration the values match now, if any.
  const current = Object.entries(configs).find(
    ([, vs]) => Object.keys(params).every(k => vs[k] === params[k]) && Object.keys(vs).every(k => k in params),
  )?.[0];
  const row = 'flex items-center gap-1 py-0.5';
  const hasAny = Object.keys(params).length > 0 || drivenEntries.length > 0;

  const visibleParams = filterQuery.trim()
    ? Object.entries(params).filter(([name]) => matchByName.has(name))
    : Object.entries(params);
  const visibleDriven = filterQuery.trim()
    ? drivenEntries.filter(entry => matchByName.has(entry.name))
    : drivenEntries;

  return (
    <aside className="card props" aria-label="Parameters panel">
      <div className="card-title">
        <span className="cad-scope-row">
          PARAMETERS <InfoTip title="Using parameters" desc="Bind any feature field via ƒ in the feature editor, or reference parameters inside formulas." auditId="parameters-usage-help" />
        </span>
        <ToolIconButton size="tiny" aria-label="Close parameters" onClick={onClose}>
          <Icon name="close" small />
        </ToolIconButton>
      </div>

      {hasAny && (
        <div className="param-controls">
          <div className="param-filter-row">
            <Input
              className="min-w-0 flex-1 param-filter-input"
              aria-label="Filter parameters"
              placeholder="Filter name or expression…"
              value={filterQuery}
              onChange={e => setFilterQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Escape' && filterQuery) {
                  setFilterQuery('');
                  e.preventDefault();
                }
                e.stopPropagation();
              }}
            />
            {filterQuery && (
              <Button variant="ghost" size="xs" aria-label="Clear parameter filter" onClick={() => setFilterQuery('')}>
                <Icon name="close" small />
              </Button>
            )}
          </div>
          <div className="param-controls-toggles">
            <label className="param-batch-toggle">
              <input
                type="checkbox"
                aria-label="Apply all edits together"
                checked={batchMode}
                onChange={e => {
                  const next = e.currentTarget.checked;
                  setBatchMode(next);
                  if (!next) discardBatch();
                }}
              />
              <span>Batch</span>
            </label>
            <label className="param-batch-toggle">
              <input
                type="checkbox"
                aria-label="Show inline sliders"
                checked={showSliders}
                onChange={e => setShowSliders(e.currentTarget.checked)}
              />
              <span>Sliders</span>
            </label>
            {onToggleEditDiff && (
              <label className="param-batch-toggle" title="Highlight added (green) and removed (red) 3D material after edits">
                <input
                  type="checkbox"
                  aria-label="Show 3D change diff"
                  checked={showEditDiff !== false}
                  onChange={e => onToggleEditDiff(e.currentTarget.checked)}
                />
                <span>3D Diff</span>
              </label>
            )}
            {modifiedParamNames.length > 0 && (
              <button
                type="button"
                className="param-reset-all-btn"
                aria-label="Reset all parameters"
                title="Reset all modified parameters to initial values"
                onClick={resetAllParameters}
              >
                Reset
              </button>
            )}
          </div>
          {batchMode && (
            <div className="param-batch-bar" role="region" aria-label="Batch parameter edits">
              <span className="muted small">
                {pendingCount > 0 ? `${pendingCount} pending edit${pendingCount === 1 ? '' : 's'}` : 'Edit values, then Apply'}
              </span>
              <div className="param-batch-actions">
                <Button variant="ghost" size="xs" aria-label="Discard parameter edits" disabled={pendingCount === 0} onClick={discardBatch}>
                  Discard
                </Button>
                <Button size="xs" aria-label="Apply all parameter edits" disabled={pendingCount === 0} onClick={applyBatch}>
                  Apply edits
                </Button>
              </div>
            </div>
          )}
          {batchError && <div className="param-expr-error" role="alert">{batchError}</div>}
        </div>
      )}

      {!hasAny && <div className="empty" {...cadContractAttrs({ status: 'empty' })}>No parameters yet.</div>}
      {hasAny && visibleParams.length === 0 && visibleDriven.length === 0 && (
        <div className="empty">No matching parameters.</div>
      )}

      {visibleParams.map(([name, value]) => {
        const report = usedBy[name] ?? findParameterUsages(doc, name);
        const totalUses = report.all.length;
        const isSelected = activeParam === name;
        const isOpen = expanded[name] ?? (isSelected && totalUses > 0);
        const storedExpr = exprs[name];
        const stagedExpr = exprDraft[name];
        const effectiveExpr = stagedExpr !== undefined ? stagedExpr : storedExpr;
        const showExprInput = !!editingExpr[name];
        const matchInfo = filterQuery.trim() ? matchByName.get(name) : undefined;
        const isDirtyValue = batchMode && draft[name] !== undefined && draft[name] !== String(value);
        const isDirtyExpr = batchMode && stagedExpr !== undefined && normalizeFormulaInput(stagedExpr ?? '') !== (storedExpr ?? null);
        const unit = parameterUnit(name);
        const liveSliderValue = sliderDrafts[name] ?? (draft[name] !== undefined && Number.isFinite(Number(draft[name])) ? Number(draft[name]) : value);
        const bounds = lockedBounds[name] ?? sliderBoundsForParameter(name, value);
        const sliderMin = Math.min(bounds.min, liveSliderValue);
        const sliderMax = Math.max(bounds.max, liveSliderValue);
        const canSlide = showSliders && !effectiveExpr && !showExprInput && Number.isFinite(value);
        const deltaBadge = !effectiveExpr ? formatParameterDelta(liveSliderValue, initialSnapshot[name], unit) : null;

        return (
          <div key={name} className={'param-entry' + (isSelected ? ' is-selected' : '') + (isDirtyValue || isDirtyExpr ? ' is-pending' : '')}>
            <div className={row}>
              <Input
                className="min-w-0 flex-1 mono"
                aria-label={`Name of ${name}`}
                title={name}
                defaultValue={name}
                key={'n' + name}
                onFocus={() => setActiveParam(name)}
                onBlur={e => { if (!rename(name, e.currentTarget.value)) e.currentTarget.value = name; }}
                onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); e.stopPropagation(); }}
              />
              <div className="param-val-wrap">
                <Input
                  type="number"
                  step="any"
                  className="w-[62px] shrink-0 text-right"
                  aria-label={`Value of ${name}`}
                  value={sliderDrafts[name] !== undefined ? String(Number(sliderDrafts[name].toFixed(2))) : (draft[name] ?? String(value))}
                  onChange={e => setDraft(d => ({ ...d, [name]: e.target.value }))}
                  onFocus={() => setActiveParam(name)}
                  onBlur={() => {
                    if (batchMode) return;
                    if (draft[name] !== undefined) {
                      commitSingleValue(name, draft[name]);
                      setDraft(d => without(d, name));
                    }
                  }}
                  onKeyDown={e => {
                    if (isExpressionTriggerKey(e.key)) {
                      e.preventDefault();
                      const base = exprs[name] ?? (e.key === '=' ? '' : `${draft[name] ?? String(value)}${e.key}`);
                      openFormulaEditor(name, base);
                      e.stopPropagation();
                      return;
                    }
                    if (e.key === 'Enter') {
                      if (batchMode) applyBatch();
                      else e.currentTarget.blur();
                    }
                    e.stopPropagation();
                  }}
                />
                {unit && (
                  <span className="param-unit mono" aria-label={`Unit for ${name}`}>{unit}</span>
                )}
              </div>
            </div>
            {canSlide && (
              <div className="param-inline-slider-row">
                <input
                  type="range"
                  className="param-inline-slider"
                  aria-label={`Slide ${name}`}
                  min={sliderMin}
                  max={sliderMax}
                  step={bounds.step}
                  value={liveSliderValue}
                  onPointerDown={() => {
                    setActiveParam(name);
                    draggingNameRef.current = name;
                  }}
                  onChange={e => {
                    const nextVal = Number(e.currentTarget.value);
                    if (!Number.isFinite(nextVal)) return;
                    setSliderDrafts(d => ({ ...d, [name]: nextVal }));
                    if (draggingNameRef.current !== name) {
                      flushSliderCommit(name, nextVal);
                    }
                  }}
                  onPointerUp={e => {
                    draggingNameRef.current = null;
                    const nextVal = Number(e.currentTarget.value);
                    if (Number.isFinite(nextVal)) flushSliderCommit(name, nextVal);
                  }}
                  onPointerCancel={() => {
                    draggingNameRef.current = null;
                  }}
                  onBlur={e => {
                    if (draggingNameRef.current === name) {
                      draggingNameRef.current = null;
                      const nextVal = Number(e.currentTarget.value);
                      if (Number.isFinite(nextVal)) flushSliderCommit(name, nextVal);
                    }
                  }}
                  onKeyDown={e => e.stopPropagation()}
                />
                <span className="param-inline-bounds mono">
                  {Number(sliderMin.toFixed(1))}–{Number(sliderMax.toFixed(1))}
                </span>
              </div>
            )}
            <div className="flex items-center justify-between gap-1 pb-0.5">
              <div className="param-delta-slot">
                {deltaBadge && (
                  <>
                    <span
                      className={'param-delta-badge mono ' + (deltaBadge.sign === 'add' ? 'is-add' : 'is-remove')}
                      aria-label={`Change for ${name}: ${deltaBadge.text}`}
                    >
                      {deltaBadge.text}
                    </span>
                    <button
                      type="button"
                      className="param-reset-btn"
                      aria-label={`Reset ${name}`}
                      title={`Reset ${name} to ${Number((initialSnapshot[name] ?? value).toFixed(2))}${unit ? ` ${unit}` : ''}`}
                      onClick={() => resetSingleParameter(name)}
                    >
                      <Icon name="undo" small />
                    </button>
                  </>
                )}
              </div>
              <div className="flex items-center justify-end gap-1">
              <button
                type="button"
                className={'param-fx-btn' + (effectiveExpr || showExprInput ? ' has-expr' : '')}
                aria-label={`Edit formula for ${name}`}
                aria-pressed={showExprInput}
                title={effectiveExpr ? `Formula: = ${effectiveExpr}` : `Set formula for ${name}`}
                onClick={() => {
                  if (showExprInput) setEditingExpr(s => without(s, name));
                  else openFormulaEditor(name);
                }}
              >
                ƒ=
              </button>
              <button
                type="button"
                className={'param-uses-btn' + (isOpen ? ' is-open' : '')}
                aria-label={`Used by references for ${name}`}
                aria-expanded={totalUses > 0 ? isOpen : undefined}
                disabled={totalUses === 0}
                title={totalUses ? `${report.direct.length} direct, ${report.transitive.length} transitive reader${totalUses > 1 ? 's' : ''}` : 'No references'}
                onClick={() => {
                  setActiveParam(name);
                  setExpanded(e => ({ ...e, [name]: !isOpen }));
                }}
              >
                {totalUses}×
              </button>
              {activeExprEditorId && (
                <button
                  type="button"
                  className="chip param-ref-chip"
                  data-dim-ref-source={`param:${name}`}
                  aria-label={`Insert parameter ${name}`}
                  title={`Click to insert "${name}" at caret`}
                  onMouseDown={e => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onClick={e => {
                    e.preventDefault();
                    e.stopPropagation();
                    const deps = effectiveExpr ? [name, ...expressionParameterNames(effectiveExpr)] : [name];
                    tryInsertDimensionReference({
                      sourceId: `param:${name}`,
                      symbol: name,
                      value,
                      unitKind: 'neutral',
                      dependsOnParameters: deps,
                    });
                  }}
                >
                  +{name}
                </button>
              )}
              <Button variant="ghost" size="xs" aria-label={`Delete ${name}`} data-tip="Delete" data-tip-desc="Its uses keep its value as a number" onClick={() => remove(name)}>
                <Icon name="close" small />
              </Button>
              </div>
            </div>

            {(effectiveExpr || (matchInfo?.matchedByExpression && !matchInfo.matchedByName)) && !showExprInput && (
              <div className="param-meta-row">
                {effectiveExpr && (
                  <button
                    type="button"
                    className="param-expr-pill mono"
                    title="Click to edit expression"
                    onClick={() => openFormulaEditor(name)}
                  >
                    = {effectiveExpr}
                  </button>
                )}
                {matchInfo?.matchedByExpression && !matchInfo.matchedByName && (
                  <span className="param-match-via">
                    via {matchInfo.matchedVia.join(', ') || 'expr'}
                  </span>
                )}
              </div>
            )}

            {showExprInput && (
              <div className="param-expr-row">
                <span className="mono muted">=</span>
                <Input
                  ref={el => { exprInputs.current[name] = el; }}
                  className="min-w-0 flex-1 mono param-expr-input"
                  aria-label={`Expression for ${name}`}
                  placeholder="e.g. W * 0.5"
                  value={stagedExpr !== undefined ? (stagedExpr ?? '') : (storedExpr ?? '')}
                  aria-invalid={formulaErrors[name] ? true : undefined}
                  onChange={e => {
                    setExprDraft(d => ({ ...d, [name]: e.target.value }));
                    if (formulaErrors[name]) setFormulaErrors(errs => without(errs, name));
                    if (batchError) setBatchError(null);
                  }}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      if (batchMode) applyBatch();
                      else commitSingleFormula(name, e.currentTarget.value);
                    } else if (e.key === 'Escape') {
                      setEditingExpr(s => without(s, name));
                      setFormulaErrors(errs => without(errs, name));
                      if (!batchMode) setExprDraft(d => without(d, name));
                    }
                    e.stopPropagation();
                  }}
                />
                {!batchMode && (
                  <Button
                    variant="ghost"
                    size="xs"
                    aria-label={`Save formula for ${name}`}
                    onClick={() => commitSingleFormula(name, exprDraft[name] ?? storedExpr ?? '')}
                  >
                    Set
                  </Button>
                )}
                {(storedExpr || stagedExpr) && (
                  <Button
                    variant="ghost"
                    size="xs"
                    aria-label={`Clear formula for ${name}`}
                    title="Convert to plain number"
                    onClick={() => {
                      if (batchMode) {
                        setExprDraft(d => ({ ...d, [name]: null }));
                        setEditingExpr(s => without(s, name));
                      } else {
                        commitSingleFormula(name, '');
                      }
                    }}
                  >
                    <Icon name="close" small />
                  </Button>
                )}
              </div>
            )}
            {showExprInput && formulaErrors[name] && (
              <div className="param-expr-error" role="alert">{formulaErrors[name]}</div>
            )}

            {renderUsedBy(name, report, isSelected)}
          </div>
        );
      })}

      {visibleDriven.length > 0 && (
        <>
          <div className="card-title" style={{ marginTop: 10 }}>DRIVEN DIMENSIONS</div>
          {visibleDriven.map(entry => {
            const val = evaluatedDriven.values[entry.name];
            const err = evaluatedDriven.unresolved[entry.name];
            const report = usedBy[entry.name] ?? findParameterUsages(doc, entry.name);
            const totalUses = report.all.length;
            const isSelected = activeParam === entry.name;
            const isOpen = expanded[entry.name] ?? (isSelected || totalUses > 0);
            return (
              <div key={`driven:${entry.name}`} className={'param-entry is-driven' + (isSelected ? ' is-selected' : '')}>
                <div className={row}>
                  <Input
                    className="min-w-0 flex-1 mono"
                    aria-label={`Name of ${entry.name}`}
                    defaultValue={entry.name}
                    key={'dn' + entry.name}
                    disabled={!onDrivenChange}
                    onFocus={() => setActiveParam(entry.name)}
                    onBlur={e => { if (!renameDriven(entry.name, e.currentTarget.value)) e.currentTarget.value = entry.name; }}
                    onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); e.stopPropagation(); }}
                  />
                  <span className="param-driven-val mono" aria-label={`Value of ${entry.name}`} title={err ?? entry.sourceSummary}>
                    {val !== undefined ? `${Number(val.toFixed(3))}` : '—'}
                  </span>
                  <span className="param-driven-badge" title={entry.sourceSummary}>Driven</span>
                  {activeExprEditorId && val !== undefined && Number.isFinite(val) && (
                    <button
                      type="button"
                      className="chip param-ref-chip"
                      data-dim-ref-source={`param:${entry.name}`}
                      aria-label={`Insert parameter ${entry.name}`}
                      title={`Click to insert driven dimension "${entry.name}" at caret`}
                      onMouseDown={e => {
                        e.preventDefault();
                        e.stopPropagation();
                      }}
                      onClick={e => {
                        e.preventDefault();
                        e.stopPropagation();
                        tryInsertDimensionReference({
                          sourceId: `param:${entry.name}`,
                          symbol: entry.name,
                          value: val,
                          unitKind: 'neutral',
                          dependsOnParameters: [entry.name],
                        });
                      }}
                    >
                      +{entry.name}
                    </button>
                  )}
                  <button
                    type="button"
                    className={'param-uses-btn' + (isOpen ? ' is-open' : '')}
                    aria-label={`Used by references for ${entry.name}`}
                    aria-expanded={totalUses > 0 ? isOpen : undefined}
                    disabled={totalUses === 0}
                    title={totalUses ? `${report.direct.length} direct, ${report.transitive.length} transitive reader${totalUses > 1 ? 's' : ''}` : 'No features using it'}
                    onClick={() => {
                      setActiveParam(entry.name);
                      setExpanded(e => ({ ...e, [entry.name]: !isOpen }));
                    }}
                  >
                    {totalUses}×
                  </button>
                  {onDrivenChange && (
                    <Button variant="ghost" size="xs" aria-label={`Delete ${entry.name}`} data-tip="Delete" data-tip-desc="Removes driven link; downstream uses keep its value" onClick={() => removeDriven(entry.name)}>
                      <Icon name="close" small />
                    </Button>
                  )}
                </div>
                <div className="muted small truncate" title={entry.sourceSummary}>{entry.sourceSummary}{err ? ` · ${err}` : ''}</div>
                {renderUsedBy(entry.name, report, true)}
              </div>
            );
          })}
        </>
      )}

      <div className={row}>
        <Input
          className="min-w-0 flex-1"
          ref={nameInput}
          aria-invalid={addError?.field === 'name'}
          aria-describedby={addError?.field === 'name' ? addErrorId : undefined}
          aria-label="New parameter name"
          placeholder="Name"
          value={adding.name}
          onChange={e => { setAddError(null); setAdding(a => ({ ...a, name: e.target.value })); }}
          onKeyDown={e => { if (e.key === 'Enter') add(); e.stopPropagation(); }}
        />
        <Input
          type="number"
          step="any"
          className="w-20 text-right"
          ref={valueInput}
          aria-invalid={addError?.field === 'value'}
          aria-describedby={addError?.field === 'value' ? addErrorId : undefined}
          aria-label="New parameter value"
          value={adding.value}
          onChange={e => { setAddError(null); setAdding(a => ({ ...a, value: e.target.value })); }}
          onKeyDown={e => { if (e.key === 'Enter') add(); e.stopPropagation(); }}
        />
        <Button aria-label="Add parameter" onClick={add}>Add</Button>
      </div>
      {addError && <p id={addErrorId} role="status" className="warn small">{addError.message}</p>}

      {Object.keys(params).length > 0 && (
        <>
          <div className="card-title" style={{ marginTop: 10 }}>CONFIGURATIONS</div>
          {Object.keys(configs).map(c => (
            <div key={c} className={row}>
              <span className={'min-w-0 flex-1 truncate' + (c === current ? ' accent' : '')} title={c}>
                {c}{c === current ? ' · now' : ''}
              </span>
              <Button
                variant="ghost"
                aria-label={`Apply ${c}`}
                onClick={() => set({ parameters: { ...params, ...Object.fromEntries(Object.entries(configs[c]).filter(([k]) => k in params)) } })}
              >
                Apply
              </Button>
              <Button variant="ghost" size="xs" aria-label={`Delete configuration ${c}`} onClick={() => { set({ configurations: without(configs, c) }); }}>
                <Icon name="close" small />
              </Button>
            </div>
          ))}
          <div className={row}>
            <Input className="min-w-0 flex-1" aria-label="Configuration name" placeholder="Save these values as…" value={configName} onChange={e => setConfigName(e.target.value)} onKeyDown={e => e.stopPropagation()} />
            <Button aria-label="Save configuration" disabled={!configName.trim()} onClick={() => { set({ configurations: { ...configs, [configName.trim()]: { ...params } } }); setConfigName(''); }}>
              Save
            </Button>
          </div>
        </>
      )}
    </aside>
  );
}
