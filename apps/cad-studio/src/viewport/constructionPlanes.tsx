// 3D viewport overlay for all construction planes (`plane-along-path`, `tangent-plane`, `plane-at-angle`, `three-point-plane`, `midplane`, `offset-plane`) and live command previews.
import { curveDomain, evaluateCurve, type Brep, type Curve } from '@barocss/cad';
import { bodyNodeOf, featureId, isConstructionPlaneNode, parentsOf, prefixDoc, type ConstructionPlaneNode, type StudioDoc } from '@barocss/cad-model/doc';
type ConstructionPlaneKind = ConstructionPlaneNode['kind'];
import {
  evaluateConstructionPlaneNode,
  partBreps,
  type EvaluatedConstructionPlane,
  type Vec3,
} from '@barocss/cad-model/engine';
import type { Active } from '../app/commandState';
import type { OrbitCamera } from './camera';
import { projectOverlaySegment } from './curvatureCombSegments';

const CONSTRUCTION_PLANE_COMMAND_IDS = new Set<string>([
  'plane-along-path',
  'tangent-plane',
  'plane-at-angle',
  'three-point-plane',
  'midplane',
  'offset-plane',
]);

const KIND_COLORS: Record<ConstructionPlaneKind, string> = {
  'plane-along-path': '#38bdf8',
  'tangent-plane': '#2dd4bf',
  'plane-at-angle': '#a78bfa',
  'three-point-plane': '#f472b6',
  midplane: '#34d399',
  'offset-plane': '#fbbf24',
};

export interface ConstructionPlaneVisual {
  readonly id: string;
  readonly kind: ConstructionPlaneKind;
  readonly index: number;
  readonly label: string;
  readonly origin: Vec3;
  readonly normal: Vec3;
  readonly xAxis: Vec3;
  readonly yAxis: Vec3;
  readonly halfSize: number;
  readonly pathPoints?: readonly Vec3[];
  readonly contactPoint?: Vec3;
  readonly axisLine?: { readonly origin: Vec3; readonly direction: Vec3 };
  readonly referencePoints?: readonly Vec3[];
  readonly preview?: boolean;
  readonly selected?: boolean;
}

const brepCache = new WeakMap<StudioDoc, Map<string, Brep>>();

function addPartBreps(doc: StudioDoc, targetDoc: StudioDoc, map: Map<string, Brep>) {
  for (const item of partBreps(targetDoc)) {
    const ref = bodyNodeOf(doc.nodes, item.key);
    const feature = ref ? featureId(doc.nodes, ref.node) : item.key;
    const outId = ref?.side === 'negative' ? `${feature}/0`
      : ref?.side === 'positive' ? `${feature}/1`
        : ref?.side.startsWith('part') ? `${feature}/${ref.side.slice(4)}`
          : feature;
    if (!map.has(outId)) map.set(outId, item.brep);
    if (!map.has(feature)) map.set(feature, item.brep);
  }
}

function brepsForDoc(doc: StudioDoc): Map<string, Brep> {
  const cached = brepCache.get(doc);
  if (cached) return cached;
  const map = new Map<string, Brep>();
  try {
    addPartBreps(doc, doc, map);
    // Recover earlier solids consumed by downstream holes, fillets, or booleans.
    for (let i = 0; i < doc.nodes.length; i++) {
      const node = doc.nodes[i];
      if (!node || !isConstructionPlaneNode(node) || node.suppressed) continue;
      if (parentsOf(node).some(dep => !map.has(featureId(doc.nodes, dep)))) {
        try { addPartBreps(doc, prefixDoc(doc, i), map); } catch { /* skip broken prefix */ }
      }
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

function planeHalfSize(evaluated: EvaluatedConstructionPlane): number {
  if (evaluated.kind === 'plane-along-path') {
    const L = evaluated.totalLength;
    return Math.max(8, Math.min(28, L * 0.14));
  }
  if (evaluated.kind === 'three-point-plane' && evaluated.referencePoints?.length === 3) {
    const [p0, p1, p2] = evaluated.referencePoints;
    const span = Math.max(
      Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]),
      Math.hypot(p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]),
      Math.hypot(p0[0] - p2[0], p0[1] - p2[1], p0[2] - p2[2]),
    );
    return Math.max(10, Math.min(28, span * 0.48));
  }
  return 18;
}

