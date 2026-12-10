import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import {
  InspectorSection,
  MetricCard,
  MetricGrid,
} from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  BREP_INERTIA_DEFAULTS,
  evaluateBrepUrdfInertia,
  LINK_ALLOY_DENSITY_OPTIONS,
} from './brepUrdfInertiaPanelModel';

export interface BrepUrdfInertiaSectionProps {
  readonly doc: StudioDoc;
}

export function BrepUrdfInertiaSection({ doc }: BrepUrdfInertiaSectionProps) {
  const [alloyId, setAlloyId] = useState(BREP_INERTIA_DEFAULTS.alloyId);

  const res = useMemo(
    () =>
      evaluateBrepUrdfInertia(doc, {
        alloyId,
        linkName: BREP_INERTIA_DEFAULTS.linkName,
      }),
    [doc, alloyId],
  );

  const svgUri = useMemo(
    () =>
      res.inertiaSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.inertiaSvg)}`
        : '',
    [res.inertiaSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-brep-urdf-inertia-section="true">
      <InspectorSection
        title="Live B-Rep SI Inertia &amp; URDF/MJCF Parser"
        meta={
          res.valid && (
            <Badge variant="secondary" className="font-mono text-[10px]">
              {res.sourceUsed === 'active-doc' ? 'LIVE B-REP' : 'DEMO'} ·{' '}
              {res.massDriftPct.toFixed(2)}% DRIFT
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Link Alloy Density (g/cm³)</span>
            <NativeSelect
              aria-label="Link Alloy Density"
              value={alloyId}
              onChange={(e) =>
                setAlloyId(
                  e.target.value as typeof BREP_INERTIA_DEFAULTS.alloyId,
                )
              }
              className="h-7 text-[11px]"
            >
              {LINK_ALLOY_DENSITY_OPTIONS.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          {res.valid && res.inertial ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="SI Mass"
                  value={`${(res.inertial.massKg * 1000).toFixed(1)} g`}
                />
                <MetricCard
                  label="Volume"
                  value={`${(res.inertial.volumeMM3 / 1000).toFixed(2)} cm³`}
                />
                <MetricCard
                  label="URDF Links"
                  value={`${res.urdfLinkCount} parsed`}
                />
                <MetricCard
                  label="MJCF Bodies"
                  value={`${res.mjcfBodyCount} inertial`}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="Live B-Rep SI inertia tensor and URDF/MJCF round-trip parity"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'B-Rep URDF inertia calculation failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
