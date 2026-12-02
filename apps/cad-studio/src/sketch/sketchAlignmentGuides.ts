import { CadNumericPolicy } from '@barocss/cad';
import {
  arcOf,
  shapeSnaps,
  type P2,
  type Polygon,
  type SketchShape,
  type SketchState,
  type SnapPoint,
} from '@barocss/cad-model/sketch';
import type { ObjectSnapKinds } from './objectSnapKinds';

export type AlignmentAnchorKind = 'end' | 'mid' | 'centre' | 'origin';

export interface AlignmentAnchor {
  at: P2;
  kind: AlignmentAnchorKind;
  registered?: boolean;
}

export interface AlignmentAxisMatch {
  axis: 'h' | 'v';
  anchor: AlignmentAnchor;
  distancePx: number;
  anchorDistancePx: number;
}

export interface SketchAlignmentResult {
  point: P2;
  snappedAxes: 'h' | 'v' | 'hv';
  horizontal: AlignmentAxisMatch | null;
  vertical: AlignmentAxisMatch | null;
}

export interface AlignmentReferenceRegistry {
  register(anchor: AlignmentAnchor): void;
  registerNear(
    anchors: readonly AlignmentAnchor[],
    project: (point: P2) => readonly [number, number],
    pointer: P2,
    px?: number,
  ): AlignmentAnchor | null;
  prune(activeAnchors: readonly AlignmentAnchor[]): void;
  clear(): void;
  registeredRanks(): ReadonlyMap<string, number>;
  snapshot(): AlignmentAnchor[];
}

export interface CollectAlignmentAnchorsInput {
  sketch: SketchState;
  liveShape?: SketchShape | null;
  drafting?: boolean;
  modelPoints?: readonly SnapPoint[];
  placedPoints?: readonly SnapPoint[];
  bezierPoles?: readonly P2[];
  ellipseDraft?: { c: P2; a?: P2 } | null;
  centreArcDraft?: { c: P2; a?: P2 } | null;
  splineFitPoints?: readonly P2[] | null;
  parameters?: Readonly<Record<string, number>>;
  objectKinds?: ObjectSnapKinds;
  draggingVertex?: {
    outline: Polygon;
    pointIndex: number;
    currentPoints?: readonly P2[];
  } | null;
}

export interface InferSketchAlignmentInput {
  cursorPlane: P2;
  pointerScreen: P2;
  anchors: readonly AlignmentAnchor[];
  registeredRanks?: ReadonlyMap<string, number>;
  project: (point: P2) => readonly [number, number];
  snapCoord?: (value: number) => number;
  tolerancePx?: number;
  tiePx?: number;
  viewportBounds?: { width: number; height: number; marginPx?: number };
}

const MAX_REGISTERED_REFS = 8;
const DEFAULT_ALIGNMENT_TOLERANCE_PX = 7;
const DEFAULT_UNREGISTERED_TOLERANCE_PX = 4;
const DEFAULT_UNREGISTERED_MAX_MM = 0.45;
const DEFAULT_TIE_PX = 1.5;

const KIND_RANK: Record<AlignmentAnchorKind, number> = {
  centre: 0,
  end: 1,
  mid: 2,
  origin: 3,
};

const inCoordRange = (point: readonly number[]): point is P2 =>
  point.length === 2
  && Number.isFinite(point[0])
  && Number.isFinite(point[1])
  && Math.abs(point[0]) <= CadNumericPolicy.coordinateAbs
  && Math.abs(point[1]) <= CadNumericPolicy.coordinateAbs;

export const roundAlignmentCoord = (value: number): number => {
  const rounded = Math.round(value * 1e4) / 1e4;
  return rounded === 0 ? 0 : rounded;
};

export const roundAlignmentPoint = ([x, y]: readonly [number, number]): P2 => [
  roundAlignmentCoord(x),
  roundAlignmentCoord(y),
];

export const alignmentAnchorKey = (point: readonly [number, number]): string =>
  `${roundAlignmentCoord(point[0])}:${roundAlignmentCoord(point[1])}`;

function isAlignmentKind(kind: SnapPoint['kind']): kind is AlignmentAnchorKind {
  return kind === 'end' || kind === 'mid' || kind === 'centre' || kind === 'origin';
}

