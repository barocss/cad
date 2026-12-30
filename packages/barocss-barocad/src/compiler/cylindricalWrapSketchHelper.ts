import { type DocPlane, type ModelNode } from '@barocss/cad-model/doc';
import { partBreps, signaturesOf, toSig, type Brep, type Sig } from '@barocss/cad-model/engine';
import {
  clamp,
  dot3,
  evalAngleExpr,
  evalLengthExpr,
  parseQuotedString,
  revolvePlaneForAxis,
} from './parseHelpers.js';
import type { BodyRecord, GeometryScopeSpec, SketchRecord, SliceEvaluatorContext } from './types.js';

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const TWO_PI = Math.PI * 2;
const XY_PLANE: DocPlane = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };

function numOf(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') return Number(v);
  return NaN;
}

interface SketchWrapBounds {
  readonly uMin: number;
  readonly uMax: number;
  readonly vMin: number;
  readonly vMax: number;
}

function normAngle0To2Pi(a: number): number {
  const m = a % TWO_PI;
  return m < 0 ? m + TWO_PI : m;
}

function angleInArcSweep(theta: number, a0: number, a1: number, dir: 'ccw' | 'cw'): boolean {
  const t = normAngle0To2Pi(theta);
  const s = normAngle0To2Pi(a0);
  const e = normAngle0To2Pi(a1);
  if (dir === 'ccw') {
    const span = normAngle0To2Pi(e - s);
    if (span <= 1e-9) return true;
    const rel = normAngle0To2Pi(t - s);
    return rel <= span + 1e-9;
  }
  const span = normAngle0To2Pi(s - e);
  if (span <= 1e-9) return true;
  const rel = normAngle0To2Pi(s - t);
  return rel <= span + 1e-9;
}

function extractSketchWrapBounds(sk: SketchRecord, skName: string): SketchWrapBounds {
  const node = sk.profileNode;
  if (sk.isPath === true || ('closed' in node && node.closed === false) || node.profile === 'curve') {
    throw new Error(`cylindrical_wrap sketch= requires a closed 2D sketch profile ("${skName}" is open)`);
  }

  let uMin = Infinity;
  let uMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;
  const includePt = (u: number, v: number): void => {
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  };

  if (sk.analyticSpec && !node.regions?.length) {
    const spec = sk.analyticSpec;
    if (spec.kind === 'circle') {
      return { uMin: spec.cx - spec.r, uMax: spec.cx + spec.r, vMin: spec.cy - spec.r, vMax: spec.cy + spec.r };
    }
    if (spec.kind === 'ellipse') {
      return { uMin: spec.cx - spec.rx, uMax: spec.cx + spec.rx, vMin: spec.cy - spec.ry, vMax: spec.cy + spec.ry };
    }
    return {
      uMin: spec.cx - spec.w * 0.5,
      uMax: spec.cx + spec.w * 0.5,
      vMin: spec.cy - spec.h * 0.5,
      vMax: spec.cy + spec.h * 0.5,
    };
  }

  if (node.profile === 'rectangle') {
    const u0 = numOf(node.min[0]);
    const v0 = numOf(node.min[1]);
    const u1 = numOf(node.max[0]);
    const v1 = numOf(node.max[1]);
    return {
      uMin: Math.min(u0, u1),
      uMax: Math.max(u0, u1),
      vMin: Math.min(v0, v1),
      vMax: Math.max(v0, v1),
    };
  }
  if (node.profile === 'circle') {
    const cx = numOf(node.center[0]);
    const cy = numOf(node.center[1]);
    const r = numOf(node.radius);
    return { uMin: cx - r, uMax: cx + r, vMin: cy - r, vMax: cy + r };
  }
  if (node.profile === 'polygon') {
    if (!node.points || node.points.length < 3) {
      throw new Error(`cylindrical_wrap sketch= requires a closed 2D sketch profile ("${skName}" has fewer than 3 vertices)`);
    }
    for (const p of node.points) {
      includePt(numOf(p[0]), numOf(p[1]));
    }
    return { uMin, uMax, vMin, vMax };
  }
  if (node.profile === 'loop') {
    const segs = node.segments;
    if (!segs || segs.length < 2) {
      throw new Error(`cylindrical_wrap sketch= requires a closed 2D sketch profile ("${skName}" has fewer than 2 segments)`);
    }
    const cardinals = [0, Math.PI * 0.5, Math.PI, -Math.PI * 0.5];
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      const nextSeg = segs[(i + 1) % segs.length];
      const su = numOf(seg.start[0]);
      const sv = numOf(seg.start[1]);
      const eu = seg.kind !== 'nurbs' && seg.end ? numOf(seg.end[0]) : numOf(nextSeg.start[0]);
      const ev = seg.kind !== 'nurbs' && seg.end ? numOf(seg.end[1]) : numOf(nextSeg.start[1]);
      includePt(su, sv);
      includePt(eu, ev);
      if (seg.kind === 'arc') {
        const cu = numOf(seg.center[0]);
        const cv = numOf(seg.center[1]);
        const rad = Math.hypot(su - cu, sv - cv);
        if (Number.isFinite(rad) && rad > 1e-6) {
          const a0 = Math.atan2(sv - cv, su - cu);
          const a1 = Math.atan2(ev - cv, eu - cu);
          const dir = seg.direction === 'cw' ? 'cw' : 'ccw';
          for (const theta of cardinals) {
            if (angleInArcSweep(theta, a0, a1, dir)) {
              includePt(cu + rad * Math.cos(theta), cv + rad * Math.sin(theta));
            }
          }
        }
      } else if (seg.kind === 'nurbs') {
        for (const cp of seg.controlPoints) {
          includePt(numOf(cp[0]), numOf(cp[1]));
        }
      }
    }
    return { uMin, uMax, vMin, vMax };
  }
  throw new Error(`cylindrical_wrap sketch= requires a closed 2D sketch profile ("${skName}" is unsupported)`);
}

