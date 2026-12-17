// Saved Exploded View Snapshot 2D HLR Integration & Associative Item Balloon Leader Anchors (#4416 / ASM-13).
//
// Applies saved per-occurrence exploded rigid transforms to B-rep solids prior to exact 2D HLR projection
// (`buildDrawingSheet`), projects 2D explode trail lines, and anchors BOM item balloon leader tips directly
// onto visible projected silhouette/outline edges of each exploded part in sheet coordinates.

import {
  cross3,
  dot3,
  norm3,
  transformBrep,
  type Brep,
  type DxfEntity,
  type HiddenLineView,
  type Point,
  type ProjectedCurve,
  type ProjectedEdge,
  type ProjectedXY,
} from '@barocss/cad';
import type { DrawingSheetSpec, DrawingViewKind, PlacedDrawingView } from './associative-drawing.js';

export interface ExplodedDrawingPartSnapshot {
  readonly partId: string;
  readonly itemNumber?: number;
  readonly breps: readonly Brep[];
  /** Saved exploded translation offset in world mm (default: [0, 0, 0]). */
  readonly offsetMM?: readonly [number, number, number];
  /** Optional 3x3 row-major rotation matrix (defaults to identity). */
  readonly rotationMatrix?: readonly [
    number, number, number,
    number, number, number,
    number, number, number,
  ];
  /** Optional assembled reference center in world mm for 2D explode trail projection. */
  readonly assembledCenterMM?: readonly [number, number, number];
}

export interface ExplodedDrawingViewSnapshot {
  readonly stepId?: string;
  readonly label?: string;
  readonly parts: readonly ExplodedDrawingPartSnapshot[];
  /** Emit 2D projected explode trail lines between assembled and exploded centers (default: true). */
  readonly includeTrails?: boolean;
}

export interface DrawingBalloonSpec {
  readonly id?: string;
  readonly itemNumber: number;
  readonly partId: string;
  /** Target drawing view (defaults to 'iso', falling back to the first placed view). */
  readonly view?: DrawingViewKind;
  /** Balloon circle radius in sheet mm (default: 3.5). */
  readonly radiusMM?: number;
}

export interface ResolvedDrawingBalloon {
  readonly id: string;
  readonly itemNumber: number;
  readonly partId: string;
  readonly view: DrawingViewKind;
  readonly status: 'resolved' | 'no-visible-edge';
  /** Exact leader anchor point on a visible projected outline edge of `partId` in sheet mm. */
  readonly anchorSheetMM: ProjectedXY;
  /** Balloon circle center in sheet mm. */
  readonly centerSheetMM: ProjectedXY;
  /** Point on the balloon circle circumference where the leader segment terminates, in sheet mm. */
  readonly leaderEndSheetMM: ProjectedXY;
  readonly radiusMM: number;
  /** Persistent projected edge name (`<partId>/<edge>`) on which `anchorSheetMM` lies. */
  readonly targetEdgeName?: string;
}

export interface ProjectedExplodeTrail2D {
  readonly partId: string;
  readonly view: DrawingViewKind;
  readonly fromSheetMM: ProjectedXY;
  readonly toSheetMM: ProjectedXY;
}

const IDENTITY_MAT3: readonly [
  number, number, number,
  number, number, number,
  number, number, number,
] = [1, 0, 0, 0, 1, 0, 0, 0, 1];

function brepVerticesCentroid(breps: readonly Brep[]): [number, number, number] {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let count = 0;
  for (const b of breps) {
    for (const v of b.vertices) {
      const [x, y, z] = v.point;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
      count++;
    }
  }
  if (count === 0) return [0, 0, 0];
  return [0.5 * (minX + maxX), 0.5 * (minY + maxY), 0.5 * (minZ + maxZ)];
}

/**
 * Applies saved exploded transforms to each part's B-reps and emits matching `<partId>/` HLR prefixes
 * so projected edges stay uniquely bound to their exploded occurrence.
 */
