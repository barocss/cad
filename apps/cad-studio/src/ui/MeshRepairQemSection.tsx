import { useMemo, useState } from 'react';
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
  MESH_REPAIR_PRESETS,
  MESH_REPAIR_QEM_DEFAULTS,
  buildRepairedMeshStudioDoc,
  getMeshRepairPreset,
  runMeshRepairAndQem,
  type MeshRepairPresetId,
} from './meshRepairQemPanelModel';

export interface MeshRepairQemSectionProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc, reset?: boolean) => boolean;
}

function downloadStepText(filename: string, text: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([text], { type: 'application/step;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function MeshRepairQemSection({
  doc,
  onCommit,
}: MeshRepairQemSectionProps) {
  const [presetId, setPresetId] = useState<MeshRepairPresetId>(
    MESH_REPAIR_QEM_DEFAULTS.presetId,
  );
  const [decimateRatio, setDecimateRatio] = useState<number>(
    MESH_REPAIR_QEM_DEFAULTS.decimateRatio,
  );
  const [featureAngleDeg, setFeatureAngleDeg] = useState<number>(
    MESH_REPAIR_QEM_DEFAULTS.featureAngleDeg,
  );
  const [fillHoles, setFillHoles] = useState<boolean>(
    MESH_REPAIR_QEM_DEFAULTS.fillHoles,
  );
  const [removeFloaters, setRemoveFloaters] = useState<boolean>(
    MESH_REPAIR_QEM_DEFAULTS.removeFloaters,
  );
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const handlePresetChange = (nextId: MeshRepairPresetId) => {
    const meta = getMeshRepairPreset(nextId);
    setPresetId(nextId);
    setDecimateRatio(meta.defaultRatio);
    setFeatureAngleDeg(meta.defaultFeatureDeg);
    setStatusMsg(null);
  };

  const res = useMemo(
    () =>
      runMeshRepairAndQem(doc, {
        presetId,
        decimateRatio,
        featureAngleDeg,
        fillHoles,
        removeFloaters,
      }),
    [doc, presetId, decimateRatio, featureAngleDeg, fillHoles, removeFloaters],
  );

  const diag = res.diagnosis;
  const rep = res.repairReport;
  const dec = res.decimateReport;
  const maxTris = Math.max(1, res.sourceTris, res.repairedTris, res.finalTris);
  const srcBarW = Math.max(6, (res.sourceTris / maxTris) * 126);
  const repBarW = Math.max(6, (res.repairedTris / maxTris) * 126);
  const finBarW = Math.max(6, (res.finalTris / maxTris) * 126);

  const handleLoadMesh = () => {
    try {
      const nextDoc = buildRepairedMeshStudioDoc(res);
      onCommit(nextDoc, true);
      setStatusMsg(
        `Loaded ${res.finalTris} tris (${rep?.closed ? 'watertight solid' : 'open sheet'}) into 3D viewport.`,
      );
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div
      className="flex flex-col gap-2.5"
      data-mesh-repair-qem-section="true"
    >
      <InspectorSection
        title="Mesh Repair, QEM &amp; STL→STEP"
        meta={
          rep && (
            <Badge
              variant={rep.closed ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {rep.closed ? 'WATERTIGHT' : `${rep.holesLeft} OPEN`}
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Mesh Source / Defect Case</span>
            <NativeSelect
              aria-label="Mesh Repair Preset"
              value={presetId}
              onChange={(e) =>
                handlePresetChange(e.target.value as MeshRepairPresetId)
              }
              className="h-7 text-[11px]"
              data-cad-field="mesh-repair-preset"
            >
              {MESH_REPAIR_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>QEM Target Ratio</span>
              <Input
                type="number"
                min="0.15"
                max="1.0"
                step="0.05"
                value={decimateRatio}
                onChange={(e) =>
                  setDecimateRatio(
                    Math.max(0.15, Math.min(1, Number(e.target.value) || 0.6)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
                data-cad-field="qem-ratio"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Crease Angle (°)</span>
              <Input
                type="number"
                min="10"
                max="80"
                step="5"
                value={featureAngleDeg}
                onChange={(e) =>
                  setFeatureAngleDeg(
                    Math.max(10, Math.min(80, Number(e.target.value) || 40)),
                  )
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-1">
            <Button
              type="button"
              size="xs"
              variant={fillHoles ? 'secondary' : 'outline'}
              onClick={() => setFillHoles((v) => !v)}
            >
              Liepa Fill {fillHoles ? 'ON' : 'OFF'}
            </Button>
            <Button
              type="button"
              size="xs"
              variant={removeFloaters ? 'secondary' : 'outline'}
              onClick={() => setRemoveFloaters((v) => !v)}
            >
              Drop Floaters {removeFloaters ? 'ON' : 'OFF'}
            </Button>
          </div>

          <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] p-2">
            <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--muted)]">
              <span>Triangle Pipeline (Tris)</span>
              <span className="font-mono text-foreground">
                {res.sourceTris} → {res.finalTris}
              </span>
            </div>
            <svg
              viewBox="0 0 220 62"
              className="h-[62px] w-full"
              role="img"
              aria-label="Mesh triangle count before repair, after repair, and after QEM decimation"
            >
              <text x={4} y={14} fill="#94a3b8" fontSize={8.5} fontFamily="ui-monospace, monospace">
                INPUT
              </text>
              <rect x={56} y={5} width={srcBarW} height={11} rx={2} fill="#64748b" fillOpacity={0.85} />
              <text x={216} y={14} textAnchor="end" fill="#e2e8f0" fontSize={8.5} fontFamily="ui-monospace, monospace">
                {res.sourceTris}
              </text>

              <text x={4} y={33} fill="#94a3b8" fontSize={8.5} fontFamily="ui-monospace, monospace">
                REPAIR
              </text>
              <rect x={56} y={24} width={repBarW} height={11} rx={2} fill="#38bdf8" fillOpacity={0.85} />
              <text x={216} y={33} textAnchor="end" fill="#e2e8f0" fontSize={8.5} fontFamily="ui-monospace, monospace">
                {res.repairedTris}
              </text>

              <text x={4} y={52} fill="#94a3b8" fontSize={8.5} fontFamily="ui-monospace, monospace">
                QEM
              </text>
              <rect x={56} y={43} width={finBarW} height={11} rx={2} fill="var(--accent)" fillOpacity={0.95} />
              <text x={216} y={52} textAnchor="end" fill="#e2e8f0" fontSize={8.5} fontFamily="ui-monospace, monospace">
                {res.finalTris}
              </text>
            </svg>
          </div>

          <MetricGrid>
            <MetricCard
              label="Holes / Filled"
              value={`${diag?.holes.length ?? 0} / ${rep?.holesFilled ?? 0}`}
            />
            <MetricCard
              label="Fixed Defects"
              value={`${(rep?.degenerateRemoved ?? 0) + (rep?.duplicatesRemoved ?? 0)}d · ${rep?.flipped ?? 0}f · ${rep?.floatersRemoved ?? 0}fl`}
            />
            <MetricCard
              label="QEM Hausdorff"
              value={
                dec?.distance
                  ? `${dec.distance.hausdorff.toFixed(3)} mm`
                  : '0.000 mm'
              }
            />
            <MetricCard
              label="STL→STEP"
              value={
                res.stepReport
                  ? `${res.stepReport.analyticFaces} faces`
                  : 'Open / Mesh'
              }
            />
          </MetricGrid>

          <div className="grid grid-cols-2 gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={!res.valid}
              onClick={handleLoadMesh}
              data-cad-action="load-repaired-mesh-3d"
            >
              Load Mesh in 3D
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!res.stepText}
              onClick={() =>
                res.stepText &&
                downloadStepText(`${res.bodyName}.stp`, res.stepText)
              }
              data-cad-action="download-stl-to-step"
            >
              STL → STEP (.stp)
            </Button>
          </div>

          {statusMsg && (
            <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] px-2 py-1 text-[10.5px] text-foreground">
              {statusMsg}
            </div>
          )}

          {res.error && (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1 text-[10.5px] text-destructive"
            >
              {res.error}
            </div>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