interface TargetCylinderFrame {
  readonly center: [number, number, number];
  readonly axis: [number, number, number];
  readonly radius: number;
  readonly zMin: number;
  readonly zMax: number;
}

function unitAxisVec3(v: readonly [number, number, number]): [number, number, number] | null {
  const l = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(l) || l <= 1e-9) return null;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function canonicalAxisSign(axis: readonly [number, number, number]): [number, number, number] {
  const [ax, ay, az] = axis;
  if (Math.abs(az) > 0.9999 && az < 0) return [-ax, -ay, -az];
  if (Math.abs(az) <= 1e-7 && Math.abs(ax) > 0.9999 && ax < 0) return [-ax, -ay, -az];
  if (Math.abs(az) <= 1e-7 && Math.abs(ay) > 0.9999 && ay < 0) return [-ax, -ay, -az];
  return [ax, ay, az];
}

function pointLineDistance(
  p: readonly [number, number, number],
  lineOrigin: readonly [number, number, number],
  lineUnitAxis: readonly [number, number, number],
): number {
  const rx = p[0] - lineOrigin[0];
  const ry = p[1] - lineOrigin[1];
  const rz = p[2] - lineOrigin[2];
  const proj = rx * lineUnitAxis[0] + ry * lineUnitAxis[1] + rz * lineUnitAxis[2];
  const px = rx - proj * lineUnitAxis[0];
  const py = ry - proj * lineUnitAxis[1];
  const pz = rz - proj * lineUnitAxis[2];
  return Math.hypot(px, py, pz);
}