export function prepareExplodedDrawingBreps(snapshot: ExplodedDrawingViewSnapshot): {
  readonly breps: Brep[];
  readonly prefixes: string[];
  readonly trailEndpoints3D: {
    readonly partId: string;
    readonly fromWorldMM: [number, number, number];
    readonly toWorldMM: [number, number, number];
  }[];
} {
  const breps: Brep[] = [];
  const prefixes: string[] = [];
  const trailEndpoints3D: {
    readonly partId: string;
    readonly fromWorldMM: [number, number, number];
    readonly toWorldMM: [number, number, number];
  }[] = [];

  for (const part of snapshot.parts) {
    const matrix = part.rotationMatrix ?? IDENTITY_MAT3;
    const offset = part.offsetMM ?? [0, 0, 0];
    const isIdentity =
      matrix.every((v, idx) => v === IDENTITY_MAT3[idx])
      && offset[0] === 0
      && offset[1] === 0
      && offset[2] === 0;

    const baseCenter = part.assembledCenterMM
      ? ([part.assembledCenterMM[0], part.assembledCenterMM[1], part.assembledCenterMM[2]] as [number, number, number])
      : brepVerticesCentroid(part.breps);

    const movedBreps: Brep[] = [];
    for (const b of part.breps) {
      const tb = isIdentity ? b : transformBrep(b, { matrix, offset });
      breps.push(tb);
      movedBreps.push(tb);
      prefixes.push(`${part.partId}/`);
    }

    if ((snapshot.includeTrails ?? true) && movedBreps.length > 0) {
      const explodedCenter = brepVerticesCentroid(movedBreps);
      const dist = Math.hypot(
        explodedCenter[0] - baseCenter[0],
        explodedCenter[1] - baseCenter[1],
        explodedCenter[2] - baseCenter[2],
      );
      if (dist > 1e-6) {
        trailEndpoints3D.push({
          partId: part.partId,
          fromWorldMM: baseCenter,
          toWorldMM: explodedCenter,
        });
      }
    }
  }

  return { breps, prefixes, trailEndpoints3D };
}

function projectPoint3DToView(pt: Point, viewDir: HiddenLineView): ProjectedXY {
  const n = norm3(viewDir.toward);
  const upRaw = norm3(viewDir.up);
  const d = dot3(upRaw, n);
  const vAxis = norm3([upRaw[0] - d * n[0], upRaw[1] - d * n[1], upRaw[2] - d * n[2]]);
  const uAxis = norm3(cross3(vAxis, n));
  return [dot3(pt, uAxis), dot3(pt, vAxis)];
}

/**
 * Projects 3D exploded trail segments into every placed 2D drawing view's sheet coordinate space.
 */
export function projectExplodeTrailsToViews(
  trailEndpoints3D: readonly {
    readonly partId: string;
    readonly fromWorldMM: [number, number, number];
    readonly toWorldMM: [number, number, number];
  }[],
  views: readonly PlacedDrawingView[],
  viewDirections: Readonly<Record<DrawingViewKind, HiddenLineView>>,
): ProjectedExplodeTrail2D[] {
  const out: ProjectedExplodeTrail2D[] = [];
  for (const v of views) {
    const dir = viewDirections[v.kind];
    if (!dir) continue;
    for (const tr of trailEndpoints3D) {
      const p0 = projectPoint3DToView(tr.fromWorldMM, dir);
      const p1 = projectPoint3DToView(tr.toWorldMM, dir);
      const fromSheetMM: ProjectedXY = [
        v.originSheetMM[0] + p0[0] * v.scale,
        v.originSheetMM[1] + p0[1] * v.scale,
      ];
      const toSheetMM: ProjectedXY = [
        v.originSheetMM[0] + p1[0] * v.scale,
        v.originSheetMM[1] + p1[1] * v.scale,
      ];
      if (Math.hypot(toSheetMM[0] - fromSheetMM[0], toSheetMM[1] - fromSheetMM[1]) > 1e-4) {
        out.push({ partId: tr.partId, view: v.kind, fromSheetMM, toSheetMM });
      }
    }
  }
  return out;
}

function curveLengthAndMidpoint(curve: ProjectedCurve): { length: number; mid: ProjectedXY } | null {
  if (curve.kind === 'line') {
    const len = Math.hypot(curve.b[0] - curve.a[0], curve.b[1] - curve.a[1]);
    return { length: len, mid: [0.5 * (curve.a[0] + curve.b[0]), 0.5 * (curve.a[1] + curve.b[1])] };
  }
  if (curve.kind === 'arc') {
    const tm = 0.5 * (curve.t0 + curve.t1);
    const r = 0.5 * (Math.hypot(curve.u[0], curve.u[1]) + Math.hypot(curve.v[0], curve.v[1]));
    const len = r * Math.abs(curve.t1 - curve.t0);
    return {
      length: len,
      mid: [
        curve.center[0] + curve.u[0] * Math.cos(tm) + curve.v[0] * Math.sin(tm),
        curve.center[1] + curve.u[1] * Math.cos(tm) + curve.v[1] * Math.sin(tm),
      ],
    };
  }
  if (curve.kind === 'polyline' && curve.points.length >= 2) {
    let total = 0;
    const segs: number[] = [];
    for (let i = 1; i < curve.points.length; i++) {
      const l = Math.hypot(
        curve.points[i][0] - curve.points[i - 1][0],
        curve.points[i][1] - curve.points[i - 1][1],
      );
      segs.push(l);
      total += l;
    }
    let acc = 0;
    for (let i = 0; i < segs.length; i++) {
      if (acc + segs[i] >= 0.5 * total && segs[i] > 0) {
        const s = (0.5 * total - acc) / segs[i];
        return {
          length: total,
          mid: [
            curve.points[i][0] + s * (curve.points[i + 1][0] - curve.points[i][0]),
            curve.points[i][1] + s * (curve.points[i + 1][1] - curve.points[i][1]),
          ],
        };
      }
      acc += segs[i];
    }
    return { length: total, mid: curve.points[Math.floor(curve.points.length / 2)] };
  }
  return null;
}

