import type { ModelNode } from '@barocss/cad-model/doc';
import { emitSketchPrimitiveLines } from './sketchAndLoopDetectors.js';
import { emitPlanarCubicCurveOrSplineLines } from './sketchChainEmitter.js';
import {
  composePlacementSuffix,
  detectPlaneSpec,
  fmtNum,
  fmtVec3,
  isZeroVec3,
  numDim,
  transformSuffix,
} from './transformFolding.js';

interface SurfaceAndSubdDecompileContext {
  readonly nodes: readonly ModelNode[];
  readonly params: Readonly<Record<string, number>>;
  readonly bodyIdOfNode: Map<number, string>;
  readonly foldTransformChain: (idx: number) => {
    terminalIdx: number;
    rot: [number, number, number];
    at: [number, number, number];
  };
  readonly lookSuffixFor: (idx: number) => { id: string; suffix: string };
  readonly emitTrailingTransformIfNeeded: (parentId: string, idx: number, lines: string[]) => void;
  readonly nextSketchId: () => string;
}

function tryDetectOpenFilletedPath(
  skNode: Extract<ModelNode, { kind: 'sketch'; profile: 'loop' }>,
  params: Readonly<Record<string, number>>,
): { points: [number, number][]; cornerR: number } | null {
  const segs = skNode.segments;
  if (skNode.closed !== false || !skNode.end || segs.length < 1 || segs.some((s) => s.kind === 'nurbs')) {
    return null;
  }
  const endAll: [number, number] = [numDim(skNode.end[0], params), numDim(skNode.end[1], params)];
  const points: [number, number][] = [[numDim(segs[0].start[0], params), numDim(segs[0].start[1], params)]];
  let inferredR: number | null = null;
  let arcCount = 0;
  let prevUOut: [number, number] | null = null;

  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (seg.kind === 'nurbs') return null;
    const sx = numDim(seg.start[0], params);
    const sy = numDim(seg.start[1], params);
    const endPt = seg.end ?? (i + 1 < segs.length ? segs[i + 1].start : skNode.end);
    const ex = numDim(endPt[0], params);
    const ey = numDim(endPt[1], params);
    if (seg.kind === 'line') {
      const dx = ex - sx;
      const dy = ey - sy;
      const len = Math.hypot(dx, dy);
      if (!(len > 1e-6)) return null;
      const u: [number, number] = [dx / len, dy / len];
      if (prevUOut && prevUOut[0] * u[0] + prevUOut[1] * u[1] < 1 - 1e-4) return null;
      prevUOut = u;
      continue;
    }
    arcCount++;
    const cx = numDim(seg.center[0], params);
    const cy = numDim(seg.center[1], params);
    const r0x = sx - cx;
    const r0y = sy - cy;
    const r1x = ex - cx;
    const r1y = ey - cy;
    const r = Math.hypot(r0x, r0y);
    const rEnd = Math.hypot(r1x, r1y);
    if (!(r > 1e-6) || Math.abs(r - rEnd) > 1e-3 * Math.max(1, r)) return null;
    if (inferredR === null) inferredR = r;
    else if (Math.abs(r - inferredR) > 1e-3 * Math.max(1, inferredR)) return null;
    const sgn = seg.direction === 'ccw' ? 1 : -1;
    const uIn: [number, number] = [(-sgn * r0y) / r, (sgn * r0x) / r];
    const uOut: [number, number] = [(-sgn * r1y) / r, (sgn * r1x) / r];
    if (prevUOut && prevUOut[0] * uIn[0] + prevUOut[1] * uIn[1] < 1 - 1e-4) return null;
    const cosTheta = Math.max(-1, Math.min(1, uIn[0] * uOut[0] + uIn[1] * uOut[1]));
    const theta = Math.acos(cosTheta);
    if (!(theta > 1e-4 && theta < Math.PI - 1e-3)) return null;
    const setback = r * Math.tan(theta / 2);
    points.push([sx + setback * uIn[0], sy + setback * uIn[1]]);
    prevUOut = uOut;
  }
  if (inferredR === null || arcCount === 0) return null;
  points.push(endAll);
  return points.length >= 3 ? { points, cornerR: inferredR } : null;
}

