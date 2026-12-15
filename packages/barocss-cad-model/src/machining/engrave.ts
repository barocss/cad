// Single-line / skeleton text engraving path extraction & follow-line CAM toolpath planner.
// Converts built-in vector font centerline strokes into ordered 3D follow-line engraving moves
// (rapid -> plunge -> feed -> retract) with zero double-wall outline offsetting.

import { BUILTIN_FONT_IDS, isBuiltinFontSource, type BuiltinFontId } from '../doc/fontSource';
import { dimNumber } from '../doc/dim';
import { bodyKey } from '../doc/graph';
import type { Vec3 } from '../doc/refTypes';
import type { DocPlane, StudioDoc, TextReliefNode } from '../doc/types';
import { evaluateDoc, type BodyResult } from '../engine/evaluate';
import { buildVectorTextStrokes } from '../engine/font/vectorFont';
import { cross, dot, sub, unit } from '../engine/vec3';

export type EngraveMoveKind = 'rapid' | 'plunge' | 'feed' | 'retract';

export interface EngraveMove {
  readonly kind: EngraveMoveKind;
  readonly a: Vec3;
  readonly b: Vec3;
}

export interface TextEngravingPlane {
  readonly origin: Vec3;
  readonly x: Vec3;
  readonly y: Vec3;
  readonly normal: Vec3;
}

export interface TextEngravingStroke3D {
  readonly glyphIndex: number;
  readonly strokeIndex: number;
  readonly codePoint: number;
  readonly closed: boolean;
  readonly points: readonly Vec3[];
  readonly lengthMM: number;
}

export interface TextEngravingPath {
  readonly feature: string;
  readonly nodeIndex: number;
  readonly text: string;
  readonly fontId: BuiltinFontId;
  readonly style: 'single-line' | 'skeleton';
  readonly size: number;
  readonly depth: number;
  readonly plane: TextEngravingPlane;
  readonly strokes: readonly TextEngravingStroke3D[];
  readonly totalStrokeLengthMM: number;
}

export interface FollowLineEngravingOptions {
  /** Safe Z height above the workpiece along the engraving plane normal (mm). */
  readonly safeClearanceMM?: number;
  /** Override cut depth into the surface along `-normal` (mm > 0). */
  readonly depth?: number;
  /** Maximum depth per pass (mm > 0). Defaults to single full-depth pass. */
  readonly stepdown?: number;
  /** Reorder strokes with deterministic nearest-neighbor chaining to reduce rapid travel (default: true). */
  readonly optimizeOrder?: boolean;
}

export interface FollowLineEngravingPass {
  readonly feature: string;
  readonly level: number;
  readonly strokeCount: number;
  readonly from: number;
  readonly to: number;
}

export interface FollowLineEngravingProgram {
  readonly moves: readonly EngraveMove[];
  readonly passes: readonly FollowLineEngravingPass[];
  readonly totalCutLengthMM: number;
  readonly totalRapidLengthMM: number;
  readonly strokeCount: number;
}

const DEFAULT_ENGRAVE_DEPTH_MM = 0.3;
const DEFAULT_SAFE_CLEARANCE_MM = 5;

function planeFrame(plane: DocPlane | undefined): TextEngravingPlane {
  if (!plane) {
    return {
      origin: [0, 0, 0],
      x: [1, 0, 0],
      y: [0, 1, 0],
      normal: [0, 0, 1],
    };
  }
  const n = unit(plane.normal);
  const rawX: Vec3 = [
    plane.xAxis[0] - dot(plane.xAxis, n) * n[0],
    plane.xAxis[1] - dot(plane.xAxis, n) * n[1],
    plane.xAxis[2] - dot(plane.xAxis, n) * n[2],
  ];
  const x = unit(rawX);
  const y = unit(cross(n, x));
  return {
    origin: [plane.origin[0], plane.origin[1], plane.origin[2]],
    x,
    y,
    normal: n,
  };
}

