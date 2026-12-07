import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useChat } from '@ai-sdk/react';
import type { CopilotFeatureGraph } from '@barocss/cad';
import {
  COPILOT_PROMPT_PRESETS,
  compileCopilotGraphToStudioDoc,
} from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Message } from '@/components/ai/message';
import { Reasoning } from '@/components/ai/reasoning';
import { Tool } from '@/components/ai/tool';
import { Button } from '@/components/ui/button';
import { Icon } from './atoms';
import {
  createLocalParametricTransport,
  type LocalCopilotMessage,
  type LocalCopilotTurnPayload,
} from '../chat/localParametricTransport';

export interface LocalParametricCopilotPaneProps {
  /** Live top-level document parameters from Studio so external Specs slider edits stay in bidirectional sync. */
  docParameters?: Readonly<Record<string, number>>;
  onCommit(doc: StudioDoc): void;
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

function formatToolJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/**
 * Unified AI SDK (`useChat` + `@shadcn/helpers/ai-sdk`) Local Parametric CAD Chat (#1847):
 * - Runs on Vercel AI SDK `useChat` with `createLocalParametricTransport` (0 ms offline streaming)
 * - Renders `Message`, `Reasoning`, and `Tool` using the exact same shared shadcn AI components as Agent Chat
 * - Supports EN/KO incremental follow-ups, per-turn Restore / Undo, collapsible Feature DAG, and bidirectional Specs sync
 */
export function LocalParametricCopilotPane({ docParameters, onCommit }: LocalParametricCopilotPaneProps) {
  const [input, setInput] = useState('');
  const [activeTurn, setActiveTurn] = useState<LocalCopilotTurnPayload | null>(null);
  const [undoStack, setUndoStack] = useState<readonly LocalCopilotTurnPayload[]>([]);
  const [presetsOpen, setPresetsOpen] = useState(false);

  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const activeTurnRef = useRef<LocalCopilotTurnPayload | null>(null);
  activeTurnRef.current = activeTurn;
  const logRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const controller = useMemo(
    () =>
      createLocalParametricTransport({
        onTurnCommitted(payload, doc) {
          const prev = activeTurnRef.current;
          if (prev) {
            setUndoStack(stack => [...stack.slice(-9), prev]);
          }
          setActiveTurn(payload);
          setPresetsOpen(false);
          onCommitRef.current(doc);
        },
      }),
    [],
  );

  const { messages, sendMessage, setMessages, status } = useChat<LocalCopilotMessage>({
    transport: controller.transport,
  });

  const busy = status === 'submitted' || status === 'streaming';

  // Auto-scroll conversation log whenever new AI SDK messages or parts arrive.
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, activeTurn?.turnId]);

  // Bidirectional sync: when user edits left Specs sliders, update active graph so follow-up chat builds on top of it.
  useEffect(() => {
    if (!docParameters || !activeTurn) return;
    let changed = false;
    const nextParams = activeTurn.graph.parameters.map(p => {
      const ext = docParameters[p.name];
      if (typeof ext === 'number' && Number.isFinite(ext) && ext !== p.valueMM) {
        changed = true;
        return { ...p, valueMM: ext };
      }
      return p;
    });
    if (!changed) return;
    const nextGraph: CopilotFeatureGraph = { ...activeTurn.graph, parameters: nextParams };
    controller.setActiveGraph(nextGraph);
    setActiveTurn(prev => (prev && prev.turnId === activeTurn.turnId ? { ...prev, graph: nextGraph } : prev));
  }, [docParameters, activeTurn, controller]);

  const submitPrompt = (rawPrompt: string, options?: { forceFresh?: boolean; action?: 'repair-dfm' }) => {
    const trimmed = rawPrompt.trim();
    if (!trimmed || busy) return;
    setInput('');
    void sendMessage({
      text: trimmed,
      metadata: {
        ...(options?.forceFresh ? { forceFresh: true } : {}),
        ...(options?.action ? { action: options.action } : {}),
      },
    });
  };

  const restoreTurn = (turn: LocalCopilotTurnPayload) => {
    if (activeTurn && activeTurn.turnId !== turn.turnId) {
      setUndoStack(stack => [...stack.slice(-9), activeTurn]);
    }
    const compiled = compileCopilotGraphToStudioDoc(turn.graph, {
      highlightedParam: turn.highlightedParam,
    });
    controller.setActiveGraph(turn.graph);
    setActiveTurn(turn);
    onCommitRef.current(compiled.doc);
  };

  const undoLastCopilotChange = () => {
    if (!undoStack.length) return;
    const previous = undoStack[undoStack.length - 1];
    setUndoStack(stack => stack.slice(0, -1));
    const compiled = compileCopilotGraphToStudioDoc(previous.graph, {
      highlightedParam: previous.highlightedParam,
    });
    controller.setActiveGraph(previous.graph);
    setActiveTurn(previous);
    onCommitRef.current(compiled.doc);
  };

  const startNewChat = () => {
    setMessages([]);
    setActiveTurn(null);
    setUndoStack([]);
    controller.setActiveGraph(null);
    setPresetsOpen(false);
    inputRef.current?.focus();
  };

  const latestAssistantId = [...messages].reverse().find(m => m.role === 'assistant')?.id ?? null;
  const suggestions = activeTurn ? followUpSuggestionsFor(activeTurn.graph) : [];

  return (
    <div className="instant-chat-root" data-local-parametric-copilot="true" data-ai-sdk-chat="true">
      {/* Scrollable AI SDK conversation transcript */}
      <div className="instant-chat-log chat-log" ref={logRef} aria-live="polite" aria-label="Instant CAD conversation">
        {messages.length === 0 ? (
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
                  onClick={() => submitPrompt(p.prompt, { forceFresh: true })}
                >
                  <span className="instant-starter-card-title">{p.label}</span>
                  <span className="instant-starter-card-prompt">{p.prompt}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map(m => {
            if (m.role === 'user') {
              const userText = m.parts
                .filter((p): p is Extract<LocalCopilotMessage['parts'][number], { type: 'text' }> => p.type === 'text')
                .map(p => p.text)
                .join('');
              return (
                <Message key={m.id} from="user" className="instant-user-bubble">
                  {userText}
                </Message>
              );
            }
            const isLatestMessage = m.id === latestAssistantId;
            return (
              <div key={m.id} className="instant-assistant-group">
                {m.parts.map((part, idx) => {
                  if (part.type === 'reasoning') {
                    return part.text ? <Reasoning key={idx} text={part.text} /> : null;
                  }
                  if (part.type === 'dynamic-tool') {
                    const failed = part.state === 'output-error';
                    const running = part.state === 'input-streaming' || part.state === 'input-available';
                    const outObj =
                      part.state === 'output-available' && part.output && typeof part.output === 'object'
                        ? (part.output as { summary?: string })
                        : undefined;
                    const summary = failed ? part.errorText ?? 'Failed' : outObj?.summary ?? '';
                    return (
                      <Tool
                        key={idx}
                        failed={failed}
                        running={running}
                        label={part.toolName}
                        summary={summary}
                        icon={<Icon name={failed ? 'error' : 'build'} small />}
                      >
                        <code>{formatToolJson(part.input)}</code>
                      </Tool>
                    );
                  }
                  if (part.type === 'text') {
                    return part.text ? (
                      <Message key={idx} from="assistant">
                        {part.text}
                      </Message>
                    ) : null;
                  }
                  if (part.type === 'data-cadTurn') {
                    const turn = part.data;
                    const isActive = activeTurn?.turnId === turn.turnId;
                    const displayGraph = isActive && activeTurn ? activeTurn.graph : turn.graph;
                    const params = visibleGraphParams(displayGraph);
                    const svgUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(turn.dagSvg)}`;
                    return (
                      <Fragment key={idx}>
                        <div className={`instant-assistant-card${isActive ? ' active' : ''}`} data-copilot-turn={turn.turnId}>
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
                                {turn.violations
                                  .map(v => `${v.rule} (${v.measured.toFixed(1)} < ${v.limit.toFixed(1)})`)
                                  .join(' · ')}
                              </span>
                              {isActive && (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="default"
                                  onClick={() =>
                                    submitPrompt(`Auto-Repair DFM (${turn.violations.length})`, {
                                      action: 'repair-dfm',
                                    })
                                  }
                                >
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

                          {isLatestMessage && isActive && suggestions.length > 0 && (
                            <div className="instant-suggestions" aria-label="Quick follow-up edits">
                              {suggestions.map(s => (
                                <button
                                  key={s}
                                  type="button"
                                  className="instant-suggestion-chip"
                                  onClick={() => submitPrompt(s)}
                                >
                                  {s}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </Fragment>
                    );
                  }
                  return null;
                })}
              </div>
            );
          })
        )}
      </div>

      {/* Collapsible preset drawer when user wants a fresh part mid-conversation */}
      {presetsOpen && messages.length > 0 && (
        <div className="instant-presets-drawer" aria-label="Quick part presets">
          {COPILOT_PROMPT_PRESETS.map(p => (
            <Button
              key={p.id}
              type="button"
              size="xs"
              variant="outline"
              onClick={() => submitPrompt(p.prompt, { forceFresh: true })}
            >
              {p.label}
            </Button>
          ))}
        </div>
      )}

      {/* Bottom-pinned Claude / Antigravity-style chat composer */}
      <div className="instant-composer-wrap">
        {messages.length > 0 && (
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
          className="instant-composer chat-composer-card"
          onSubmit={e => {
            e.preventDefault();
            submitPrompt(input);
          }}
        >
          <textarea
            ref={inputRef}
            aria-label="Parametric CAD prompt"
            rows={2}
            value={input}
            disabled={busy}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => {
              e.stopPropagation();
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submitPrompt(input);
              }
            }}
            placeholder={
              activeTurn
                ? '대화하듯 수정 (예: 높이 25mm, 외경 90mm로 수정해줘 / +10% / M8 볼트)…'
                : '부품을 설명해 주세요 (예: M6 볼트 4개 플랜지, 608 베어링 시트 Ø22 mm)…'
            }
          />
          <div className="chat-composer-bar">
            <span className="chat-composer-hint" aria-hidden="true">Enter ↵ · 0 ms Local CAD</span>
            <Button
              type="submit"
              size="xs"
              variant="default"
              className="instant-send-btn chat-send-btn"
              disabled={busy || !input.trim()}
              aria-label="Send CAD prompt"
            >
              Send
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
