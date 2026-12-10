import { useMemo, useState } from 'react';
import type { FeaElementKind } from '@barocss/cad-cae';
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
  evaluateTet4WgslKernel,
  TET4_ELEMENT_OPTIONS,
  TET4_WGSL_DEFAULTS,
  TET4_WORKGROUP_OPTIONS,
} from './tet4WgslFeaPanelModel';

export function Tet4WgslFeaSection() {
  const [elementKind, setElementKind] = useState<FeaElementKind>(
    TET4_WGSL_DEFAULTS.elementKind,
  );
  const [nx, setNx] = useState(TET4_WGSL_DEFAULTS.nx);
  const [ny, setNy] = useState(TET4_WGSL_DEFAULTS.ny);
  const [nz, setNz] = useState(TET4_WGSL_DEFAULTS.nz);
  const [workgroupSize, setWorkgroupSize] = useState(
    TET4_WGSL_DEFAULTS.workgroupSize,
  );

  const res = useMemo(
    () =>
      evaluateTet4WgslKernel({
        elementKind,
        nx,
        ny,
        nz,
        workgroupSize,
      }),
    [elementKind, nx, ny, nz, workgroupSize],
  );

  const svgUri = useMemo(
    () =>
      res.meshSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.meshSvg)}`
        : '',
    [res.meshSvg],
  );

  const downloadWgsl = () => {
    if (!res.wgslSource) return;
    const blob = new Blob([res.wgslSource], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fea-matvec-${elementKind}-wg${workgroupSize}.wgsl`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col gap-2.5" data-tet4-wgsl-fea-section="true">
      <InspectorSection
        title="Tet4 Kuhn Mesh &amp; WebGPU SpMV WGSL"
        meta={
          res.valid && (
            <Badge variant="secondary" className="font-mono text-[10px]">
              {res.elementCount} {res.elementKind.toUpperCase()} · {res.dispatches} WG
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <div className="grid grid-cols-2 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Element Formulation</span>
              <NativeSelect
                aria-label="FEA Element Formulation"
                value={elementKind}
                onChange={(e) =>
                  setElementKind(e.target.value as FeaElementKind)
                }
                className="h-7 text-[11px]"
              >
                {TET4_ELEMENT_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Workgroup Size</span>
              <NativeSelect
                aria-label="WGSL Workgroup Size"
                value={workgroupSize}
                onChange={(e) => setWorkgroupSize(Number(e.target.value) || 64)}
                className="h-7 text-[11px]"
              >
                {TET4_WORKGROUP_OPTIONS.map((wg) => (
                  <option key={wg} value={wg}>
                    @workgroup_size({wg})
                  </option>
                ))}
              </NativeSelect>
            </label>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Div Nx</span>
              <Input
                type="number"
                min="1"
                max="12"
                step="1"
                value={nx}
                onChange={(e) =>
                  setNx(Math.max(1, Math.min(12, Number(e.target.value) || 6)))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Div Ny</span>
              <Input
                type="number"
                min="1"
                max="8"
                step="1"
                value={ny}
                onChange={(e) =>
                  setNy(Math.max(1, Math.min(8, Number(e.target.value) || 3)))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
              <span>Div Nz</span>
              <Input
                type="number"
                min="1"
                max="6"
                step="1"
                value={nz}
                onChange={(e) =>
                  setNz(Math.max(1, Math.min(6, Number(e.target.value) || 2)))
                }
                className="h-6 px-1.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {res.valid ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="Elements"
                  value={`${res.elementCount} ${res.elementKind}`}
                />
                <MetricCard
                  label="Global DOF"
                  value={`${res.dofCount} (${res.nodeCount} n)`}
                />
                <MetricCard
                  label="Local K_e"
                  value={`${res.elemDof}×${res.elemDof} f32`}
                />
                <MetricCard
                  label="GPU Dispatch"
                  value={`${res.dispatches}×${workgroupSize}`}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="3D Tet4 and Hex8 FEA mesh topology diagram"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}

              <pre className="m-0 max-h-24 overflow-x-auto rounded border border-border/60 bg-[#0f172a] p-2 font-mono text-[9.5px] leading-tight text-slate-300">
                {res.wgslPreviewLines.join('\n')}
              </pre>

              <Button
                type="button"
                size="xs"
                variant="default"
                onClick={downloadWgsl}
                data-cad-action="download-fea-wgsl"
              >
                Download FEA Matvec (.wgsl)
              </Button>
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'Tet4 WGSL kernel generation failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