function map2DTo3D(frame: TextEngravingPlane, pt: readonly [number, number]): Vec3 {
  return [
    frame.origin[0] + pt[0] * frame.x[0] + pt[1] * frame.y[0],
    frame.origin[1] + pt[0] * frame.x[1] + pt[1] * frame.y[1],
    frame.origin[2] + pt[0] * frame.x[2] + pt[1] * frame.y[2],
  ];
}

function dist3(a: Vec3, b: Vec3): number {
  const d = sub(b, a);
  return Math.hypot(d[0], d[1], d[2]);
}

function offsetAlongNormal(p: Vec3, normal: Vec3, delta: number): Vec3 {
  return [p[0] + delta * normal[0], p[1] + delta * normal[1], p[2] + delta * normal[2]];
}

function frameFromPlanarFace(
  centroid: readonly [number, number, number],
  normal: readonly [number, number, number],
): TextEngravingPlane {
  const n = unit(normal);
  // World-XY +Z top face: preserve exact world XY coordinates (`at: [x, y]` maps directly to `[x, y, faceZ]`).
  if (n[2] > 1 - 1e-6) {
    return {
      origin: [0, 0, centroid[2]],
      x: [1, 0, 0],
      y: [0, 1, 0],
      normal: [0, 0, 1],
    };
  }
  const rawX: Vec3 = Math.abs(n[2]) < 0.9
    ? cross([0, 0, 1], n)
    : [1 - n[0] * n[0], -n[0] * n[1], -n[0] * n[2]];
  const x = unit(rawX);
  const y = unit(cross(n, x));
  return {
    origin: [centroid[0], centroid[1], centroid[2]],
    x,
    y,
    normal: n,
  };
}

function findPlanarFaceOnBodies(
  bodies: readonly BodyResult[],
  bodyKeys: readonly string[],
  faceName: string,
): { readonly centroid: readonly [number, number, number]; readonly normal: readonly [number, number, number] } | null {
  for (const key of bodyKeys) {
    const body = bodies.find(b => b.key === key);
    if (!body) continue;
    const face = body.mesh.faces.find(f => f.name === faceName && f.kind === 'plane');
    if (face) return { centroid: face.centroid, normal: face.normal };
  }
  return null;
}

function resolveTextReliefFrame(
  doc: StudioDoc,
  node: TextReliefNode,
  nodeIndex: number,
  providedBodies: readonly BodyResult[] | undefined,
  prefixCache: Map<number, readonly BodyResult[] | null>,
): TextEngravingPlane | null {
  const faceName = node.faces[0];
  if (typeof faceName !== 'string' || !faceName) return null;

  const parentKey = bodyKey(node.parent, doc.nodes);
  const selfKey = bodyKey({ node: nodeIndex, side: 'solid' }, doc.nodes);

  // 1. Evaluate the pre-relief parent prefix so parametric height edits reflect the live target face.
  let prefixBodies = prefixCache.get(nodeIndex);
  if (prefixBodies === undefined) {
    const prefixDoc: StudioDoc = { ...doc, nodes: doc.nodes.slice(0, nodeIndex) };
    const evalRes = evaluateDoc(prefixDoc, 0, 8, false);
    prefixBodies = evalRes.ok ? evalRes.bodies : null;
    prefixCache.set(nodeIndex, prefixBodies);
  }
  if (prefixBodies) {
    const hit = findPlanarFaceOnBodies(prefixBodies, [parentKey], faceName);
    if (hit) return frameFromPlanarFace(hit.centroid, hit.normal);
  }

  // 2. Fallback to caller-supplied evaluated bodies (e.g. from camPackage) if they retain the face.
  if (providedBodies && providedBodies.length > 0) {
    const hit = findPlanarFaceOnBodies(providedBodies, [parentKey, selfKey], faceName);
    if (hit) return frameFromPlanarFace(hit.centroid, hit.normal);
  }

  // Never silently fall back to z = 0 when the relief target face cannot be resolved.
  return null;
}