function collectPolygonArcCenters(poly: Polygon): AlignmentAnchor[] {
  if (poly.fromSpline || poly.spline || poly.fromEllipse || poly.ellipse) return [];
  const n = poly.points.length;
  const segments = poly.closed ? n : n - 1;
  const out: AlignmentAnchor[] = [];
  for (let i = 0; i < segments; i++) {
    if (poly.pending && i === segments - 1) continue;
    const bulge = poly.bulges?.[i] ?? 0;
    if (!bulge || !Number.isFinite(bulge)) continue;
    const a = poly.points[i];
    const b = poly.points[(i + 1) % n];
    if (!inCoordRange(a) || !inCoordRange(b)) continue;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= CadNumericPolicy.linearTolerance) continue;
    const arc = arcOf(a, b, bulge);
    if (inCoordRange(arc.center) && Number.isFinite(arc.radius) && arc.radius > CadNumericPolicy.linearTolerance) {
      out.push({ at: [arc.center[0], arc.center[1]], kind: 'centre' });
    }
  }
  return out;
}

export function collectShapeAlignmentAnchors(
  shape: SketchShape,
  options: { moving?: boolean; parameters?: Readonly<Record<string, number>> } = {},
): AlignmentAnchor[] {
  const { moving = false, parameters = {} } = options;
  if (shape.kind === 'rectangle' && moving) {
    // Do not align a rectangle's opposite corner to its own starting corner (zero-area rectangle).
    return [];
  }
  if (shape.kind === 'polygon') {
    if (shape.ellipse) {
      const out: AlignmentAnchor[] = [];
      if (inCoordRange(shape.ellipse.center)) {
        out.push({ at: [shape.ellipse.center[0], shape.ellipse.center[1]], kind: 'centre' });
      }
      if (shape.points.length >= 4 && shape.points.length % 4 === 0) {
        const quarter = shape.points.length / 4;
        for (let k = 0; k < 4; k++) {
          const pt = shape.points[k * quarter];
          if (inCoordRange(pt)) out.push({ at: [pt[0], pt[1]], kind: 'end' });
        }
      }
      return out;
    }
    if (shape.fromSpline || shape.spline) {
      const out: AlignmentAnchor[] = [];
      const sourcePoints = shape.spline?.fit?.length
        ? shape.spline.fit
        : shape.points.length
          ? [shape.points[0], shape.points[shape.points.length - 1]]
          : [];
      for (const pt of sourcePoints) {
        if (inCoordRange(pt)) out.push({ at: [pt[0], pt[1]], kind: 'end' });
      }
      return out;
    }
    const baseSnaps = shapeSnaps(shape, moving, parameters);
    const out: AlignmentAnchor[] = [];
    for (const snap of baseSnaps) {
      if (isAlignmentKind(snap.kind) && inCoordRange(snap.at)) {
        out.push({ at: [snap.at[0], snap.at[1]], kind: snap.kind });
      }
    }
    out.push(...collectPolygonArcCenters(shape));
    return out;
  }

  const out: AlignmentAnchor[] = [];
  for (const snap of shapeSnaps(shape, moving, parameters)) {
    if (isAlignmentKind(snap.kind) && inCoordRange(snap.at)) {
      out.push({ at: [snap.at[0], snap.at[1]], kind: snap.kind });
    }
  }
  return out;
}