/**
 * Computes minimum Euclidean distance in sheet mm from `ptSheet` to any visible curve piece
 * belonging to `partId/` in `view` (0.0 when `ptSheet` lies directly on a visible part edge).
 */
export function distanceToVisiblePartOutlineSheetMM(
  view: PlacedDrawingView,
  partId: string,
  ptSheet: ProjectedXY,
): number {
  const prefix = `${partId}/`;
  let best = Infinity;
  const toSheet = (p: ProjectedXY): ProjectedXY => [
    view.originSheetMM[0] + p[0] * view.scale,
    view.originSheetMM[1] + p[1] * view.scale,
  ];
  const segDist = (a: ProjectedXY, b: ProjectedXY, q: ProjectedXY): number => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    if (l2 <= 1e-18) return Math.hypot(q[0] - a[0], q[1] - a[1]);
    const t = Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2));
    return Math.hypot(q[0] - (a[0] + t * dx), q[1] - (a[1] + t * dy));
  };

  for (const edge of view.projection.edges) {
    if (!edge.name.startsWith(prefix)) continue;
    for (const piece of edge.pieces) {
      if (!piece.visible || piece.ink === false) continue;
      const c = piece.curve;
      if (c.kind === 'line') {
        const d = segDist(toSheet(c.a), toSheet(c.b), ptSheet);
        if (d < best) best = d;
      } else if (c.kind === 'polyline') {
        for (let i = 1; i < c.points.length; i++) {
          const d = segDist(toSheet(c.points[i - 1]), toSheet(c.points[i]), ptSheet);
          if (d < best) best = d;
        }
      } else if (c.kind === 'arc') {
        const steps = 32;
        let prev: ProjectedXY | null = null;
        for (let i = 0; i <= steps; i++) {
          const t = c.t0 + ((c.t1 - c.t0) * i) / steps;
          const cur = toSheet([
            c.center[0] + c.u[0] * Math.cos(t) + c.v[0] * Math.sin(t),
            c.center[1] + c.u[1] * Math.cos(t) + c.v[1] * Math.sin(t),
          ]);
          if (prev) {
            const d = segDist(prev, cur, ptSheet);
            if (d < best) best = d;
          }
          prev = cur;
        }
      }
    }
  }
  return best;
}

function selectBestPartAnchor(
  view: PlacedDrawingView,
  partId: string,
): { anchorSheetMM: ProjectedXY; edge: ProjectedEdge } | null {
  const prefix = `${partId}/`;
  const viewMidX = 0.5 * (view.boundsSheetMM[0] + view.boundsSheetMM[2]);
  const viewMidY = 0.5 * (view.boundsSheetMM[1] + view.boundsSheetMM[3]);
  let best: { anchorSheetMM: ProjectedXY; edge: ProjectedEdge; score: number } | null = null;

  for (const edge of view.projection.edges) {
    if (!edge.name.startsWith(prefix)) continue;
    for (const piece of edge.pieces) {
      if (!piece.visible || piece.ink === false) continue;
      const lm = curveLengthAndMidpoint(piece.curve);
      if (!lm || !(lm.length * view.scale > 1e-4)) continue;
      const anchorSheetMM: ProjectedXY = [
        view.originSheetMM[0] + lm.mid[0] * view.scale,
        view.originSheetMM[1] + lm.mid[1] * view.scale,
      ];
      // Prefer prominent outer/silhouette visible edges (longer visible span + farther from view center)
      const radial = Math.hypot(anchorSheetMM[0] - viewMidX, anchorSheetMM[1] - viewMidY);
      const score = lm.length * view.scale * 2 + radial * 0.25;
      if (!best || score > best.score) {
        best = { anchorSheetMM, edge, score };
      }
    }
  }
  return best ? { anchorSheetMM: best.anchorSheetMM, edge: best.edge } : null;
}