/**
 * Extract 3D centerline engraving stroke paths from all unsuppressed `single-line` / `skeleton`
 * text features in a `StudioDoc`.
 *
 * When `bodies` are supplied (e.g. from `camPackage`), they are also consulted when resolving
 * `text-relief` target face planes; unresolvable `text-relief` faces are skipped rather than
 * silently falling back to `z = 0`.
 */
export function extractTextEngravingPaths(
  doc: StudioDoc,
  bodies?: readonly BodyResult[],
): TextEngravingPath[] {
  const out: TextEngravingPath[] = [];
  const prefixCache = new Map<number, readonly BodyResult[] | null>();
  for (let i = 0; i < doc.nodes.length; i++) {
    const node = doc.nodes[i];
    if (node.suppressed) continue;
    if (node.kind !== 'text' && node.kind !== 'text-relief') continue;
    if (node.style !== 'single-line' && node.style !== 'skeleton') continue;

    const fontId: BuiltinFontId = node.font === undefined
      ? BUILTIN_FONT_IDS[0]
      : isBuiltinFontSource(node.font)
        ? node.font.builtin
        : BUILTIN_FONT_IDS[0];
    const size = dimNumber(node.size, doc.parameters);
    if (!Number.isFinite(size) || size <= 0) continue;
    const rawTracking = node.tracking === undefined ? 0 : dimNumber(node.tracking, doc.parameters);
    const tracking = Number.isFinite(rawTracking) ? rawTracking : 0;
    const at: readonly [number, number] = node.kind === 'text-relief'
      ? [dimNumber(node.at[0], doc.parameters), dimNumber(node.at[1], doc.parameters)]
      : [0, 0];
    const rawDepth = node.kind === 'text-relief'
      ? dimNumber(node.depth, doc.parameters)
      : node.height === undefined
        ? DEFAULT_ENGRAVE_DEPTH_MM
        : dimNumber(node.height, doc.parameters);
    const depth = Number.isFinite(rawDepth) && rawDepth > 0 ? rawDepth : DEFAULT_ENGRAVE_DEPTH_MM;
    const frame = node.kind === 'text'
      ? planeFrame(node.plane)
      : resolveTextReliefFrame(doc, node, i, bodies, prefixCache);
    if (!frame) continue;

    const run = buildVectorTextStrokes(node.text, {
      fontId,
      style: node.style,
      size,
      tracking,
      at,
    });
    const strokes: TextEngravingStroke3D[] = run.strokes.map(s => ({
      glyphIndex: s.glyphIndex,
      strokeIndex: s.strokeIndex,
      codePoint: s.codePoint,
      closed: s.closed,
      points: s.points.map(p => map2DTo3D(frame, p)),
      lengthMM: s.lengthMM,
    }));
    out.push({
      feature: node.id ?? `n${i}`,
      nodeIndex: i,
      text: node.text,
      fontId,
      style: node.style,
      size,
      depth,
      plane: frame,
      strokes,
      totalStrokeLengthMM: run.totalStrokeLengthMM,
    });
  }
  return out;
}

interface OrderedStroke {
  readonly points: readonly Vec3[];
  readonly closed: boolean;
}

function orderStrokesNearest(strokes: readonly TextEngravingStroke3D[]): OrderedStroke[] {
  const remaining = strokes.map(s => ({ points: s.points, closed: s.closed }));
  const ordered: OrderedStroke[] = [];
  if (!remaining.length) return ordered;
  const current = remaining.shift()!;
  ordered.push(current);
  let cursor = current.closed ? current.points[0] : current.points[current.points.length - 1];

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestDist = Infinity;
    let bestReverse = false;
    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i];
      const dStart = dist3(cursor, cand.points[0]);
      if (dStart < bestDist - 1e-9) {
        bestDist = dStart;
        bestIdx = i;
        bestReverse = false;
      }
      if (!cand.closed) {
        const dEnd = dist3(cursor, cand.points[cand.points.length - 1]);
        if (dEnd < bestDist - 1e-9) {
          bestDist = dEnd;
          bestIdx = i;
          bestReverse = true;
        }
      }
    }
    const [picked] = remaining.splice(bestIdx, 1);
    const pts = bestReverse ? [...picked.points].reverse() : picked.points;
    ordered.push({ points: pts, closed: picked.closed });
    cursor = picked.closed ? pts[0] : pts[pts.length - 1];
  }
  return ordered;
}

