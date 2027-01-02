import type { LoopSegment, SketchNode } from '@barocss/cad-model/doc';
import { tryEmitMixedCurveChainLines } from './sketchChainEmitter.js';
import { fmtNum, numDim } from './transformFolding.js';

/**
 * Emits a closed loop as an indented `region:` curve-chain block (matching `hole:` syntax)
 * so multi-region sketches (e.g. `text` outlines, multi-profile `svg_path`, disjoint `union_2d`)
 * round-trip losslessly with exact analytic curves (`line`, `arc`, `bezier`, `conic`).
 */
export function emitLoopBlockLines(
  keyword: 'region' | 'hole',
  segments: readonly LoopSegment[],
  params: Readonly<Record<string, number>>,
): string[] | null {
  if (segments.length === 0) return null;
  if (segments.length === 1 && segments[0].kind === 'arc') {
    const a = segments[0];
    const cx = numDim(a.center[0], params);
    const cy = numDim(a.center[1], params);
    const sx = numDim(a.start[0], params);
    const sy = numDim(a.start[1], params);
    const r = Math.hypot(sx - cx, sy - cy);
    if (!(r > 1e-6)) return null;
    const cArgs = Math.abs(cx) > 1e-6 || Math.abs(cy) > 1e-6 ? ` cx=${fmtNum(cx)} cy=${fmtNum(cy)}` : '';
    if (keyword === 'hole') return [`  hole circle r=${fmtNum(r)}${cArgs}`];
    return [
      `  region:`,
      `    move [${fmtNum(cx + r)}, ${fmtNum(cy)}]`,
      `    arc to=[${fmtNum(cx - r)}, ${fmtNum(cy)}] r=${fmtNum(r)}`,
      `    arc to=[${fmtNum(cx + r)}, ${fmtNum(cy)}] r=${fmtNum(r)}`,
      `    close`,
    ];
  }
  const hasCurve = segments.some((s) => s.kind === 'arc' || s.kind === 'nurbs');
  if (!hasCurve) {
    const pts = segments.map((s) => `[${fmtNum(numDim(s.start[0], params))}, ${fmtNum(numDim(s.start[1], params))}]`);
    if (pts.length >= 3 && keyword === 'hole') {
      return [`  hole polygon [${pts.join(', ')}]`];
    }
    return [
      `  ${keyword}:`,
      `    move ${pts[0]}`,
      ...pts.slice(1).map((p) => `    line ${p}`),
      `    close`,
    ];
  }
  const chainLines = tryEmitMixedCurveChainLines(
    { kind: 'sketch', profile: 'loop', segments: [...segments] },
    params,
  );
  if (!chainLines) return null;
  return [`  ${keyword}:`, ...chainLines.map((l) => `  ${l}`)];
}

export function emitExtraRegionsLines(
  sk: Extract<SketchNode, { profile: 'loop' }>,
  params: Readonly<Record<string, number>>,
): string[] {
  if (!sk.regions || sk.regions.length === 0) return [];
  const out: string[] = [];
  for (const reg of sk.regions) {
    const block = emitLoopBlockLines('region', reg, params);
    if (block) out.push(...block);
  }
  return out;
}
