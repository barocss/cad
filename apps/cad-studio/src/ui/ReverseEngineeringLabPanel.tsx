import { useMemo, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  REVERSE_SCAN_PRESETS,
  buildReverseEngineeringStudioDoc,
  evaluateReverseScanPresetLive,
  runReverseEngineeringStressSuite,
  type ReverseEngineeringStressReport,
  type ReverseScanPreset,
} from '@barocss/cad-model/app';
import { Button } from '@/components/ui/button';
import { DockTab, DockTabs } from '@/components/ui/inspector';
import { HybridReverseEngSection } from './HybridReverseEngSection';
import { MeshRepairQemSection } from './MeshRepairQemSection';
import { PointCloudSectionFitSection } from './PointCloudSectionFitSection';
import { ProfileSimilaritySection } from './ProfileSimilaritySection';
import { RansacScanFitSection } from './RansacScanFitSection';
import { CmmInspectionSection } from './CmmInspectionSection';

export interface ReverseEngineeringLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type ReverseEngTab = 'point-cloud' | 'hybrid-mesh' | 'similarity' | 'repair';

export function ReverseEngineeringLabPanel({
  doc,
  onCommit,
}: ReverseEngineeringLabPanelProps) {
  const [tab, setTab] = useState<ReverseEngTab>('hybrid-mesh');
  const [scanSubMode, setScanSubMode] = useState<'scan-brep' | 'octree-section' | 'ransac-fit' | 'cmm-5axis'>('scan-brep');
  const [preset, setPreset] = useState<ReverseScanPreset>(REVERSE_SCAN_PRESETS[0]);
  const [audit, setAudit] = useState<ReverseEngineeringStressReport | null>(null);

  const live = useMemo(() => evaluateReverseScanPresetLive(preset), [preset]);
  const svgUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(live.heatmapSvg)}`,
    [live.heatmapSvg],
  );
  const r = live.reconstruction;

  const selectPreset = (next: ReverseScanPreset) => {
    setPreset(next);
    onCommit(buildReverseEngineeringStudioDoc(next), true);
  };

  const runSuite = () => {
    const res = runReverseEngineeringStressSuite();
    setAudit(res);
    onCommit(buildReverseEngineeringStudioDoc(preset), true);
  };

  return (
    <div className="flex flex-col gap-2.5" data-reverse-engineering-lab-panel="true">
      <DockTabs>
        <DockTab
          active={tab === 'hybrid-mesh'}
          onClick={() => setTab('hybrid-mesh')}
          cadTabId="reverse-hybrid-mesh"
        >
          Mesh→CAD
        </DockTab>
        <DockTab
          active={tab === 'point-cloud'}
          onClick={() => setTab('point-cloud')}
          cadTabId="reverse-point-cloud"
        >
          Scan
        </DockTab>
        <DockTab
          active={tab === 'similarity'}
          onClick={() => setTab('similarity')}
          cadTabId="reverse-similarity"
        >
          Sim
        </DockTab>
        <DockTab
          active={tab === 'repair'}
          onClick={() => setTab('repair')}
          cadTabId="reverse-repair"
        >
          Repair
        </DockTab>
      </DockTabs>

      {tab === 'hybrid-mesh' ? (
        <HybridReverseEngSection doc={doc} onCommit={onCommit} />
      ) : tab === 'similarity' ? (
        <ProfileSimilaritySection />
      ) : tab === 'repair' ? (
        <MeshRepairQemSection doc={doc} onCommit={onCommit} />
      ) : (
        <div className="flex flex-col gap-1.5" data-reverse-point-cloud-panel="true">
          <div className="grid grid-cols-4 gap-1">
            <Button
              type="button"
              size="xs"
              variant={scanSubMode === 'scan-brep' ? 'secondary' : 'outline'}
              onClick={() => setScanSubMode('scan-brep')}
              data-cad-tab="scan-sub-brep"
            >
              B-Rep
            </Button>
            <Button
              type="button"
              size="xs"
              variant={scanSubMode === 'octree-section' ? 'secondary' : 'outline'}
              onClick={() => setScanSubMode('octree-section')}
              data-cad-tab="scan-sub-octree"
            >
              Octree
            </Button>
            <Button
              type="button"
              size="xs"
              variant={scanSubMode === 'ransac-fit' ? 'secondary' : 'outline'}
              onClick={() => setScanSubMode('ransac-fit')}
              data-cad-tab="scan-sub-ransac"
            >
              RANSAC
            </Button>
            <Button
              type="button"
              size="xs"
              variant={scanSubMode === 'cmm-5axis' ? 'secondary' : 'outline'}
              onClick={() => setScanSubMode('cmm-5axis')}
              data-cad-tab="scan-sub-cmm"
            >
              CMM
            </Button>
          </div>
          {scanSubMode === 'octree-section' ? (
            <PointCloudSectionFitSection doc={doc} />
          ) : scanSubMode === 'ransac-fit' ? (
            <RansacScanFitSection />
          ) : scanSubMode === 'cmm-5axis' ? (
            <CmmInspectionSection />
          ) : (
          <>
          <div className="block-title mb-0">
            REVERSE ENGINEERING · SCAN TO B-REP
          </div>

          <div className="kv">
            <span className="k">Scan Cloud</span>
            <span className="v">
              {(r.pointCount / 1e6).toFixed(2)}M pts · {r.elapsedMs} ms · {r.outlierCount.toLocaleString()} outliers filtered
            </span>
          </div>
          <div className="kv">
            <span className="k">Fitted B-Rep</span>
            <span className="v">
              {r.brepCheck.valid ? 'VALID' : 'INVALID'} · R{r.outerCylinder.radiusMM.toFixed(2)} / Bore R{r.innerBoreCylinder.radiusMM.toFixed(2)} · {r.boltHoles.length} bolts
            </span>
          </div>
          <div className="kv">
            <span className="k">Deviation</span>
            <span className="v">
              RMS {r.rmsDeviationMM.toFixed(4)} mm · {(r.inToleranceRatio * 100).toFixed(1)}% in ±{r.toleranceMM} mm
            </span>
          </div>

          <div className="flex flex-wrap gap-1">
            {REVERSE_SCAN_PRESETS.map(p => (
              <Button
                key={p.id}
                type="button"
                size="xs"
                variant={preset.id === p.id ? 'secondary' : 'outline'}
                onClick={() => selectPreset(p)}
              >
                {p.label}
              </Button>
            ))}
            <Button type="button" size="xs" variant="default" onClick={runSuite}>
              Run 1M-Point Scan-to-B-Rep Suite
            </Button>
          </div>

          <div className="overflow-hidden rounded-md border border-[var(--line-soft)] bg-[#0f172a]">
            <img
              src={svgUri}
              alt={`Scan-to-CAD deviation heatmap for ${preset.label}`}
              className="block w-full"
            />
          </div>

          {audit && (
            <div className="kv">
              <span className="k">Scan Audit</span>
              <span className="v">
                {audit.qualified ? 'QUALIFIED' : 'FAILED'} · {audit.summary}
              </span>
            </div>
          )}
          </>
          )}
        </div>
      )}
    </div>
  );
}
