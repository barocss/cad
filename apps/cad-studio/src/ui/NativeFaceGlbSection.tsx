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
import {
  evaluateNativeFaceGlb,
  NATIVE_FACE_GLB_DEFAULTS,
} from './nativeFaceGlbPanelModel';

export interface NativeFaceGlbSectionProps {
  readonly doc: StudioDoc;
}

function downloadBinaryGlb(filename: string, bytes: Uint8Array): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([bytes as BlobPart], { type: 'model/gltf-binary' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function NativeFaceGlbSection({ doc }: NativeFaceGlbSectionProps) {
  const [revision, setRevision] = useState(
    NATIVE_FACE_GLB_DEFAULTS.packetRevision,
  );

  const res = useMemo(
    () =>
      evaluateNativeFaceGlb(doc, {
        displayId: NATIVE_FACE_GLB_DEFAULTS.displayId,
        packetRevision: revision,
      }),
    [doc, revision],
  );

  const svgUri = useMemo(
    () =>
      res.chunkSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.chunkSvg)}`
        : '',
    [res.chunkSvg],
  );

  return (
    <div className="flex flex-col gap-2.5" data-native-face-glb-section="true">
      <InspectorSection
        title="Native B-Rep Face-Mesh GLB"
        meta={
          res.valid && (
            <Badge variant="secondary" className="font-mono text-[10px]">
              {res.faceCount} FACES · {(res.byteLength / 1024).toFixed(1)} KiB
            </Badge>
          )
        }
      >
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Packet Revision</span>
            <Input
              type="number"
              min="0"
              max="9999"
              step="1"
              value={revision}
              onChange={(e) =>
                setRevision(
                  Math.max(0, Math.min(9999, Number(e.target.value) || 0)),
                )
              }
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>

          {res.valid ? (
            <>
              <MetricGrid>
                <MetricCard
                  label="GLB Size"
                  value={`${(res.byteLength / 1024).toFixed(1)} KiB`}
                />
                <MetricCard
                  label="Native Faces"
                  value={`${res.faceCount} chunks`}
                />
                <MetricCard
                  label="Triangles"
                  value={`${res.totalTriangles}`}
                />
                <MetricCard
                  label="Source"
                  value={res.sourceUsed === 'active-doc' ? 'Live B-Rep' : 'Demo'}
                />
              </MetricGrid>

              {svgUri && (
                <img
                  src={svgUri}
                  alt="Native face-mesh GLB chunk triangle distribution"
                  className="w-full rounded border border-border/60 bg-[#0f172a]"
                />
              )}

              <Button
                type="button"
                size="xs"
                variant="default"
                onClick={() =>
                  downloadBinaryGlb(`native-faces-r${revision}.glb`, res.glbBytes)
                }
                data-cad-action="download-native-face-glb"
              >
                Download Native Face (.glb)
              </Button>
            </>
          ) : (
            <p className="m-0 text-[11px] text-destructive">
              {res.error ?? 'Native face-mesh GLB encode failed.'}
            </p>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
