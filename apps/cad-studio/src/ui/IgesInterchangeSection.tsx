import { useMemo, useState } from 'react';
import type { InterchangeLengthUnit } from '@barocss/cad-interop/interchange-report';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  IGES_INTERCHANGE_DEFAULTS,
  IGES_MODEL_PRESETS,
  INTERCHANGE_UNIT_OPTIONS,
  STL_VARIANT_OPTIONS,
  runIgesInterchangeAudit,
  type IgesModelPresetId,
} from './igesInterchangePanelModel';

function downloadIgesText(filename: string, text: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([text], { type: 'model/iges;charset=ascii' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

const FIDELITY_SHORT_LABELS: Readonly<Record<string, string>> = {
  'exact-nurbs-geometry': 'Exact NURBS',
  'exact-brep': 'Exact B-Rep',
  'approximated-mesh': 'Tri Mesh',
  'projected-2d': '2D Proj',
};

export function IgesInterchangeSection() {
  const [presetId, setPresetId] = useState<IgesModelPresetId>(
    IGES_INTERCHANGE_DEFAULTS.presetId,
  );
  const [stlUnit, setStlUnit] = useState<InterchangeLengthUnit>(
    IGES_INTERCHANGE_DEFAULTS.stlUnit,
  );
  const [stlVariant, setStlVariant] = useState<'binary' | 'ascii-named-faces'>(
    IGES_INTERCHANGE_DEFAULTS.stlVariant,
  );

  const audit = useMemo(
    () =>
      runIgesInterchangeAudit({
        presetId,
        stlUnit,
        stlVariant,
      }),
    [presetId, stlUnit, stlVariant],
  );

  const exp = audit.igesExportReport;
  const imp = audit.igesImportReport;

  return (
    <div
      className="flex flex-col gap-2.5"
      data-iges-interchange-section="true"
    >
      <InspectorSection
        title="IGES 5.3 NURBS &amp; Fidelity Matrix"
        meta={
          <Badge
            variant={audit.roundTripVerified ? 'secondary' : 'destructive'}
            className="font-mono text-[10px]"
          >
            {audit.roundTripVerified ? 'IGES 5.3 OK' : 'CHECK'}
          </Badge>
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>NURBS Model Preset</span>
            <NativeSelect
              aria-label="IGES NURBS Model Preset"
              value={presetId}
              onChange={(e) => setPresetId(e.target.value as IgesModelPresetId)}
              className="h-7 text-[11px]"
              data-cad-field="iges-preset"
            >
              {IGES_MODEL_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>STL Unit</span>
              <NativeSelect
                aria-label="STL Output Unit"
                value={stlUnit}
                onChange={(e) =>
                  setStlUnit(e.target.value as InterchangeLengthUnit)
                }
                className="h-7 text-[11px]"
                data-cad-field="iges-stl-unit"
              >
                {INTERCHANGE_UNIT_OPTIONS.map((u) => (
                  <option key={u.value} value={u.value}>
                    {u.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>STL Variant</span>
              <NativeSelect
                aria-label="STL Variant"
                value={stlVariant}
                onChange={(e) =>
                  setStlVariant(
                    e.target.value as 'binary' | 'ascii-named-faces',
                  )
                }
                className="h-7 text-[11px]"
              >
                {STL_VARIANT_OPTIONS.map((v) => (
                  <option key={v.value} value={v.value}>
                    {v.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
          </div>

          <MetricGrid>
            <MetricCard
              label="IGES Entities"
              value={
                imp
                  ? `${imp.curveCount}×126 · ${imp.surfaceCount}×128`
                  : '0'
              }
            />
            <MetricCard
              label="80-Col Records"
              value={
                exp
                  ? `D:${exp.records.D} · P:${exp.records.P}`
                  : '—'
              }
            />
            <MetricCard
              label="Round-Trip"
              value={audit.roundTripVerified ? 'BIT-VERIFIED' : 'FAILED'}
            />
            <MetricCard
              label="IGES Payload"
              value={`${(audit.igesBytes / 1024).toFixed(1)} KB`}
            />
          </MetricGrid>

          {audit.matrix && (
            <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] p-2">
              <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--muted)]">
                <span>Multi-Format Matrix</span>
                <span className="font-mono text-foreground">
                  3 formats
                </span>
              </div>
              <div className="flex flex-col gap-1">
                {audit.matrix.rows.map((row) => (
                  <div
                    key={row.format}
                    className="flex items-center justify-between rounded bg-[#0f172a] px-2 py-1 text-[10px]"
                  >
                    <span className="font-mono font-semibold uppercase text-foreground">
                      {row.format}
                    </span>
                    <span className="text-[var(--muted)]">
                      {FIDELITY_SHORT_LABELS[row.fidelity] ?? row.fidelity} · {row.outputLengthUnit}
                    </span>
                    <span className="font-mono text-foreground">
                      {(row.outputBytes / 1024).toFixed(1)} KB
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={!audit.valid}
            onClick={() =>
              downloadIgesText(`${audit.documentId}.igs`, audit.igesText)
            }
            className="w-full"
            data-cad-action="download-iges-53"
          >
            Export IGES 5.3 ASCII (.igs)
          </Button>

          {audit.error && (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1 text-[10.5px] text-destructive"
            >
              {audit.error}
            </div>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
