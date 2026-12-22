import { evaluateNurbs2 } from "@barocss/cad";
import { dimNumber, type Dim, type DocPlane, type LoopSegment, type ModelNode, type SketchNode } from "../doc/types";
import { insideRing, signedArea } from "./geom2";
import { refusal } from "./refusal";

export type RegionSelectionParsed =
  | { readonly kind: "all" }
  | { readonly kind: "none" }
  | { readonly kind: "subset"; readonly indices: number[] }
  | { readonly kind: "invalid" };

function resolveDimPair(p: readonly [Dim, Dim], params: Readonly<Record<string, number>>): [number, number] {
  return [dimNumber(p[0], params), dimNumber(p[1], params)];
}

function resolveLoopSegmentDims(loop: readonly LoopSegment[], params: Readonly<Record<string, number>>): LoopSegment[] {
  return loop.map((seg): LoopSegment => {
    const start = resolveDimPair(seg.start, params);
    if (seg.kind === "line") {
      return { kind: "line", start };
    }
    if (seg.kind === "arc") {
      return {
        kind: "arc",
        start,
        center: resolveDimPair(seg.center, params),
        direction: seg.direction,
      };
    }
    return {
      ...seg,
      start,
      controlPoints: seg.controlPoints.map(cp => resolveDimPair(cp, params)),
    };
  });
}

function outerLoopOfSketch(n: SketchNode, params: Readonly<Record<string, number>>): LoopSegment[] {
  switch (n.profile) {
    case "rectangle": {
      const a = resolveDimPair(n.min, params);
      const b = resolveDimPair(n.max, params);
      return [a, [b[0], a[1]] as [number, number], b, [a[0], b[1]] as [number, number]].map(start => ({
        kind: "line" as const,
        start,
      }));
    }
    case "circle": {
      const c = resolveDimPair(n.center, params);
      const r = dimNumber(n.radius, params);
      return [{ kind: "arc", start: [c[0] + r, c[1]], center: c, direction: "ccw" }];
    }
    case "polygon": {
      const pts = n.closed === false ? n.points.slice(0, -1) : n.points;
      return pts.map(p => ({ kind: "line" as const, start: resolveDimPair(p, params) }));
    }
    case "loop":
      return resolveLoopSegmentDims(n.segments, params);
    default:
      return [];
  }
}

function pointToSegmentDist(p: readonly [number, number], a: readonly [number, number], b: readonly [number, number]): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 <= 1e-24) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function ringDistance2D(pt: readonly [number, number], ring: readonly [number, number][]): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const d = pointToSegmentDist(pt, ring[i], ring[(i + 1) % ring.length]);
    if (d < best) best = d;
  }
  return best;
}

function sampleRegionLoop(loop: readonly LoopSegment[], params: Readonly<Record<string, number>> = {}): [number, number][] {
  const resolved = resolveLoopSegmentDims(loop, params);
  const out: [number, number][] = [];
  const n = resolved.length;
  for (let i = 0; i < n; i++) {
    const s = resolved[i];
    const a = s.start as [number, number];
    out.push(a);
    const next = resolved[(i + 1) % n];
    const b = next.start as [number, number];
    if (s.kind === "nurbs") {
      const steps = Math.max(12, Math.min(48, s.controlPoints.length * 4));
      const u0 = s.knots[0], u1 = s.knots[s.knots.length - 1];
      const curve2 = {
        degree: s.degree,
        knots: s.knots,
        controlPoints: s.controlPoints.map(p => [Number(p[0]), Number(p[1])] as [number, number]),
        weights: s.weights,
      };
      for (let k = 1; k < steps; k++) {
        const pt = evaluateNurbs2(curve2, u0 + ((u1 - u0) * k) / steps);
        out.push([pt[0], pt[1]]);
      }
    } else if (s.kind === "arc") {
      const c = s.center as [number, number];
      const r = Math.hypot(a[0] - c[0], a[1] - c[1]);
      const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
      let sweep = Math.atan2(b[1] - c[1], b[0] - c[0]) - a0;
      if (s.direction === "ccw") {
        while (sweep <= 1e-12) sweep += 2 * Math.PI;
      } else {
        while (sweep >= -1e-12) sweep -= 2 * Math.PI;
      }
      const steps = Math.max(8, Math.ceil(Math.abs(sweep) / (Math.PI / 24)));
      for (let k = 1; k < steps; k++) {
        const ang = a0 + (sweep * k) / steps;
        out.push([c[0] + r * Math.cos(ang), c[1] + r * Math.sin(ang)]);
      }
    }
  }
  return out;
}