function computeCoaxialCylinderAxialSpan(
  brep: Brep,
  faceIds: ReadonlySet<string>,
  origin: readonly [number, number, number],
  axis: readonly [number, number, number],
): { zMin: number; zMax: number } | null {
  const loopFace = new Map<string, string>();
  for (const l of brep.loops) {
    if (faceIds.has(l.face)) loopFace.set(l.id, l.face);
  }
  const edgeIds = new Set<string>();
  for (const ce of brep.coedges) {
    if (loopFace.has(ce.loop)) edgeIds.add(ce.edge);
  }
  const vertById = new Map(brep.vertices.map((v) => [v.id, v.point]));
  let zMin = Infinity;
  let zMax = -Infinity;
  for (const e of brep.edges) {
    if (!edgeIds.has(e.id)) continue;
    for (const vid of e.vertices) {
      const pt = vertById.get(vid);
      if (!pt) continue;
      const t =
        (pt[0] - origin[0]) * axis[0] +
        (pt[1] - origin[1]) * axis[1] +
        (pt[2] - origin[2]) * axis[2];
      if (t < zMin) zMin = t;
      if (t > zMax) zMax = t;
    }
  }
  if (!Number.isFinite(zMin) || !Number.isFinite(zMax)) return null;
  return { zMin, zMax };
}

function extractTargetCylinderParams(
  ctx: SliceEvaluatorContext,
  targetId: string,
  targetNodeIdx: number,
  explicitAxis: 'x' | 'y' | 'z' | undefined,
  hasExplicitRadius: boolean,
): TargetCylinderFrame {
  const slice = ctx.evaluateTargetSlice(targetNodeIdx);
  if (!slice.ok) {
    throw new Error(`cylindrical_wrap cannot inspect target: ${slice.errorMessage}`);
  }
  let brep: Brep | undefined = ctx.getTargetBrep?.(targetNodeIdx);
  if (!brep) {
    const { subDoc, targetKey } = ctx.buildNodeSliceDoc([targetNodeIdx]);
    const breps = partBreps(subDoc);
    brep = breps.find((b) => b.key === targetKey)?.brep ?? breps[0]?.brep;
  }
  const expVec: [number, number, number] | null =
    explicitAxis === 'x' ? [1, 0, 0] : explicitAxis === 'y' ? [0, 1, 0] : explicitAxis === 'z' ? [0, 0, 1] : null;

  if (brep) {
    interface CylCandidate {
      readonly faceId: string;
      readonly origin: [number, number, number];
      readonly axis: [number, number, number];
      readonly radius: number;
    }
    const candidates: CylCandidate[] = [];
    for (const face of brep.faces) {
      const a = face.analytic;
      if (!a || a.kind !== 'cylinder' || a.outward === -1) continue;
      if (!Number.isFinite(a.radius) || a.radius <= 0) continue;
      const uAxis = unitAxisVec3([a.axis[0], a.axis[1], a.axis[2]]);
      if (!uAxis) continue;
      if (expVec && Math.abs(dot3(uAxis, expVec)) < 0.99) continue;
      candidates.push({
        faceId: face.id,
        origin: [a.origin[0], a.origin[1], a.origin[2]],
        axis: uAxis,
        radius: a.radius,
      });
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => b.radius - a.radius);
      const best = candidates[0];
      const coaxialIds = new Set<string>();
      for (const c of candidates) {
        if (
          Math.abs(c.radius - best.radius) <= 1e-3 &&
          Math.abs(dot3(c.axis, best.axis)) >= 1 - 1e-4 &&
          pointLineDistance(c.origin, best.origin, best.axis) <= 1e-3
        ) {
          coaxialIds.add(c.faceId);
        }
      }
      const span = computeCoaxialCylinderAxialSpan(brep, coaxialIds, best.origin, best.axis);
      let zMin: number;
      let zMax: number;
      if (span) {
        zMin = span.zMin;
        zMax = span.zMax;
      } else {
        const b = slice.body.mesh.bounds;
        zMin = Infinity;
        zMax = -Infinity;
        for (const x of [b.min[0], b.max[0]]) {
          for (const y of [b.min[1], b.max[1]]) {
            for (const z of [b.min[2], b.max[2]]) {
              const t =
                (x - best.origin[0]) * best.axis[0] +
                (y - best.origin[1]) * best.axis[1] +
                (z - best.origin[2]) * best.axis[2];
              if (t < zMin) zMin = t;
              if (t > zMax) zMax = t;
            }
          }
        }
      }
      const zMid = 0.5 * (zMin + zMax);
      const center: [number, number, number] = [
        best.origin[0] + zMid * best.axis[0],
        best.origin[1] + zMid * best.axis[1],
        best.origin[2] + zMid * best.axis[2],
      ];
      return {
        center,
        axis: canonicalAxisSign(best.axis),
        radius: best.radius,
        zMin,
        zMax,
      };
    }
  }

  if (!hasExplicitRadius) {
    if (explicitAxis) {
      throw new Error(
        `cylindrical_wrap could not find an outward cylindrical face aligned with axis=${explicitAxis} on "${targetId}"`,
      );
    }
    throw new Error(`cylindrical_wrap requires an outward cylindrical face on "${targetId}" (or explicit r=<mm>)`);
  }

  const b = slice.body.mesh.bounds;
  const axis: [number, number, number] = expVec ?? [0, 0, 1];
  const center: [number, number, number] = [
    0.5 * (b.min[0] + b.max[0]),
    0.5 * (b.min[1] + b.max[1]),
    0.5 * (b.min[2] + b.max[2]),
  ];
  const halfSpan =
    explicitAxis === 'x'
      ? 0.5 * (b.max[0] - b.min[0])
      : explicitAxis === 'y'
        ? 0.5 * (b.max[1] - b.min[1])
        : 0.5 * (b.max[2] - b.min[2]);
  return { center, axis, radius: 0, zMin: -halfSpan, zMax: halfSpan };
}

