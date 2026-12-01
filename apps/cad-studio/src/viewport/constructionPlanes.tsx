// 3D viewport overlay for `plane-along-path` construction planes and live command previews.
import { curveDomain, evaluateCurve, type Brep, type Curve } from '@barocss/cad';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { bodyNodeOf, featureId } from '@barocss/cad-model/doc';
import {
  evaluatePlaneAlongPathNode,
  partBreps,
  type EvaluatedPlaneAlongPath,
  type Vec3,
} from '@barocss/cad-model/engine';
import { planeAlongPathCommand } from '@barocss/cad-model/app';
import type { Active } from '../app/commandState';
import type { OrbitCamera } from './camera';
import { projectOverlaySegment } from './curvatureCombSegments';

export interface ConstructionPlaneVisual {
  readonly id: string;
  readonly index: number;
  readonly label: string;
  readonly origin: Vec3;
  readonly normal: Vec3;
  readonly xAxis: Vec3;
  readonly yAxis: Vec3;
  readonly halfSize: number;
  readonly pathPoints?: readonly Vec3[];
  readonly preview?: boolean;
  readonly selected?: boolean;
}

const brepCache = new WeakMap<StudioDoc, Map<string, Brep>>();

function brepsForDoc(doc: StudioDoc): Map<string, Brep> {
  const cached = brepCache.get(doc);
  if (cached) return cached;
  const map = new Map<string, Brep>();
  try {
    for (const item of partBreps(doc)) {
      const ref = bodyNodeOf(doc.nodes, item.key);
      const feature = ref ? featureId(doc.nodes, ref.node) : item.key;
      const outId = ref?.side === 'negative' ? `${feature}/0`
        : ref?.side === 'positive' ? `${feature}/1`
          : ref?.side.startsWith('part') ? `${feature}/${ref.side.slice(4)}`
            : feature;
      map.set(outId, item.brep);
      map.set(feature, item.brep);
    }
  } catch {
    // Ignore evaluation errors during transient edits.
  }
  brepCache.set(doc, map);
  return map;
}

function sampleCurvePolyline(curve: Curve, samples = 72): Vec3[] {
  try {
    const [u0, u1] = curveDomain(curve);
    const pts: Vec3[] = [];
    for (let i = 0; i <= samples; i++) {
      const u = u0 + ((u1 - u0) * i) / samples;
      const p = evaluateCurve(curve, u);
      pts.push([p[0], p[1], p[2]]);
    }
    return pts;
  } catch {
    return [];
  }
}

function planeHalfSize(evaluated: EvaluatedPlaneAlongPath): number {
  const L = evaluated.totalLength;
  return Math.max(8, Math.min(28, L * 0.14));
}

/** Resolve active `plane-along-path` construction planes in the document plus any live command preview. */
export function buildConstructionPlaneVisuals(
  doc: StudioDoc,
  active: Active | null,
  editNode: number | null,
): ConstructionPlaneVisual[] {
  const visuals: ConstructionPlaneVisual[] = [];
  const needsBrep = doc.nodes.some(n => !n.suppressed && n.kind === 'plane-along-path' && n.source.kind === 'edge')
    || (active?.cmd.id === 'plane-along-path' && String(active.values.path ?? '').startsWith('edge:'));
  const brepMap = needsBrep ? brepsForDoc(doc) : undefined;
  const drawnCurves = new Set<string>();

  for (let i = 0; i < doc.nodes.length; i++) {
    const node = doc.nodes[i];
    if (!node || node.kind !== 'plane-along-path' || node.suppressed) continue;
    try {
      const res = evaluatePlaneAlongPathNode(doc, i, undefined, brepMap);
      const curveKey = JSON.stringify(res.curve.controlPoints);
      const showPath = !drawnCurves.has(curveKey) && node.source.kind !== 'direct';
      if (showPath) drawnCurves.add(curveKey);
      visuals.push({
        id: res.id,
        index: i,
        label: res.label,
        origin: res.plane.origin,
        normal: res.plane.normal,
        xAxis: res.plane.xAxis,
        yAxis: res.yAxis,
        halfSize: planeHalfSize(res),
        ...(showPath ? { pathPoints: sampleCurvePolyline(res.curve) } : {}),
        selected: editNode === i,
      });
    } catch {
      // Skip invalid or unresolved plane nodes.
    }
  }

  // Live preview when creating a new plane-along-path command in Studio.
  if (active?.cmd.id === 'plane-along-path' && planeAlongPathCommand.build) {
    try {
      const previewDoc = planeAlongPathCommand.build(active.ctx, active.values);
      const idx = previewDoc.nodes.length - 1;
      const res = evaluatePlaneAlongPathNode(previewDoc, idx, undefined, brepMap);
      const curveKey = JSON.stringify(res.curve.controlPoints);
      const showPath = !drawnCurves.has(curveKey);
      visuals.push({
        id: '__preview_plane_along_path__',
        index: idx,
        label: `Preview · ${res.label}`,
        origin: res.plane.origin,
        normal: res.plane.normal,
        xAxis: res.plane.xAxis,
        yAxis: res.yAxis,
        halfSize: planeHalfSize(res),
        ...(showPath ? { pathPoints: sampleCurvePolyline(res.curve) } : {}),
        preview: true,
      });
    } catch {
      // Preview unavailable until valid inputs are entered.
    }
  }

  return visuals;
}

const addScaled = (o: Vec3, u: Vec3, a: number, v?: Vec3, b = 0): Vec3 => [
  o[0] + u[0] * a + (v ? v[0] * b : 0),
  o[1] + u[1] * a + (v ? v[1] * b : 0),
  o[2] + u[2] * a + (v ? v[2] * b : 0),
];