function emitSketchNode(
  skNode: Extract<ModelNode, { kind: 'sketch' }>,
  skId: string,
  params: Readonly<Record<string, number>>,
  lines: string[],
): boolean {
  const planeSpec = detectPlaneSpec(skNode.plane);
  const origin: [number, number, number] = skNode.plane
    ? [skNode.plane.origin[0], skNode.plane.origin[1], skNode.plane.origin[2]]
    : [0, 0, 0];
  const atArg = !isZeroVec3(origin) ? ` at=${fmtVec3(origin)}` : '';
  const rotArg = !isZeroVec3(planeSpec.rot) ? ` rot=${fmtVec3(planeSpec.rot)}` : '';
  if (skNode.profile === 'polygon' && skNode.closed === false && skNode.points && skNode.points.length >= 2) {
    const ptsStr = skNode.points
      .map(([x, y]) => `[${fmtNum(numDim(x, params))}, ${fmtNum(numDim(y, params))}]`)
      .join(', ');
    lines.push(`sketch ${skId} on ${planeSpec.planeName}${atArg}${rotArg}:`);
    lines.push(`  path [${ptsStr}]`);
    return true;
  }
  if (skNode.profile === 'loop' && skNode.closed === false) {
    const openFillet = tryDetectOpenFilletedPath(skNode, params);
    if (openFillet) {
      const ptsStr = openFillet.points.map(([x, y]) => `[${fmtNum(x)}, ${fmtNum(y)}]`).join(', ');
      lines.push(`sketch ${skId} on ${planeSpec.planeName}${atArg}${rotArg}:`);
      lines.push(`  path [${ptsStr}] corner_r=${fmtNum(openFillet.cornerR)}`);
      return true;
    }
  }
  if (
    skNode.profile === 'curve' &&
    skNode.closed !== true &&
    skNode.curves.length >= 1 &&
    skNode.curves.every(
      (c) =>
        c.degree === 3 &&
        c.controlPoints.length === 4 &&
        (!c.weights || c.weights.every((w) => Math.abs(w - 1) <= 1e-5)) &&
        c.controlPoints.every((p) => Math.abs(Number(p[2])) <= 1e-6),
    )
  ) {
    const spans = skNode.curves.map((c) => ({
      p0: [numDim(c.controlPoints[0][0], params), numDim(c.controlPoints[0][1], params)] as [number, number],
      c1: [numDim(c.controlPoints[1][0], params), numDim(c.controlPoints[1][1], params)] as [number, number],
      c2: [numDim(c.controlPoints[2][0], params), numDim(c.controlPoints[2][1], params)] as [number, number],
      p3: [numDim(c.controlPoints[3][0], params), numDim(c.controlPoints[3][1], params)] as [number, number],
    }));
    lines.push(`sketch ${skId} on ${planeSpec.planeName}${atArg}${rotArg}:`);
    lines.push(...emitPlanarCubicCurveOrSplineLines(spans, false, params));
    return true;
  }
  const bodyLines = emitSketchPrimitiveLines(skNode, params);
  if (bodyLines.length === 0) return false;
  lines.push(`sketch ${skId} on ${planeSpec.planeName}${atArg}${rotArg}:`);
  lines.push(...bodyLines);
  return true;
}