export function normalizeSketchRegionIndices(
  indices: readonly number[],
  totalRegions: number,
): number[] | null {
  if (!Array.isArray(indices) || indices.length === 0 || !Number.isInteger(totalRegions) || totalRegions < 1) {
    return null;
  }
  const unique = [...new Set(indices)];
  if (!unique.every(idx => typeof idx === "number" && Number.isInteger(idx) && idx >= 0 && idx < totalRegions)) {
    return null;
  }
  return unique.sort((a, b) => a - b);
}

export function parseRegionSelectionValue(
  raw: unknown,
  totalRegions?: number,
): RegionSelectionParsed {
  if (raw === undefined || raw === "all") return { kind: "all" };
  if (raw === "") return { kind: "none" };
  const text = String(raw).trim();
  if (!/^(0|[1-9]\d*)(,(0|[1-9]\d*))*$/.test(text)) return { kind: "invalid" };
  const parsed = [...new Set(text.split(",").map(part => Number(part)))].sort((a, b) => a - b);
  if (!parsed.length || !parsed.every(n => Number.isSafeInteger(n) && n >= 0)) return { kind: "invalid" };
  if (totalRegions !== undefined) {
    if (!Number.isInteger(totalRegions) || totalRegions < 1 || parsed.some(n => n >= totalRegions)) {
      return { kind: "invalid" };
    }
    if (parsed.length >= totalRegions) return { kind: "all" };
  }
  return { kind: "subset", indices: parsed };
}

export function formatRegionSelectionValue(
  indices: readonly number[],
  totalRegions: number,
): string {
  const valid = [...new Set(indices.filter(idx => Number.isInteger(idx) && idx >= 0 && idx < totalRegions))].sort((a, b) => a - b);
  if (!valid.length) return "";
  if (valid.length >= totalRegions) return "all";
  return valid.join(",");
}

export function formatRegionSelectionLabel(indices: readonly number[]): string {
  if (indices.length === 1) return `Region ${indices[0] + 1}`;
  if (indices.length <= 4) return `Regions ${indices.map(i => i + 1).join(", ")}`;
  return `${indices.length} regions (${indices.slice(0, 3).map(i => i + 1).join(", ")}, \u2026)`;
}

