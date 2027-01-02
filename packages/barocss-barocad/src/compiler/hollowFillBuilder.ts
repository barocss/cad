import { matMul3, type Mat3 } from '../sharedHelpers.js';
import type { ModelNode } from '@barocss/cad-model/doc';
import { filterTargetEdges } from './edgeFilterClassification.js';
import { assertCommandSpecKeys } from './commandSpec.js';
import {
  cross3,
  evalLengthExpr,
  evalScalarExpr,
  normalize3,
  parseIdent,
  parseKvArgs,
} from './parseHelpers.js';
import type { BodyRecord, GeometryScopeSpec, SliceEvaluatorContext } from './types.js';

type Vec3 = readonly [number, number, number];

const IDENTITY_MAT3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

function matVec3(m: Mat3, v: Vec3): [number, number, number] {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function axisAngleMat3(axis: Vec3, deg: number): Mat3 {
  const [x, y, z] = normalize3([axis[0], axis[1], axis[2]]);
  const rad = deg * DEG_TO_RAD;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const t = 1 - c;
  return [
    t * x * x + c, t * x * y - s * z, t * x * z + s * y,
    t * x * y + s * z, t * y * y + c, t * y * z - s * x,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c,
  ];
}

/** Decompose a proper 3x3 rotation matrix into extrinsic X -> Y -> Z Euler degrees matching `applyTransforms`. */
function decomposeEulerXYZ(m: Mat3): [number, number, number] {
  const sy = Math.max(-1, Math.min(1, -m[6]));
  const ry = Math.asin(sy);
  const cy = Math.cos(ry);
  let rx: number;
  let rz: number;
  if (Math.abs(cy) > 1e-6) {
    rx = Math.atan2(m[7], m[8]);
    rz = Math.atan2(m[3], m[0]);
  } else {
    rx = Math.atan2(-m[5], m[4]);
    rz = 0;
  }
  const clean = (deg: number) => (Math.abs(deg) < 1e-9 ? 0 : deg);
  return [clean(rx * RAD_TO_DEG), clean(ry * RAD_TO_DEG), clean(rz * RAD_TO_DEG)];
}

function sketchBasisMat3(plane?: { normal?: Vec3; xAxis?: Vec3 }): Mat3 {
  const nRaw = plane?.normal ?? [0, 0, 1];
  const n = normalize3([nRaw[0], nRaw[1], nRaw[2]]);
  const xCand = plane?.xAxis ?? (Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
  const dotXN = xCand[0] * n[0] + xCand[1] * n[1] + xCand[2] * n[2];
  const xProj: [number, number, number] = [
    xCand[0] - dotXN * n[0],
    xCand[1] - dotXN * n[1],
    xCand[2] - dotXN * n[2],
  ];
  const x = Math.hypot(xProj[0], xProj[1], xProj[2]) > 1e-9
    ? normalize3(xProj)
    : normalize3(cross3(Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], n));
  const y = cross3(n, x);
  return [
    x[0], y[0], n[0],
    x[1], y[1], n[1],
    x[2], y[2], n[2],
  ];
}

function resolveDimNumber(dim: unknown, paramEnv: Readonly<Record<string, number>>): number {
  if (typeof dim === 'number') return Number.isFinite(dim) ? dim : 0;
  if (dim && typeof dim === 'object' && 'parameter' in dim) {
    const p = (dim as { parameter?: unknown }).parameter;
    if (typeof p === 'string' && Number.isFinite(paramEnv[p])) return paramEnv[p];
  }
  return 0;
}

interface TankFilletInfo {
  readonly radius: number;
  readonly hasBottom: boolean;
  readonly hasVertical: boolean;
}

interface TankFrameInfo {
  readonly rootIdx: number;
  readonly root: ModelNode;
  readonly rot: Mat3;
  readonly offset: readonly [number, number, number];
  readonly rotZDeg: number;
  readonly scaleFactor: number;
  readonly hasMirror: boolean;
  readonly hasNonUniformScale: boolean;
  readonly hasCavityProtrusion: boolean;
  readonly isUpright: boolean;
  readonly isPureZRotation: boolean;
  readonly isVerticalCylinder: boolean;
}

function scaleFactorsOf(n: Extract<ModelNode, { kind: 'scale' }>): {
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  readonly uniform: number | null;
  readonly maxScale: number | null;
} {
  const sx = n.scaleX ?? n.factor;
  const sy = n.scaleY ?? n.factor;
  const sz = n.scaleZ ?? n.factor;
  if (!(Number.isFinite(sx) && Number.isFinite(sy) && Number.isFinite(sz) && sx > 0 && sy > 0 && sz > 0)) {
    return { sx, sy, sz, uniform: null, maxScale: null };
  }
  const uniform = Math.abs(sx - sy) <= 1e-6 && Math.abs(sx - sz) <= 1e-6 ? sx : null;
  return { sx, sy, sz, uniform, maxScale: Math.max(sx, sy, sz) };
}

function isCavityProtrusionNode(n: ModelNode): boolean {
  return (
    n.kind === 'crush-rib' ||
    n.kind === 'mounting-boss' ||
    n.kind === 'rib' ||
    n.kind === 'snap-fit' ||
    n.kind === 'lip-groove'
  );
}

function nextTankAncestorNode(n: ModelNode): number | null {
  if (
    n.kind === 'fillet' ||
    n.kind === 'chamfer' ||
    n.kind === 'translate' ||
    n.kind === 'rotate' ||
    n.kind === 'hole' ||
    n.kind === 'difference' ||
    n.kind === 'rib' ||
    n.kind === 'crush-rib' ||
    n.kind === 'mounting-boss' ||
    n.kind === 'snap-fit' ||
    n.kind === 'lip-groove' ||
    n.kind === 'vent' ||
    n.kind === 'cable-grommet' ||
    n.kind === 'panel-cutout' ||
    n.kind === 'keyhole-slot' ||
    n.kind === 'captive-nut-slot' ||
    n.kind === 'living-hinge' ||
    n.kind === 'dogbone' ||
    n.kind === 'text-relief' ||
    n.kind === 'rectangular-relief'
  ) {
    return n.parent.node;
  }
  if (n.kind === 'mirror' && !n.keep) {
    return n.parent.node;
  }
  if (n.kind === 'union') {
    return n.left.node;
  }
  return null;
}

function analyzeTankFrame(
  nodes: readonly ModelNode[],
  startIdx: number,
  paramEnv: Readonly<Record<string, number>>,
  tankId: string,
): TankFrameInfo {
  const visited = new Set<number>();
  let cur = startIdx;
  let rot: Mat3 = IDENTITY_MAT3;
  let ox = 0;
  let oy = 0;
  let oz = 0;
  let rotZDeg = 0;
  let scaleFactor = 1;
  let hasMirror = false;
  let hasNonUniformScale = false;
  let hasCavityProtrusion = false;
  let sawShell = false;
  let isPureZRotation = true;
  while (cur >= 0 && cur < nodes.length && !visited.has(cur)) {
    visited.add(cur);
    const n = nodes[cur];
    if (n.kind === 'shell' || n.kind === 'shell-walls') {
      sawShell = true;
      cur = n.parent.node;
      continue;
    }
    if (isCavityProtrusionNode(n)) {
      if (!sawShell) hasCavityProtrusion = true;
      cur = (n as { parent: { node: number } }).parent.node;
      continue;
    }
    if (
      n.kind === 'fillet' ||
      n.kind === 'chamfer' ||
      n.kind === 'hole' ||
      n.kind === 'difference' ||
      n.kind === 'vent' ||
      n.kind === 'cable-grommet' ||
      n.kind === 'panel-cutout' ||
      n.kind === 'keyhole-slot' ||
      n.kind === 'captive-nut-slot' ||
      n.kind === 'living-hinge' ||
      n.kind === 'dogbone' ||
      n.kind === 'text-relief' ||
      n.kind === 'rectangular-relief'
    ) {
      cur = n.parent.node;
      continue;
    }
    if (n.kind === 'union') {
      cur = n.left.node;
      continue;
    }
    if (n.kind === 'mirror' && !n.keep) {
      hasMirror = true;
      cur = n.parent.node;
      continue;
    }
    if (n.kind === 'scale') {
      const sf = scaleFactorsOf(n);
      if (sf.uniform !== null) {
        const s = sf.uniform;
        const piv: Vec3 = n.pivot
          ? [resolveDimNumber(n.pivot[0], paramEnv), resolveDimNumber(n.pivot[1], paramEnv), resolveDimNumber(n.pivot[2], paramEnv)]
          : [0, 0, 0];
        const rDp = matVec3(rot, [(1 - s) * piv[0], (1 - s) * piv[1], (1 - s) * piv[2]]);
        ox += scaleFactor * rDp[0];
        oy += scaleFactor * rDp[1];
        oz += scaleFactor * rDp[2];
        scaleFactor *= s;
        cur = n.parent.node;
        continue;
      }
      hasNonUniformScale = true;
      cur = n.parent.node;
      continue;
    }
    if (n.kind === 'translate') {
      const off: Vec3 = [
        resolveDimNumber(n.offset[0], paramEnv),
        resolveDimNumber(n.offset[1], paramEnv),
        resolveDimNumber(n.offset[2], paramEnv),
      ];
      const rOff = matVec3(rot, off);
      ox += scaleFactor * rOff[0];
      oy += scaleFactor * rOff[1];
      oz += scaleFactor * rOff[2];
      cur = n.parent.node;
      continue;
    }
    if (n.kind === 'rotate') {
      const angle = n.angle;
      const modAngle = Math.abs(angle % 360);
      if (modAngle > 1e-4 && Math.abs(modAngle - 360) > 1e-4) {
        const axisVec: Vec3 = n.axisVector
          ? [n.axisVector[0], n.axisVector[1], n.axisVector[2]]
          : n.axis === 'x'
            ? [1, 0, 0]
            : n.axis === 'y'
              ? [0, 1, 0]
              : [0, 0, 1];
        if (n.axisVector !== undefined || n.axis !== 'z') {
          isPureZRotation = false;
        } else {
          rotZDeg += angle;
        }
        const rn = axisAngleMat3(axisVec, angle);
        const piv: Vec3 = n.pivot
          ? [resolveDimNumber(n.pivot[0], paramEnv), resolveDimNumber(n.pivot[1], paramEnv), resolveDimNumber(n.pivot[2], paramEnv)]
          : [0, 0, 0];
        const rPiv = matVec3(rn, piv);
        const rDp = matVec3(rot, [piv[0] - rPiv[0], piv[1] - rPiv[1], piv[2] - rPiv[2]]);
        ox += scaleFactor * rDp[0];
        oy += scaleFactor * rDp[1];
        oz += scaleFactor * rDp[2];
        rot = matMul3(rot, rn);
      }
      cur = n.parent.node;
      continue;
    }
    if (n.kind === 'extrude') {
      const sk = nodes[n.sketch];
      if (!sk || sk.kind !== 'sketch') {
        throw new Error(`hollow_fill cannot inspect extrusion sketch for tank "${tankId}"`);
      }
      const mSk = sketchBasisMat3(sk.plane);
      const totalRot = matMul3(rot, mSk);
      const zWorldZ = totalRot[8];
      const isUpright = Math.abs(zWorldZ) >= 1 - 1e-4;
      const skNormal = sk.plane?.normal ?? [0, 0, 1];
      const isVerticalCylinder =
        !hasNonUniformScale &&
        isUpright &&
        isPureZRotation &&
        Math.abs(skNormal[2]) > 0.99 &&
        sk.profile === 'circle';
      return {
        rootIdx: cur,
        root: n,
        rot,
        offset: [ox, oy, oz],
        rotZDeg,
        scaleFactor,
        hasMirror,
        hasNonUniformScale,
        hasCavityProtrusion,
        isUpright,
        isPureZRotation,
        isVerticalCylinder,
      };
    }
    const isNonZ = !isPureZRotation;
    const hasZRot = Math.abs(rotZDeg % 360) > 1e-4 && Math.abs(Math.abs(rotZDeg % 360) - 360) > 1e-4;
    if (isNonZ || hasZRot) {
      throw new Error(
        `hollow_fill does not support rotated non-extruded tank "${tankId}"; use a box or cylinder extrusion or keep it axis-aligned`,
      );
    }
    return {
      rootIdx: cur,
      root: n,
      rot: IDENTITY_MAT3,
      offset: [0, 0, 0],
      rotZDeg: 0,
      scaleFactor: 1,
      hasMirror,
      hasNonUniformScale,
      hasCavityProtrusion,
      isUpright: true,
      isPureZRotation: true,
      isVerticalCylinder: false,
    };
  }
  throw new Error(`hollow_fill could not resolve geometry frame for tank "${tankId}"`);
}

function detectTankWallThickness(
  ctx: SliceEvaluatorContext,
  tankRec: BodyRecord,
): number | null {
  const visited = new Set<number>();
  let cur = tankRec.nodeIdx;
  let scaleFactor = 1;
  let sawScale = false;
  while (cur >= 0 && cur < ctx.nodes.length && !visited.has(cur)) {
    visited.add(cur);
    const n = ctx.nodes[cur];
    if (n.kind === 'shell') {
      const t = resolveDimNumber(n.thickness, ctx.paramEnv) * scaleFactor;
      if (Number.isFinite(t) && t > 0) return t;
      return null;
    }
    if (n.kind === 'shell-walls') {
      let maxWall = 0;
      for (const v of Object.values(n.walls)) {
        if (typeof v === 'number' && Number.isFinite(v) && v > maxWall) maxWall = v;
      }
      const t = maxWall * scaleFactor;
      return Number.isFinite(t) && t > 0 ? t : null;
    }
    if (n.kind === 'thicken') {
      const t = Math.abs(resolveDimNumber(n.thickness, ctx.paramEnv)) * scaleFactor;
      if (Number.isFinite(t) && t > 0) return t;
      return null;
    }
    if (n.kind === 'scale') {
      const sf = scaleFactorsOf(n);
      if (sf.maxScale === null) return null;
      // For non-uniform scale, use conservative max axis factor so the cavity never penetrates the thickest wall.
      scaleFactor *= sf.uniform ?? sf.maxScale;
      sawScale = true;
      cur = n.parent.node;
      continue;
    }
    const next = nextTankAncestorNode(n);
    if (next !== null) {
      cur = next;
      continue;
    }
    break;
  }
  if (!sawScale && typeof tankRec.shellThickness === 'number' && Number.isFinite(tankRec.shellThickness) && tankRec.shellThickness > 0) {
    return tankRec.shellThickness;
  }
  return null;
}

function detectTankFilletInfo(ctx: SliceEvaluatorContext, tankNodeIdx: number): TankFilletInfo | null {
  const visited = new Set<number>();
  let cur = tankNodeIdx;
  let scaleFactor = 1;
  while (cur >= 0 && cur < ctx.nodes.length && !visited.has(cur)) {
    visited.add(cur);
    const n = ctx.nodes[cur];
    if (n.kind === 'fillet') {
      const radius = resolveDimNumber(n.radius, ctx.paramEnv) * scaleFactor;
      if (radius <= 0) return null;
      if (!n.edges || n.edges.length === 0) {
        return { radius, hasBottom: true, hasVertical: true };
      }
      const parentSlice = ctx.evaluateTargetSlice(n.parent.node);
      if (!parentSlice.ok) {
        return { radius, hasBottom: true, hasVertical: false };
      }
      const mesh = parentSlice.body.mesh;
      const wanted = new Set(n.edges);
      const hasBottom = filterTargetEdges(mesh, 'bottom').some((name) => wanted.has(name));
      const hasVertical = filterTargetEdges(mesh, 'vertical').some((name) => wanted.has(name));
      return { radius, hasBottom, hasVertical };
    }
    if (n.kind === 'scale') {
      const sf = scaleFactorsOf(n);
      if (sf.uniform === null) return null;
      scaleFactor *= sf.uniform;
      cur = n.parent.node;
      continue;
    }
    if (n.kind === 'shell' || n.kind === 'shell-walls') {
      cur = n.parent.node;
      continue;
    }
    const next = nextTankAncestorNode(n);
    if (next !== null) {
      cur = next;
      continue;
    }
    break;
  }
  return null;
}

export function emitHollowFillStatement(
  id: string,
  rest: string,
  env: Readonly<Record<string, number>>,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  scope: GeometryScopeSpec,
): void {
  if (localBodies.has(id)) {
    throw new Error(`Duplicate body identifier "${id}" in the same scope`);
  }
  const kv = parseKvArgs(rest);
  assertCommandSpecKeys(kv, 'hollow_fill');
  const tankId = parseIdent(kv.tank);
  if (!tankId) {
    throw new Error('hollow_fill requires tank=<tankId>');
  }
  const tankRec = localBodies.get(tankId);
  if (!tankRec) {
    throw new Error(`Unknown tank body "${tankId}" in hollow_fill`);
  }
  if (tankRec.consumed) {
    throw new Error(`Tank body "${tankId}" was already consumed before hollow_fill`);
  }
  const wall =
    kv.wall !== undefined
      ? evalLengthExpr(kv.wall, env, 'hollow_fill wall')
      : (detectTankWallThickness(ctx, tankRec) ?? 2.5);
  if (!Number.isFinite(wall) || wall <= 0) {
    throw new Error(`hollow_fill wall must be a finite number > 0 (got ${wall})`);
  }
  const fillRatio = kv.fill_ratio !== undefined ? evalScalarExpr(kv.fill_ratio, env, 'hollow_fill fill_ratio') : 0.6;
  if (!Number.isFinite(fillRatio) || fillRatio <= 0 || fillRatio >= 1) {
    throw new Error(`hollow_fill fill_ratio must be strictly between 0 and 1 (got ${fillRatio})`);
  }
  const clearance = kv.clearance !== undefined ? evalLengthExpr(kv.clearance, env, 'hollow_fill clearance') : 0.4;
  if (!Number.isFinite(clearance) || clearance < 0) {
    throw new Error(`hollow_fill clearance must be a finite number >= 0 (got ${clearance})`);
  }
  const explicitCornerR = kv.corner_r !== undefined ? evalLengthExpr(kv.corner_r, env, 'hollow_fill corner_r') : undefined;
  if (explicitCornerR !== undefined && (!Number.isFinite(explicitCornerR) || explicitCornerR < 0)) {
    throw new Error(`hollow_fill corner_r must be a finite number >= 0 (got ${explicitCornerR})`);
  }

  const frame = analyzeTankFrame(ctx.nodes, tankRec.nodeIdx, ctx.paramEnv, tankId);
  const inset = wall + clearance;
  const tankFillet = detectTankFilletInfo(ctx, tankRec.nodeIdx);

  // Horizontal / tilted tanks (axis=x, axis=y, arbitrary 3D orientation): construct exact cavity and clip by gravity -Z plane.
  if (!frame.isUpright) {
    if (frame.hasMirror || frame.hasNonUniformScale) {
      throw new Error(
        `hollow_fill does not support mirrored or non-uniformly scaled tilted tank "${tankId}"`,
      );
    }
    if (frame.root.kind !== 'extrude') {
      throw new Error(`hollow_fill requires an extruded cylinder or box tank when non-upright ("${tankId}")`);
    }
    const sk = ctx.nodes[frame.root.sketch];
    if (!sk || sk.kind !== 'sketch' || (sk.profile !== 'circle' && sk.profile !== 'rectangle')) {
      throw new Error(
        `hollow_fill non-upright tank "${tankId}" supports circle (cylinder) and rectangle (box) extrusions`,
      );
    }
    const extHeight = Math.abs(resolveDimNumber(frame.root.height, ctx.paramEnv)) * frame.scaleFactor;
    const tankSlice = ctx.evaluateTargetSlice(frame.rootIdx);
    if (!tankSlice.ok) {
      throw new Error(`Could not evaluate tank "${tankId}" for hollow_fill: ${tankSlice.errorMessage}`);
    }
    const [bMinX, bMinY, bMinZ] = tankSlice.body.mesh.bounds.min;
    const [bMaxX, bMaxY, bMaxZ] = tankSlice.body.mesh.bounds.max;
    if (![bMinX, bMinY, bMinZ, bMaxX, bMaxY, bMaxZ].every(Number.isFinite)) {
      throw new Error(`Tank "${tankId}" produced non-finite bounds in hollow_fill`);
    }
    const isCyl = sk.profile === 'circle';
    let outW: number;
    let outD: number;
    if (isCyl) {
      const rOut = resolveDimNumber(sk.radius, ctx.paramEnv) * frame.scaleFactor;
      outW = 2 * rOut;
      outD = 2 * rOut;
    } else {
      const minX2 = resolveDimNumber(sk.min[0], ctx.paramEnv);
      const maxX2 = resolveDimNumber(sk.max[0], ctx.paramEnv);
      const minY2 = resolveDimNumber(sk.min[1], ctx.paramEnv);
      const maxY2 = resolveDimNumber(sk.max[1], ctx.paramEnv);
      outW = Math.abs(maxX2 - minX2) * frame.scaleFactor;
      outD = Math.abs(maxY2 - minY2) * frame.scaleFactor;
    }
    const inW = outW - 2 * inset;
    const inD = outD - 2 * inset;
    const inH = extHeight - 2 * inset;
    if (inW <= 0.2 || inD <= 0.2 || inH <= 0.2) {
      throw new Error(
        `hollow_fill inset (${inset.toFixed(2)} mm per side from wall=${wall} + clearance=${clearance}) leaves insufficient cavity in "${tankId}" (${inW.toFixed(2)} x ${inD.toFixed(2)} x ${inH.toFixed(2)} mm; each must be > 0.2 mm)`,
      );
    }

    const rWorld = matMul3(frame.rot, sketchBasisMat3(sk.plane));
    const cLocal: Vec3 = [(bMinX + bMaxX) * 0.5, (bMinY + bMaxY) * 0.5, (bMinZ + bMaxZ) * 0.5];
    const rc = matVec3(frame.rot, cLocal);
    const cWorld: [number, number, number] = [
      frame.scaleFactor * rc[0] + frame.offset[0],
      frame.scaleFactor * rc[1] + frame.offset[1],
      frame.scaleFactor * rc[2] + frame.offset[2],
    ];

    // Closed-form world Z half-extent of the inner cavity along gravity axis [0, 0, 1].
    const rIn = Math.min(inW, inD) * 0.5;
    const az = rWorld[8];
    const halfDeltaZ = isCyl
      ? (inH * 0.5) * Math.abs(az) + rIn * Math.sqrt(Math.max(0, 1 - az * az))
      : (inW * 0.5) * Math.abs(rWorld[6]) + (inD * 0.5) * Math.abs(rWorld[7]) + (inH * 0.5) * Math.abs(az);
    const zMin = cWorld[2] - halfDeltaZ;
    const zMax = cWorld[2] + halfDeltaZ;
    const fluidH = (zMax - zMin) * fillRatio;
    if (fluidH <= 0.2) {
      throw new Error(`hollow_fill fill_ratio=${fillRatio} leaves fluid height ${fluidH.toFixed(2)} mm (must be > 0.2 mm)`);
    }
    const zWater = zMin + fluidH;

    const skIdx = isCyl
      ? ctx.pushNode({
          kind: 'sketch',
          profile: 'circle',
          center: [0, 0],
          radius: rIn,
          plane: { origin: [0, 0, -inH * 0.5], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        })
      : ctx.pushNode({
          kind: 'sketch',
          profile: 'rectangle',
          min: [-inW * 0.5, -inD * 0.5],
          max: [inW * 0.5, inD * 0.5],
          plane: { origin: [0, 0, -inH * 0.5], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        });
    const extIdx = ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: inH });

    let cavityIdx = extIdx;
    let fluidCornerR = 0;
    let filletCaps = false;
    let filletVertical = false;
    const maxCornerR = (isCyl ? rIn : Math.min(inW * 0.5, inD * 0.5)) - 0.05;
    if (explicitCornerR !== undefined) {
      if (explicitCornerR > 0) {
        if (explicitCornerR >= Math.min(maxCornerR + 0.05, inH * 0.5) - 1e-3) {
          throw new Error(
            `hollow_fill corner_r=${explicitCornerR} exceeds cavity bounds (${(isCyl ? rIn : Math.min(inW * 0.5, inD * 0.5)).toFixed(2)} x ${(inH * 0.5).toFixed(2)} mm)`,
          );
        }
        fluidCornerR = explicitCornerR;
        filletCaps = true;
        filletVertical = !isCyl && Boolean(tankFillet?.hasVertical);
      }
    } else if (tankFillet && tankFillet.radius > inset + 0.05 && (tankFillet.hasBottom || (!isCyl && tankFillet.hasVertical))) {
      const concentric = tankFillet.radius - inset;
      const safeCap = Math.min(maxCornerR, inH * 0.45);
      if (safeCap >= 0.05) {
        fluidCornerR = Math.min(concentric, safeCap);
        filletCaps = tankFillet.hasBottom;
        filletVertical = !isCyl && tankFillet.hasVertical;
      }
    }
    if (fluidCornerR > 0 && (filletCaps || filletVertical)) {
      const cavitySlice = ctx.evaluateTargetSlice(extIdx);
      if (!cavitySlice.ok) {
        throw new Error(`Could not evaluate hollow_fill cavity "${id}" for corner fillet: ${cavitySlice.errorMessage}`);
      }
      const edges: string[] = [];
      if (filletCaps) {
        edges.push(...filterTargetEdges(cavitySlice.body.mesh, 'bottom'));
        for (const e of filterTargetEdges(cavitySlice.body.mesh, 'top')) {
          if (!edges.includes(e)) edges.push(e);
        }
      }
      if (filletVertical) {
        for (const e of filterTargetEdges(cavitySlice.body.mesh, 'vertical')) {
          if (!edges.includes(e)) edges.push(e);
        }
      }
      if (edges.length > 0) {
        cavityIdx = ctx.pushNode({ kind: 'fillet', parent: { node: extIdx, side: 'solid' }, radius: fluidCornerR, edges });
      }
    }

    const eulerDeg = decomposeEulerXYZ(rWorld);
    const placedIdx = ctx.applyTransforms(cavityIdx, eulerDeg, cWorld);
    const splitNode: ModelNode = {
      kind: 'split',
      parent: { node: placedIdx, side: 'solid' },
      axis: 'z',
      at: zWater,
      outputSide: 'negative',
    };
    const probe = ctx.tryExtraNodeSlice(splitNode);
    if (!probe.ok) {
      throw new Error(`hollow_fill failed to clip "${tankId}" at z=${zWater.toFixed(2)} mm: ${probe.errorMessage}`);
    }
    let outIdx = ctx.pushNode(splitNode);
    let outSide: 'solid' | 'negative' = 'negative';
    if (frame.hasCavityProtrusion) {
      const carveNode: ModelNode = {
        kind: 'difference',
        parent: { node: outIdx, side: outSide },
        tool: { node: tankRec.nodeIdx, side: tankRec.side ?? 'solid' },
        keepTool: true,
      };
      const carveProbe = ctx.tryExtraNodeSlice(carveNode);
      if (carveProbe.ok) {
        outIdx = ctx.pushNode(carveNode);
        outSide = 'solid';
      }
    }
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: outIdx, rootIdx: extIdx, side: outSide, color: look.color, material: look.material });
    return;
  }

  // Legacy upright Z-aligned tank fast path (single vertical extrusion with zero split node).
  const isCyl = frame.isVerticalCylinder;
  const useLocalFrame =
    frame.root.kind === 'extrude' &&
    frame.isPureZRotation &&
    !frame.hasMirror &&
    !frame.hasNonUniformScale;
  const tankSlice = ctx.evaluateTargetSlice(useLocalFrame ? frame.rootIdx : tankRec.nodeIdx);
  if (!tankSlice.ok) {
    throw new Error(`Could not evaluate tank "${tankId}" for hollow_fill: ${tankSlice.errorMessage}`);
  }
  const boundScale = useLocalFrame ? frame.scaleFactor : 1;
  const minX = tankSlice.body.mesh.bounds.min[0] * boundScale;
  const minY = tankSlice.body.mesh.bounds.min[1] * boundScale;
  const minZ = tankSlice.body.mesh.bounds.min[2] * boundScale;
  const maxX = tankSlice.body.mesh.bounds.max[0] * boundScale;
  const maxY = tankSlice.body.mesh.bounds.max[1] * boundScale;
  const maxZ = tankSlice.body.mesh.bounds.max[2] * boundScale;
  if (![minX, minY, minZ, maxX, maxY, maxZ].every(Number.isFinite)) {
    throw new Error(`Tank "${tankId}" produced non-finite bounds in hollow_fill`);
  }
  const inW = maxX - minX - 2 * inset;
  const inD = maxY - minY - 2 * inset;
  const inH = maxZ - minZ - 2 * inset;
  if (inW <= 0.2 || inD <= 0.2 || inH <= 0.2) {
    throw new Error(
      `hollow_fill inset (${inset.toFixed(2)} mm per side from wall=${wall} + clearance=${clearance}) leaves insufficient cavity in "${tankId}" (${inW.toFixed(2)} x ${inD.toFixed(2)} x ${inH.toFixed(2)} mm; each must be > 0.2 mm)`,
    );
  }
  const fluidH = inH * fillRatio;
  if (fluidH <= 0.2) {
    throw new Error(`hollow_fill fill_ratio=${fillRatio} leaves fluid height ${fluidH.toFixed(2)} mm (must be > 0.2 mm)`);
  }
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = minZ + inset + fluidH * 0.5;

  const skIdx = isCyl
    ? ctx.pushNode({
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: Math.min(inW, inD) * 0.5,
        plane: { origin: [0, 0, -fluidH / 2], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      })
    : ctx.pushNode({
        kind: 'sketch',
        profile: 'rectangle',
        min: [-inW / 2, -inD / 2],
        max: [inW / 2, inD / 2],
        plane: { origin: [0, 0, -fluidH / 2], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      });
  const extIdx = ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: fluidH });
  const baseIdx = ctx.applyTransforms(extIdx, [0, 0, 0], [cx, cy, cz]);

  let fluidCornerR = 0;
  let filletBottom = false;
  let filletVertical = false;
  const maxCornerR = (isCyl ? Math.min(inW, inD) * 0.5 : Math.min(inW * 0.5, inD * 0.5)) - 0.05;
  if (explicitCornerR !== undefined) {
    if (explicitCornerR > 0) {
      if (explicitCornerR >= Math.min(maxCornerR + 0.05, fluidH) - 1e-3) {
        throw new Error(`hollow_fill corner_r=${explicitCornerR} exceeds fluid solid bounds (${(isCyl ? Math.min(inW, inD) * 0.5 : Math.min(inW * 0.5, inD * 0.5)).toFixed(2)} x ${fluidH.toFixed(2)} mm)`);
      }
      fluidCornerR = explicitCornerR;
      filletBottom = true;
      filletVertical = !isCyl && Boolean(tankFillet?.hasVertical);
    }
  } else if (tankFillet && tankFillet.radius > inset + 0.05 && (tankFillet.hasBottom || (!isCyl && tankFillet.hasVertical))) {
    const concentric = tankFillet.radius - inset;
    const safeCap = Math.min(maxCornerR, fluidH * 0.9);
    if (safeCap >= 0.05) {
      fluidCornerR = Math.min(concentric, safeCap);
      filletBottom = tankFillet.hasBottom;
      filletVertical = !isCyl && tankFillet.hasVertical;
    }
  }

  let localFinalIdx = baseIdx;
  if (fluidCornerR > 0 && (filletBottom || filletVertical)) {
    const fluidSlice = ctx.evaluateTargetSlice(baseIdx);
    if (!fluidSlice.ok) {
      throw new Error(`Could not evaluate hollow_fill solid "${id}" for corner fillet: ${fluidSlice.errorMessage}`);
    }
    const edges: string[] = [];
    if (filletBottom) edges.push(...filterTargetEdges(fluidSlice.body.mesh, 'bottom'));
    if (filletVertical) {
      for (const e of filterTargetEdges(fluidSlice.body.mesh, 'vertical')) {
        if (!edges.includes(e)) edges.push(e);
      }
    }
    if (edges.length > 0) {
      localFinalIdx = ctx.pushNode({ kind: 'fillet', parent: { node: baseIdx, side: 'solid' }, radius: fluidCornerR, edges });
    }
  }

  let finalIdx = useLocalFrame
    ? ctx.applyTransforms(localFinalIdx, [0, 0, frame.rotZDeg], [frame.offset[0], frame.offset[1], frame.offset[2]])
    : localFinalIdx;
  if (frame.hasCavityProtrusion) {
    const carveNode: ModelNode = {
      kind: 'difference',
      parent: { node: finalIdx, side: 'solid' },
      tool: { node: tankRec.nodeIdx, side: tankRec.side ?? 'solid' },
      keepTool: true,
    };
    const carveProbe = ctx.tryExtraNodeSlice(carveNode);
    if (carveProbe.ok) {
      finalIdx = ctx.pushNode(carveNode);
    }
  }
  const look = ctx.resolveAppearance(kv, scope);
  localBodies.set(id, { nodeIdx: finalIdx, rootIdx: extIdx, color: look.color, material: look.material });
}
