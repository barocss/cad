import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  COPILOT_PROMPT_PRESETS,
  buildCopilotStudioDoc,
  evaluateCopilotPromptLive,
  runAiCopilotStressSuite,
  type CopilotStressSuiteReport,
} from '@barocss/cad-model/app';
import { Button } from '@/components/ui/button';

export interface AiCopilotLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

export function AiCopilotLabPanel({ onCommit }: AiCopilotLabPanelProps) {
  const [prompt, setPrompt] = useState<string>(COPILOT_PROMPT_PRESETS[0].prompt);
  const [autoFix, setAutoFix] = useState<boolean>(true);
  const [audit, setAudit] = useState<CopilotStressSuiteReport | null>(null);

  const live = useMemo(() => evaluateCopilotPromptLive(prompt, autoFix), [prompt, autoFix]);
  const dagUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(live.dagSvg)}`,
    [live.dagSvg],
  );

  const applyPreset = (nextPrompt: string, fix = autoFix) => {
    setPrompt(nextPrompt);
    setAutoFix(fix);
    onCommit(buildCopilotStudioDoc(nextPrompt, fix), true);
  };

  const toggleDfmFix = (fix: boolean) => {
    setAutoFix(fix);
    onCommit(buildCopilotStudioDoc(prompt, fix), true);
  };

  const runBenchmark = () => {
    const res = runAiCopilotStressSuite();
    setAudit(res);
    onCommit(buildCopilotStudioDoc(prompt, autoFix), true);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="block-title" style={{ marginBottom: 0 }}>
        AI PARAMETRIC CAD COPILOT
      </div>

      <div className="kv">
        <span className="k">Synthesized</span>
        <span className="v">
          {live.graph.family} · {live.graph.process.toUpperCase()} ({live.graph.material})
          {live.graph.standardLibraryRef ? ` · ${live.graph.standardLibraryRef}` : ''}
        </span>
      </div>
      <div className="kv">
        <span className="k">B-Rep Check</span>
        <span className="v">
          {live.compilation.check.valid ? 'VALID' : 'INVALID'} · {live.compilation.faceCount} faces · {live.compilation.holeCountBuilt} holes
        </span>
      </div>
      <div className="kv">
        <span className="k">DFM Status</span>
        <span className="v">
          {live.violations.length === 0
            ? `PASS (0 viol${live.repair.appliedFixes.length > 0 ? ` · ${live.repair.appliedFixes.length} auto-fixed` : ''})`
            : `${live.violations.length} violation(s) · ready for 1-click fix`}
        </span>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        {COPILOT_PROMPT_PRESETS.map(p => (
          <Button
            key={p.id}
            type="button"
            size="xs"
            variant={prompt === p.prompt ? 'secondary' : 'outline'}
            onClick={() => applyPreset(p.prompt)}
          >
            {p.label}
          </Button>
        ))}
        <Button
          type="button"
          size="xs"
          variant={!autoFix ? 'secondary' : 'outline'}
          onClick={() => toggleDfmFix(false)}
        >
          Raw Prompt
        </Button>
        <Button
          type="button"
          size="xs"
          variant={autoFix ? 'secondary' : 'outline'}
          onClick={() => toggleDfmFix(true)}
        >
          Auto-DFM Fix
        </Button>
        <Button type="button" size="xs" variant="default" onClick={runBenchmark}>
          Run 30-Prompt Copilot Suite
        </Button>
      </div>

      <div
        style={{
          border: '1px solid var(--border-subtle, rgba(255,255,255,0.12))',
          borderRadius: 6,
          overflow: 'hidden',
          background: '#0f172a',
        }}
      >
        <img
          src={dagUri}
          alt={`Constraint Feature-DAG for ${live.graph.family}`}
          style={{ width: '100%', display: 'block' }}
        />
      </div>

      {audit && (
        <div className="kv">
          <span className="k">Copilot Audit</span>
          <span className="v">
            {audit.qualified ? 'QUALIFIED' : 'FAILED'} · {audit.summary}
          </span>
        </div>
      )}
    </div>
  );
}