/** Render construction planes, RMF triads, and inline path curves in the SVG viewport overlay. */
export function ConstructionPlanesOverlay({
  planes,
  cam,
  w,
  h,
}: {
  planes: readonly ConstructionPlaneVisual[];
  cam: OrbitCamera;
  w: number;
  h: number;
}) {
  if (!planes.length) return null;
  const proj = (p: Vec3): [number, number] | null =>
    projectOverlaySegment(cam, p, p, w, h)?.[0] ?? null;

  return (
    <g className="construction-planes" aria-label="Construction planes" pointerEvents="none">
      {planes.map(plane => {
        const s = plane.halfSize;
        const c0 = addScaled(plane.origin, plane.xAxis, -s, plane.yAxis, -s);
        const c1 = addScaled(plane.origin, plane.xAxis, s, plane.yAxis, -s);
        const c2 = addScaled(plane.origin, plane.xAxis, s, plane.yAxis, s);
        const c3 = addScaled(plane.origin, plane.xAxis, -s, plane.yAxis, s);
        const quad = [c0, c1, c2, c3].map(proj);
        const o2 = proj(plane.origin);
        const axisLen = s * 0.72;
        const normalLen = s * 0.9;
        const xEnd = proj(addScaled(plane.origin, plane.xAxis, axisLen));
        const yEnd = proj(addScaled(plane.origin, plane.yAxis, axisLen));
        const nEnd = proj(addScaled(plane.origin, plane.normal, normalLen));
        const xNeg = proj(addScaled(plane.origin, plane.xAxis, -s));
        const xPos = proj(addScaled(plane.origin, plane.xAxis, s));
        const yNeg = proj(addScaled(plane.origin, plane.yAxis, -s));
        const yPos = proj(addScaled(plane.origin, plane.yAxis, s));

        const stroke = plane.preview ? '#f59e0b' : plane.selected ? '#fbbf24' : '#38bdf8';
        const fillOpacity = plane.preview ? 0.24 : plane.selected ? 0.22 : 0.14;

        // Build path curve polyline segments if present.
        const pathParts: string[] = [];
        if (plane.pathPoints && plane.pathPoints.length >= 2) {
          let open = false;
          for (const pt of plane.pathPoints) {
            const p2 = proj(pt);
            if (!p2) {
              open = false;
              continue;
            }
            pathParts.push(`${open ? 'L' : 'M'}${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`);
            open = true;
          }
        }

        const validCorners = quad.filter((pt): pt is [number, number] => pt !== null);
        const labelAnchor = validCorners.length
          ? validCorners.reduce((best, pt) => (pt[1] < best[1] ? pt : best))
          : o2;
        return (
          <g
            key={plane.id}
            data-construction-plane={plane.id}
            data-preview={plane.preview ? 'true' : undefined}
          >
            {pathParts.length > 1 && (
              <path
                d={pathParts.join(' ')}
                fill="none"
                stroke="#f59e0b"
                strokeWidth={2.4}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={0.9}
              />
            )}
            {quad.every((pt): pt is [number, number] => pt !== null) && (
              <polygon
                points={quad.map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')}
                fill={stroke}
                fillOpacity={fillOpacity}
                stroke={stroke}
                strokeWidth={plane.selected || plane.preview ? 2.1 : 1.5}
                strokeDasharray={plane.preview ? '6 4' : undefined}
                strokeLinejoin="round"
              />
            )}
            {xNeg && xPos && (
              <line
                x1={xNeg[0]} y1={xNeg[1]} x2={xPos[0]} y2={xPos[1]}
                stroke={stroke} strokeOpacity={0.35} strokeWidth={0.9} strokeDasharray="3 3"
              />
            )}
            {yNeg && yPos && (
              <line
                x1={yNeg[0]} y1={yNeg[1]} x2={yPos[0]} y2={yPos[1]}
                stroke={stroke} strokeOpacity={0.35} strokeWidth={0.9} strokeDasharray="3 3"
              />
            )}
            {o2 && xEnd && (
              <line x1={o2[0]} y1={o2[1]} x2={xEnd[0]} y2={xEnd[1]} stroke="#ef4444" strokeWidth={2.2} strokeLinecap="round" />
            )}
            {o2 && yEnd && (
              <line x1={o2[0]} y1={o2[1]} x2={yEnd[0]} y2={yEnd[1]} stroke="#22c55e" strokeWidth={2.2} strokeLinecap="round" />
            )}
            {o2 && nEnd && (
              <>
                <line x1={o2[0]} y1={o2[1]} x2={nEnd[0]} y2={nEnd[1]} stroke="#3b82f6" strokeWidth={2.4} strokeLinecap="round" />
                <circle cx={nEnd[0]} cy={nEnd[1]} r={3} fill="#3b82f6" />
              </>
            )}
            {o2 && <circle cx={o2[0]} cy={o2[1]} r={3.5} fill="#ffffff" stroke={stroke} strokeWidth={1.6} />}
            {labelAnchor && (
              <text
                x={labelAnchor[0] + (labelAnchor[0] > w - 180 ? -6 : 6)}
                y={Math.max(16, labelAnchor[1] - 4)}
                textAnchor={labelAnchor[0] > w - 180 ? 'end' : 'start'}
                fill="#ffffff"
                stroke="#0f172a"
                strokeWidth={3}
                paintOrder="stroke"
                fontSize={11}
                fontWeight={600}
              >
                {plane.label}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
}
