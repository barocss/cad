import { useState } from 'react';
import {
  autoRepairGraphDfm,
  synthesizeParametricGraph,
  type CopilotDfmViolation,
  type CopilotFeatureGraph,
} from '@barocss/cad';
import {
  COPILOT_PROMPT_PRESETS,
  compileCopilotGraphToStudioDoc,
} from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';

export interface LocalParametricCopilotPaneProps {
  onCommit(doc: StudioDoc): void;
}

interface ActiveCopilotState {
  readonly prompt: string;
  readonly graph: CopilotFeatureGraph;
  readonly violations: readonly CopilotDfmViolation[];
  readonly appliedFixes: readonly string[];
  readonly dagSvg: string;
  readonly validBrep: boolean;
  readonly volumeCM3: number;
  readonly holeCount: number;
  readonly highlightedParam: string;
}

function sliderRange(name: string, val: number): { min: number; max: number; step: number } {
  const lower = name.toLowerCase();
  if (lower.includes('wall') || lower.includes('thick') || lower.includes('fillet')) {
    return { min: 0.5, max: Math.max(12, Math.round(val * 3)), step: 0.2 };
  }
  if (lower.includes('hole') || lower.includes('bore')) {
    return { min: 1, max: Math.max(40, Math.round(val * 2.5)), step: 0.5 };
  }
  return { min: Math.max(8, Math.round(val * 0.4)), max: Math.max(160, Math.round(val * 2.2)), step: 1 };
}

/**
 * Zero-latency local Parametric CAD Copilot embedded directly in ChatPanel:
 * parses Korean & English mechanical design prompts into watertight 3D B-Rep solids,
 * exposes live interactive parameter sliders, runs instant DFM checks, and auto-repairs
 * manufacturability issues with one click ($0, works 100% offline/locally).
 */