function eulerRotFromZToAxis(axis: readonly [number, number, number]): [number, number, number] {
  const [ax, ay, az] = axis;
  const rXY = Math.hypot(ax, ay);
  if (rXY <= 1e-7) {
    return az >= 0 ? [0, 0, 0] : [180, 0, 0];
  }
  if (Math.abs(ax) <= 1e-7) {
    return [Math.atan2(-ay, az) * (180 / Math.PI), 0, 0];
  }
  if (Math.abs(ay) <= 1e-7) {
    return [0, Math.atan2(ax, az) * (180 / Math.PI), 0];
  }
  const ry = Math.acos(clamp(az, -1, 1)) * (180 / Math.PI);
  const rz = Math.atan2(ay, ax) * (180 / Math.PI);
  return [0, ry, rz];
}

function resolveWrapOutputId(
  localBodies: ReadonlyMap<string, BodyRecord>,
  targetId: string,
  explicitTrailingAs: string | undefined,
  kvAs: string | undefined,
): string {
  if (kvAs !== undefined && explicitTrailingAs !== undefined) {
    throw new Error('Specify cylindrical_wrap alias either with trailing "as <id>" or "as=<id>", not both');
  }
  const explicitAlias = kvAs !== undefined ? (parseQuotedString(kvAs) ?? kvAs).trim() : explicitTrailingAs;
  if (explicitAlias !== undefined) {
    if (!IDENT_RE.test(explicitAlias)) {
      throw new Error(`Invalid cylindrical_wrap alias identifier "${explicitAlias}"`);
    }
    if (localBodies.has(explicitAlias)) {
      throw new Error(`Duplicate body identifier "${explicitAlias}" in the same scope`);
    }
    return explicitAlias;
  }
  const base = `${targetId}_wrap`;
  if (!localBodies.has(base)) return base;
  let k = 2;
  while (localBodies.has(`${base}_${k}`)) k++;
  return `${base}_${k}`;
}

