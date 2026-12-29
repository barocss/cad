import type { ModelNode } from '@barocss/cad-model/doc';
import { fmtNum, numDim } from './transformFolding.js';

type SketchNode = Extract<ModelNode, { kind: 'sketch' }>;

export function tryEmitMixedCurveChainLines(
  sk: Extract<SketchNode, { profile: 'loop' }>,
  params: Readonly<Record<string, number>>,
): string[] | null {
  if (sk.segments.length < 1) return null;
  const hasCurve = sk.segments.some((s) => s.kind === 'arc' || s.kind === 'nurbs');
  if (!hasCurve) return null;
  for (const s of sk.segments) {
    if (s.kind === 'line' || s.kind === 'arc') continue;
    if (
      s.kind === 'nurbs' &&
      s.degree === 3 &&
      s.controlPoints.length === 4 &&
      (!s.weights || s.weights.every((w) => Math.abs(w - 1) <= 1e-5))
    ) {
      continue;
    }
    return null;
  }
  const s0 = sk.segments[0];
  const out: string[] = [`  move [${fmtNum(numDim(s0.start[0], params))}, ${fmtNum(numDim(s0.start[1], params))}]`];
  const startX = numDim(s0.start[0], params);
  const startY = numDim(s0.start[1], params);
  const isClosed = sk.closed !== false;
  for (let i = 0; i < sk.segments.length; i++) {
    const seg = sk.segments[i];
    const isLast = i === sk.segments.length - 1;
    const nextStart = isLast
      ? (isClosed ? s0.start : sk.end)
      : sk.segments[i + 1].start;
    if (seg.kind === 'line') {
      const endPt = seg.end ?? nextStart;
      if (!endPt) return null;
      const ex = numDim(endPt[0], params);
      const ey = numDim(endPt[1], params);
      if (isClosed && isLast && Math.hypot(ex - startX, ey - startY) <= 1e-5) {
        continue;
      }
      out.push(`  line [${fmtNum(ex)}, ${fmtNum(ey)}]`);
    } else if (seg.kind === 'arc') {
      const endPt = seg.end ?? nextStart;
      if (!endPt) return null;
      const sx = numDim(seg.start[0], params);
      const sy = numDim(seg.start[1], params);
      const ex = numDim(endPt[0], params);
      const ey = numDim(endPt[1], params);
      const cx = numDim(seg.center[0], params);
      const cy = numDim(seg.center[1], params);
      const sxR = Number(fmtNum(sx));
      const syR = Number(fmtNum(sy));
      const exR = Number(fmtNum(ex));
      const eyR = Number(fmtNum(ey));
      const chordR = Math.hypot(exR - sxR, eyR - syR);
      if (!(chordR > 1e-5)) return null;
      const r = Math.hypot(sx - cx, sy - cy);
      if (!(r > 1e-6)) return null;
      const a0 = Math.atan2(sy - cy, sx - cx);
      const a1 = Math.atan2(ey - cy, ex - cx);
      const twoPi = Math.PI * 2;
      const sweep = seg.direction === 'cw'
        ? ((a0 - a1) % twoPi + twoPi) % twoPi
        : ((a1 - a0) % twoPi + twoPi) % twoPi;
      const large = sweep > Math.PI + 1e-5;
      const cw = seg.direction === 'cw';
      const minR = chordR / 2;
      const rSafe = r < minR ? Math.ceil(minR * 1e6) / 1e6 : r;
      out.push(`  arc to=[${fmtNum(ex)}, ${fmtNum(ey)}] r=${fmtNum(rSafe)}${cw ? ' cw=true' : ''}${large ? ' large=true' : ''}`);
    } else {
      const c1 = seg.controlPoints[1];
      const c2 = seg.controlPoints[2];
      const p3 = seg.controlPoints[3];
      out.push(
        `  bezier c1=[${fmtNum(numDim(c1[0], params))}, ${fmtNum(numDim(c1[1], params))}] c2=[${fmtNum(numDim(c2[0], params))}, ${fmtNum(numDim(c2[1], params))}] to=[${fmtNum(numDim(p3[0], params))}, ${fmtNum(numDim(p3[1], params))}]`,
      );
    }
  }
  if (isClosed) out.push('  close');
  return out;
}
