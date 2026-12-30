/**
 * Lean internal 2D HLR SVG fallback for `<CadViewport />` when WebGPU/WebGL2/CPU
 * 3D initialization fails and a `CadPartSnapshot` with B-reps is supplied.
 * Calls `projectBrepHiddenLines` directly so worker-backed 3D viewport apps do not
 * pull the full drawing sheet / break-view / PDF / DXF / shop-annotation stack.
 */
import * as React from 'react';
import {
  assertValidBrep,
  projectBrepHiddenLines,
  type Brep,
  type HiddenLineView,
  type ProjectedCurve,
} from '@barocss/cad/brep';
import type { CadPartSnapshot } from '@barocss/cad';
import type { ViewId } from '@barocss/cad-projection';

interface ViewportHlrFallbackProps {
  readonly snapshot: CadPartSnapshot;
  readonly view: ViewId;
  readonly width: number;
  readonly height: number;
  readonly onError?: (error: Error) => void;
}

const FALLBACK_VIEWS: Readonly<Record<string, HiddenLineView>> = /*#__PURE__*/ Object.freeze({
  front: /*#__PURE__*/ Object.freeze({ toward: [0, -1, 0] as [number, number, number], up: [0, 0, 1] as [number, number, number] }),
  back: /*#__PURE__*/ Object.freeze({ toward: [0, 1, 0] as [number, number, number], up: [0, 0, 1] as [number, number, number] }),
  top: /*#__PURE__*/ Object.freeze({ toward: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] }),
  bottom: /*#__PURE__*/ Object.freeze({ toward: [0, 0, -1] as [number, number, number], up: [0, -1, 0] as [number, number, number] }),
  right: /*#__PURE__*/ Object.freeze({ toward: [1, 0, 0] as [number, number, number], up: [0, 0, 1] as [number, number, number] }),
  left: /*#__PURE__*/ Object.freeze({ toward: [-1, 0, 0] as [number, number, number], up: [0, 0, 1] as [number, number, number] }),
  iso: /*#__PURE__*/ Object.freeze({ toward: [1, -1, 1] as [number, number, number], up: [0, 0, 1] as [number, number, number] }),
});

function pair(p: readonly number[]): string {
  return `${p[0]} ${p[1]}`;
}

function renderProjectedCurvePath(curve: ProjectedCurve): string {
  if (curve.kind === 'line') {
    const cap = curve.a[0] === curve.b[0] && curve.a[1] === curve.b[1] ? ' stroke-linecap="round"' : '';
    return `<path${cap} d="M ${pair(curve.a)} L ${pair(curve.b)}"/>`;
  }
  if (curve.kind === 'polyline') {
    if (curve.points.length === 0) return '';
    return `<path d="M ${curve.points.map(pair).join(' L ')}"/>`;
  }
  const { center: c, u, v, t0, t1 } = curve;
  const sweep = t1 - t0;
  if (sweep === 0 || !Number.isFinite(sweep)) return '';
  const n = Math.ceil(Math.abs(sweep) / Math.PI);
  if (n > 10000) return '';
  if (u[0] * v[1] - u[1] * v[0] === 0) {
    const p0: readonly [number, number] = [c[0] + u[0] * Math.cos(t0) + v[0] * Math.sin(t0), c[1] + u[1] * Math.cos(t0) + v[1] * Math.sin(t0)];
    const p1: readonly [number, number] = [c[0] + u[0] * Math.cos(t1) + v[0] * Math.sin(t1), c[1] + u[1] * Math.cos(t1) + v[1] * Math.sin(t1)];
    return `<path d="M ${pair(p0)} L ${pair(p1)}"/>`;
  }
  let d = `M ${Math.cos(t0)} ${Math.sin(t0)}`;
  for (let i = 1; i <= n; i++) {
    const t = i === n ? t1 : t0 + (sweep * i) / n;
    d += ` A 1 1 0 0 ${sweep > 0 ? 1 : 0} ${Math.cos(t)} ${Math.sin(t)}`;
  }
  return `<path transform="matrix(${u[0]} ${u[1]} ${v[0]} ${v[1]} ${c[0]} ${c[1]})" d="${d}"/>`;
}