export function extractSketchRegionsNode(
  rawSource: ModelNode | undefined,
  resolvedSource: SketchNode,
  regionIndices: readonly number[],
  params: Readonly<Record<string, number>> = {},
  preserveOn = false,
): SketchNode {
  const allOuters = [
    outerLoopOfSketch(resolvedSource, params),
    ...(resolvedSource.regions ?? []).map(reg => resolveLoopSegmentDims(reg, params)),
  ];
  const norm = normalizeSketchRegionIndices(regionIndices, allOuters.length);
  if (!norm || norm.some(idx => !allOuters[idx]?.length)) {
    throw refusal("BAD_REFERENCE", "Select one or more valid regions of a finished sketch.");
  }
  const selectedSet = new Set(norm);
  const outerRings = allOuters.map(loop => sampleRegionLoop(loop, params));
  const outerAreas = outerRings.map(ring => Math.abs(signedArea(ring)));
  const resolvedHoles = (resolvedSource.holes ?? []).map(h => resolveLoopSegmentDims(h, params));
  const matchedHoles: LoopSegment[][] = [];
  const matchedHoleIndices: number[] = [];
  for (let hi = 0; hi < resolvedHoles.length; hi++) {
    const hole = resolvedHoles[hi];
    if (!hole.length) continue;
    const holeRing = sampleRegionLoop(hole, params);
    if (!holeRing.length) continue;
    let bestParent = -1;
    let bestArea = Infinity;
    for (let oi = 0; oi < outerRings.length; oi++) {
      const cand = outerRings[oi];
      const probe = holeRing.find(pt => ringDistance2D(pt, cand) > 1e-6) ?? holeRing[0];
      if (insideRing(probe, cand) && outerAreas[oi] < bestArea) {
        bestArea = outerAreas[oi];
        bestParent = oi;
      }
    }
    if (selectedSet.has(bestParent)) {
      matchedHoles.push(hole);
      matchedHoleIndices.push(hi);
    }
  }

  const getOuterTags = (rIdx: number): string[] | undefined => {
    const rawTags = rIdx === 0 ? resolvedSource.sideTags?.outer : resolvedSource.sideTags?.regions?.[rIdx - 1];
    return rawTags?.length === allOuters[rIdx].length ? [...rawTags] : undefined;
  };
  const primaryOuter = allOuters[norm[0]];
  const extraRegions = norm.slice(1).map(rIdx => allOuters[rIdx]);
  const primaryOuterTags = getOuterTags(norm[0]);
  const extraRegionTags = norm.slice(1).map(rIdx => getOuterTags(rIdx));
  const allExtraRegionTagsValid = extraRegions.length === 0 || extraRegionTags.every((t): t is string[] => Array.isArray(t));
  const holeTagsList = matchedHoleIndices.map((hi, idx) => {
    const tags = resolvedSource.sideTags?.holes?.[hi];
    return tags?.length === matchedHoles[idx].length ? [...tags] : undefined;
  });
  const allHoleTagsValid = matchedHoles.length > 0 && holeTagsList.every((t): t is string[] => Array.isArray(t));
  const sideTags = primaryOuterTags && allExtraRegionTagsValid
    ? {
        outer: primaryOuterTags,
        ...(extraRegions.length ? { regions: extraRegionTags as string[][] } : {}),
        ...(allHoleTagsValid ? { holes: holeTagsList } : {}),
      }
    : undefined;

  const planePlacement: { planeRef?: number; plane?: DocPlane } =
    rawSource?.kind === "sketch" && rawSource.planeRef !== undefined
      ? { planeRef: rawSource.planeRef }
      : resolvedSource.plane
        ? { plane: structuredClone(resolvedSource.plane) }
        : {};

  return {
    kind: "sketch",
    profile: "loop",
    segments: structuredClone(primaryOuter),
    ...(extraRegions.length ? { regions: structuredClone(extraRegions) } : {}),
    ...(matchedHoles.length ? { holes: structuredClone(matchedHoles) } : {}),
    ...(sideTags ? { sideTags } : {}),
    ...(preserveOn && resolvedSource.on ? { on: structuredClone(resolvedSource.on) } : {}),
    ...planePlacement,
  };
}