export function LocalParametricCopilotPane({ onCommit }: LocalParametricCopilotPaneProps) {
  const [prompt, setPrompt] = useState<string>(COPILOT_PROMPT_PRESETS[0].prompt);
  const [state, setState] = useState<ActiveCopilotState | null>(null);

  const applyGraph = (
    nextPrompt: string,
    graph: CopilotFeatureGraph,
    highlightedParam = 'W',
    appliedFixes: readonly string[] = [],
    repairedFeatureIds: readonly string[] = [],
  ) => {
    const compiled = compileCopilotGraphToStudioDoc(graph, {
      highlightedParam,
      repairedFeatureIds,
    });
    const volMM3 = compiled.volumeMM3;
    setState({
      prompt: nextPrompt,
      graph,
      violations: compiled.violations,
      appliedFixes,
      dagSvg: compiled.dagSvg,
      validBrep: compiled.compilation.check.valid,
      volumeCM3: Math.round((volMM3 / 1000) * 10) / 10,
      holeCount: compiled.compilation.holeCountBuilt,
      highlightedParam,
    });
    onCommit(compiled.doc);
  };

  const generateFromPrompt = (rawPrompt: string) => {
    const trimmed = rawPrompt.trim();
    if (!trimmed) return;
    setPrompt(trimmed);
    const graph = synthesizeParametricGraph(trimmed);
    applyGraph(trimmed, graph, graph.parameters[0]?.name ?? 'W');
  };

  const updateParam = (paramName: string, nextVal: number) => {
    if (!state) return;
    const nextGraph: CopilotFeatureGraph = {
      ...state.graph,
      parameters: state.graph.parameters.map(p =>
        p.name === paramName ? { ...p, valueMM: nextVal } : p,
      ),
    };
    applyGraph(state.prompt, nextGraph, paramName, state.appliedFixes);
  };

  const runDfmAutoRepair = () => {
    if (!state) return;
    const repair = autoRepairGraphDfm(state.graph);
    applyGraph(
      state.prompt,
      repair.repairedGraph,
      state.highlightedParam,
      repair.appliedFixes,
      repair.violationsBefore.map(v => v.featureId),
    );
  };

  const svgUri = state
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(state.dagSvg)}`
    : null;

  return (
    <div
      data-local-parametric-copilot="true"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        padding: '8px 10px',
        overflowY: 'auto',
        flex: 1,
      }}
    >
      <div style={{ fontSize: 11, color: 'var(--muted-foreground, #94a3b8)', lineHeight: 1.4 }}>
        Instant Local Parametric Engine (EN / KO · 0 ms · Offline-Ready). Describe a mechanical part to generate a live watertight 3D B-Rep.
      </div>

      {/* Quick engineering prompt chips */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        {COPILOT_PROMPT_PRESETS.map(p => (
          <Button
            key={p.id}
            type="button"
            size="xs"
            variant={prompt === p.prompt ? 'secondary' : 'outline'}
            onClick={() => generateFromPrompt(p.prompt)}
          >
            {p.label}
          </Button>
        ))}
      </div>

      {/* Natural language prompt box */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <textarea
          aria-label="Parametric CAD prompt"
          rows={3}
          value={prompt}
          onChange={e => setPrompt(e.target.value)}
          onKeyDown={e => {
            e.stopPropagation();
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              generateFromPrompt(prompt);
            }
          }}
          placeholder="e.g. M6 볼트 4개 플랜지, 608 베어링 시트 Ø22 mm CNC 알루미늄"
          style={{
            width: '100%',
            padding: '6px 8px',
            borderRadius: 6,
            fontSize: 12,
            background: 'rgba(255,255,255,0.04)',
            border: '1px solid var(--border-subtle, rgba(255,255,255,0.14))',
            color: 'inherit',
            resize: 'vertical',
          }}
        />
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Button
            type="button"
            size="xs"
            variant={state && state.violations.length > 0 ? 'outline' : 'default'}
            onClick={() => generateFromPrompt(prompt)}
          >
            Generate Live 3D B-Rep
          </Button>
          {state && state.violations.length > 0 && (
            <Button
              type="button"
              size="xs"
              variant="default"
              onClick={runDfmAutoRepair}
            >
              Auto-Repair DFM ({state.violations.length}) &amp; Rebuild
            </Button>
          )}
        </div>
      </div>

      {state && (
        <>
          {/* Summary readout */}
          <div
            style={{
              padding: 8,
              borderRadius: 6,
              background: 'rgba(255,255,255,0.03)',
              border: '1px solid var(--border-subtle, rgba(255,255,255,0.1))',
              fontSize: 11,
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
            }}
          >
            <div>
              <strong>{state.graph.family.toUpperCase()}</strong> · {state.graph.process.toUpperCase()} ·{' '}
              {state.graph.material.toUpperCase()}
              {state.graph.standardLibraryRef ? ` · ${state.graph.standardLibraryRef}` : ''}
            </div>
            <div style={{ color: state.validBrep ? '#34d399' : '#f87171' }}>
              {state.validBrep ? 'Watertight B-Rep Valid' : 'Invalid B-Rep'} · {state.volumeCM3} cm³ ·{' '}
              {state.holeCount} holes
            </div>
            {state.violations.length > 0 ? (
              <div style={{ color: '#fbbf24' }}>
                DFM Alerts ({state.violations.length}):{' '}
                {state.violations.map(v => `${v.rule} (${v.measured.toFixed(1)} < ${v.limit.toFixed(1)})`).join(' · ')}
              </div>
            ) : (
              <div style={{ color: '#34d399' }}>
                DFM Pass: 0 violations{state.appliedFixes.length > 0 ? ` (${state.appliedFixes.length} auto-repaired)` : ''}
              </div>
            )}
          </div>

          {/* Live Interactive Parameter Sliders */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              padding: 8,
              borderRadius: 6,
              background: 'rgba(255,255,255,0.025)',
              border: '1px solid var(--border-subtle, rgba(255,255,255,0.09))',
            }}
          >
            <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: '0.06em', opacity: 0.7 }}>
              LIVE PARAMETERS (DRAG TO REBUILD 3D)
            </div>
            {state.graph.parameters.map(p => {
              const range = sliderRange(p.name, p.valueMM);
              return (
                <label
                  key={p.name}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '64px 1fr 48px',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 11,
                  }}
                >
                  <span style={{ fontFamily: 'ui-monospace, monospace' }}>{p.name}</span>
                  <input
                    type="range"
                    aria-label={`Parameter ${p.name}`}
                    min={range.min}
                    max={range.max}
                    step={range.step}
                    value={p.valueMM}
                    onChange={e => updateParam(p.name, Number(e.target.value))}
                  />
                  <span style={{ textAlign: 'right', fontFamily: 'ui-monospace, monospace' }}>
                    {p.valueMM.toFixed(1)} mm
                  </span>
                </label>
              );
            })}
          </div>

          {/* Feature DAG SVG Preview */}
          {svgUri && (
            <div
              style={{
                borderRadius: 6,
                overflow: 'hidden',
                border: '1px solid var(--border-subtle, rgba(255,255,255,0.1))',
              }}
            >
              <img
                src={svgUri}
                alt="Live Parametric Feature DAG"
                style={{ width: '100%', height: 'auto', display: 'block' }}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}
