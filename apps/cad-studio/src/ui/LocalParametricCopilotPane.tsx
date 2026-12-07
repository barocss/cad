import { useEffect, useRef, useState } from 'react';
import {
  autoRepairGraphDfm,
  synthesizeParametricGraph,
  type CopilotDfmViolation,
  type CopilotFeatureGraph,
} from '@barocss/cad';
import {
  COPILOT_PROMPT_PRESETS,
  applyCopilotFollowUpPrompt,
  compileCopilotGraphToStudioDoc,
  type CopilotFollowUpChange,
} from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';

export interface LocalParametricCopilotPaneProps {
  /** Live top-level document parameters from Studio so external Specs slider edits stay in bidirectional sync. */
  docParameters?: Readonly<Record<string, number>>;
  onCommit(doc: StudioDoc): void;
}

interface CopilotChatTurn {
  readonly id: number;
  readonly userText: string;
  readonly mode: 'generate' | 'follow-up' | 'dfm-repair' | 'restore';
  readonly graph: CopilotFeatureGraph;
  readonly violations: readonly CopilotDfmViolation[];
  readonly appliedFixes: readonly string[];
  readonly dagSvg: string;
  readonly validBrep: boolean;
  readonly volumeCM3: number;
  readonly holeCount: number;
  readonly highlightedParam: string;
  readonly changes?: readonly CopilotFollowUpChange[];
}

function visibleGraphParams(graph: CopilotFeatureGraph) {
  const isCircular = graph.features.some(f => f.kind === 'sketch' && f.params.profile === 'circle');
  return graph.parameters.filter(p => !(isCircular && p.name === 'D'));
}

function followUpSuggestionsFor(graph: CopilotFeatureGraph): readonly string[] {
  const names = new Set(graph.parameters.map(p => p.name));
  const out: string[] = [];
  if (names.has('H')) out.push('높이 +5mm');
  if (names.has('W')) out.push('전체 +10%');
  if (names.has('HOLE_DIA')) out.push('M8 볼트로 변경');
  if (names.has('WALL')) out.push('벽두께 3mm');
  if (names.has('BORE_DIA')) out.push('보어 28mm로 수정');
  return out.slice(0, 4);
}

/**
 * Conversational Local Parametric CAD Chat (Claude / Codex / Antigravity style):
 * - Scrollable multi-turn conversation thread (user bubbles + structured CAD assistant cards)
 * - Natural EN/KO incremental follow-up editing, 1-click DFM auto-repair, and per-turn Restore / Undo
 * - Unified with left Specs panel (no duplicate parameter sliders in chat)
 * - Bottom-pinned chat composer (Enter to send, Shift+Enter for newline)
 */