function buildFallbackHlrSvg(snapshot: CadPartSnapshot, view: ViewId, width: number, height: number): string {
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    throw new RangeError(`Invalid 2D HLR fallback dimensions: width=${String(width)}, height=${String(height)}.`);
  }
  const breps: Brep[] = [];
  for (const output of snapshot.outputs) {
    assertValidBrep(output.brep);
    breps.push(output.brep);
  }
  if (breps.length === 0) {
    throw new Error('No B-rep geometry available for 2D HLR fallback.');
  }
  const viewDef = FALLBACK_VIEWS[view] ?? FALLBACK_VIEWS.iso;
  const projection = projectBrepHiddenLines(breps, viewDef);
  if (
    !Number.isFinite(projection.min[0])
    || !Number.isFinite(projection.min[1])
    || !Number.isFinite(projection.max[0])
    || !Number.isFinite(projection.max[1])
  ) {
    throw new RangeError('2D HLR fallback projection bounds must be finite.');
  }
  const padding = 24;
  const innerW = Math.max(1, width - padding * 2);
  const innerH = Math.max(1, height - padding * 2);
  const dx = Math.max(1e-6, projection.max[0] - projection.min[0]);
  const dy = Math.max(1e-6, projection.max[1] - projection.min[1]);
  const scale = Math.min(innerW / dx, innerH / dy);
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new RangeError(`Invalid 2D HLR fallback scale: ${String(scale)}.`);
  }
  const ox = padding + (innerW - dx * scale) / 2 - projection.min[0] * scale;
  const oy = padding + (innerH + dy * scale) / 2 + projection.min[1] * scale;

  const hiddenPaths: string[] = [];
  const visiblePaths: string[] = [];
  for (const edge of projection.edges) {
    for (const piece of edge.pieces) {
      if (piece.ink === false) continue;
      const path = renderProjectedCurvePath(piece.curve);
      if (!path) continue;
      if (piece.visible) visiblePaths.push(path);
      else hiddenPaths.push(path);
    }
  }
  if (visiblePaths.length === 0 && hiddenPaths.length === 0) {
    throw new Error('2D HLR fallback produced no drawable edges.');
  }

  const hiddenStroke = (1 / scale).toFixed(4);
  const visibleStroke = (1.5 / scale).toFixed(4);
  const dash = `${(4 / scale).toFixed(4)} ${(3 / scale).toFixed(4)}`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="${width}" height="${height}" fill="#ffffff"/>`,
    `<g transform="translate(${ox.toFixed(3)} ${oy.toFixed(3)}) scale(${scale.toFixed(6)} ${(-scale).toFixed(6)})" fill="none" stroke-linejoin="round" stroke-linecap="round">`,
    hiddenPaths.length > 0
      ? `<g stroke="#64748b" stroke-width="${hiddenStroke}" stroke-dasharray="${dash}">${hiddenPaths.join('')}</g>`
      : '',
    visiblePaths.length > 0
      ? `<g stroke="#0f172a" stroke-width="${visibleStroke}">${visiblePaths.join('')}</g>`
      : '',
    '</g></svg>',
  ].join('');
}

export const ViewportHlrFallback: React.NamedExoticComponent<ViewportHlrFallbackProps> = /*#__PURE__*/ React.memo(
  function ViewportHlrFallback({ snapshot, view, width, height, onError }: ViewportHlrFallbackProps): React.ReactElement | null {
    const computed = React.useMemo<
      { readonly ok: true; readonly svg: string } | { readonly ok: false; readonly error: Error }
    >(() => {
      try {
        return { ok: true, svg: buildFallbackHlrSvg(snapshot, view, width, height) };
      } catch (cause) {
        return { ok: false, error: cause instanceof Error ? cause : new Error(String(cause)) };
      }
    }, [snapshot, view, width, height]);

    const onErrorRef = React.useRef(onError);
    onErrorRef.current = onError;

    React.useEffect(() => {
      if (!computed.ok) onErrorRef.current?.(computed.error);
    }, [computed]);

    if (!computed.ok) return null;
    return (
      <div
        role="img"
        aria-label="CAD 2D Drawing"
        data-cad-drawing="ready"
        dangerouslySetInnerHTML={{ __html: computed.svg }}
      />
    );
  },
);
