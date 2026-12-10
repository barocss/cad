import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  buildNurbsSewDemoDoc,
  qualifyStudioNurbsSewDoc,
  readNurbsSewDemoPreset,
  runStudioNurbsSewRefusalAudit,
  type StudioNurbsSewRefusalAudit,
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
import { evaluateStudioClassASeamAudit } from './classASeamAuditModel';

interface NurbsSurfaceJoinPanelProps {
  readonly doc: StudioDoc;
  readonly onCommit: (next: StudioDoc) => void;
}

type NurbsLabTab = 'class-a-audit' | 'sew-fixture';

/**
 * Interactive Class-A Seam Continuity Audit (G0/G1/G2/G3) & Native NURBS Surface-Joining Qualification Panel.
 */
export function NurbsSurfaceJoinPanel({ doc, onCommit }: NurbsSurfaceJoinPanelProps) {
  const preset = useMemo(() => readNurbsSewDemoPreset(doc), [doc]);
  const readout = useMemo(() => (preset ? qualifyStudioNurbsSewDoc(doc) : null), [doc, preset]);
  const [tab, setTab] = useState<NurbsLabTab>(() => (preset ? 'sew-fixture' : 'class-a-audit'));
  const [refusalAudit, setRefusalAudit] = useState<StudioNurbsSewRefusalAudit | null>(null);

  const seamReport = useMemo(() => evaluateStudioClassASeamAudit(doc), [doc]);

  const selectPreset = (nextPreset: 'quarter-r5-h8' | 'quarter-r8-h12', tol = preset?.toleranceMM ?? 0.0001) => {
    setRefusalAudit(null);
    onCommit(buildNurbsSewDemoDoc(nextPreset, tol));
  };

  return (
    <div className="flex flex-col gap-2.5" data-nurbs-join-panel="true">
      <DockTabs>
        <DockTab
          active={tab === 'class-a-audit'}
          onClick={() => setTab('class-a-audit')}
          cadTabId="nurbs-class-a-audit"
        >
          Class-A Seams
        </DockTab>
        <DockTab
          active={tab === 'sew-fixture'}
          onClick={() => setTab('sew-fixture')}
          cadTabId="nurbs-sew-fixture"
        >
          NURBS Sew Fixture
        </DockTab>
      </DockTabs>

      {tab === 'class-a-audit' ? (
        seamReport ? (
          <div className="flex flex-col gap-2.5" data-cad-panel="class-a-seam-audit">
            <InspectorSection
              title="Live B-rep Seam Continuity (G0–G3)"
              meta={
                <Badge
                  variant={seamReport.audit.countsByGrade.broken === 0 ? 'secondary' : 'destructive'}
                  className="font-mono text-[10px]"
                >
                  {seamReport.audit.countsByGrade.broken === 0
                    ? `${seamReport.audit.totalSeams} Watertight`
                    : `${seamReport.audit.countsByGrade.broken} Broken`}
                </Badge>
              }
            >
              <MetricGrid>
                <MetricCard label="Total Seams" value={seamReport.audit.totalSeams} />
                <MetricCard label="Smooth (G1+)" value={`${seamReport.smoothRatioPct.toFixed(0)}%`} />
                <MetricCard
                  label="Worst G0 Gap"
                  value={`${seamReport.audit.worstG0GapMM.toExponential(1)} mm`}
                />
                <MetricCard
                  label="Worst G1 Angle"
                  value={`${seamReport.audit.worstG1AngleDeg.toFixed(1)}°`}
                />
                <MetricCard
                  label="Worst G2 Δκ"
                  value={`${seamReport.audit.worstG2CurvatureJump.toFixed(4)} mm⁻¹`}
                  wide
                />
              </MetricGrid>
            </InspectorSection>

            <InspectorSection title="Grade Distribution">
              <div className="flex flex-wrap gap-1">
                {seamReport.grades.map((g) => (
                  <Badge
                    key={g.grade}
                    variant={
                      g.grade === 'broken' && g.count > 0
                        ? 'destructive'
                        : g.count > 0
                          ? 'secondary'
                          : 'outline'
                    }
                    className="font-mono text-[10px]"
                  >
                    {g.grade}: {g.count}
                  </Badge>
                ))}
              </div>
            </InspectorSection>

            {seamReport.topSeams.length > 0 && (
              <InspectorSection title="Critical Seams">
                <div className="flex flex-col gap-1">
                  {seamReport.topSeams.map((s) => (
                    <div
                      key={s.id}
                      className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-[var(--studio-field)] px-2 py-1 text-[11px]"
                    >
                      <span className="truncate font-mono text-foreground">{s.label}</span>
                      <div className="flex items-center gap-1.5 font-mono text-[10px] text-muted-foreground tabular-nums">
                        <span>{s.maxG1AngleDeg.toFixed(1)}°</span>
                        <Badge
                          variant={s.grade === 'broken' ? 'destructive' : 'outline'}
                          className="px-1 py-0 text-[9.5px]"
                        >
                          {s.grade}
                        </Badge>
                      </div>
                    </div>
                  ))}
                </div>
              </InspectorSection>
            )}
          </div>
        ) : (
          <div className="text-[11.5px] text-muted-foreground">
            Model at least one solid body to inspect live Class-A B-rep seam continuity.
          </div>
        )
      ) : !preset || !readout ? (
        <InspectorSection title="NURBS &amp; Surface Join Qualification">
          <p className="m-0 text-[11.5px] leading-relaxed text-muted-foreground">
            Load the trimmed-wall NURBS Sew qualification fixture to inspect analytic volume, coedge pairing,
            and SURF-03/04/07/09 seam-coverage audits.
          </p>
          <Button
            type="button"
            size="xs"
            variant="default"
            onClick={() => onCommit(buildNurbsSewDemoDoc())}
          >
            Load NURBS Join Demo
          </Button>
        </InspectorSection>
      ) : (
        <InspectorSection
          title="NURBS &amp; Surface Join"
          meta={
            <Badge variant={readout.qualified ? 'secondary' : 'destructive'} className="font-mono text-[10px]">
              {readout.qualified ? 'QUALIFIED' : 'CHECK'}
            </Badge>
          }
        >
          <MetricGrid>
            <MetricCard
              label="Sew Solid"
              value={`R=${preset.radiusMM} · H=${preset.heightMM} mm (${readout.faceCount}f)`}
              wide
            />
            <MetricCard
              label="Volume"
              value={`${readout.measuredVolumeMM3.toFixed(1)} mm³`}
            />
            <MetricCard
              label="Native Area"
              value={`${readout.measuredNativeAreaMM2.toFixed(1)} mm²`}
            />
            <MetricCard
              label="Wall Radius Err"
              value={`${readout.maxWallRadiusErrorMM.toExponential(1)} mm`}
            />
            <MetricCard
              label="SURF Oracles"
              value={`${readout.kernelReport.constructions.filter((c) => c.passed).length}/${readout.kernelReport.constructions.length} PASS`}
            />
          </MetricGrid>

          <div className="flex flex-wrap gap-1">
            <Button
              type="button"
              size="xs"
              variant={preset.preset === 'quarter-r5-h8' ? 'secondary' : 'outline'}
              onClick={() => selectPreset('quarter-r5-h8')}
            >
              Quarter R5×H8
            </Button>
            <Button
              type="button"
              size="xs"
              variant={preset.preset === 'quarter-r8-h12' ? 'secondary' : 'outline'}
              onClick={() => selectPreset('quarter-r8-h12')}
            >
              Quarter R8×H12
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => selectPreset(preset.preset, preset.toleranceMM === 0.00001 ? 0.0001 : 0.00001)}
            >
              Tol {preset.toleranceMM} mm
            </Button>
            <Button
              type="button"
              size="xs"
              variant="default"
              onClick={() => {
                void runStudioNurbsSewRefusalAudit(doc).then(setRefusalAudit);
              }}
            >
              Run 4 Sew Refusal Probes
            </Button>
          </div>

          {refusalAudit && (
            <div
              className="rounded-md border border-[var(--studio-accent-border)] bg-[var(--studio-accent-soft)] px-2 py-1.5 text-[11px] text-foreground"
              data-nurbs-refusal-audit="true"
            >
              {refusalAudit.summary}
            </div>
          )}
        </InspectorSection>
      )}
    </div>
  );
}
