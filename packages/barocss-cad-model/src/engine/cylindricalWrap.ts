import { refusal } from './refusal';
import { dimNumber, type StudioDoc } from '../doc/types';
import type { BodyResult } from './evaluate';
import type { DisplayFace, NativeDisplayFace } from './mesh';

/** Resolve the operation's carrier native face on any cylindrical wall (preferring +Y half on Z-axis cylinders, and deterministic first curved native face on arbitrary-axis or boss cylinders). */
export function cylindricalWrapCarrier(face: DisplayFace): NativeDisplayFace {
  const members = face.nativeFaces ?? [];
  const curved = members.filter(m => m.kind === 'curved' && m.radius !== undefined && !m.name.includes('+'));
  if (!curved.length) throw refusal('BAD_REFERENCE', 'Cylindrical wrap: the selected wall has no unique native cylindrical face.');
  const cyl = face.exact?.kind === 'cylinder' ? face.exact : undefined;
  const isZAxis = !cyl || (Math.abs(cyl.a[0]) < 1e-6 && Math.abs(cyl.a[1]) < 1e-6 && Math.abs(Math.abs(cyl.a[2]) - 1) < 1e-6);
  if (isZAxis) {
    const centerX = cyl ? cyl.c[0] : face.centroid[0];
    const centerY = cyl ? cyl.c[1] : face.centroid[1];
    const positive: NativeDisplayFace[] = [];
    for (const m of curved) {
      if (m.centroid[1] > centerY + 1e-6 * Math.max(1, m.radius!)
        && Math.abs(m.centroid[0] - centerX) <= 1e-6 * Math.max(1, m.radius!, Math.abs(centerX))) {
        positive.push(m);
      }
    }
    if (positive.length === 1) return positive[0];
  }
  if (curved.length === 1) return curved[0];
  // Arbitrary-axis or multi-half cylindrical wall: pick the deterministic half with largest projection along a canonical perpendicular axis.
  const d = cyl ? cyl.a : ([0, 0, 1] as const);
  const c = cyl ? cyl.c : face.centroid;
  const ref = Math.abs(d[2]) < 0.9 ? ([0, 0, 1] as const) : ([0, 1, 0] as const);
  const px = ref[1] * d[2] - ref[2] * d[1];
  const py = ref[2] * d[0] - ref[0] * d[2];
  const pz = ref[0] * d[1] - ref[1] * d[0];
  const pLen = Math.hypot(px, py, pz) || 1;
  const uDir: readonly [number, number, number] = [px / pLen, py / pLen, pz / pLen];
  let best = curved[0];
  let bestScore = -Infinity;
  for (const m of curved) {
    const score = (m.centroid[0] - c[0]) * uDir[0] + (m.centroid[1] - c[1]) * uDir[1] + (m.centroid[2] - c[2]) * uDir[2];
    if (score > bestScore) { bestScore = score; best = m; }
  }
  return best;
}

/** The default height comes from the authored circle when available, else the exact cylindrical face radius. */
export function cylindricalWrapRadius(doc: StudioDoc, body: BodyResult, face?: DisplayFace): number {
  const source = body.ref ? doc.nodes[body.ref.node] : undefined;
  const sketch = source?.kind === 'extrude' ? doc.nodes[source.sketch] : undefined;
  if (sketch && sketch.kind === 'sketch' && sketch.profile === 'circle') {
    const radius = dimNumber(sketch.radius, doc.parameters);
    if (Number.isFinite(radius) && radius > 0) return radius;
  }
  const exactR = face?.exact?.kind === 'cylinder' ? face.exact.r : face?.radius;
  if (typeof exactR === 'number' && Number.isFinite(exactR) && exactR > 0) return exactR;
  throw refusal('BAD_REFERENCE', 'Cylindrical wrap: select one cylindrical wall face.');
}