function cutLevels(totalDepth: number, stepdown: number | undefined): number[] {
  const step = stepdown !== undefined && Number.isFinite(stepdown) && stepdown > 0 ? stepdown : totalDepth;
  const count = Math.max(1, Math.ceil(totalDepth / step - 1e-9));
  const levels: number[] = [];
  for (let i = 1; i <= count; i++) {
    levels.push(i === count ? totalDepth : (totalDepth * i) / count);
  }
  return levels;
}

/**
 * Plan ordered follow-line CNC engraving moves directly along single-line / skeleton text strokes.
 * Moves trace the exact stroke centerlines at each cut level (`rapid` -> `plunge` -> `feed` -> `retract`)
 * with zero pocket offsetting or double-wall outline passes.
 */
export function planFollowLineEngraving(
  paths: readonly TextEngravingPath[],
  options: FollowLineEngravingOptions = {},
): FollowLineEngravingProgram {
  const safeClearance = options.safeClearanceMM !== undefined && Number.isFinite(options.safeClearanceMM) && options.safeClearanceMM > 0
    ? options.safeClearanceMM
    : DEFAULT_SAFE_CLEARANCE_MM;
  const optimize = options.optimizeOrder !== false;

  const moves: EngraveMove[] = [];
  const passes: FollowLineEngravingPass[] = [];
  let totalCutLengthMM = 0;
  let totalRapidLengthMM = 0;
  let totalStrokes = 0;
  let lastPos: Vec3 | null = null;

  for (const path of paths) {
    if (!path.strokes.length) continue;
    const totalDepth = options.depth !== undefined && Number.isFinite(options.depth) && options.depth > 0
      ? options.depth
      : path.depth;
    const levels = cutLevels(totalDepth, options.stepdown);
    const strokes = optimize
      ? orderStrokesNearest(path.strokes)
      : path.strokes.map(s => ({ points: s.points, closed: s.closed }));
    const n = path.plane.normal;

    for (const level of levels) {
      const from = moves.length;
      for (const stroke of strokes) {
        if (stroke.points.length < 2) continue;
        const startSurf = stroke.points[0];
        const safeStart = offsetAlongNormal(startSurf, n, safeClearance);
        const cutStart = offsetAlongNormal(startSurf, n, -level);

        if (lastPos) {
          const rapidDist = dist3(lastPos, safeStart);
          if (rapidDist > 1e-9) {
            moves.push({ kind: 'rapid', a: lastPos, b: safeStart });
            totalRapidLengthMM += rapidDist;
          }
        }
        moves.push({ kind: 'plunge', a: safeStart, b: cutStart });

        let prev = cutStart;
        for (let k = 1; k < stroke.points.length; k++) {
          const next = offsetAlongNormal(stroke.points[k], n, -level);
          const segLen = dist3(prev, next);
          if (segLen > 1e-9) {
            moves.push({ kind: 'feed', a: prev, b: next });
            totalCutLengthMM += segLen;
            prev = next;
          }
        }
        if (stroke.closed) {
          const segLen = dist3(prev, cutStart);
          if (segLen > 1e-9) {
            moves.push({ kind: 'feed', a: prev, b: cutStart });
            totalCutLengthMM += segLen;
            prev = cutStart;
          }
        }

        const safeEnd = offsetAlongNormal(
          stroke.closed ? startSurf : stroke.points[stroke.points.length - 1],
          n,
          safeClearance,
        );
        moves.push({ kind: 'retract', a: prev, b: safeEnd });
        lastPos = safeEnd;
        totalStrokes++;
      }
      passes.push({
        feature: path.feature,
        level,
        strokeCount: strokes.length,
        from,
        to: moves.length,
      });
    }
  }

  return {
    moves,
    passes,
    totalCutLengthMM,
    totalRapidLengthMM,
    strokeCount: totalStrokes,
  };
}
