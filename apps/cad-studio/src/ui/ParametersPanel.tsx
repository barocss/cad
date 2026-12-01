// The part's named parameters (H1 = 20 …) and their sets (configurations): each value editable, renamed
// everywhere it is used, deleted with its uses keeping its value; a configuration is a saved set of
// values, applied in one step. Feature values are bound to a parameter in the feature editor (ƒ). O16: its contents on
// shadcn's Input and Button.
import { useId, useRef, useState } from 'react';
import { newParameterInput, type NewParameterInput } from './newParameterInput';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import {
  evaluateDrivenDimensionsFromBodies,
  type DrivenBodyInput,
  type DrivenDimensionEntry,
} from '@barocss/cad-model/engine/drivenDimensions';
import {
  addParameters,
  parameterUsages,
  parameterUses,
  removeDrivenDimension,
  removeParameter,
  renameDrivenDimension,
  renameParameter as renamedDoc,
  withParameters,
  type ParameterUsage,
} from '@barocss/cad-model/engine/parameters';
import { resolveSketchDims } from '@barocss/cad-model/sketch/reopen';
import { Icon } from './atoms';
import { InfoTip } from './InfoTip';
import { cadContractAttrs } from './cadContract';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const without = <T,>(o: Record<string, T>, key: string): Record<string, T> => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

/** (The parameters' functions are cad-model's core, engine/parameters.ts, O21: the agent's features.parameters calls them too.) */
export { parameterUses, referencesRenamed as renameParameter } from '@barocss/cad-model/engine/parameters';

