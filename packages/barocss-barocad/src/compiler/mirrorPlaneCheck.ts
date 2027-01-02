import type { ModelNode, Side } from '@barocss/cad-model/doc';

/**
 * Checks whether an `extrude` (optionally wrapped in `translate` nodes) touches
 * or crosses `plane`, so plane-touching symmetric half-shells (#5911) stay on
 * the single-body union path while disjoint `mirror ... keep=true` copies
 * preserve both bodies (#6724).
 */
export function extrudeTouchesMirrorPlane(
  nodes: readonly ModelNode[],
  startIdx: number,
  plane: 'xy' | 'xz' | 'yz' | { readonly origin: readonly [number, number, number]; readonly normal: readonly [number, number, number] },
): boolean {
  let tx = 0;
  let ty = 0;
  let tz = 0;
  let cur = startIdx;
  const seen = new Set<number>();
  while (cur >= 0 && cur < nodes.length && !seen.has(cur)) {
    seen.add(cur);
    const n = nodes[cur];
    if (!n) return false;
    if (n.kind === 'translate' && n.parent.side === 'solid') {
      const [dx, dy, dz] = n.offset;
      if (typeof dx !== 'number' || typeof dy !== 'number' || typeof dz !== 'number') return false;
      tx += dx;
      ty += dy;
      tz += dz;
      cur = n.parent.node;
      continue;
    }
    break;
  }
  const base = nodes[cur];
  if (!base || base.kind !== 'extrude') return false;
  const sk = nodes[base.sketch];
  if (!sk || sk.kind !== 'sketch') return false;

  const pts2d: [number, number][] = [];
  if (sk.profile === 'rectangle') {
    const [x0, y0] = sk.min;
    const [x1, y1] = sk.max;
    if (typeof x0 !== 'number' || typeof y0 !== 'number' || typeof x1 !== 'number' || typeof y1 !== 'number') return false;
    pts2d.push([x0, y0], [x1, y0], [x1, y1], [x0, y1]);
  } else if (sk.profile === 'polygon') {
    for (const pt of sk.points) {
      if (typeof pt[0] !== 'number' || typeof pt[1] !== 'number') return false;
      pts2d.push([pt[0], pt[1]]);
    }
  } else if (sk.profile === 'circle') {
    const [cx, cy] = sk.center;
    const r = sk.radius;
    if (typeof cx !== 'number' || typeof cy !== 'number' || typeof r !== 'number') return false;
    pts2d.push([cx - r, cy], [cx + r, cy], [cx, cy - r], [cx, cy + r]);
  } else if (sk.profile === 'curve') {
    const pushPt = (p: unknown): void => {
      if (Array.isArray(p) && p.length >= 2 && typeof p[0] === 'number' && typeof p[1] === 'number') {
        pts2d.push([p[0], p[1]]);
      }
    };
    for (const c of sk.curves as unknown as readonly Record<string, unknown>[]) {
      pushPt(c.from);
      pushPt(c.to);
      pushPt(c.start);
      pushPt(c.end);
      pushPt(c.mid);
      pushPt(c.p0);
      pushPt(c.p1);
      pushPt(c.p2);
      pushPt(c.p3);
      if (Array.isArray(c.points)) for (const pt of c.points) pushPt(pt);
      if (Array.isArray(c.controlPoints)) for (const pt of c.controlPoints) pushPt(pt);
      if (Array.isArray(c.center) && typeof c.center[0] === 'number' && typeof c.center[1] === 'number' && typeof c.radius === 'number') {
        const [cx, cy] = c.center as [number, number];
        const r = c.radius;
        pts2d.push([cx - r, cy], [cx + r, cy], [cx, cy - r], [cx, cy + r]);
      }
    }
  } else if (sk.profile === 'loop') {
    const pushPt = (p: unknown): void => {
      if (Array.isArray(p) && p.length >= 2 && typeof p[0] === 'number' && typeof p[1] === 'number') {
        pts2d.push([p[0], p[1]]);
      }
    };
    for (const seg of sk.segments as unknown as readonly Record<string, unknown>[]) {
      pushPt(seg.start);
      pushPt(seg.end);
      pushPt(seg.mid);
      pushPt(seg.cp1);
      pushPt(seg.cp2);
    }
  } else {
    return false;
  }
  if (pts2d.length === 0) return false;

  const skOrigin: readonly [number, number, number] = sk.plane?.origin ?? [0, 0, 0];
  const skN: readonly [number, number, number] = sk.plane?.normal ?? [0, 0, 1];
  const skX: readonly [number, number, number] = sk.plane?.xAxis ?? [1, 0, 0];
  const skY: readonly [number, number, number] = [
    skN[1] * skX[2] - skN[2] * skX[1],
    skN[2] * skX[0] - skN[0] * skX[2],
    skN[0] * skX[1] - skN[1] * skX[0],
  ];
  const h = typeof base.height === 'number' ? base.height : NaN;
  if (!Number.isFinite(h)) return false;
  const fromVal = typeof base.from === 'number' ? base.from : 0;
  const z0 = fromVal;
  const z1 = fromVal + h;

  const p0: readonly [number, number, number] = typeof plane === 'string' ? [0, 0, 0] : plane.origin;
  const nRaw: readonly [number, number, number] =
    plane === 'yz' ? [1, 0, 0] : plane === 'xz' ? [0, 1, 0] : plane === 'xy' ? [0, 0, 1] : plane.normal;
  const nLen = Math.hypot(nRaw[0], nRaw[1], nRaw[2]);
  if (!(nLen > 1e-12)) return false;
  const nx = nRaw[0] / nLen;
  const ny = nRaw[1] / nLen;
  const nz = nRaw[2] / nLen;

  let minD = Infinity;
  let maxD = -Infinity;
  for (const [u, v] of pts2d) {
    for (const zOff of [z0, z1]) {
      const wx = skOrigin[0] + u * skX[0] + v * skY[0] + zOff * skN[0] + tx;
      const wy = skOrigin[1] + u * skX[1] + v * skY[1] + zOff * skN[1] + ty;
      const wz = skOrigin[2] + u * skX[2] + v * skY[2] + zOff * skN[2] + tz;
      const d = (wx - p0[0]) * nx + (wy - p0[1]) * ny + (wz - p0[2]) * nz;
      if (d < minD) minD = d;
      if (d > maxD) maxD = d;
    }
  }
  return minD <= 1e-4 && maxD >= -1e-4;
}

export function emitDisjointKeepMirror(
  origNodeIdx: number,
  origSide: Side,
  mirrorPlane: 'xy' | 'xz' | 'yz' | { origin: [number, number, number]; normal: [number, number, number] },
  rot: [number, number, number],
  at: [number, number, number],
  pushNode: (node: ModelNode) => number,
  applyTransforms: (nodeIdx: number, rot: [number, number, number], at: [number, number, number], side?: Side) => number,
): { readonly keepSrcIdx: number; readonly finalIdx: number } {
  const keepSrcIdx = pushNode({
    kind: 'translate',
    parent: { node: origNodeIdx, side: origSide },
    offset: [0, 0, 0],
  });
  const mirrorIdx = pushNode({
    kind: 'mirror',
    parent: { node: origNodeIdx, side: origSide },
    plane: mirrorPlane,
    keep: false,
  });
  const finalIdx = applyTransforms(mirrorIdx, rot, at, 'solid');
  return { keepSrcIdx, finalIdx };
}

