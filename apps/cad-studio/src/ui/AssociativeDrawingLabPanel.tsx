import { useMemo, useState } from 'react';
import {
  FLANGE_DRAWING_VARIANTS,
  buildAssociativeFlangeSheet,
  buildFlangeDrawingStudioDoc,
  runAssociativeDrawingStressSuite,
  type AssociativeDrawingStressReport,
  type FlangeDrawingVariant,
} from '@barocss/cad-model/app';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';

export interface AssociativeDrawingLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

export function AssociativeDrawingLabPanel({ onCommit }: AssociativeDrawingLabPanelProps) {
  const [variant, setVariant] = useState<FlangeDrawingVariant>(FLANGE_DRAWING_VARIANTS[1]);
  const [report, setReport] = useState<AssociativeDrawingStressReport | null>(null);

  const liveSheet = useMemo(() => buildAssociativeFlangeSheet(variant), [variant]);
  const svgDataUri = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(liveSheet.svg)}`,
    [liveSheet.svg],
  );

  const loadVariant = (next: FlangeDrawingVariant) => {
    setVariant(next);
    onCommit(buildFlangeDrawingStudioDoc(next), true);
  };

  const runSuite = () => {
    onCommit(buildFlangeDrawingStudioDoc(variant), true);
    setReport(runAssociativeDrawingStressSuite());
  };

  return (
    <div className="block" data-assoc-drawing-lab-panel="true">
      <div className="block-title">ASSOCIATIVE 2D DRAWING &amp; GD&amp;T</div>
      <div className="kv">
        <span>Active Flange</span>
        <span className="mono">
          Rev {liveSheet.rev} · {liveSheet.measuredWidthMM}×{liveSheet.measuredHeightMM} mm (Ø{liveSheet.pilotDiamMM})
        </span>
      </div>
      <div className="kv">
        <span>Section A-A</span>
        <span className="mono">
          {liveSheet.sectionAreaMM2} mm² · {liveSheet.sectionHatchLineCount} ISO hatches
        </span>
      </div>
      <div className="kv">
        <span>Views / GD&amp;T</span>
        <span className="mono">
          {liveSheet.viewCount} views · {liveSheet.resolvedDimensionCount} dims · {liveSheet.gdtFrameCount} FCF · {liveSheet.datumCount} datums
        </span>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
        {FLANGE_DRAWING_VARIANTS.slice(0, 3).map(v => (
          <Button
            key={v.rev}
            type="button"
            size="xs"
            variant={variant.rev === v.rev ? 'secondary' : 'outline'}
            onClick={() => loadVariant(v)}
          >
            {v.label}
          </Button>
        ))}
        <Button type="button" size="xs" variant="default" onClick={runSuite}>
          Run Associative Drawing Suite
        </Button>
      </div>

      <div
        style={{
          marginTop: 8,
          background: '#ffffff',
          borderRadius: 4,
          padding: 4,
          border: '1px solid rgba(255,255,255,0.16)',
        }}
      >
        <img
          src={svgDataUri}
          alt={`Associative A3 2D drawing sheet Rev ${liveSheet.rev}`}
          style={{ width: '100%', height: 'auto', display: 'block' }}
        />
      </div>

      {report && (
        <div className="kv" style={{ marginTop: 8 }} data-assoc-drawing-lab-report="true">
          <span>Drawing Audit</span>
          <span className="mono">
            {report.qualified ? 'QUALIFIED' : 'FAILED'} · {report.summary}
          </span>
        </div>
      )}
    </div>
  );
}
