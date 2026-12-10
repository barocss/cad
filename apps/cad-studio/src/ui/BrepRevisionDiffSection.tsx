import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { InspectorSection, MetricCard, MetricGrid } from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  REV_DIFF_SCENARIOS,
  captureBaselineFromBrep,
  compareBaselineToBrep,
  evaluateRevDiffScenario,
  extractPrimaryBrep,
  type CapturedBaseline,
  type RevDiffScenarioId,
} from './brepRevisionDiffPanelModel';

export interface BrepRevisionDiffSectionProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

type DiffSourceMode = 'scenario' | 'live-doc';

export function BrepRevisionDiffSection({ doc, onCommit }: BrepRevisionDiffSectionProps) {
  const [mode, setMode] = useState<DiffSourceMode>('scenario');
  const [scenarioId, setScenarioId] = useState<RevDiffScenarioId>(REV_DIFF_SCENARIOS[0].id);
  const [baseline, setBaseline] = useState<CapturedBaseline | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const scenarioEval = useMemo(() => {
    try {
      return evaluateRevDiffScenario(scenarioId);
    } catch {
      return null;
    }
  }, [scenarioId]);

  const liveEval = useMemo(() => {
    if (mode !== 'live-doc' || !baseline) return null;
    const current = extractPrimaryBrep(doc);
    if (!current) return null;
    try {
      return compareBaselineToBrep(baseline, current);
    } catch {
      return null;
    }
  }, [mode, baseline, doc]);

  const activeResult = mode === 'live-doc' ? liveEval : scenarioEval?.result ?? null;
  const svgUri = useMemo(
    () =>
      activeResult
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(activeResult.svg)}`
        : null,
    [activeResult],
  );

  const handleCaptureBaseline = () => {
    const brep = extractPrimaryBrep(doc);
    if (!brep) {
      setStatusMsg('Active document has no evaluated solid body to snapshot.');
      return;
    }
    const snap = captureBaselineFromBrep(brep, `Live Rev A (${doc.nodes.length} nodes)`);
    setBaseline(snap);
    setMode('live-doc');
    setStatusMsg(`Captured Rev A baseline (${snap.fingerprint.slice(0, 10)} · ${snap.pins.length} TNP pins).`);
  };

  const handleLoadRev = (which: 'A' | 'B') => {
    if (!scenarioEval) return;
    onCommit(which === 'A' ? scenarioEval.revADoc : scenarioEval.revBDoc, true);
    setStatusMsg(`Loaded scenario Rev ${which} into 3D viewport.`);
  };

  return (
    <div className="flex flex-col gap-2.5" data-brep-rev-diff-panel="true">
      <div className="grid grid-cols-2 gap-1">
        <Button
          type="button"
          size="xs"
          variant={mode === 'scenario' ? 'secondary' : 'outline'}
          onClick={() => setMode('scenario')}
          data-cad-tab="revdiff-mode-scenario"
        >
          Revision Scenarios
        </Button>
        <Button
          type="button"
          size="xs"
          variant={mode === 'live-doc' ? 'secondary' : 'outline'}
          onClick={() => setMode('live-doc')}
          data-cad-tab="revdiff-mode-live"
        >
          Live Active Doc
        </Button>
      </div>

      <InspectorSection
        title="B-Rep TNP v3 Revision Diff"
        meta={
          activeResult && (
            <Badge
              variant={
                activeResult.pinsResolved === activeResult.reboundPins.length
                  ? 'secondary'
                  : 'warn'
              }
              className="font-mono text-[10px]"
            >
              PINS {activeResult.pinsResolved}/{activeResult.reboundPins.length}
            </Badge>
          )
        }
      >
        {mode === 'scenario' ? (
          <>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Parametric Revision Pair</span>
              <NativeSelect
                value={scenarioId}
                onChange={(e) => setScenarioId(e.target.value as RevDiffScenarioId)}
                className="h-7 text-[11px]"
                data-cad-field="revdiff-scenario"
              >
                {REV_DIFF_SCENARIOS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => handleLoadRev('A')}
                data-cad-action="load-rev-a"
              >
                Load Rev A
              </Button>
              <Button
                type="button"
                size="xs"
                variant="default"
                onClick={() => handleLoadRev('B')}
                data-cad-action="load-rev-b"
              >
                Load Rev B in 3D
              </Button>
            </div>
          </>
        ) : (
          <div className="flex flex-col gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="default"
              onClick={handleCaptureBaseline}
              data-cad-action="capture-rev-a-baseline"
            >
              Capture Live Active Model as Rev A
            </Button>
            {!baseline && (
              <div className="rounded-md border border-border/60 bg-[var(--studio-field)] px-2 py-1.5 text-[10.5px] text-muted-foreground">
                Snapshot the active model, then modify features in the viewport to compare face-level B-Rep diffs &amp; TNP pin survival live.
              </div>
            )}
          </div>
        )}

        {svgUri && (
          <div className="rounded-md border border-[var(--line-soft)] bg-[#0f172a] p-1">
            <img
              src={svgUri}
              alt="Isometric 3D B-Rep revision diff and TNP review pin overlay"
              className="block h-auto w-full"
            />
          </div>
        )}

        {activeResult && (
          <MetricGrid>
            <MetricCard
              label="Added / Mod / Rem"
              value={`+${activeResult.diff.addedFaceIds.length} · ~${activeResult.diff.modifiedFaceIds.length} · -${activeResult.diff.removedFaceIds.length}`}
            />
            <MetricCard
              label="Δ Volume (mm³)"
              value={`${activeResult.diff.volumeDeltaMM3 >= 0 ? '+' : ''}${activeResult.diff.volumeDeltaMM3.toFixed(0)}`}
            />
            <MetricCard
              label="Rev A → B Hash"
              value={`${activeResult.revAFingerprint.slice(0, 6)}→${activeResult.revBFingerprint.slice(0, 6)}`}
            />
            <MetricCard
              label="TNP Pin Survival"
              value={`${activeResult.pinsResolved}/${activeResult.reboundPins.length} bound`}
            />
          </MetricGrid>
        )}

        {statusMsg && (
          <div className="rounded-md border border-border/60 bg-[var(--studio-field)] px-2 py-1.5 text-[11px] text-foreground">
            {statusMsg}
          </div>
        )}
      </InspectorSection>
    </div>
  );
}
