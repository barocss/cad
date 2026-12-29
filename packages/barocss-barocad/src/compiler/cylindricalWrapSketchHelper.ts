import { type ModelNode } from '@barocss/cad-model/doc';
import { partBreps, signaturesOf, toSig, type Brep, type Sig } from '@barocss/cad-model/engine';
import {
  evalAngleExpr,
  evalLengthExpr,
  parseQuotedString,
  revolvePlaneForAxis,
} from './parseHelpers.js';
import type { BodyRecord, GeometryScopeSpec, SketchRecord, SliceEvaluatorContext } from './types.js';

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
  readonly cornerR: number;
}

function extractSketchWrapBounds(sk: SketchRecord): SketchWrapBounds {
  const node = sk.profileNode;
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
      cornerR: 0,
    };
  }
  if (node.profile === 'circle') {
    const cx = numOf(node.center[0]);
    const cy = numOf(node.center[1]);
    const r = numOf(node.radius);
    return { uMin: cx - r, uMax: cx + r, vMin: cy - r, vMax: cy + r, cornerR: r * 0.45 };
  }
  if (node.profile === 'polygon') {
    let uMin = Infinity;
    let uMax = -Infinity;
    let vMin = Infinity;
    let vMax = -Infinity;
    for (const p of node.points) {
      const u = numOf(p[0]);
      const v = numOf(p[1]);
      if (u < uMin) uMin = u;
      if (u > uMax) uMax = u;
      if (v < vMin) vMin = v;
      if (v > vMax) vMax = v;
    }
    return { uMin, uMax, vMin, vMax, cornerR: 0 };
  }
  if (node.profile === 'loop') {
    let uMin = Infinity;
    let uMax = -Infinity;
    let vMin = Infinity;
    let vMax = -Infinity;
    const arcRadii: number[] = [];
    for (const seg of node.segments) {
      const su = numOf(seg.start[0]);
      const sv = numOf(seg.start[1]);
      if (su < uMin) uMin = su;
      if (su > uMax) uMax = su;
      if (sv < vMin) vMin = sv;
      if (sv > vMax) vMax = sv;
      if (seg.kind === 'arc') {
        const cu = numOf(seg.center[0]);
        const cv = numOf(seg.center[1]);
        const rad = Math.hypot(su - cu, sv - cv);
        if (Number.isFinite(rad) && rad > 1e-4) {
          arcRadii.push(rad);
          // Account for rounded-rect/slot corner extent around arc centers.
          if (cu - rad < uMin) uMin = cu - rad;
          if (cu + rad > uMax) uMax = cu + rad;
          if (cv - rad < vMin) vMin = cv - rad;
          if (cv + rad > vMax) vMax = cv + rad;
        }
      }
    }
    const cornerR = (arcRadii.length === 4 || arcRadii.length === 2) && arcRadii.every((rad) => Math.abs(rad - arcRadii[0]) < 1e-3)
      ? arcRadii[0]
      : 0;
    return { uMin, uMax, vMin, vMax, cornerR };
  }
  throw new Error('cylindrical_wrap sketch must be a closed 2D profile (rect, circle, slot, polygon, or loop)');
}

function extractTargetCylinderParams(
  ctx: SliceEvaluatorContext,
  targetNodeIdx: number,
  explicitAxis?: 'x' | 'y' | 'z',
): { center: [number, number, number]; axis: 'x' | 'y' | 'z'; radius: number } {
  const slice = ctx.evaluateTargetSlice(targetNodeIdx);
  if (!slice.ok) {
    throw new Error(`cylindrical_wrap cannot inspect target: ${slice.errorMessage}`);
  }
  const { subDoc, targetKey } = ctx.buildNodeSliceDoc([targetNodeIdx]);
  const breps = partBreps(subDoc);
  const brep: Brep | undefined = breps.find((b) => b.key === targetKey)?.brep ?? breps[0]?.brep;
  if (brep) {
    let bestR = -1;
    let bestAxis: 'x' | 'y' | 'z' = explicitAxis ?? 'z';
    let bestOrigin: [number, number, number] = [0, 0, 0];
    for (const face of brep.faces) {
      const a = face.analytic;
      if (!a || a.kind !== 'cylinder' || a.outward === -1) continue;
      if (!Number.isFinite(a.radius) || a.radius <= 0) continue;
      const ax: [number, number, number] = [a.axis[0], a.axis[1], a.axis[2]];
      const detected: 'x' | 'y' | 'z' | null =
        Math.abs(ax[0]) > 0.99 ? 'x' : Math.abs(ax[1]) > 0.99 ? 'y' : Math.abs(ax[2]) > 0.99 ? 'z' : null;
      if (!detected) continue;
      if (explicitAxis && detected !== explicitAxis) continue;
      if (a.radius > bestR) {
        bestR = a.radius;
        bestAxis = detected;
        bestOrigin = [a.origin[0], a.origin[1], a.origin[2]];
      }
    }
    if (bestR > 0) {
      const b = slice.body.mesh.bounds;
      const mid: [number, number, number] = [
        bestAxis === 'x' ? 0.5 * (b.min[0] + b.max[0]) : bestOrigin[0],
        bestAxis === 'y' ? 0.5 * (b.min[1] + b.max[1]) : bestOrigin[1],
        bestAxis === 'z' ? 0.5 * (b.min[2] + b.max[2]) : bestOrigin[2],
      ];
      return { center: mid, axis: bestAxis, radius: bestR };
    }
  }
  const b = slice.body.mesh.bounds;
  const ax = explicitAxis ?? 'z';
  const cx = 0.5 * (b.min[0] + b.max[0]);
  const cy = 0.5 * (b.min[1] + b.max[1]);
  const cz = 0.5 * (b.min[2] + b.max[2]);
  const rEst = ax === 'x'
    ? 0.25 * ((b.max[1] - b.min[1]) + (b.max[2] - b.min[2]))
    : ax === 'y'
      ? 0.25 * ((b.max[0] - b.min[0]) + (b.max[2] - b.min[2]))
      : 0.25 * ((b.max[0] - b.min[0]) + (b.max[1] - b.min[1]));
  return { center: [cx, cy, cz], axis: ax, radius: Math.max(0.5, rEst) };
}