export function ParametersPanel({
  doc,
  onChange,
  onError,
  onClose,
  bodies,
  drivenValues,
  selectedParameter,
  onSelectParameter,
  highlightedUsage,
  onSelectUsage,
  onDrivenChange,
}: {
  doc: StudioDoc;
  onChange(next: Pick<StudioDoc, 'parameters' | 'nodes' | 'configurations'>): void;
  onError(message: string): void;
  onClose(): void;
  bodies?: readonly DrivenBodyInput[];
  drivenValues?: Readonly<Record<string, number>>;
  selectedParameter?: string | null;
  onSelectParameter?(name: string | null): void;
  highlightedUsage?: { parameter: string; nodeIndex: number } | null;
  onSelectUsage?(usage: ParameterUsage, parameterName: string): void;
  onDrivenChange?(next: Pick<StudioDoc, 'drivenDimensions' | 'nodes'>): void;
}) {
  const params = doc.parameters, configs = doc.configurations ?? {};
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState({ name: '', value: '10' });
  const [configName, setConfigName] = useState('');
  const [addError, setAddError] = useState<Extract<NewParameterInput, { ok: false }> | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [localSelected, setLocalSelected] = useState<string | null>(null);
  const [localHighlight, setLocalHighlight] = useState<{ parameter: string; nodeIndex: number } | null>(null);
  const addErrorId = useId(), nameInput = useRef<HTMLInputElement>(null), valueInput = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<Pick<StudioDoc, 'parameters' | 'nodes' | 'configurations'>>) => onChange({ parameters: params, nodes: doc.nodes, configurations: doc.configurations, ...patch });

  const evaluatedDriven = drivenValues
    ? { ...evaluateDrivenDimensionsFromBodies(doc, bodies ?? [], resolveSketchDims), values: drivenValues }
    : evaluateDrivenDimensionsFromBodies(doc, bodies ?? [], resolveSketchDims);
  const drivenEntries: readonly DrivenDimensionEntry[] = evaluatedDriven.entries;
  const activeParam = selectedParameter !== undefined ? selectedParameter : localSelected;
  const activeHighlight = highlightedUsage !== undefined ? highlightedUsage : localHighlight;
  const setActiveParam = (name: string | null) => {
    setLocalSelected(name);
    onSelectParameter?.(name);
  };

  const setValue = (name: string, text: string) => {
    const v = Number(text); if (text.trim() === '' || !Number.isFinite(v)) { onError(`${name} takes a number.`); return; }
    if (v !== params[name]) set({ parameters: withParameters(doc, { [name]: v }).parameters });
  };
  const rename = (from: string, to: string) => {
    to = to.trim();
    if (to === from) return false;
    try {
      const next = renamedDoc(doc, from, to);
      set({ parameters: next.parameters, nodes: next.nodes, configurations: next.configurations });
      if (activeParam === from) setActiveParam(to);
      return true;
    } catch (error) {
      onError(error instanceof Error ? error.message.replace(/^\[\w+\] /, '') : String(error));
      return false;
    }
  };
  const remove = (name: string) => {
    try {
      const next = removeParameter(doc, name);
      set({ parameters: next.parameters, nodes: next.nodes });
      if (activeParam === name) setActiveParam(null);
    } catch (error) { onError(error instanceof Error ? error.message.replace(/^\[\w+\] /, '') : String(error)); }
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
      onError(error instanceof Error ? error.message.replace(/^\[\w+\] /, '') : String(error));
      return false;
    }
  };
  const removeDriven = (name: string) => {
    try {
      const val = evaluatedDriven.values[name];
      const next = removeDrivenDimension(doc, name, val);
      onDrivenChange?.({ drivenDimensions: next.drivenDimensions, nodes: next.nodes });
      if (activeParam === name) setActiveParam(null);
    } catch (error) { onError(error instanceof Error ? error.message.replace(/^\[\w+\] /, '') : String(error)); }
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
      setAdding({ name: '', value: adding.value });
    } catch (error) {
      setAddError({ ok: false, field: 'name', message: error instanceof Error ? error.message.replace(/^\[\w+\] /, '') : String(error) });
      nameInput.current?.focus();
    }
  };
  const renderUsedBy = (paramName: string, usages: readonly ParameterUsage[], openByDefault: boolean) => {
    const isExpanded = expanded[paramName] ?? (openByDefault && usages.length > 0);
    if (!isExpanded || !usages.length) return null;
    return (
      <div className="param-used-by" role="group" aria-label={`Used by references for ${paramName}`}>
        <div className="param-used-by-title">Used by</div>
        <div className="param-used-by-list">
          {usages.map(u => {
            const isHighlighted = activeHighlight?.parameter === paramName && activeHighlight.nodeIndex === u.nodeIndex;
            return (
              <button
                key={`${paramName}:${u.nodeIndex}`}
                type="button"
                aria-pressed={isHighlighted}
                className={'param-used-chip' + (isHighlighted ? ' is-highlighted' : '')}
                title={`Select & highlight ${u.label} (${u.fields.join(', ')})`}
                onClick={() => {
                  setActiveParam(paramName);
                  setLocalHighlight({ parameter: paramName, nodeIndex: u.nodeIndex });
                  onSelectUsage?.(u, paramName);
                }}
              >
                <span className="truncate">{u.label}</span>
                <span className="muted">{u.fields.join(', ')}</span>
              </button>
            );
          })}
        </div>
      </div>
    );
  };
  // The configuration the values match now, if any.
  const current = Object.entries(configs).find(([, vs]) => Object.keys(params).every(k => vs[k] === params[k]) && Object.keys(vs).every(k => k in params))?.[0];
  const row = 'flex items-center gap-1 py-0.5';
  const hasAny = Object.keys(params).length > 0 || drivenEntries.length > 0;
  return <aside className="card props" aria-label="Parameters panel">
    <div className="card-title"><span className="cad-scope-row">PARAMETERS <InfoTip title="Using parameters" desc="Bind any feature field via ƒ in the feature editor, then edit here." auditId="parameters-usage-help" /></span><button className="tool tiny" aria-label="Close parameters" onClick={onClose}><Icon name="close" small /></button></div>
    {!hasAny && <div className="empty" {...cadContractAttrs({ status: 'empty' })}>No parameters yet.</div>}
    {Object.entries(params).map(([name, value]) => {
      const usages = parameterUsages(doc, name);
      const isSelected = activeParam === name;
      const isOpen = expanded[name] ?? (isSelected && usages.length > 0);
      return (
        <div key={name} className={'param-entry' + (isSelected ? ' is-selected' : '')}>
          <div className={row}>
            <Input className="min-w-0 flex-1 mono" aria-label={`Name of ${name}`} defaultValue={name} key={'n' + name}
              onFocus={() => setActiveParam(name)}
              onBlur={e => { if (!rename(name, e.currentTarget.value)) e.currentTarget.value = name; }}
              onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); e.stopPropagation(); }} />
            <Input type="number" step="any" className="w-20 text-right" aria-label={`Value of ${name}`} value={draft[name] ?? String(value)} onChange={e => setDraft(d => ({ ...d, [name]: e.target.value }))}
              onFocus={() => setActiveParam(name)}
              onBlur={() => { if (draft[name] !== undefined) { setValue(name, draft[name]); setDraft(d => without(d, name)); } }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); e.stopPropagation(); }} />
            <button
              type="button"
              className={'param-uses-btn' + (isOpen ? ' is-open' : '')}
              aria-label={`Used by references for ${name}`}
              aria-expanded={usages.length > 0 ? isOpen : undefined}
              disabled={usages.length === 0}
              title={usages.length ? `Show ${usages.length} referencing feature${usages.length > 1 ? 's' : ''}` : 'No features using it'}
              onClick={() => {
                setActiveParam(name);
                setExpanded(e => ({ ...e, [name]: !isOpen }));
              }}
            >{usages.length}×</button>
            <Button variant="ghost" size="xs" aria-label={`Delete ${name}`} data-tip="Delete" data-tip-desc="Its uses keep its value as a number" onClick={() => remove(name)}><Icon name="close" small /></Button>
          </div>
          {renderUsedBy(name, usages, isSelected)}
        </div>
      );
    })}
    {drivenEntries.length > 0 && <>
      <div className="card-title" style={{ marginTop: 10 }}>DRIVEN DIMENSIONS</div>
      {drivenEntries.map(entry => {
        const val = evaluatedDriven.values[entry.name];
        const err = evaluatedDriven.unresolved[entry.name];
        const usages = parameterUsages(doc, entry.name);
        const isSelected = activeParam === entry.name;
        const isOpen = expanded[entry.name] ?? ((isSelected || usages.length > 0));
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
              <span
                className="param-driven-val mono"
                aria-label={`Value of ${entry.name}`}
                title={err ?? entry.sourceSummary}
              >
                {val !== undefined ? `${Number(val.toFixed(3))}` : '—'}
              </span>
              <span className="param-driven-badge" title={entry.sourceSummary}>Driven</span>
              <button
                type="button"
                className={'param-uses-btn' + (isOpen ? ' is-open' : '')}
                aria-label={`Used by references for ${entry.name}`}
                aria-expanded={usages.length > 0 ? isOpen : undefined}
                disabled={usages.length === 0}
                title={usages.length ? `Show ${usages.length} referencing feature${usages.length > 1 ? 's' : ''}` : 'No features using it'}
                onClick={() => {
                  setActiveParam(entry.name);
                  setExpanded(e => ({ ...e, [entry.name]: !isOpen }));
                }}
              >{usages.length}×</button>
              {onDrivenChange && (
                <Button variant="ghost" size="xs" aria-label={`Delete ${entry.name}`} data-tip="Delete" data-tip-desc="Removes driven link; downstream uses keep its value" onClick={() => removeDriven(entry.name)}><Icon name="close" small /></Button>
              )}
            </div>
            <div className="muted small truncate" title={entry.sourceSummary}>{entry.sourceSummary}{err ? ` · ${err}` : ''}</div>
            {renderUsedBy(entry.name, usages, true)}
          </div>
        );
      })}
    </>}
    <div className={row}>
      <Input className="min-w-0 flex-1" ref={nameInput} aria-invalid={addError?.field === 'name'} aria-describedby={addError?.field === 'name' ? addErrorId : undefined} aria-label="New parameter name" placeholder="Name" value={adding.name} onChange={e => { setAddError(null); setAdding(a => ({ ...a, name: e.target.value })); }} onKeyDown={e => { if (e.key === 'Enter') add(); e.stopPropagation(); }} />
      <Input type="number" step="any" className="w-20 text-right" ref={valueInput} aria-invalid={addError?.field === 'value'} aria-describedby={addError?.field === 'value' ? addErrorId : undefined} aria-label="New parameter value" value={adding.value} onChange={e => { setAddError(null); setAdding(a => ({ ...a, value: e.target.value })); }} onKeyDown={e => { if (e.key === 'Enter') add(); e.stopPropagation(); }} />
      <Button aria-label="Add parameter" onClick={add}>Add</Button>
    </div>
    {addError && <p id={addErrorId} role="status" className="warn small">{addError.message}</p>}
    {Object.keys(params).length > 0 && <>
      <div className="card-title" style={{ marginTop: 10 }}>CONFIGURATIONS</div>
      {Object.keys(configs).map(c => <div key={c} className={row}>
        <span className={'min-w-0 flex-1 truncate' + (c === current ? ' accent' : '')} title={c}>{c}{c === current ? ' · now' : ''}</span>
        <Button variant="ghost" aria-label={`Apply ${c}`} onClick={() => set({ parameters: { ...params, ...Object.fromEntries(Object.entries(configs[c]).filter(([k]) => k in params)) } })}>Apply</Button>
        <Button variant="ghost" size="xs" aria-label={`Delete configuration ${c}`} onClick={() => { set({ configurations: without(configs, c) }); }}><Icon name="close" small /></Button>
      </div>)}
      <div className={row}>
        <Input className="min-w-0 flex-1" aria-label="Configuration name" placeholder="Save these values as…" value={configName} onChange={e => setConfigName(e.target.value)} onKeyDown={e => e.stopPropagation()} />
        <Button aria-label="Save configuration" disabled={!configName.trim()} onClick={() => { set({ configurations: { ...configs, [configName.trim()]: { ...params } } }); setConfigName(''); }}>Save</Button>
      </div>
    </>}
  </aside>;
}