export function LocalParametricCopilotPane({ docParameters, onCommit }: LocalParametricCopilotPaneProps) {
  const [input, setInput] = useState('');
  const [turns, setTurns] = useState<readonly CopilotChatTurn[]>([]);
  const [activeTurnId, setActiveTurnId] = useState<number | null>(null);
  const [undoStack, setUndoStack] = useState<readonly CopilotChatTurn[]>([]);
  const [presetsOpen, setPresetsOpen] = useState(false);

  const nextIdRef = useRef(1);
  const committedGraphRef = useRef<CopilotFeatureGraph | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const activeTurn = turns.find(t => t.id === activeTurnId) ?? turns[turns.length - 1] ?? null;

  // Auto-scroll conversation log to the latest assistant turn.
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns.length]);

  // Bidirectional sync: when the user edits a parameter in the left Specs panel, reflect it in the active turn's graph
  // so subsequent conversational follow-ups build seamlessly on top of the latest Specs values.
  useEffect(() => {
    if (!docParameters || !committedGraphRef.current || activeTurnId === null) return;
    setTurns(prev => {
      const idx = prev.findIndex(t => t.id === activeTurnId);
      if (idx < 0) return prev;
      const target = prev[idx];
      let changed = false;
      const nextParams = target.graph.parameters.map(p => {
        const ext = docParameters[p.name];
        if (typeof ext === 'number' && Number.isFinite(ext) && ext !== p.valueMM) {
          changed = true;
          return { ...p, valueMM: ext };
        }
        return p;
      });
      if (!changed) return prev;
      const nextGraph: CopilotFeatureGraph = { ...target.graph, parameters: nextParams };
      committedGraphRef.current = nextGraph;
      const nextTurns = prev.slice();
      nextTurns[idx] = { ...target, graph: nextGraph };
      return nextTurns;
    });
  }, [docParameters, activeTurnId]);

  const appendAndCommitTurn = (
    userText: string,
    mode: CopilotChatTurn['mode'],
    graph: CopilotFeatureGraph,
    highlightedParam = 'W',
    appliedFixes: readonly string[] = [],
    repairedFeatureIds: readonly string[] = [],
    changes?: readonly CopilotFollowUpChange[],
    pushUndo = true,
  ) => {
    const compiled = compileCopilotGraphToStudioDoc(graph, {
      highlightedParam,
      repairedFeatureIds,
    });
    if (pushUndo && activeTurn) {
      setUndoStack(prev => [...prev.slice(-9), activeTurn]);
    }
    const turn: CopilotChatTurn = {
      id: nextIdRef.current++,
      userText,
      mode,
      graph,
      violations: compiled.violations,
      appliedFixes,
      dagSvg: compiled.dagSvg,
      validBrep: compiled.compilation.check.valid,
      volumeCM3: Math.round((compiled.volumeMM3 / 1000) * 10) / 10,
      holeCount: compiled.compilation.holeCountBuilt,
      highlightedParam,
      changes,
    };
    committedGraphRef.current = graph;
    setTurns(prev => [...prev, turn]);
    setActiveTurnId(turn.id);
    setPresetsOpen(false);
    onCommit(compiled.doc);
  };

  const sendPrompt = (rawPrompt: string, forceFresh = false) => {
    const trimmed = rawPrompt.trim();
    if (!trimmed) return;
    setInput('');

    // When a part is already active in this conversation, apply natural EN/KO incremental follow-up edits first
    // (e.g. "높이 25mm, 외경 90mm로 수정해줘", "+10%", "M8 볼트로 변경") so untouched parameters stay intact.
    if (!forceFresh && activeTurn) {
      const baseGraph = committedGraphRef.current ?? activeTurn.graph;
      const followUp = applyCopilotFollowUpPrompt(baseGraph, trimmed);
      if (followUp.matched) {
        appendAndCommitTurn(
          trimmed,
          'follow-up',
          followUp.nextGraph,
          followUp.changes[0]?.name ?? activeTurn.highlightedParam,
          activeTurn.appliedFixes,
          [],
          followUp.changes,
          true,
        );
        return;
      }
    }

    const graph = synthesizeParametricGraph(trimmed);
    appendAndCommitTurn(
      trimmed,
      'generate',
      graph,
      graph.parameters[0]?.name ?? 'W',
      [],
      [],
      undefined,
      true,
    );
  };

  const restoreTurn = (turn: CopilotChatTurn) => {
    if (activeTurn && activeTurn.id !== turn.id) {
      setUndoStack(prev => [...prev.slice(-9), activeTurn]);
    }
    const compiled = compileCopilotGraphToStudioDoc(turn.graph, {
      highlightedParam: turn.highlightedParam,
    });
    committedGraphRef.current = turn.graph;
    setActiveTurnId(turn.id);
    onCommit(compiled.doc);
  };

  const undoLastCopilotChange = () => {
    if (!undoStack.length) return;
    const previous = undoStack[undoStack.length - 1];
    setUndoStack(prev => prev.slice(0, -1));
    const compiled = compileCopilotGraphToStudioDoc(previous.graph, {
      highlightedParam: previous.highlightedParam,
    });
    committedGraphRef.current = previous.graph;
    setActiveTurnId(previous.id);
    onCommit(compiled.doc);
  };

  const runDfmAutoRepair = () => {
    if (!activeTurn) return;
    const baseGraph = committedGraphRef.current ?? activeTurn.graph;
    const repair = autoRepairGraphDfm(baseGraph);
    appendAndCommitTurn(
      `Auto-Repair DFM (${repair.violationsBefore.length})`,
      'dfm-repair',
      repair.repairedGraph,
      activeTurn.highlightedParam,
      repair.appliedFixes,
      repair.violationsBefore.map(v => v.featureId),
      undefined,
      true,
    );
  };

  const startNewChat = () => {
    setTurns([]);
    setActiveTurnId(null);
    setUndoStack([]);
    committedGraphRef.current = null;
    setPresetsOpen(false);
    inputRef.current?.focus();
  };

  const suggestions = activeTurn ? followUpSuggestionsFor(activeTurn.graph) : [];

  return (
    <div className="instant-chat-root" data-local-parametric-copilot="true">
      {/* Scrollable conversational transcript */}
      <div className="instant-chat-log" ref={logRef} aria-live="polite" aria-label="Instant CAD conversation">
        {turns.length === 0 ? (
          <div className="instant-chat-empty">
            <div className="instant-chat-empty-title">Instant CAD Copilot</div>
            <p className="instant-chat-empty-desc">
              한국어·영어로 원하는 부품을 말하면 파라메트릭 3D B-Rep을 바로 생성하고,
              대화를 이어가며 치수·홀·DFM을 수정할 수 있습니다.
            </p>
            <div className="instant-starter-label">STARTER PARTS</div>
            <div className="instant-starter-grid" aria-label="Parametric part starters">
              {COPILOT_PROMPT_PRESETS.map(p => (
                <button
                  key={p.id}
                  type="button"
                  className="instant-starter-card"
                  title={p.prompt}
                  onClick={() => sendPrompt(p.prompt, true)}
                >
                  <span className="instant-starter-card-title">{p.label}</span>
                  <span className="instant-starter-card-prompt">{p.prompt}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {turns.map((turn, index) => {
              const isActive = activeTurn?.id === turn.id;
              const isLatest = index === turns.length - 1;
              const params = visibleGraphParams(turn.graph);
              const svgUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(turn.dagSvg)}`;
              return (
                <div key={turn.id} className="instant-turn" data-copilot-turn={turn.id}>
                  {/* User message bubble */}
                  <div className="chat-msg user instant-user-bubble">{turn.userText}</div>

                  {/* Assistant reply card */}
                  <div className={`instant-assistant-card${isActive ? ' active' : ''}`}>
                    <div className="instant-assistant-head">
                      <span className="instant-assistant-spec">
                        <strong>{turn.graph.family.toUpperCase()}</strong>
                        {' · '}
                        {turn.graph.process.toUpperCase()}
                        {' · '}
                        {turn.graph.material.toUpperCase()}
                        {turn.graph.standardLibraryRef ? ` · ${turn.graph.standardLibraryRef}` : ''}
                      </span>
                      {isActive ? (
                        <span className="instant-active-pill">Active</span>
                      ) : (
                        <button
                          type="button"
                          className="instant-restore-btn"
                          onClick={() => restoreTurn(turn)}
                        >
                          Restore
                        </button>
                      )}
                    </div>

                    {turn.changes && turn.changes.length > 0 && (
                      <div className="instant-diff-line" data-copilot-followup-summary="true">
                        Updated:{' '}
                        {turn.changes.map(c => `${c.name} ${c.from} → ${c.to} mm`).join(' · ')}
                      </div>
                    )}

                    <div className={`instant-status-line ${turn.validBrep ? 'ok' : 'err'}`}>
                      {turn.validBrep ? 'Watertight B-Rep Valid' : 'Invalid B-Rep'}
                      {' · '}
                      {turn.volumeCM3} cm³
                      {' · '}
                      {turn.holeCount} holes
                    </div>

                    {turn.violations.length > 0 ? (
                      <div className="instant-dfm-row warn">
                        <span>
                          DFM Alerts ({turn.violations.length}):{' '}
                          {turn.violations.map(v => `${v.rule} (${v.measured.toFixed(1)} < ${v.limit.toFixed(1)})`).join(' · ')}
                        </span>
                        {isActive && (
                          <Button type="button" size="xs" variant="default" onClick={runDfmAutoRepair}>
                            Auto-Repair DFM ({turn.violations.length})
                          </Button>
                        )}
                      </div>
                    ) : (
                      <div className="instant-dfm-row ok">
                        DFM Pass: 0 violations
                        {turn.appliedFixes.length > 0 ? ` (${turn.appliedFixes.length} auto-repaired)` : ''}
                      </div>
                    )}

                    {/* Compact parameter readout (full sliders live in left Specs panel) */}
                    {params.length > 0 && (
                      <div className="instant-param-pills" aria-label="Turn parameters">
                        {params.map(p => (
                          <span key={p.name} className="instant-param-pill">
                            <span className="instant-param-key">{p.name}</span>
                            <span className="instant-param-val">{p.valueMM} mm</span>
                          </span>
                        ))}
                      </div>
                    )}

                    <details className="instant-dag-details" open={false}>
                      <summary>Feature DAG · {turn.graph.features.length} features</summary>
                      <div className="instant-dag-frame">
                        <img src={svgUri} alt="Live Parametric Feature DAG" />
                      </div>
                    </details>

                    {/* Quick follow-up chips on the latest active turn */}
                    {isLatest && isActive && suggestions.length > 0 && (
                      <div className="instant-suggestions" aria-label="Quick follow-up edits">
                        {suggestions.map(s => (
                          <button
                            key={s}
                            type="button"
                            className="instant-suggestion-chip"
                            onClick={() => sendPrompt(s)}
                          >
                            {s}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>

      {/* Collapsible preset drawer when user wants a fresh part mid-conversation */}
      {presetsOpen && turns.length > 0 && (
        <div className="instant-presets-drawer" aria-label="Quick part presets">
          {COPILOT_PROMPT_PRESETS.map(p => (
            <Button
              key={p.id}
              type="button"
              size="xs"
              variant="outline"
              onClick={() => sendPrompt(p.prompt, true)}
            >
              {p.label}
            </Button>
          ))}
        </div>
      )}

      {/* Bottom-pinned Claude / Antigravity-style chat composer */}
      <div className="instant-composer-wrap">
        {turns.length > 0 && (
          <div className="instant-composer-meta">
            <button
              type="button"
              className={`instant-meta-btn${presetsOpen ? ' active' : ''}`}
              onClick={() => setPresetsOpen(o => !o)}
            >
              + New part
            </button>
            {undoStack.length > 0 && (
              <button
                type="button"
                className="instant-meta-btn"
                aria-label="Undo last copilot change"
                onClick={undoLastCopilotChange}
              >
                Undo
              </button>
            )}
            <span className="instant-meta-spacer" />
            <button
              type="button"
              className="instant-meta-btn"
              aria-label="New Instant CAD conversation"
              onClick={startNewChat}
            >
              Clear chat
            </button>
          </div>
        )}
        <form
          className="instant-composer"
          onSubmit={e => {
            e.preventDefault();
            sendPrompt(input);
          }}
        >
          <textarea
            ref={inputRef}
            aria-label="Parametric CAD prompt"
            rows={2}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => {
              e.stopPropagation();
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                sendPrompt(input);
              }
            }}
            placeholder={
              activeTurn
                ? '대화하듯 수정 (예: 높이 25mm, 외경 90mm로 수정해줘 / +10% / M8 볼트)…'
                : '부품을 설명해 주세요 (예: M6 볼트 4개 플랜지, 608 베어링 시트 Ø22 mm)…'
            }
          />
          <Button
            type="submit"
            size="xs"
            variant="default"
            className="instant-send-btn"
            disabled={!input.trim()}
            aria-label="Send CAD prompt"
          >
            Send
          </Button>
        </form>
      </div>
    </div>
  );
}