function tryDetectSubdBoxCage(
  cage: { positions: readonly number[]; faces: readonly (readonly number[])[]; creases?: unknown; weightedCreases?: unknown },
): { size: [number, number, number]; divs: number; center: [number, number, number] } | null {
  if (
    (Array.isArray(cage.creases) && cage.creases.length > 0) ||
    (Array.isArray(cage.weightedCreases) && cage.weightedCreases.length > 0)
  ) {
    return null;
  }
  const faceCount = cage.faces.length;
  if (faceCount < 6 || faceCount % 6 !== 0) return null;
  const divs = Math.round(Math.sqrt(faceCount / 6));
  if (divs < 1 || divs > 6 || 6 * divs * divs !== faceCount) return null;
  const expectedVerts = 6 * divs * divs + 2;
  if (cage.positions.length !== expectedVerts * 3) return null;
  if (!cage.faces.every((f) => f.length === 4)) return null;

  let minX = Infinity; let maxX = -Infinity;
  let minY = Infinity; let maxY = -Infinity;
  let minZ = Infinity; let maxZ = -Infinity;
  for (let i = 0; i < cage.positions.length; i += 3) {
    const x = cage.positions[i];
    const y = cage.positions[i + 1];
    const z = cage.positions[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const w = maxX - minX;
  const d = maxY - minY;
  const h = maxZ - minZ;
  if (w <= 1e-6 || d <= 1e-6 || h <= 1e-6) return null;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;
  const tol = Math.max(w, d, h) * 1e-5 + 1e-5;
  const gridSet = new Set<string>();
  for (let i = 0; i < cage.positions.length; i += 3) {
    const gx = Math.round(((cage.positions[i] - minX) / w) * divs);
    const gy = Math.round(((cage.positions[i + 1] - minY) / d) * divs);
    const gz = Math.round(((cage.positions[i + 2] - minZ) / h) * divs);
    if (gx < 0 || gx > divs || gy < 0 || gy > divs || gz < 0 || gz > divs) return null;
    if (gx !== 0 && gx !== divs && gy !== 0 && gy !== divs && gz !== 0 && gz !== divs) return null;
    const ex = minX + (gx * w) / divs;
    const ey = minY + (gy * d) / divs;
    const ez = minZ + (gz * h) / divs;
    if (
      Math.abs(cage.positions[i] - ex) > tol ||
      Math.abs(cage.positions[i + 1] - ey) > tol ||
      Math.abs(cage.positions[i + 2] - ez) > tol
    ) {
      return null;
    }
    gridSet.add(`${gx},${gy},${gz}`);
  }
  if (gridSet.size !== expectedVerts) return null;
  return { size: [w, d, h], divs, center: [cx, cy, cz] };
}

function fmtExactNum(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return Object.is(n, -0) ? '0' : String(n);
}

/**
 * Emits BaroCAD surface & SubD statements for native `@barocss/cad-model` surface & SubD nodes
 * (`surface-extrude`, `surface-revolve`, `surface-loft`, `surface-sweep`, `surface-patch`, `thicken`, `cap-surface`, `subd`).
 */
export function tryDecompileSurfaceOrSubdNode(
  node: ModelNode,
  i: number,
  ctx: SurfaceAndSubdDecompileContext,
  lines: string[],
): boolean {
  const { nodes, params, bodyIdOfNode, foldTransformChain, lookSuffixFor, emitTrailingTransformIfNeeded, nextSketchId } = ctx;

  if (node.kind === 'surface-extrude') {
    if (node.sketch === undefined || node.parent || node.edgeIndices?.length) return false;
    const skNode = nodes[node.sketch];
    if (!skNode || skNode.kind !== 'sketch') return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    const skId = nextSketchId();
    if (!emitSketchNode(skNode, skId, params, lines)) return false;
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const depth = numDim(node.distance, params, 10);
    const symArg = node.direction === 'symmetric' ? ' symmetric=true' : '';
    const draftArg = node.draftAngle && Math.abs(node.draftAngle) > 1e-6 ? ` draft=${fmtNum(node.draftAngle)}` : '';
    const flipArg = node.flip ? ' flip=true' : '';
    lines.push(
      `surface_extrude ${id} from ${skId} depth=${fmtNum(depth)}${symArg}${draftArg}${flipArg}${transformSuffix(rot, at)}${suffix}`,
    );
    return true;
  }

  if (node.kind === 'surface-revolve') {
    const skNode = nodes[node.sketch];
    if (!skNode || skNode.kind !== 'sketch') return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    const skId = nextSketchId();
    if (!emitSketchNode(skNode, skId, params, lines)) return false;
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const axisDir = node.axis?.direction === 'x' ? 'x' : 'y';
    const angle = node.angle ?? 360;
    const angleArg = Math.abs(angle - 360) > 1e-4 ? ` angle=${fmtNum(angle)}` : '';
    const symArg = node.direction === 'symmetric' ? ' symmetric=true' : '';
    const flipArg = node.flip ? ' flip=true' : '';
    lines.push(
      `surface_revolve ${id} from ${skId} axis=${axisDir}${angleArg}${symArg}${flipArg}${transformSuffix(rot, at)}${suffix}`,
    );
    return true;
  }

  if (node.kind === 'surface-loft') {
    const sectionNodes = node.sections.map((idx) => nodes[idx]);
    if (sectionNodes.length < 2 || !sectionNodes.every((n) => n && n.kind === 'sketch')) return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    const skIds: string[] = [];
    const stagedLines: string[] = [];
    for (const skNode of sectionNodes) {
      const skId = nextSketchId();
      if (!emitSketchNode(skNode as Extract<ModelNode, { kind: 'sketch' }>, skId, params, stagedLines)) {
        return false;
      }
      skIds.push(skId);
    }
    lines.push(...stagedLines);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const smoothArg = node.smooth ? ' smooth=true' : '';
    const closedArg = node.closed ? ' closed=true' : '';
    const fmtGuideVal = (v: number) => (Object.is(v, -0) ? '0' : String(v));
    const fmtGuideSpec = (
      g: NonNullable<Extract<ModelNode, { kind: 'surface-loft' }>['guide']> |
        NonNullable<Extract<ModelNode, { kind: 'surface-loft' }>['guides']>[number],
    ): string => {
      const ptsStr = `[${g.controlPoints.map((p) => `[${p.map(fmtGuideVal).join(', ')}]`).join(', ')}]`;
      if (g.kind !== 'nurbs') return ptsStr;
      const n = g.controlPoints.length;
      const defaultDeg = Math.min(3, n - 1);
      const interior = n - defaultDeg - 1;
      const defaultKnots: number[] = [];
      for (let k = 0; k <= defaultDeg; k++) defaultKnots.push(0);
      for (let k = 1; k <= interior; k++) defaultKnots.push(k / (interior + 1));
      for (let k = 0; k <= defaultDeg; k++) defaultKnots.push(1);
      const rawWeights = (g as { weights?: readonly number[] }).weights;
      const hasNonUnitWeights =
        Array.isArray(rawWeights) && rawWeights.some((w) => Math.abs(w - 1) > 1e-12);
      const matchesDefault =
        g.degree === defaultDeg &&
        g.knots.length === defaultKnots.length &&
        g.knots.every((k, idx) => Math.abs(k - defaultKnots[idx]) <= 1e-12) &&
        !hasNonUnitWeights;
      if (matchesDefault) return ptsStr;
      const knotsStr = `[${g.knots.map(fmtGuideVal).join(', ')}]`;
      const weightsArg = hasNonUnitWeights && rawWeights
        ? `, weights=[${rawWeights.map(fmtGuideVal).join(', ')}]`
        : '';
      return `nurbs(pts=${ptsStr}, knots=${knotsStr}, degree=${g.degree}${weightsArg})`;
    };
    let guideArg = '';
    if (node.guide) {
      guideArg = ` guide=${fmtGuideSpec(node.guide)}`;
    } else if (Array.isArray(node.guides) && node.guides.length >= 2) {
      guideArg = ` guides=[${node.guides.map(fmtGuideSpec).join(', ')}]`;
    }
    lines.push(
      `surface_loft ${id} from [${skIds.join(', ')}]${smoothArg}${closedArg}${guideArg}${transformSuffix(rot, at)}${suffix}`,
    );
    return true;
  }

  if (node.kind === 'surface-sweep') {
    const profNode = nodes[node.profile];
    const pathNode = nodes[node.path];
    if (!profNode || profNode.kind !== 'sketch' || !pathNode || pathNode.kind !== 'sketch') return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    const stagedLines: string[] = [];
    const profId = nextSketchId();
    if (!emitSketchNode(profNode, profId, params, stagedLines)) return false;
    const pathId = nextSketchId();
    if (!emitSketchNode(pathNode, pathId, params, stagedLines)) return false;
    lines.push(...stagedLines);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const orientArg = node.orientation === 'parallel' ? ' orientation=parallel' : '';
    const twistArg = node.twistAngle !== undefined && Math.abs(node.twistAngle) > 1e-6
      ? ` twist=${fmtExactNum(node.twistAngle)}`
      : '';
    const scaleArg = node.endScale !== undefined && Math.abs(node.endScale - 1) > 1e-6
      ? ` scale=${fmtExactNum(node.endScale)}`
      : '';
    lines.push(
      `surface_sweep ${id} profile=${profId} path=${pathId}${orientArg}${twistArg}${scaleArg}${transformSuffix(rot, at)}${suffix}`,
    );
    return true;
  }

  if (node.kind === 'surface-patch') {
    if (node.sketch === undefined || node.sides?.length || node.curves?.length || node.skeleton !== undefined) {
      return false;
    }
    const skNode = nodes[node.sketch];
    if (!skNode || skNode.kind !== 'sketch') return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    const skId = nextSketchId();
    if (!emitSketchNode(skNode, skId, params, lines)) return false;
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const contArg = node.continuity === 'G1' ? ' continuity=G1' : '';
    const bulgeArg = node.bulge !== undefined ? ` bulge=${fmtNum(node.bulge)}` : '';
    lines.push(`surface_patch ${id} from ${skId}${contArg}${bulgeArg}${transformSuffix(rot, at)}${suffix}`);
    return true;
  }

  if (node.kind === 'thicken') {
    if (!node.parent) return false;
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const thickness = numDim(node.thickness, params, 1);
    const dirArg = node.side === 'both' ? ' dir=both' : node.side === 'reverse' ? ' dir=in' : '';
    lines.push(`thicken ${parentId} t=${fmtNum(thickness)}${dirArg}`);
    bodyIdOfNode.set(i, parentId);
    emitTrailingTransformIfNeeded(parentId, i, lines);
    return true;
  }

  if (node.kind === 'cap-surface') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const modeArg = node.mode === 'sheet' ? ' mode=sheet' : '';
    lines.push(`cap ${parentId}${modeArg}`);
    bodyIdOfNode.set(i, parentId);
    emitTrailingTransformIfNeeded(parentId, i, lines);
    return true;
  }

  if (node.kind === 'subd') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const levelArg = node.steps === 2 || node.steps === 3 ? ` level=${node.steps}` : '';
    const mirrorArg = node.mirror ? ` mirror=${node.mirror}` : '';
    const made = node.made;
    if (made) {
      const v = made.values;
      if (made.command === 'barocad-subd-box') {
        const w = Number(v.w);
        const d = Number(v.d);
        const h = Number(v.h);
        const divs = Number(v.divs);
        const divsArg = divs !== (node.mirror ? 2 : 1) ? ` divs=${divs}` : '';
        lines.push(`subd_box ${id} size=${fmtVec3([w, d, h])}${divsArg}${levelArg}${mirrorArg}${transformSuffix(rot, at)}${suffix}`);
        return true;
      }
      if (made.command === 'barocad-subd-cylinder') {
        const r = Number(v.r);
        const h = Number(v.h);
        const segs = Number(v.segs);
        const rings = Number(v.rings);
        const segsArg = segs !== 8 ? ` segs=${segs}` : '';
        const ringsArg = rings !== 2 ? ` rings=${rings}` : '';
        lines.push(`subd_cylinder ${id} r=${fmtExactNum(r)} h=${fmtExactNum(h)}${segsArg}${ringsArg}${levelArg}${mirrorArg}${transformSuffix(rot, at)}${suffix}`);
        return true;
      }
      if (made.command === 'barocad-subd-sphere') {
        const r = Number(v.r);
        lines.push(`subd_sphere ${id} r=${fmtExactNum(r)}${levelArg}${mirrorArg}${transformSuffix(rot, at)}${suffix}`);
        return true;
      }
      if (made.command === 'subd-torus' && !node.mirror) {
        const R = Number(v.R);
        const r = Number(v.r);
        const nu = Number(v.nu);
        const nv = Number(v.nv);
        const zOff = Number(v.z ?? -r) + r;
        const center: [number, number, number] = [Number(v.x ?? 0), Number(v.y ?? 0), zOff];
        const majArg = nu !== 16 ? ` major_segs=${nu}` : '';
        const minArg = nv !== 8 ? ` minor_segs=${nv}` : '';
        lines.push(`subd_torus ${id} R=${fmtExactNum(R)} r=${fmtExactNum(r)}${majArg}${minArg}${levelArg}${composePlacementSuffix(rot, at, [0, 0, 0], center)}${suffix}`);
        return true;
      }
      if (made.command === 'subd-tube' && !node.mirror) {
        const rOut = Number(v.r);
        const rIn = Number(v.ri);
        const h = Number(v.h);
        const nu = Number(v.nu);
        const nh = Number(v.nh);
        const center: [number, number, number] = [Number(v.x ?? 0), Number(v.y ?? 0), Number(v.z ?? -h / 2) + h / 2];
        const segsArg = nu !== 16 ? ` segs=${nu}` : '';
        const ringsArg = nh !== 3 ? ` rings=${nh}` : '';
        lines.push(`subd_tube ${id} r_out=${fmtExactNum(rOut)} r_in=${fmtExactNum(rIn)} h=${fmtExactNum(h)}${segsArg}${ringsArg}${levelArg}${composePlacementSuffix(rot, at, [0, 0, 0], center)}${suffix}`);
        return true;
      }
    }
    if (!node.mirror) {
      const detected = tryDetectSubdBoxCage(node.cage);
      if (detected) {
        const divsArg = detected.divs !== 1 ? ` divs=${detected.divs}` : '';
        lines.push(
          `subd_box ${id} size=${fmtVec3(detected.size)}${divsArg}${levelArg}${composePlacementSuffix(rot, at, [0, 0, 0], detected.center)}${suffix}`,
        );
        return true;
      }
    }
    const vertsParts: string[] = [];
    for (let k = 0; k < node.cage.positions.length; k += 3) {
      vertsParts.push(`[${fmtExactNum(node.cage.positions[k])}, ${fmtExactNum(node.cage.positions[k + 1])}, ${fmtExactNum(node.cage.positions[k + 2])}]`);
    }
    const facesStr = node.cage.faces.map((f) => `[${f.join(', ')}]`).join(', ');
    const creasesArg = node.cage.creases?.length
      ? ` creases=[${node.cage.creases.map(([a, b]) => `[${a}, ${b}]`).join(', ')}]`
      : '';
    const weightedArg = node.cage.weightedCreases?.length
      ? ` weighted_creases=[${node.cage.weightedCreases.map((w) => `[${w.edge[0]}, ${w.edge[1]}, ${fmtExactNum(w.sharpness)}]`).join(', ')}]`
      : '';
    lines.push(
      `subd_cage ${id} verts=[${vertsParts.join(', ')}] faces=[${facesStr}]${creasesArg}${weightedArg}${mirrorArg}${levelArg}${transformSuffix(rot, at)}${suffix}`,
    );
    return true;
  }

  return false;
}