function collectDraggingOutlineAnchors(
  outline: Polygon,
  pointIndex: number,
  currentPoints?: readonly P2[],
): AlignmentAnchor[] {
  const n = outline.points.length;
  const stationary = outline.points.map((pt, idx) => {
    if (idx === pointIndex || !inCoordRange(pt)) return false;
    const moved = currentPoints?.[idx];
    if (!moved) return true;
    return Math.hypot(moved[0] - pt[0], moved[1] - pt[1]) <= 1e-6;
  });

  const out: AlignmentAnchor[] = [];
  for (let i = 0; i < n; i++) {
    if (stationary[i]) {
      const pt = outline.points[i];
      out.push({ at: [pt[0], pt[1]], kind: 'end' });
    }
  }

  const segments = outline.closed ? n : n - 1;
  for (let i = 0; i < segments; i++) {
    const nextIdx = (i + 1) % n;
    if (!stationary[i] || !stationary[nextIdx]) continue;
    const a = outline.points[i];
    const b = outline.points[nextIdx];
    const bulge = outline.bulges?.[i] ?? 0;
    if (!bulge) {
      out.push({ at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], kind: 'mid' });
    } else if (Math.hypot(b[0] - a[0], b[1] - a[1]) > CadNumericPolicy.linearTolerance) {
      const arc = arcOf(a, b, bulge);
      if (inCoordRange(arc.center)) {
        out.push({ at: [arc.center[0], arc.center[1]], kind: 'centre' });
      }
      const midAngle = arc.start + arc.sweep / 2;
      const midPt: P2 = [
        arc.center[0] + arc.radius * Math.cos(midAngle),
        arc.center[1] + arc.radius * Math.sin(midAngle),
      ];
      if (inCoordRange(midPt)) out.push({ at: midPt, kind: 'mid' });
    }
  }
  return out;
}

export function collectSketchAlignmentAnchors(input: CollectAlignmentAnchorsInput): AlignmentAnchor[] {
  const {
    sketch,
    liveShape,
    drafting = false,
    modelPoints = [],
    placedPoints = [],
    bezierPoles = [],
    ellipseDraft,
    centreArcDraft,
    splineFitPoints,
    parameters = {},
    objectKinds,
    draggingVertex,
  } = input;

  const raw: AlignmentAnchor[] = [{ at: [0, 0], kind: 'origin' }];

  for (const pt of modelPoints) {
    if (isAlignmentKind(pt.kind) && inCoordRange(pt.at)) {
      raw.push({ at: [pt.at[0], pt.at[1]], kind: pt.kind });
    }
  }
  for (const pt of placedPoints) {
    if (isAlignmentKind(pt.kind) && inCoordRange(pt.at)) {
      raw.push({ at: [pt.at[0], pt.at[1]], kind: pt.kind });
    }
  }

  for (const shape of sketch.done ?? []) {
    if (sketch.hideConstruction && shape.construction) continue;
    raw.push(...collectShapeAlignmentAnchors(shape, { moving: false, parameters }));
  }

  if (draggingVertex) {
    raw.push(
      ...collectDraggingOutlineAnchors(
        draggingVertex.outline,
        draggingVertex.pointIndex,
        draggingVertex.currentPoints,
      ),
    );
  } else if (liveShape) {
    raw.push(...collectShapeAlignmentAnchors(liveShape, { moving: drafting, parameters }));
  }

  for (const pole of bezierPoles) {
    if (inCoordRange(pole)) raw.push({ at: [pole[0], pole[1]], kind: 'end' });
  }
  if (ellipseDraft) {
    if (inCoordRange(ellipseDraft.c)) raw.push({ at: [ellipseDraft.c[0], ellipseDraft.c[1]], kind: 'centre' });
    if (ellipseDraft.a && inCoordRange(ellipseDraft.a)) raw.push({ at: [ellipseDraft.a[0], ellipseDraft.a[1]], kind: 'end' });
  }
  if (centreArcDraft) {
    if (inCoordRange(centreArcDraft.c)) raw.push({ at: [centreArcDraft.c[0], centreArcDraft.c[1]], kind: 'centre' });
    if (centreArcDraft.a && inCoordRange(centreArcDraft.a)) raw.push({ at: [centreArcDraft.a[0], centreArcDraft.a[1]], kind: 'end' });
  }
  if (splineFitPoints) {
    for (const pt of splineFitPoints) {
      if (inCoordRange(pt)) raw.push({ at: [pt[0], pt[1]], kind: 'end' });
    }
  }

  const byKey = new Map<string, AlignmentAnchor>();
  for (const candidate of raw) {
    if (objectKinds && !objectKinds.has(candidate.kind)) continue;
    const key = alignmentAnchorKey(candidate.at);
    const existing = byKey.get(key);
    if (!existing || KIND_RANK[candidate.kind] < KIND_RANK[existing.kind]) {
      byKey.set(key, candidate);
    }
  }
  return [...byKey.values()];
}