function allocateUniqueWrapId(localBodies: ReadonlyMap<string, BodyRecord>, targetId: string, alias?: string): string {
  if (alias && alias !== targetId) return alias;
  const base = `${targetId}_wrap`;
  if (!localBodies.has(base)) return base;
  let k = 2;
  while (localBodies.has(`${base}_${k}`)) k++;
  return `${base}_${k}`;
}

export function emitSketchCylindricalWrap(
  targetId: string,
  targetRec: BodyRecord,
  trailingAlias: string,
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

  const host = extractTargetCylinderParams(ctx, targetRec.nodeIdx, explicitAxis);
  const rRaw = kv.r ?? kv.radius;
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

  const bounds = extractSketchWrapBounds(sk);
  const arcLen = bounds.uMax - bounds.uMin;
  const axialH = bounds.vMax - bounds.vMin;
  if (!Number.isFinite(arcLen) || arcLen <= 1e-4 || !Number.isFinite(axialH) || axialH <= 1e-4) {
    throw new Error(`cylindrical_wrap sketch "${skName}" has degenerate dimensions`);
  }

  const spanDeg = (arcLen / rIn) * (180 / Math.PI);
  if (spanDeg > 360 + 1e-4) {
    throw new Error(
      `cylindrical_wrap sketch width (${arcLen.toFixed(2)} mm) exceeds cylinder circumference (${(2 * Math.PI * rIn).toFixed(2)} mm)`,
    );
  }
  const clampedSpan = Math.min(360, spanDeg);
  const angleOffset = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'cylindrical_wrap angle') : 0;
  const startDeg = (bounds.uMin / rIn) * (180 / Math.PI) + angleOffset;

  const baseLen = ctx.nodes.length;
  const skIdx = ctx.pushNode({
    kind: 'sketch',
    profile: 'rectangle',
    min: [rIn, bounds.vMin],
    max: [rOut, bounds.vMax],
    plane: revolvePlaneForAxis('z'),
  });
  let curIdx = ctx.pushNode({
    kind: 'revolve',
    sketch: skIdx,
    axis: 'y',
    angle: clampedSpan,
  });

  // Preserve rounded-rectangle corner fillets cleanly on the 4 straight radial corner edges when span < 360.
  if (bounds.cornerR > 1e-3 && clampedSpan < 359.5) {
    const maxFilletR = Math.min(bounds.cornerR, axialH * 0.44, arcLen * 0.44);
    if (maxFilletR > 0.05) {
      const preSlice = ctx.evaluateTargetSlice(curIdx);
      if (preSlice.ok) {
        const radialEdgeNames: string[] = [];
        for (const e of preSlice.body.mesh.edges) {
          if (!e.straight || !e.names || e.names.length === 0) continue;
          const p0 = e.a;
          const p1 = e.b;
          const dz = Math.abs(p1[2] - p0[2]);
          const r0 = Math.hypot(p0[0], p0[1]);
          const r1 = Math.hypot(p1[0], p1[1]);
          // Radial corner edges sit at z=vMin/vMax and span straight from rIn to rOut.
          if (dz <= 1e-3 && Math.abs(Math.abs(r1 - r0) - depth) <= 0.15) {
            radialEdgeNames.push(e.names[0]);
          }
        }
        if (radialEdgeNames.length === 4) {
          const { edges: edgeSigMap } = signaturesOf(preSlice.body, 'individual');
          const sigs: Record<string, Sig> = {};
          for (const en of radialEdgeNames) {
            const s = edgeSigMap.get(en) ?? edgeSigMap.get(en.replace(/#\d+$/, ''));
            if (s) sigs[en] = toSig(s);
          }
          const filletNode: ModelNode = {
            kind: 'fillet',
            parent: { node: curIdx, side: 'solid' },
            edges: radialEdgeNames,
            radius: maxFilletR,
            ...(Object.keys(sigs).length > 0 ? { sigs } : {}),
          };
          const probeFillet = ctx.tryExtraNodeSlice(filletNode);
          if (probeFillet.ok) {
            curIdx = ctx.pushNode(filletNode);
          }
        }
      }
    }
  }

  // Rotate into startDeg around local Z, then orient Z onto host.axis, then translate to host.center.
  if (Math.abs(startDeg) > 1e-6) {
    curIdx = ctx.pushNode({ kind: 'rotate', parent: { node: curIdx, side: 'solid' }, axis: 'z', angle: startDeg });
  }
  const axisRot: [number, number, number] =
    host.axis === 'x' ? [0, 90, 0] : host.axis === 'y' ? [-90, 0, 0] : [0, 0, 0];
  const finalIdx = ctx.applyTransforms(curIdx, axisRot, host.center);
  const probe = ctx.evaluateTargetSlice(finalIdx);
  if (!probe.ok) {
    ctx.nodes.length = baseLen;
    throw new Error(`cylindrical_wrap failed on "${targetId}": ${probe.errorMessage}`);
  }

  const outId = allocateUniqueWrapId(localBodies, targetId, kv.as ? (parseQuotedString(kv.as) ?? kv.as).trim() : trailingAlias);
  if (localBodies.has(outId)) {
    ctx.nodes.length = baseLen;
    throw new Error(`cylindrical_wrap output body "${outId}" is already defined`);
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