function toVisual(
  res: EvaluatedConstructionPlane,
  drawnCurves: Set<string>,
  options?: { preview?: boolean; selected?: boolean; showPathForDirect?: boolean; idOverride?: string; labelPrefix?: string },
): ConstructionPlaneVisual {
  let pathPoints: readonly Vec3[] | undefined;
  if (res.kind === 'plane-along-path') {
    const curveKey = JSON.stringify(res.curve.controlPoints);
    if (!drawnCurves.has(curveKey) || options?.showPathForDirect) {
      drawnCurves.add(curveKey);
      pathPoints = sampleCurvePolyline(res.curve);
    }
  }
  return {
    id: options?.idOverride ?? res.id,
    kind: res.kind,
    index: res.index,
    label: options?.labelPrefix ? `${options.labelPrefix}${res.label}` : res.label,
    origin: res.plane.origin,
    normal: res.plane.normal,
    xAxis: res.plane.xAxis,
    yAxis: res.yAxis,
    halfSize: planeHalfSize(res),
    ...(pathPoints ? { pathPoints } : {}),
    ...(res.kind !== 'plane-along-path' && res.contactPoint ? { contactPoint: res.contactPoint } : {}),
    ...(res.kind !== 'plane-along-path' && res.axisLine ? { axisLine: res.axisLine } : {}),
    ...(res.kind !== 'plane-along-path' && res.referencePoints ? { referencePoints: res.referencePoints } : {}),
    ...(options?.preview ? { preview: true } : {}),
    ...(options?.selected ? { selected: true } : {}),
  };
}

/** Resolve active construction planes in the document plus any live command preview. */
export function buildConstructionPlaneVisuals(
  doc: StudioDoc,
  active: Active | null,
  editNode: number | null,
): ConstructionPlaneVisual[] {
  const visuals: ConstructionPlaneVisual[] = [];
  const needsBrep = doc.nodes.some(n => !n.suppressed && isConstructionPlaneNode(n) && (n.kind !== 'plane-along-path' || n.source.kind === 'edge'))
    || (active !== null && CONSTRUCTION_PLANE_COMMAND_IDS.has(active.cmd.id));
  const brepMap = needsBrep ? brepsForDoc(doc) : undefined;
  const drawnCurves = new Set<string>();

  for (let i = 0; i < doc.nodes.length; i++) {
    const node = doc.nodes[i];
    if (!node || !isConstructionPlaneNode(node) || node.suppressed) continue;
    try {
      const res = evaluateConstructionPlaneNode(doc, i, undefined, brepMap);
      visuals.push(toVisual(res, drawnCurves, {
        selected: editNode === i,
        showPathForDirect: node.kind === 'plane-along-path' ? node.source.kind !== 'direct' : false,
      }));
    } catch {
      // Skip invalid or unresolved plane nodes.
    }
  }

  // Live preview when creating any construction plane command in Studio.
  if (active && CONSTRUCTION_PLANE_COMMAND_IDS.has(active.cmd.id) && active.cmd.build) {
    try {
      const previewDoc = active.cmd.build(active.ctx, active.values);
      const idx = previewDoc.nodes.length - 1;
      const res = evaluateConstructionPlaneNode(previewDoc, idx, undefined, brepMap);
      visuals.push(toVisual(res, drawnCurves, {
        idOverride: `__preview_${active.cmd.id}__`,
        labelPrefix: 'Preview · ',
        preview: true,
        showPathForDirect: true,
      }));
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

        const baseColor = KIND_COLORS[plane.kind] ?? '#38bdf8';
        const stroke = plane.preview ? '#f59e0b' : plane.selected ? '#fbbf24' : baseColor;
        const fillOpacity = plane.preview ? 0.24 : plane.selected ? 0.22 : 0.14;
        const axisNeg = plane.axisLine ? proj(addScaled(plane.axisLine.origin, plane.axisLine.direction, -Math.max(30, s * 1.6))) : null;
        const axisPos = plane.axisLine ? proj(addScaled(plane.axisLine.origin, plane.axisLine.direction, Math.max(30, s * 1.6))) : null;
        const contact2 = plane.contactPoint ? proj(plane.contactPoint) : null;
        const refPts2 = plane.referencePoints?.map(pt => proj(pt)).filter((p): p is [number, number] => p !== null);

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
            data-construction-kind={plane.kind}
            data-preview={plane.preview ? 'true' : undefined}
          >
            {axisNeg && axisPos && (
              <line
                x1={axisNeg[0]} y1={axisNeg[1]} x2={axisPos[0]} y2={axisPos[1]}
                stroke={stroke}
                strokeWidth={2}
                strokeDasharray="5 4"
                opacity={0.85}
              />
            )}
            {refPts2 && refPts2.length === 3 && (
              <>
                <polygon
                  points={refPts2.map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={1.3}
                  strokeDasharray="4 3"
                  opacity={0.75}
                />
                {refPts2.map((p, idx) => (
                  <circle key={idx} cx={p[0]} cy={p[1]} r={4} fill="#ffffff" stroke={stroke} strokeWidth={1.8} />
                ))}
              </>
            )}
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
            {contact2 && (
              <circle cx={contact2[0]} cy={contact2[1]} r={5} fill="none" stroke="#f59e0b" strokeWidth={2} />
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
