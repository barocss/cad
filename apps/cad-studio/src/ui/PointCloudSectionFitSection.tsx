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
  evaluateMeshSectionFit,
  evaluateOctreeScan,
  MESH_SECTION_FIT_DEFAULTS,
  OCTREE_CLOUD_PRESETS,
  OCTREE_SCAN_DEFAULTS,
  SECTION_PLANE_OPTIONS,
  type PointCloudSectionMode,
  type SectionPlaneId,
} from './pointCloudSectionPanelModel';

export interface PointCloudSectionFitSectionProps {
  readonly doc: StudioDoc;
}

export function PointCloudSectionFitSection({
  doc,
}: PointCloudSectionFitSectionProps) {
  const [mode, setMode] = useState<PointCloudSectionMode>('octree-scan');

  // Octree state
  const [presetId, setPresetId] = useState(OCTREE_SCAN_DEFAULTS.presetId);
  const [ratioPct, setRatioPct] = useState(
    Math.round(OCTREE_SCAN_DEFAULTS.downsampleRatio * 100),
  );
  const [rayX, setRayX] = useState(OCTREE_SCAN_DEFAULTS.rayOffsetX);
  const [rayTol, setRayTol] = useState(OCTREE_SCAN_DEFAULTS.rayTolMM);

  // Section fit state
  const [plane, setPlane] = useState<SectionPlaneId>(
    MESH_SECTION_FIT_DEFAULTS.plane,
  );
  const [offsetPct, setOffsetPct] = useState(
    Math.round(MESH_SECTION_FIT_DEFAULTS.offsetFrac * 100),
  );
  const [useActiveDoc, setUseActiveDoc] = useState(
    MESH_SECTION_FIT_DEFAULTS.useActiveDoc,
  );

  const octreeRes = useMemo(
    () =>
      mode === 'octree-scan'
        ? evaluateOctreeScan({
            presetId,
            downsampleRatio: ratioPct / 100,
            rayOffsetX: rayX,
            rayTolMM: rayTol,
          })
        : null,
    [mode, presetId, ratioPct, rayX, rayTol],
  );

  const sectionRes = useMemo(
    () =>
      mode === 'section-fit'
        ? evaluateMeshSectionFit(doc, {
            plane,
            offsetFrac: offsetPct / 100,
            useActiveDoc,
          })
        : null,
    [mode, doc, plane, offsetPct, useActiveDoc],
  );

  const octreeUri = useMemo(
    () =>
      octreeRes?.previewSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(octreeRes.previewSvg)}`
        : '',
    [octreeRes?.previewSvg],
  );

  const sectionUri = useMemo(
    () =>
      sectionRes?.sectionSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sectionRes.sectionSvg)}`
        : '',
    [sectionRes?.sectionSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-pointcloud-section-fit="true">
      <div className="grid grid-cols-2 gap-1">
        <Button
          type="button"
          size="xs"
          variant={mode === 'octree-scan' ? 'secondary' : 'outline'}
          onClick={() => setMode('octree-scan')}
          data-cad-tab="scan-octree-lod"
        >
          Octree &amp; Ray
        </Button>
        <Button
          type="button"
          size="xs"
          variant={mode === 'section-fit' ? 'secondary' : 'outline'}
          onClick={() => setMode('section-fit')}
          data-cad-tab="scan-section-fit"
        >
          Section Fit
        </Button>
      </div>

      {mode === 'octree-scan' ? (
        <InspectorSection
          title="Point-Cloud Octree &amp; Raycast Picker"
          meta={
            octreeRes?.valid && (
              <Badge
                variant={
                  octreeRes.rayHitIndex !== null ? 'secondary' : 'outline'
                }
                className="font-mono text-[10px]"
              >
                {octreeRes.rayHitIndex !== null ? 'RAY HIT' : 'MISS'}
              </Badge>
            )
          }
        >
          <div className="flex flex-col gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Scan Cloud Dataset</span>
              <NativeSelect
                aria-label="Scan Cloud Dataset"
                value={presetId}
                onChange={(e) =>
                  setPresetId(
                    e.target.value as typeof OCTREE_SCAN_DEFAULTS.presetId,
                  )
                }
                className="h-7 text-[11px]"
              >
                {OCTREE_CLOUD_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>LOD %</span>
                <Input
                  type="number"
                  min="5"
                  max="100"
                  step="5"
                  value={ratioPct}
                  onChange={(e) =>
                    setRatioPct(
                      Math.max(5, Math.min(100, Number(e.target.value) || 25)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Ray X</span>
                <Input
                  type="number"
                  min="-40"
                  max="40"
                  step="4"
                  value={rayX}
                  onChange={(e) =>
                    setRayX(Math.max(-40, Math.min(40, Number(e.target.value) || 0)))
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Tol mm</span>
                <Input
                  type="number"
                  min="0.5"
                  max="12"
                  step="0.5"
                  value={rayTol}
                  onChange={(e) =>
                    setRayTol(
                      Math.max(0.5, Math.min(12, Number(e.target.value) || 3.5)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
            </div>

            {octreeRes?.valid ? (
              <>
                <MetricGrid>
                  <MetricCard
                    label="Kept / Raw"
                    value={`${octreeRes.keptPoints} / ${octreeRes.rawPoints}`}
                  />
                  <MetricCard
                    label="Octree Nodes"
                    value={`${octreeRes.octreeNodes}`}
                  />
                  <MetricCard
                    label="LOD Reduction"
                    value={`−${octreeRes.reductionPct.toFixed(1)}%`}
                  />
                  <MetricCard
                    label="Ray Distance"
                    value={
                      octreeRes.rayPerpMM !== null
                        ? `${octreeRes.rayPerpMM.toFixed(2)} mm`
                        : 'No Hit'
                    }
                  />
                </MetricGrid>

                {octreeUri && (
                  <img
                    src={octreeUri}
                    alt="Point-cloud octree voxel LOD and raycast pick preview"
                    className="w-full rounded border border-border/60 bg-[#0f172a]"
                  />
                )}
              </>
            ) : (
              <p className="m-0 text-[11px] text-destructive">
                {octreeRes?.error ?? 'Octree scan evaluation failed.'}
              </p>
            )}
          </div>
        </InspectorSection>
      ) : (
        <InspectorSection
          title="Mesh Cross-Section Analytic Curve Fit"
          meta={
            sectionRes?.fit && (
              <Badge variant="secondary" className="font-mono text-[10px]">
                {sectionRes.fit.report.loopCount} LOOPS
              </Badge>
            )
          }
        >
          <div className="flex flex-col gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Section Cutting Plane</span>
              <NativeSelect
                aria-label="Section Cutting Plane"
                value={plane}
                onChange={(e) => setPlane(e.target.value as SectionPlaneId)}
                className="h-7 text-[11px]"
              >
                {SECTION_PLANE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
                <span>Slice Pos (%)</span>
                <Input
                  type="number"
                  min="10"
                  max="90"
                  step="10"
                  value={offsetPct}
                  onChange={(e) =>
                    setOffsetPct(
                      Math.max(10, Math.min(90, Number(e.target.value) || 50)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-[11px]"
                />
              </label>
              <div className="flex flex-col justify-end">
                <Button
                  type="button"
                  size="xs"
                  variant={useActiveDoc ? 'secondary' : 'outline'}
                  onClick={() => setUseActiveDoc((v) => !v)}
                >
                  {useActiveDoc ? 'Source: Live Doc' : 'Source: Demo'}
                </Button>
              </div>
            </div>

            {sectionRes?.valid && sectionRes.fit ? (
              <>
                <MetricGrid>
                  <MetricCard
                    label="Lines / Arcs"
                    value={`${sectionRes.fit.report.lineCount}L · ${sectionRes.fit.report.arcCount}A`}
                  />
                  <MetricCard
                    label="Full Circles"
                    value={`${sectionRes.fit.report.circleCount}`}
                  />
                  <MetricCard
                    label="Max Fit Dev"
                    value={`${sectionRes.fit.report.maxDeviationMM.toFixed(3)} mm`}
                  />
                  <MetricCard
                    label="Slice Offset"
                    value={`${sectionRes.offsetMM.toFixed(1)} mm`}
                  />
                </MetricGrid>

                {sectionUri && (
                  <img
                    src={sectionUri}
                    alt="Fitted analytic lines, arcs and circles from mesh cross-section"
                    className="w-full rounded border border-border/60 bg-[#0f172a]"
                  />
                )}
              </>
            ) : (
              <p className="m-0 text-[11px] text-destructive">
                {sectionRes?.error ?? 'Section curve fit failed.'}
              </p>
            )}
          </div>
        </InspectorSection>
      )}
    </div>
  );
}