export function emitSketchCylindricalWrap(
  targetId: string,
  targetRec: BodyRecord,
  explicitTrailingAs: string | undefined,
  kv: Record<string, string>,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  sketches: ReadonlyMap<string, SketchRecord>,
  failedSketches: ReadonlySet<string>,
): void {
  if (kv.u !== undefined || kv.v !== undefined || kv.face !== undefined) {
    throw new Error('cylindrical_wrap sketch=... cannot be combined with face=, u=, or v=');
  }
  const outId = resolveWrapOutputId(localBodies, targetId, explicitTrailingAs, kv.as);
  const skName = (parseQuotedString(kv.sketch) ?? kv.sketch).trim();
  if (failedSketches.has(skName)) {
    throw new Error(`cylindrical_wrap references failed sketch "${skName}"`);
  }
  const sk = sketches.get(skName);
  if (!sk) throw new Error(`cylindrical_wrap unknown sketch "${skName}"`);

  const depthRaw = kv.depth ?? kv.t ?? kv.h ?? kv.height;
  if (depthRaw === undefined) throw new Error('cylindrical_wrap sketch=... requires depth=<mm>');
  const depth = evalLengthExpr(depthRaw, env, 'cylindrical_wrap depth');
  if (!Number.isFinite(depth) || depth <= 0) {
    throw new Error(`cylindrical_wrap depth must be finite and > 0 (got ${depthRaw})`);
  }

  let explicitAxis: 'x' | 'y' | 'z' | undefined;
  if (kv.axis !== undefined) {
    const a = (parseQuotedString(kv.axis) ?? kv.axis).trim().toLowerCase();
    if (a !== 'x' && a !== 'y' && a !== 'z') {
      throw new Error(`cylindrical_wrap axis must be x | y | z (got ${kv.axis})`);
    }
    explicitAxis = a;
  }

  const bounds = extractSketchWrapBounds(sk, skName);
  const arcLen = bounds.uMax - bounds.uMin;
  const axialH = bounds.vMax - bounds.vMin;
  if (!Number.isFinite(arcLen) || arcLen <= 1e-4 || !Number.isFinite(axialH) || axialH <= 1e-4) {
    throw new Error(`cylindrical_wrap sketch "${skName}" has degenerate dimensions`);
  }

  const rRaw = kv.r ?? kv.radius;
  const host = extractTargetCylinderParams(ctx, targetId, targetRec.nodeIdx, explicitAxis, rRaw !== undefined);
  let rIn: number;
  if (rRaw !== undefined) {
    rIn = evalLengthExpr(rRaw, env, 'cylindrical_wrap r');
  } else {
    const offset = kv.offset !== undefined ? evalLengthExpr(kv.offset, env, 'cylindrical_wrap offset') : 0.02;
    if (!Number.isFinite(offset)) throw new Error(`cylindrical_wrap offset must be finite (got ${kv.offset})`);
    rIn = host.radius + offset;
  }
  if (!Number.isFinite(rIn) || rIn <= 0.1) {
    throw new Error(`cylindrical_wrap inner radius must be > 0.1 mm (got ${rIn})`);
  }
  const rOut = rIn + depth;

  const circumference = TWO_PI * rIn;
  const spanDeg = (arcLen / rIn) * (180 / Math.PI);
  if (spanDeg > 360 + 1e-4) {
    throw new Error(
      `cylindrical_wrap sketch width (${arcLen.toFixed(2)} mm) exceeds cylinder circumference (${circumference.toFixed(2)} mm)`,
    );
  }
  const angleOffset = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'cylindrical_wrap angle') : 0;
  if (!Number.isFinite(angleOffset)) {
    throw new Error(`cylindrical_wrap angle must be finite (got ${kv.angle})`);
  }

  const baseLen = ctx.nodes.length;
  const isPureRect =
    sk.profileNode.profile === 'rectangle' && !sk.profileNode.holes?.length && !sk.profileNode.regions?.length;
  const isFullBand = isPureRect && Math.abs(spanDeg - 360) <= 0.1;

  let curIdx: number;
  if (isFullBand) {
    const skIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'rectangle',
      min: [rIn, bounds.vMin],
      max: [rOut, bounds.vMax],
      plane: revolvePlaneForAxis('z'),
    });
    curIdx = ctx.pushNode({
      kind: 'revolve',
      sketch: skIdx,
      axis: 'y',
      angle: 360,
    });
  } else {
    if (arcLen >= circumference - 1e-3) {
      throw new Error(
        `cylindrical_wrap sketch width (${arcLen.toFixed(2)} mm) meets or exceeds cylinder circumference (${circumference.toFixed(2)} mm)`,
      );
    }
    const uMid = 0.5 * (bounds.uMin + bounds.uMax);
    const vMid = 0.5 * (bounds.vMin + bounds.vMax);
    const margin = Math.max(2, depth * 2, axialH * 0.15);
    const zBot = vMid - (axialH * 0.5 + margin);
    const subH = axialH + 2 * margin;

    const subSkIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: rIn,
      plane: { origin: [0, 0, zBot], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    });
    const subExtIdx = ctx.pushNode({
      kind: 'extrude',
      sketch: subSkIdx,
      height: subH,
    });
    const subSlice = ctx.evaluateTargetSlice(subExtIdx);
    if (!subSlice.ok) {
      ctx.nodes.length = baseLen;
      throw new Error(`cylindrical_wrap failed to build substrate cylinder: ${subSlice.errorMessage}`);
    }
    const sideFaceName = subSlice.body.mesh.faces.find((f) => f.kind === 'curved' && Boolean(f.name))?.name;
    if (!sideFaceName) {
      ctx.nodes.length = baseLen;
      throw new Error(`cylindrical_wrap failed to locate substrate cylindrical face on "${targetId}"`);
    }
    const { faces: faceSigMap } = signaturesOf(subSlice.body, 'individual');
    const faceSig = faceSigMap.get(sideFaceName) ?? faceSigMap.get(sideFaceName.replace(/#\d+$/, ''));
    const sigs: Record<string, Sig> = faceSig ? { [sideFaceName]: toSig(faceSig) } : {};

    const cleanSketch = { ...sk.profileNode, plane: XY_PLANE } as Record<string, unknown>;
    delete cleanSketch.planeRef;
    const wrapSkIdx = ctx.pushNode(cleanSketch as unknown as ModelNode);

    const embIdx = ctx.pushNode({
      kind: 'surface-emboss',
      parent: { node: subExtIdx, side: 'solid' },
      faces: [sideFaceName],
      sketch: wrapSkIdx,
      mode: 'emboss',
      depth,
      projection: 'wrap',
      ...(Math.abs(uMid) > 1e-7 ? { offsetX: -uMid } : {}),
      ...(Math.abs(vMid) > 1e-7 ? { offsetY: -vMid } : {}),
      ...(Object.keys(sigs).length > 0 ? { sigs } : {}),
    });

    const cutSkIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: rIn,
      plane: { origin: [0, 0, zBot - 2], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    });
    const cutExtIdx = ctx.pushNode({
      kind: 'extrude',
      sketch: cutSkIdx,
      height: subH + 4,
    });
    curIdx = ctx.pushNode({
      kind: 'difference',
      parent: { node: embIdx, side: 'solid' },
      tool: { node: cutExtIdx, side: 'solid' },
    });

    const rotZDeg = (uMid / rIn) * (180 / Math.PI) + angleOffset;
    if (Math.abs(rotZDeg) > 1e-6) {
      curIdx = ctx.pushNode({
        kind: 'rotate',
        parent: { node: curIdx, side: 'solid' },
        axis: 'z',
        angle: rotZDeg,
        pivot: [0, 0, 0],
      });
    }
  }

  const axisRot = eulerRotFromZToAxis(host.axis);
  const finalIdx = ctx.applyTransforms(curIdx, axisRot, host.center);
  const probe = ctx.evaluateTargetSlice(finalIdx);
  if (!probe.ok) {
    ctx.nodes.length = baseLen;
    throw new Error(`cylindrical_wrap failed on "${targetId}": ${probe.errorMessage}`);
  }

  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(outId, {
    nodeIdx: finalIdx,
    rootIdx: curIdx,
    consumed: false,
    color: look.color,
    material: look.material,
  });
}