export function createAlignmentReferenceRegistry(maxRefs = MAX_REGISTERED_REFS): AlignmentReferenceRegistry {
  let entries: { key: string; anchor: AlignmentAnchor }[] = [];

  const register = (anchor: AlignmentAnchor) => {
    if (!inCoordRange(anchor.at)) return;
    const key = alignmentAnchorKey(anchor.at);
    entries = [{ key, anchor: { ...anchor, registered: true } }, ...entries.filter(item => item.key !== key)].slice(0, maxRefs);
  };

  const registerNear = (
    anchors: readonly AlignmentAnchor[],
    project: (point: P2) => readonly [number, number],
    pointer: P2,
    px = 8,
  ): AlignmentAnchor | null => {
    let best: AlignmentAnchor | null = null;
    let bestDist = px;
    for (const anchor of anchors) {
      const s = project(anchor.at);
      if (!Number.isFinite(s[0]) || !Number.isFinite(s[1])) continue;
      const d = Math.hypot(s[0] - pointer[0], s[1] - pointer[1]);
      if (d < bestDist) {
        bestDist = d;
        best = anchor;
      }
    }
    if (best) register(best);
    return best;
  };

  const prune = (activeAnchors: readonly AlignmentAnchor[]) => {
    if (!entries.length) return;
    const activeByKey = new Map<string, AlignmentAnchor>();
    for (const anchor of activeAnchors) {
      activeByKey.set(alignmentAnchorKey(anchor.at), anchor);
    }
    entries = entries.flatMap(entry => {
      const active = activeByKey.get(entry.key);
      return active ? [{ key: entry.key, anchor: { ...active, registered: true } }] : [];
    });
  };

  const clear = () => {
    entries = [];
  };

  const registeredRanks = (): ReadonlyMap<string, number> => {
    const map = new Map<string, number>();
    entries.forEach((entry, index) => map.set(entry.key, index));
    return map;
  };

  const snapshot = (): AlignmentAnchor[] => entries.map(entry => ({ ...entry.anchor, registered: true }));

  return { register, registerNear, prune, clear, registeredRanks, snapshot };
}

function pointToScreenLineDistance(
  point: readonly [number, number],
  a: readonly [number, number],
  b: readonly [number, number],
): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len <= 1e-6) return Math.hypot(point[0] - a[0], point[1] - a[1]);
  return Math.abs((point[0] - a[0]) * dy - (point[1] - a[1]) * dx) / len;
}

interface RankedCandidate {
  match: AlignmentAxisMatch;
  regRank: number;
}

function isBetterAxisCandidate(next: RankedCandidate, current: RankedCandidate | null, tiePx: number): boolean {
  if (!current) return true;
  const distDiff = next.match.distancePx - current.match.distancePx;
  if (Math.abs(distDiff) > tiePx) return distDiff < 0;
  if (next.regRank !== current.regRank) return next.regRank < current.regRank;
  const anchorDiff = next.match.anchorDistancePx - current.match.anchorDistancePx;
  if (Math.abs(anchorDiff) > 1) return anchorDiff < 0;
  const kindDiff = KIND_RANK[next.match.anchor.kind] - KIND_RANK[current.match.anchor.kind];
  if (kindDiff !== 0) return kindDiff < 0;
  return distDiff < 0;
}