/**
 * Resolves BOM item balloons against placed 2D HLR views, anchoring each balloon leader directly
 * onto a visible projected edge of its part (`<partId>/...`) and placing non-overlapping balloon
 * circles around the view margin.
 */
export function resolveDrawingBalloons(params: {
  readonly specs: readonly DrawingBalloonSpec[];
  readonly views: readonly PlacedDrawingView[];
  readonly sheet: DrawingSheetSpec;
}): ResolvedDrawingBalloon[] {
  const { specs, views, sheet } = params;
  if (specs.length === 0 || views.length === 0) return [];

  const placedCenters: { center: ProjectedXY; r: number }[] = [];
  const out: ResolvedDrawingBalloon[] = [];
  const minSheetX = sheet.marginMM + 5;
  const maxSheetX = sheet.widthMM - sheet.marginMM - 5;
  const minSheetY = sheet.marginMM + 5;
  const maxSheetY = sheet.heightMM - sheet.marginMM - 5;

  for (let idx = 0; idx < specs.length; idx++) {
    const spec = specs[idx];
    const id = spec.id ?? `balloon_${spec.itemNumber}`;
    const r = spec.radiusMM ?? 3.5;

    const preferredOrder: PlacedDrawingView[] = [];
    if (spec.view) {
      const v = views.find(x => x.kind === spec.view);
      if (v) preferredOrder.push(v);
    }
    const isoView = views.find(x => x.kind === 'iso');
    if (isoView && !preferredOrder.includes(isoView)) preferredOrder.push(isoView);
    for (const v of views) {
      if (!preferredOrder.includes(v)) preferredOrder.push(v);
    }

    let chosenView = preferredOrder[0];
    let hit: { anchorSheetMM: ProjectedXY; edge: ProjectedEdge } | null = null;
    for (const candView of preferredOrder) {
      const found = selectBestPartAnchor(candView, spec.partId);
      if (found) {
        chosenView = candView;
        hit = found;
        break;
      }
    }

    if (!hit) {
      out.push({
        id,
        itemNumber: spec.itemNumber,
        partId: spec.partId,
        view: chosenView.kind,
        status: 'no-visible-edge',
        anchorSheetMM: [chosenView.originSheetMM[0], chosenView.originSheetMM[1]],
        centerSheetMM: [chosenView.originSheetMM[0], chosenView.originSheetMM[1]],
        leaderEndSheetMM: [chosenView.originSheetMM[0], chosenView.originSheetMM[1]],
        radiusMM: r,
      });
      continue;
    }

    const [ax, ay] = hit.anchorSheetMM;
    const [bMinX, bMinY, bMaxX, bMaxY] = chosenView.boundsSheetMM;
    const vcx = 0.5 * (bMinX + bMaxX);
    const vcy = 0.5 * (bMinY + bMaxY);
    let dx = ax - vcx;
    let dy = ay - vcy;
    const dl = Math.hypot(dx, dy);
    if (dl < 1e-6) {
      dx = 1;
      dy = 1;
    } else {
      dx /= dl;
      dy /= dl;
    }

    // Place balloon circle outside the view bounding box without colliding with prior balloons
    const marginOut = 8 + r;
    const baseCenter: ProjectedXY = [
      Math.abs(dx) >= Math.abs(dy)
        ? (dx >= 0 ? bMaxX + marginOut : bMinX - marginOut)
        : ax + dx * (marginOut + 4),
      Math.abs(dy) > Math.abs(dx)
        ? (dy >= 0 ? bMaxY + marginOut : bMinY - marginOut)
        : ay + dy * (marginOut + 4),
    ];

    let center: ProjectedXY = [
      Math.max(minSheetX, Math.min(maxSheetX, baseCenter[0])),
      Math.max(minSheetY, Math.min(maxSheetY, baseCenter[1])),
    ];
    const stepSpacing = 2 * r + 2.5;
    for (let attempt = 0; attempt < 16; attempt++) {
      const shift = attempt === 0 ? 0 : Math.ceil(attempt / 2) * (attempt % 2 === 1 ? 1 : -1) * stepSpacing;
      const cand: ProjectedXY =
        Math.abs(dx) >= Math.abs(dy)
          ? [center[0], Math.max(minSheetY, Math.min(maxSheetY, baseCenter[1] + shift))]
          : [Math.max(minSheetX, Math.min(maxSheetX, baseCenter[0] + shift)), center[1]];
      const collides = placedCenters.some(
        p => Math.hypot(cand[0] - p.center[0], cand[1] - p.center[1]) < p.r + r + 1.5,
      );
      if (!collides) {
        center = cand;
        break;
      }
    }
    placedCenters.push({ center, r });

    const lx = ax - center[0];
    const ly = ay - center[1];
    const ll = Math.hypot(lx, ly) || 1;
    const leaderEndSheetMM: ProjectedXY = [
      center[0] + (lx / ll) * r,
      center[1] + (ly / ll) * r,
    ];

    out.push({
      id,
      itemNumber: spec.itemNumber,
      partId: spec.partId,
      view: chosenView.kind,
      status: 'resolved',
      anchorSheetMM: hit.anchorSheetMM,
      centerSheetMM: center,
      leaderEndSheetMM,
      radiusMM: r,
      targetEdgeName: hit.edge.name,
    });
  }

  return out;
}

