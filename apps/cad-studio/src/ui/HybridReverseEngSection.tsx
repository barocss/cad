import { useMemo, useState } from 'react';
import type { HybridReverseEngineeringSuiteReport } from '@barocss/cad-interop/hybrid-reverse-engineering';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  HYBRID_REVERSE_DEFAULTS,
  HYBRID_SCAN_PRESETS,
  buildHybridReconstructedDoc,
  evaluateHybridReverseEng,
  runHybridReverseEngSuite,
  type HybridScanPresetId,
} from './hybridReverseEngPanelModel';

export interface HybridReverseEngSectionProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

export function HybridReverseEngSection({
  doc,
  onCommit,
}: HybridReverseEngSectionProps) {
  const [presetId, setPresetId] = useState<HybridScanPresetId>(
    HYBRID_REVERSE_DEFAULTS.presetId,
  );
  const [maxTriangles, setMaxTriangles] = useState<number>(
    HYBRID_REVERSE_DEFAULTS.maxTriangles,
  );
  const [sliceCount, setSliceCount] = useState<number>(
    HYBRID_REVERSE_DEFAULTS.sliceCount,
  );
  const [suiteReport, setSuiteReport] =
    useState<HybridReverseEngineeringSuiteReport | null>(null);

  const evalRes = useMemo(() => {
    try {
      return evaluateHybridReverseEng(doc, {
        presetId,
        autoRepair: true,
        maxTriangles,
        sliceCount,
      });
    } catch {
      return null;
    }
  }, [doc, presetId, maxTriangles, sliceCount]);

  const sliceSvgUri = useMemo(
    () =>
      evalRes
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(evalRes.sliceSummarySvg)}`
        : '',
    [evalRes],
  );

  const r = evalRes?.reconstruction.report;
  const prims = r?.recognition.primitives;
  const slicesOk = evalRes?.slices.slices.filter(s => s.ok).length ?? 0;

  return (
    <div className="flex flex-col gap-2.5" data-hybrid-reverse-eng-section="true">
      <InspectorSection
        title="Hybrid Scan-Mesh → Analytic B-Rep"
        meta={
          r && (
            <Badge variant="secondary" className="font-mono text-[10px]">
              {r.recognition.analyticFaces} Analytic · {r.elapsedMs.toFixed(0)} ms
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
            Scan Source / Preset
            <NativeSelect
              aria-label="Hybrid Reverse Engineering Scan Source"
              value={presetId}
              onChange={e => setPresetId(e.target.value as HybridScanPresetId)}
              className="h-6 w-full text-[11px]"
            >
              {HYBRID_SCAN_PRESETS.map(p => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>
          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              QEM Max Tris
              <Input
                type="number"
                min="100"
                max="5000"
                step="100"
                value={maxTriangles}
                onChange={e =>
                  setMaxTriangles(Math.max(100, Number(e.target.value) || 600))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-muted-foreground">
              Z-Section Slices
              <Input
                type="number"
                min="2"
                max="4"
                step="1"
                value={sliceCount}
                onChange={e =>
                  setSliceCount(
                    Math.max(2, Math.min(4, Number(e.target.value) || 3)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={!evalRes}
              onClick={() => {
                if (!evalRes) return;
                onCommit(buildHybridReconstructedDoc(evalRes), true);
              }}
            >
              Load B-Rep in 3D
            </Button>
            <Button
              type="button"
              size="xs"
              variant="secondary"
              onClick={() => setSuiteReport(runHybridReverseEngSuite())}
            >
              Run 5-Case Suite
            </Button>
          </div>
        </div>

        {evalRes && r && prims && (
          <>
            <div className="overflow-hidden rounded-md border border-[var(--line-soft)] bg-[#14171c]">
              <img
                src={sliceSvgUri}
                alt="Multi-slice parametric curve fitting breakdown"
                className="block w-full"
              />
            </div>
            <MetricGrid>
              <MetricCard
                label="Primitives (P/Cy/Co/Sp)"
                value={`${prims.plane}P · ${prims.cylinder}Cy · ${prims.cone}Co · ${prims.sphere}Sp`}
                wide
              />
              <MetricCard
                label="Triangles (In → Out)"
                value={`${r.inputTriangles} → ${r.decimatedTriangles}`}
              />
              <MetricCard
                label="Holes Repaired"
                value={`${r.repairReport?.holesFilled ?? 0} (${r.repairReport?.closed ? 'Closed' : 'Open'})`}
              />
              <MetricCard
                label="Hausdorff Max / RMS"
                value={`${r.maxDeviationMM.toFixed(3)} / ${r.rmsDeviationMM.toFixed(3)} mm`}
                wide
              />
              <MetricCard
                label="Z-Slices Fitted"
                value={`${slicesOk} / ${evalRes.slices.slices.length}`}
              />
              <MetricCard
                label="STEP AP214 Size"
                value={`${(r.stepBytes / 1024).toFixed(1)} KB`}
              />
            </MetricGrid>
          </>
        )}

        {suiteReport && (
          <MetricGrid>
            <MetricCard
              label="Hybrid Reverse Suite"
              value={`${suiteReport.passedCount} / ${suiteReport.total} PASS`}
              wide
            />
          </MetricGrid>
        )}
      </InspectorSection>
    </div>
  );
}
