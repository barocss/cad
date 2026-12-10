import { useEffect, useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  OPEN_CAD_SCRIPTING_PRESETS,
  runOpenCadScriptingSuite,
  type OpenCadScriptingPreset,
  type OpenCadScriptingSuiteResult,
} from '@barocss/cad-model/app';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DockTab,
  DockTabs,
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import {
  CODE_CAD_TEMPLATE_SNIPPETS,
  emitStudioDocCodeCad,
  parseAndDiffCodeCad,
  summarizeCodeCadDiff,
} from './codeCadDslPanelModel';

export interface OpenCadScriptingLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type ScriptingLabTab = 'code-cad' | 'node-graph';

const PRESET_LIST: readonly OpenCadScriptingPreset[] = ['qrd-skyline', 'radial-wave', 'high-relief'];

export function OpenCadScriptingLabPanel({ doc, onCommit }: OpenCadScriptingLabPanelProps) {
  const [tab, setTab] = useState<ScriptingLabTab>('code-cad');

  // Bidirectional Code-CAD DSL state
  const emittedSource = useMemo(() => emitStudioDocCodeCad(doc), [doc]);
  const [source, setSource] = useState<string>(emittedSource);
  const [isDirty, setIsDirty] = useState(false);

  useEffect(() => {
    if (!isDirty) {
      setSource(emittedSource);
    }
  }, [emittedSource, isDirty]);

  const parsed = useMemo(() => parseAndDiffCodeCad(source, doc), [source, doc]);
  const lineCount = useMemo(() => source.split('\n').length, [source]);

  // Existing 61-Node Diffuser & Sandbox Suite state
  const [preset, setPreset] = useState<OpenCadScriptingPreset>('qrd-skyline');
  const [result, setResult] = useState<OpenCadScriptingSuiteResult | null>(null);

  const handleEditSource = (next: string) => {
    setSource(next);
    setIsDirty(next !== emittedSource);
  };

  const handleSyncFromViewport = () => {
    setSource(emittedSource);
    setIsDirty(false);
  };

  const handleApplyCode = () => {
    if (!parsed.ok) return;
    onCommit(parsed.doc);
    setIsDirty(false);
  };

  const handleLoadSnippet = (snippetSource: string) => {
    setSource(snippetSource);
    setIsDirty(true);
    const check = parseAndDiffCodeCad(snippetSource, doc);
    if (check.ok) {
      onCommit(check.doc, true);
      setIsDirty(false);
    }
  };

  const runSuite = (nextPreset: OpenCadScriptingPreset) => {
    const out = runOpenCadScriptingSuite(nextPreset);
    setPreset(nextPreset);
    setResult(out);
    onCommit(out.doc, true);
  };

  const svgDataUri = result
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.graphSvg)}`
    : null;

  return (
    <div className="flex flex-col gap-2.5" data-cad-panel="code-cad-scripting">
      <DockTabs>
        <DockTab
          active={tab === 'code-cad'}
          onClick={() => setTab('code-cad')}
          cadTabId="scripting-code-cad"
        >
          Code-CAD DSL
        </DockTab>
        <DockTab
          active={tab === 'node-graph'}
          onClick={() => setTab('node-graph')}
          cadTabId="scripting-node-graph"
        >
          Node Graph SDK
        </DockTab>
      </DockTabs>

      {tab === 'code-cad' ? (
        <div className="flex flex-col gap-2.5">
          <InspectorSection
            title="Bidirectional Code-CAD (KCL-Style)"
            meta={
              parsed.ok ? (
                <Badge
                  variant={parsed.diff.identical ? 'outline' : 'secondary'}
                  className="font-mono text-[10px]"
                >
                  {summarizeCodeCadDiff(parsed.diff)}
                </Badge>
              ) : (
                <Badge variant="destructive" className="font-mono text-[10px]">
                  {parsed.line !== null ? `Syntax ${parsed.line}:${parsed.column ?? 1}` : 'Error'}
                </Badge>
              )
            }
          >
            <div className="flex flex-wrap items-center gap-1">
              <Button
                type="button"
                size="xs"
                variant="default"
                disabled={!parsed.ok || parsed.diff.identical}
                onClick={handleApplyCode}
                data-cad-action="code-cad-apply"
              >
                Apply to Viewport
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={!isDirty}
                onClick={handleSyncFromViewport}
                data-cad-action="code-cad-sync"
              >
                Sync from Viewport
              </Button>
              {CODE_CAD_TEMPLATE_SNIPPETS.map((tpl) => (
                <Button
                  key={tpl.id}
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => handleLoadSnippet(tpl.source)}
                  data-cad-snippet={tpl.id}
                >
                  {tpl.label}
                </Button>
              ))}
            </div>

            <textarea
              value={source}
              onChange={(e) => handleEditSource(e.target.value)}
              rows={12}
              spellCheck={false}
              aria-label="Bidirectional Code-CAD DSL source"
              data-cad-field="code-cad-source"
              className="w-full resize-y rounded-md border border-border bg-[var(--studio-field)] p-2 font-mono text-[11px] leading-relaxed text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />

            {!parsed.ok && (
              <div
                role="alert"
                className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 font-mono text-[10.5px] text-destructive"
              >
                {parsed.message}
              </div>
            )}

            <MetricGrid>
              <MetricCard label="Lines" value={lineCount} />
              <MetricCard
                label="Nodes / Params"
                value={
                  parsed.ok
                    ? `${parsed.doc.nodes.length} / ${Object.keys(parsed.doc.parameters).length}`
                    : '—'
                }
              />
            </MetricGrid>

            {parsed.ok && !parsed.diff.identical && parsed.diff.changedParameters.length > 0 && (
              <div className="flex flex-col gap-1 rounded-md border border-border/60 bg-[var(--studio-field)] px-2 py-1.5 font-mono text-[10.5px]">
                {parsed.diff.changedParameters.map((p) => (
                  <div key={p.name} className="flex items-center justify-between">
                    <span className="text-foreground">{p.name}</span>
                    <span className="text-muted-foreground">
                      {p.before} → <b className="text-[var(--studio-accent-text)]">{p.after}</b>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </InspectorSection>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <InspectorSection title="Node Graph &amp; Sandbox SDK">
            <div className="flex flex-wrap gap-1">
              {PRESET_LIST.map((id) => (
                <Button
                  key={id}
                  type="button"
                  size="xs"
                  variant={preset === id ? 'secondary' : 'outline'}
                  onClick={() => runSuite(id)}
                >
                  {OPEN_CAD_SCRIPTING_PRESETS[id].label}
                </Button>
              ))}
              <Button type="button" size="xs" variant="default" onClick={() => runSuite(preset)}>
                Run 61-Node Suite
              </Button>
            </div>

            {result && (
              <>
                <MetricGrid>
                  <MetricCard label="Visual Graph" value={`${result.totalNodes} nodes · ${result.solidCount} solids`} />
                  <MetricCard label="Dirty Cache" value={`${result.frameDragMs.toFixed(2)} ms`} />
                  <MetricCard
                    label="TS ↔ Graph Sync"
                    value={result.tsRoundTripMatch ? `100% (${result.tsLineCount} lines)` : 'MISMATCH'}
                  />
                  <MetricCard
                    label="Sandbox Guard"
                    value={`${result.sandboxBlockedCount}/5 blocked`}
                  />
                </MetricGrid>

                {svgDataUri && (
                  <div className="overflow-hidden rounded-md border border-border/60 bg-[var(--studio-field)]">
                    <img
                      src={svgDataUri}
                      alt="Parametric Acoustic Diffuser Visual Node Graph"
                      className="block w-full"
                    />
                  </div>
                )}

                <MetricCard
                  label="Qualification"
                  value={`${result.qualified ? 'QUALIFIED' : 'CHECK FAILED'} · Vol ${result.totalVolumeCM3.toFixed(1)} cm³`}
                  wide
                />
              </>
            )}
          </InspectorSection>
        </div>
      )}
    </div>
  );
}
