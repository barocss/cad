import { useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  OPEN_CAD_SCRIPTING_PRESETS,
  runOpenCadScriptingSuite,
  type OpenCadScriptingPreset,
  type OpenCadScriptingSuiteResult,
} from '@barocss/cad-model/app';
import { Button } from '@/components/ui/button';

export interface OpenCadScriptingLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

const PRESET_LIST: readonly OpenCadScriptingPreset[] = ['qrd-skyline', 'radial-wave', 'high-relief'];

export function OpenCadScriptingLabPanel({ onCommit }: OpenCadScriptingLabPanelProps) {
  const [preset, setPreset] = useState<OpenCadScriptingPreset>('qrd-skyline');
  const [result, setResult] = useState<OpenCadScriptingSuiteResult | null>(null);

  const runSuite = (nextPreset: OpenCadScriptingPreset) => {
    const out = runOpenCadScriptingSuite(nextPreset);
    setPreset(nextPreset);
    setResult(out);
    onCommit(out.doc, true);
  };

  const svgDataUri = result
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.graphSvg)}`
    : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="block-title" style={{ marginBottom: 0 }}>
        OPEN CAD SCRIPTING · NODE GRAPH &amp; SANDBOX SDK
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        {PRESET_LIST.map(id => (
          <Button
            key={id}
            type="button"
            size="xs"
            variant={preset === id ? 'secondary' : 'outline'}
            onClick={() => runSuite(id)}
          >
            {OPEN_CAD_SCRIPTING_PRESETS[id].label}
          </Button>
        ))}
      </div>

      <div>
        <Button
          type="button"
          size="xs"
          variant="default"
          onClick={() => runSuite(preset)}
        >
          Run 61-Node Diffuser &amp; Sandbox Suite
        </Button>
      </div>

      {result && (
        <>
          <div className="inspector-grid" style={{ fontSize: 11, rowGap: 4 }}>
            <div className="muted">Visual Graph</div>
            <div>
              {result.totalNodes} nodes · {result.totalEdges} edges · {result.solidCount} watertight solids
            </div>

            <div className="muted">Dirty Cache</div>
            <div>
              Frame drag {result.frameDragMs.toFixed(2)} ms ({result.frameDragCachedCount} cached /{' '}
              {result.frameDragRecomputedCount} dirty) · Wave drag {result.ampDragMs.toFixed(2)} ms
            </div>

            <div className="muted">TS ↔ Graph Sync</div>
            <div>
              {result.tsRoundTripMatch ? '100% round-trip match' : 'MISMATCH'} ({result.tsLineCount} TS lines)
            </div>

            <div className="muted">Sandbox Guard</div>
            <div>
              {result.sandboxBlockedCount}/5 attacks blocked · Capability gate{' '}
              {result.capabilityRefused ? 'ENFORCED' : 'OPEN'}
            </div>

            <div className="muted">Marketplace SDK</div>
            <div>
              {result.marketplacePackage.pinnedRef} ({result.marketplacePackage.uiBinding.controls.length} UI controls,{' '}
              {result.marketplacePackage.uiBinding.gizmos.length} gizmos)
            </div>

            <div className="muted">Diffuser B-Rep</div>
            <div>
              Wells {result.minWellHeightMM.toFixed(1)}–{result.maxWellHeightMM.toFixed(1)} mm · Vol{' '}
              {result.totalVolumeCM3.toFixed(1)} cm³
            </div>
          </div>

          {svgDataUri && (
            <div
              style={{
                borderRadius: 6,
                overflow: 'hidden',
                border: '1px solid var(--border-subtle, rgba(255,255,255,0.12))',
              }}
            >
              <img
                src={svgDataUri}
                alt="Parametric Acoustic Diffuser Visual Node Graph"
                style={{ width: '100%', height: 'auto', display: 'block' }}
              />
            </div>
          )}

          <div style={{ fontSize: 11, color: result.qualified ? '#34d399' : '#f87171' }}>
            {result.qualified ? 'QUALIFIED' : 'CHECK FAILED'} · {result.totalNodes}-Node Acoustic Diffuser ·{' '}
            {result.frameDragMs.toFixed(2)} ms (&lt;50 ms) · {result.sandboxBlockedCount}/5 Sandbox Blocked ·{' '}
            {result.validWatertightSolids}/{result.solidCount} Solids Valid
          </div>
        </>
      )}
    </div>
  );
}