/** Formats SVG elements for projected explode trails and resolved BOM item balloons. */
export function renderExplodedBalloonsSvg(params: {
  readonly balloons: readonly ResolvedDrawingBalloon[];
  readonly explodeTrails: readonly ProjectedExplodeTrail2D[];
  readonly sheetHeightMM: number;
  readonly escapeXml: (s: string) => string;
}): string[] {
  const { balloons, explodeTrails, sheetHeightMM: H, escapeXml } = params;
  const sx = (x: number) => +x.toFixed(3);
  const sy = (y: number) => +(H - y).toFixed(3);
  const parts: string[] = [];

  if (explodeTrails.length > 0) {
    parts.push('<g data-explode-trails="true" stroke="#555555" stroke-width="0.22" stroke-dasharray="3,1.5,0.8,1.5">');
    for (const tr of explodeTrails) {
      parts.push(
        `<line data-part="${escapeXml(tr.partId)}" data-view="${tr.view}" x1="${sx(tr.fromSheetMM[0])}" y1="${sy(tr.fromSheetMM[1])}" x2="${sx(tr.toSheetMM[0])}" y2="${sy(tr.toSheetMM[1])}"/>`,
      );
    }
    parts.push('</g>');
  }

  for (const b of balloons) {
    if (b.status !== 'resolved') continue;
    parts.push(`<g data-balloon="${escapeXml(b.id)}" data-part="${escapeXml(b.partId)}">`);
    parts.push(
      `<line x1="${sx(b.anchorSheetMM[0])}" y1="${sy(b.anchorSheetMM[1])}" x2="${sx(b.leaderEndSheetMM[0])}" y2="${sy(b.leaderEndSheetMM[1])}" stroke="#111111" stroke-width="0.25"/>`,
    );
    parts.push(
      `<circle cx="${sx(b.anchorSheetMM[0])}" cy="${sy(b.anchorSheetMM[1])}" r="0.55" fill="#111111"/>`,
    );
    parts.push(
      `<circle cx="${sx(b.centerSheetMM[0])}" cy="${sy(b.centerSheetMM[1])}" r="${b.radiusMM.toFixed(2)}" fill="#ffffff" stroke="#111111" stroke-width="0.3"/>`,
    );
    parts.push(
      `<text x="${sx(b.centerSheetMM[0])}" y="${sy(b.centerSheetMM[1] - 1.0)}" font-family="sans-serif" font-size="3.0" text-anchor="middle" fill="#111111">${b.itemNumber}</text>`,
    );
    parts.push('</g>');
  }

  return parts;
}

/** Emits DXF entities for projected explode trails and resolved BOM item balloons. */
export function explodedBalloonsToDxfEntities(params: {
  readonly balloons: readonly ResolvedDrawingBalloon[];
  readonly explodeTrails: readonly ProjectedExplodeTrail2D[];
  readonly layer: string;
}): DxfEntity[] {
  const { balloons, explodeTrails, layer } = params;
  const out: DxfEntity[] = [];

  for (const tr of explodeTrails) {
    out.push({
      type: 'line',
      a: [tr.fromSheetMM[0], tr.fromSheetMM[1]],
      b: [tr.toSheetMM[0], tr.toSheetMM[1]],
      layer,
    });
  }

  for (const b of balloons) {
    if (b.status !== 'resolved') continue;
    out.push({
      type: 'line',
      a: [b.anchorSheetMM[0], b.anchorSheetMM[1]],
      b: [b.leaderEndSheetMM[0], b.leaderEndSheetMM[1]],
      layer,
    });
    out.push({
      type: 'circle',
      center: [b.centerSheetMM[0], b.centerSheetMM[1]],
      radius: b.radiusMM,
      layer,
    });
    out.push({
      type: 'text',
      at: [b.centerSheetMM[0], b.centerSheetMM[1] - 1.0],
      height: 2.8,
      text: String(b.itemNumber),
      layer,
    });
  }

  return out;
}
