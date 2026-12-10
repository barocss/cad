import { useEffect, useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InspectorSection, MetricCard, MetricGrid } from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  FLATNESS_TOLERANCE_PRESETS,
  listActivePmiFaces,
  runActiveDocAp242PmiAudit,
} from './stepAp242PmiPanelModel';

export interface StepAp242PmiSectionProps {
  readonly doc: StudioDoc;
}

function downloadStepText(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'application/step;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function StepAp242PmiSection({ doc }: StepAp242PmiSectionProps) {
  const faceOptions = useMemo(() => listActivePmiFaces(doc), [doc]);
  const [targetFaceId, setTargetFaceId] = useState<string>(() => faceOptions[0]?.faceId ?? '');
  const [toleranceMM, setToleranceMM] = useState<number>(0.025);
  const [datumName, setDatumName] = useState<string>('Datum A Flatness');
  const [includeNamedUcs, setIncludeNamedUcs] = useState<boolean>(true);

  useEffect(() => {
    if (faceOptions.length === 0) {
      setTargetFaceId('');
    } else if (!faceOptions.some((f) => f.faceId === targetFaceId)) {
      setTargetFaceId(faceOptions[0].faceId);
    }
  }, [faceOptions, targetFaceId]);

  const audit = useMemo(
    () =>
      runActiveDocAp242PmiAudit(doc, {
        targetFaceId,
        toleranceMM,
        datumName,
        includeNamedUcs,
      }),
    [doc, targetFaceId, toleranceMM, datumName, includeNamedUcs],
  );

  return (
    <div className="flex flex-col gap-2.5" data-step-ap242-pmi-panel="true">
      <InspectorSection
        title="STEP AP242 Semantic PMI &amp; UCS"
        meta={
          <Badge
            variant={audit.verified ? 'secondary' : 'destructive'}
            className="font-mono text-[10px]"
          >
            {audit.verified ? 'AP242 VERIFIED' : 'CHECK PMI'}
          </Badge>
        }
      >
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Target Face (Active Model)</span>
          <NativeSelect
            value={targetFaceId}
            onChange={(e) => setTargetFaceId(e.target.value)}
            className="h-7 text-[11px]"
            data-cad-field="pmi-target-face"
          >
            {faceOptions.map((f) => (
              <option key={f.faceId} value={f.faceId}>
                {f.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Flatness Tol (mm)</span>
            <NativeSelect
              value={String(toleranceMM)}
              onChange={(e) => setToleranceMM(Number(e.target.value) || 0.025)}
              className="h-7 text-[11px]"
              data-cad-field="pmi-flatness-tol"
            >
              {FLATNESS_TOLERANCE_PRESETS.map((p) => (
                <option key={p.value} value={String(p.value)}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>PMI Callout Name</span>
            <Input
              type="text"
              value={datumName}
              onChange={(e) => setDatumName(e.target.value)}
              className="h-7 px-1.5 font-mono text-[11px]"
            />
          </label>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <Button
            type="button"
            size="xs"
            variant={includeNamedUcs ? 'secondary' : 'outline'}
            onClick={() => setIncludeNamedUcs((v) => !v)}
          >
            Named UCS {includeNamedUcs ? 'ON' : 'OFF'}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={!audit.valid}
            onClick={() => downloadStepText('studio-ap242-pmi.stp', audit.stepText)}
            data-cad-action="export-ap242-pmi-step"
          >
            Export AP242 STEP
          </Button>
        </div>

        <MetricGrid>
          <MetricCard
            label="STEP Schema"
            value={audit.isAp242 ? 'AP242 (ISO 10303)' : audit.schema ?? 'None'}
          />
          <MetricCard
            label="Flatness Binding"
            value={audit.verified ? `PASS (${audit.boundFaceCount} face)` : 'FAIL'}
          />
          <MetricCard
            label="Named UCS"
            value={`${audit.ucsCount} datum${audit.ucsCount === 1 ? '' : 's'}`}
          />
          <MetricCard
            label="AP242 Payload"
            value={`${(audit.stepBytes / 1024).toFixed(1)} KB`}
          />
        </MetricGrid>

        {audit.error && (
          <div
            role="alert"
            className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive"
          >
            {audit.error}
          </div>
        )}
      </InspectorSection>
    </div>
  );
}