export function inferSketchAlignment(input: InferSketchAlignmentInput): SketchAlignmentResult | null {
  const {
    cursorPlane,
    pointerScreen,
    anchors,
    registeredRanks,
    project,
    snapCoord = (value: number) => Math.round(value * 1000) / 1000,
    tolerancePx = DEFAULT_ALIGNMENT_TOLERANCE_PX,
    tiePx = DEFAULT_TIE_PX,
    viewportBounds,
  } = input;

  if (!inCoordRange(cursorPlane) || !Number.isFinite(pointerScreen[0]) || !Number.isFinite(pointerScreen[1])) {
    return null;
  }

  let bestH: RankedCandidate | null = null;
  let bestV: RankedCandidate | null = null;
  const margin = viewportBounds?.marginPx ?? 240;

  for (const anchor of anchors) {
    if (!inCoordRange(anchor.at)) continue;
    const anchorScreen = project(anchor.at);
    if (!Number.isFinite(anchorScreen[0]) || !Number.isFinite(anchorScreen[1])) continue;

    const key = alignmentAnchorKey(anchor.at);
    const regRank = registeredRanks?.get(key) ?? (anchor.registered ? 0 : Infinity);
    const isRegistered = Number.isFinite(regRank);
    // When hover registration is active, require unhovered background anchors to be closely aligned so distant geometry never steals adjacent 1 mm grid clicks.
    const axisTolerancePx = registeredRanks && !isRegistered
      ? Math.min(tolerancePx, DEFAULT_UNREGISTERED_TOLERANCE_PX)
      : tolerancePx;
    const axisMaxDeltaMm = registeredRanks && !isRegistered ? DEFAULT_UNREGISTERED_MAX_MM : Infinity;

    if (viewportBounds && !isRegistered) {
      if (
        anchorScreen[0] < -margin
        || anchorScreen[0] > viewportBounds.width + margin
        || anchorScreen[1] < -margin
        || anchorScreen[1] > viewportBounds.height + margin
      ) {
        continue;
      }
    }

    const anchorWithStatus: AlignmentAnchor = isRegistered ? { ...anchor, registered: true } : anchor;
    const anchorDistancePx = Math.hypot(anchorScreen[0] - pointerScreen[0], anchorScreen[1] - pointerScreen[1]);

    const hLineRefPlane: P2 = Math.abs(cursorPlane[0] - anchor.at[0]) > 1e-3
      ? [cursorPlane[0], anchor.at[1]]
      : [anchor.at[0] + 10, anchor.at[1]];
    const hLineRefScreen = project(hLineRefPlane);
    if (Number.isFinite(hLineRefScreen[0]) && Number.isFinite(hLineRefScreen[1])) {
      const hDistPx = pointToScreenLineDistance(pointerScreen, anchorScreen, hLineRefScreen);
      if (hDistPx <= axisTolerancePx && Math.abs(cursorPlane[1] - anchor.at[1]) <= axisMaxDeltaMm) {
        const candidate: RankedCandidate = {
          match: {
            axis: 'h',
            anchor: anchorWithStatus,
            distancePx: hDistPx,
            anchorDistancePx,
          },
          regRank,
        };
        if (isBetterAxisCandidate(candidate, bestH, tiePx)) bestH = candidate;
      }
    }

    const vLineRefPlane: P2 = Math.abs(cursorPlane[1] - anchor.at[1]) > 1e-3
      ? [anchor.at[0], cursorPlane[1]]
      : [anchor.at[0], anchor.at[1] + 10];
    const vLineRefScreen = project(vLineRefPlane);
    if (Number.isFinite(vLineRefScreen[0]) && Number.isFinite(vLineRefScreen[1])) {
      const vDistPx = pointToScreenLineDistance(pointerScreen, anchorScreen, vLineRefScreen);
      if (vDistPx <= axisTolerancePx && Math.abs(cursorPlane[0] - anchor.at[0]) <= axisMaxDeltaMm) {
        const candidate: RankedCandidate = {
          match: {
            axis: 'v',
            anchor: anchorWithStatus,
            distancePx: vDistPx,
            anchorDistancePx,
          },
          regRank,
        };
        if (isBetterAxisCandidate(candidate, bestV, tiePx)) bestV = candidate;
      }
    }
  }

  let horizontal = bestH?.match ?? null;
  let vertical = bestV?.match ?? null;

  if (!horizontal && !vertical) return null;

  // Outside direct point-snap reach, avoid snapping both axes simultaneously onto a single identical anchor.
  if (
    horizontal
    && vertical
    && Math.hypot(horizontal.anchor.at[0] - vertical.anchor.at[0], horizontal.anchor.at[1] - vertical.anchor.at[1]) <= 1e-6
  ) {
    if (horizontal.distancePx <= vertical.distancePx) vertical = null;
    else horizontal = null;
  }

  const x = vertical ? roundAlignmentCoord(vertical.anchor.at[0]) : snapCoord(cursorPlane[0]);
  const y = horizontal ? roundAlignmentCoord(horizontal.anchor.at[1]) : snapCoord(cursorPlane[1]);
  const snappedAxes = horizontal && vertical ? 'hv' : horizontal ? 'h' : 'v';

  return {
    point: [x === 0 ? 0 : x, y === 0 ? 0 : y],
    snappedAxes,
    horizontal,
    vertical,
  };
}