function segmentsTouchOrCross(
  a0: readonly [number, number],
  a1: readonly [number, number],
  b0: readonly [number, number],
  b1: readonly [number, number],
): boolean {
  const cross2 = (ox: number, oy: number, px: number, py: number, qx: number, qy: number) =>
    (px - ox) * (qy - oy) - (py - oy) * (qx - ox);
  const d1 = cross2(a0[0], a0[1], a1[0], a1[1], b0[0], b0[1]);
  const d2 = cross2(a0[0], a0[1], a1[0], a1[1], b1[0], b1[1]);
  const d3 = cross2(b0[0], b0[1], b1[0], b1[1], a0[0], a0[1]);
  const d4 = cross2(b0[0], b0[1], b1[0], b1[1], a1[0], a1[1]);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function ringsTouchOrOverlap2D(ringA: readonly [number, number][], ringB: readonly [number, number][], tol = 1e-4): boolean {
  if (!ringA.length || !ringB.length) return false;
  let minAx = Infinity, maxAx = -Infinity, minAy = Infinity, maxAy = -Infinity;
  for (const [x, y] of ringA) {
    if (x < minAx) minAx = x; if (x > maxAx) maxAx = x;
    if (y < minAy) minAy = y; if (y > maxAy) maxAy = y;
  }
  let minBx = Infinity, maxBx = -Infinity, minBy = Infinity, maxBy = -Infinity;
  for (const [x, y] of ringB) {
    if (x < minBx) minBx = x; if (x > maxBx) maxBx = x;
    if (y < minBy) minBy = y; if (y > maxBy) maxBy = y;
  }
  if (maxAx < minBx - tol || minAx > maxBx + tol || maxAy < minBy - tol || minAy > maxBy + tol) {
    return false;
  }
  for (const pt of ringA) {
    if (ringDistance2D(pt, ringB) <= tol) return true;
  }
  for (const pt of ringB) {
    if (ringDistance2D(pt, ringA) <= tol) return true;
  }
  if (insideRing(ringA[0], ringB as [number, number][]) || insideRing(ringB[0], ringA as [number, number][])) {
    return true;
  }
  for (let i = 0; i < ringA.length; i++) {
    const a0 = ringA[i], a1 = ringA[(i + 1) % ringA.length];
    for (let j = 0; j < ringB.length; j++) {
      if (segmentsTouchOrCross(a0, a1, ringB[j], ringB[(j + 1) % ringB.length])) return true;
    }
  }
  return false;
}

export function groupConnectedSketchRegions(
  resolvedSource: SketchNode,
  regionIndices: readonly number[],
  params: Readonly<Record<string, number>> = {},
): number[][] {
  const allOuters = [
    outerLoopOfSketch(resolvedSource, params),
    ...(resolvedSource.regions ?? []).map(reg => resolveLoopSegmentDims(reg, params)),
  ];
  const norm = normalizeSketchRegionIndices(regionIndices, allOuters.length);
  if (!norm) throw refusal("BAD_REFERENCE", "Select one or more valid regions of a finished sketch.");
  if (norm.length <= 1) return [norm];
  const rings = norm.map(idx => sampleRegionLoop(allOuters[idx], params));
  const parent = norm.map((_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  for (let i = 0; i < norm.length; i++) {
    for (let j = i + 1; j < norm.length; j++) {
      if (find(i) !== find(j) && ringsTouchOrOverlap2D(rings[i], rings[j])) {
        const ri = find(i), rj = find(j);
        if (ri < rj) parent[rj] = ri;
        else parent[ri] = rj;
      }
    }
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < norm.length; i++) {
    const root = find(i);
    let list = groups.get(root);
    if (!list) groups.set(root, (list = []));
    list.push(norm[i]);
  }
  return [...groups.values()].map(g => g.sort((a, b) => a - b)).sort((a, b) => a[0] - b[0]);
}

export function sketchRegionSubsetCenter(
  resolvedSource: SketchNode,
  regionIndices: readonly number[] | null,
  params: Readonly<Record<string, number>> = {},
): [number, number] | null {
  try {
    const allOuters = [
      outerLoopOfSketch(resolvedSource, params),
      ...(resolvedSource.regions ?? []).map(reg => resolveLoopSegmentDims(reg, params)),
    ];
    const indices = regionIndices
      ? normalizeSketchRegionIndices(regionIndices, allOuters.length)
      : Array.from({ length: allOuters.length }, (_, i) => i);
    if (!indices || !indices.length) return null;
    if (indices.length === 1) {
      const pts = sampleRegionLoop(allOuters[indices[0]], params);
      if (!pts.length) return null;
      return [
        pts.reduce((s, p) => s + p[0], 0) / pts.length,
        pts.reduce((s, p) => s + p[1], 0) / pts.length,
      ];
    }
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const idx of indices) {
      for (const [u, v] of sampleRegionLoop(allOuters[idx], params)) {
        if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
        if (u < minU) minU = u; if (u > maxU) maxU = u;
        if (v < minV) minV = v; if (v > maxV) maxV = v;
      }
    }
    return Number.isFinite(minU) && Number.isFinite(maxU) && Number.isFinite(minV) && Number.isFinite(maxV)
      ? [(minU + maxU) * 0.5, (minV + maxV) * 0.5]
      : null;
  } catch {
    return null;
  }
}
