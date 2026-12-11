import * as React from 'react';
import { massPropertiesOf, outputOf, type CadPartSnapshot } from '@barocss/cad';
import { exportStep } from '@barocss/cad/io';
import { Box, Fillet, Hole, Part, param } from '@barocss/cad-react/dsl';
import { CadEmbed, type CadParameterDefinition } from '@barocss/cad-react/sdk';
import { ALUMINUM_6061_DENSITY_G_CM3, DEFAULT_CONFIGURATOR_PARAMS } from './configurator-model.js';

const PARAMETER_DEFINITIONS: readonly CadParameterDefinition[] = Object.freeze([
  { name: 'width', label: 'Plate Width', value: DEFAULT_CONFIGURATOR_PARAMS.width, min: 60, max: 160, step: 2, unit: 'mm' },
  { name: 'depth', label: 'Plate Depth', value: DEFAULT_CONFIGURATOR_PARAMS.depth, min: 48, max: 120, step: 2, unit: 'mm' },
  { name: 'thickness', label: 'Thickness', value: DEFAULT_CONFIGURATOR_PARAMS.thickness, min: 4, max: 24, step: 1, unit: 'mm' },
  { name: 'boreRadius', label: 'Bore Radius', value: DEFAULT_CONFIGURATOR_PARAMS.centerBore / 2, min: 5, max: 18, step: 1, unit: 'mm' },
  { name: 'cornerFillet', label: 'Corner Fillet', value: DEFAULT_CONFIGURATOR_PARAMS.cornerFillet, min: 2, max: 14, step: 1, unit: 'mm' },
]);

const VERTICAL_EDGE_SELECTOR = Object.freeze({ along: 'z' as const });

function downloadStepFile(stepText: string, filename: string): void {
  const blob = new Blob([stepText], { type: 'application/step' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Demo 1: <120-line React 3D Product Configurator.
 * Drag sliders -> instant pure-TS B-Rep evaluation, WebGPU 3D + 2D HLR drawing, and STEP AP242 download.
 */
export function ConfiguratorApp(): React.ReactElement {
  const [snapshot, setSnapshot] = React.useState<CadPartSnapshot | null>(null);
  const [params, setParams] = React.useState<Readonly<Record<string, number>>>(DEFAULT_CONFIGURATOR_PARAMS);

  const metrics = React.useMemo(() => {
    if (!snapshot) return null;
    try {
      const m = massPropertiesOf(outputOf(snapshot, 'bore'), ALUMINUM_6061_DENSITY_G_CM3);
      return { volumeCm3: (m.volume / 1000).toFixed(2), massG: m.mass.toFixed(1) };
    } catch {
      return null;
    }
  }, [snapshot]);

  const handleDownloadStep = React.useCallback(() => {
    if (!snapshot) return;
    const solid = outputOf(snapshot, 'bore');
    const step = exportStep(solid.brep, { name: 'ConfiguredFlange', schema: 'AP242' });
    downloadStepFile(step, `flange-${params.width ?? 90}x${params.depth ?? 64}x${params.thickness ?? 10}.step`);
  }, [snapshot, params]);

  const element = React.useMemo(
    () => (
      <Part
        parameters={{
          width: DEFAULT_CONFIGURATOR_PARAMS.width,
          depth: DEFAULT_CONFIGURATOR_PARAMS.depth,
          thickness: DEFAULT_CONFIGURATOR_PARAMS.thickness,
          boreRadius: DEFAULT_CONFIGURATOR_PARAMS.centerBore / 2,
          cornerFillet: DEFAULT_CONFIGURATOR_PARAMS.cornerFillet,
        }}
      >
        <Hole
          id="bore"
          center={[(params.width ?? 90) / 2, (params.depth ?? 64) / 2]}
          radius={param('boreRadius')}
        >
          <Fillet id="fillet" radius={param('cornerFillet')} selector={VERTICAL_EDGE_SELECTOR}>
            <Box id="plate" width={param('width')} depth={param('depth')} height={param('thickness')} />
          </Fillet>
        </Hole>
      </Part>
    ),
    [params.width, params.depth],
  );

  return (
    <main style={{ maxWidth: 1120, margin: '24px auto', padding: '0 16px', fontFamily: 'system-ui, sans-serif' }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 20 }}>BaroCSS CAD — React 3D Product Configurator</h1>
          <p style={{ margin: '4px 0 0', color: '#64748b', fontSize: 13 }}>
            Pure TypeScript B-Rep (0 WASM) · Live WebGPU 3D + 2D HLR Drawing + STEP AP242 Export
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          {metrics && (
            <span style={{ fontSize: 13, fontFamily: 'ui-monospace, monospace', color: '#0f172a' }}>
              {metrics.volumeCm3} cm³ · {metrics.massG} g (Al 6061)
            </span>
          )}
          <button
            type="button"
            disabled={!snapshot}
            onClick={handleDownloadStep}
            style={{
              padding: '8px 14px',
              borderRadius: 8,
              border: 'none',
              background: '#0284c7',
              color: '#ffffff',
              fontWeight: 600,
              cursor: snapshot ? 'pointer' : 'not-allowed',
            }}
          >
            Download STEP (AP242)
          </button>
        </div>
      </header>

      <CadEmbed
        element={element}
        mode="split"
        drawingView="four"
        hiddenLines
        showParameters
        parameterDefinitions={PARAMETER_DEFINITIONS}
        title="Mounting Flange Parameters"
        onSnapshotChange={(nextSnapshot, nextParams) => {
          setSnapshot(nextSnapshot);
          setParams(nextParams);
        }}
      />
    </main>
  );
}
