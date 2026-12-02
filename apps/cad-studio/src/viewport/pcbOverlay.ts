import { kicadPcbLayerOverlays } from '@barocss/cad-model/assembly';
import type { StudioDoc } from '@barocss/cad-model/doc';
import type { OverlayDrawing } from './overlayDrawing';

function rotationMatrixXYZ(deg: readonly [number, number, number]): readonly [number, number, number, number, number, number, number, number, number] {
  const rx = (deg[0] * Math.PI) / 180;
  const ry = (deg[1] * Math.PI) / 180;
  const rz = (deg[2] * Math.PI) / 180;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  // R = Rz * Ry * Rx (matching engine/placement.ts X->Y->Z convention)
  return [
    cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
    sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
    -sy, cy * sx, cy * cx,
  ];
}

function transformFloat32Vecs(
  src: Float32Array,
  r: readonly number[],
  t: readonly number[],
  translate: boolean,
): Float32Array {
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i], y = src[i + 1], z = src[i + 2];
    out[i] = r[0] * x + r[1] * y + r[2] * z + (translate ? t[0] : 0);
    out[i + 1] = r[3] * x + r[4] * y + r[5] * z + (translate ? t[1] : 0);
    out[i + 2] = r[6] * x + r[7] * y + r[8] * z + (translate ? t[2] : 0);
  }
  return out;
}

function overlaysForDoc(
  pcbDoc: StudioDoc,
  prefix: string,
  pos?: readonly [number, number, number],
  rot?: readonly [number, number, number],
): OverlayDrawing[] {
  if (!pcbDoc.pcb) return [];
  const layers = kicadPcbLayerOverlays(pcbDoc);
  const hasTransform = Boolean(
    pos && (pos[0] !== 0 || pos[1] !== 0 || pos[2] !== 0)
    || (rot && (rot[0] !== 0 || rot[1] !== 0 || rot[2] !== 0)),
  );
  const R = hasTransform ? rotationMatrixXYZ(rot ?? [0, 0, 0]) : null;
  const T = pos ?? [0, 0, 0];
  const out: OverlayDrawing[] = [];

  for (const l of layers) {
    if (l.indices.length >= 3 && l.positions.length >= 9) {
      const positions = R ? transformFloat32Vecs(l.positions, R, T, true) : l.positions;
      const normals = R ? transformFloat32Vecs(l.normals, R, T, false) : l.normals;
      out.push({
        name: `${prefix}${l.name}:mesh`,
        positions,
        normals,
        indices: l.indices,
        topology: 'triangles',
        color: [...l.color],
        opacity: l.opacity,
        lit: true,
        decal: false,
      });
    }
    if (l.linePositions.length >= 6) {
      const linePos = R ? transformFloat32Vecs(l.linePositions, R, T, true) : l.linePositions;
      const isHighlight = l.kind === 'silkscreen' || l.kind === 'edge' || l.kind === 'courtyard';
      // Silkscreen strokes already emit solid ribbon triangles above; keep lines for thin vector overlays (CrtYd/Fab/Edge)
      if (l.indices.length === 0 || isHighlight) {
        out.push({
          name: `${prefix}${l.name}:lines`,
          positions: linePos,
          topology: 'lines',
          color: [...l.color],
          opacity: l.opacity,
          width: l.kind === 'edge' ? 2 : 1.25,
        });
      }
    }
  }
  return out;
}

/** Build display-only WebGPU/WebGL2 `OverlayDrawing[]` for any linked KiCad PCB on `doc` or placed PCB instances. */
export function buildKicadPcbOverlayDrawings(doc: StudioDoc): OverlayDrawing[] {
  const out: OverlayDrawing[] = [];
  if (doc.pcb) out.push(...overlaysForDoc(doc, 'pcb:base:'));
  for (const inst of doc.instances ?? []) {
    if (inst.hidden || !inst.doc.pcb) continue;
    out.push(...overlaysForDoc(inst.doc, `pcb:${inst.id}:`, inst.position, inst.rotation));
  }
  return out;
}
