import type { LoopSegment } from '@barocss/cad-model/doc';
import { parseCommandHead, type ParsedCommandHead } from './astDispatch.js';
import {
  assertAllowedKvKeys,
  clamp,
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  normalizeAngle180,
  normalizeHalfPitchMm,
  parseAngleVec3,
  parseKvArgs,
  parseStrictBool,
  parseVec3,
} from './parseHelpers.js';
import {
  VALID_GEAR_KEYS,
  VALID_RACK_KEYS,
  type BodyRecord,
  type GeometryScopeSpec,
  type PendingGearPrim,
  type PendingRackPrim,
  type SliceEvaluatorContext,
} from './types.js';

export function buildInvoluteGearLoopSegments(
  teeth: number,
  mod: number,
  pressureAngleDeg: number,
  phaseDeg = 0,
): { segments: LoopSegment[]; pitchR: number; outerR: number; rootR: number } {
  const pitchR = (teeth * mod) / 2;
  const outerR = pitchR + mod;
  const rootR = pitchR - 1.25 * mod;
  const alpha = (pressureAngleDeg * Math.PI) / 180;
  const baseR = pitchR * Math.cos(alpha);
  const inv = (phi: number): number => Math.tan(phi) - phi;
  const invAlpha = inv(alpha);
  const dTheta = (2 * Math.PI) / teeth;
  const psiPitch = Math.PI / (2 * teeth);
  const psiAt = (r: number): number => {
    const rc = Math.max(baseR, r);
    const phi = Math.acos(clamp(baseR / rc, -1, 1));
    return psiPitch + invAlpha - inv(phi);
  };
  const midR = 0.5 * (Math.max(rootR, baseR) + outerR);
  const psiRoot = clamp(psiAt(Math.max(rootR, baseR)), 0.18 * dTheta, 0.38 * dTheta);
  const psiMid = clamp(psiAt(midR), 0.1 * dTheta, psiRoot - 0.02 * dTheta);
  const psiTip = clamp(psiAt(outerR), 0.04 * dTheta, psiMid - 0.02 * dTheta);
  const useMidFlank = teeth <= 170;
  const phaseRad = (phaseDeg * Math.PI) / 180;
  const pt = (r: number, ang: number): [number, number] => [r * Math.cos(ang), r * Math.sin(ang)];
  const segments: LoopSegment[] = [];
  for (let k = 0; k < teeth; k++) {
    const tc = phaseRad + k * dTheta;
    segments.push({ kind: 'line', start: pt(rootR, tc - psiRoot) });
    if (useMidFlank) {
      segments.push({ kind: 'line', start: pt(midR, tc - psiMid) });
    }
    segments.push({ kind: 'arc', start: pt(outerR, tc - psiTip), center: [0, 0], direction: 'ccw' });
    segments.push({ kind: 'line', start: pt(outerR, tc + psiTip) });
    if (useMidFlank) {
      segments.push({ kind: 'line', start: pt(midR, tc + psiMid) });
    }
    segments.push({ kind: 'arc', start: pt(rootR, tc + psiRoot), center: [0, 0], direction: 'ccw' });
  }
  return { segments, pitchR, outerR, rootR };
}

export function buildInternalInvoluteGearHoleSegments(
  teeth: number,
  mod: number,
  pressureAngleDeg: number,
  phaseDeg = 0,
): { segments: LoopSegment[]; pitchR: number; tipInR: number; rootOutR: number } {
  const pitchR = (teeth * mod) / 2;
  const tipInR = pitchR - mod;
  const rootOutR = pitchR + 1.25 * mod;
  const alpha = (pressureAngleDeg * Math.PI) / 180;
  const baseR = pitchR * Math.cos(alpha);
  const inv = (phi: number): number => Math.tan(phi) - phi;
  const invAlpha = inv(alpha);
  const dTheta = (2 * Math.PI) / teeth;
  // Solid inward tooth thickness s_tooth = 0.48 * pi * mod at pitchR gives 0.02 * pi * mod operating backlash
  const psiPitch = (0.48 * Math.PI) / teeth;
  const psiAt = (r: number): number => {
    const rc = Math.max(baseR, r);
    const phi = Math.acos(clamp(baseR / rc, -1, 1));
    return psiPitch - invAlpha + inv(phi);
  };
  const midR = 0.5 * (Math.max(tipInR, baseR) + rootOutR);
  const psiRootOut = clamp(psiAt(rootOutR), 0.16 * dTheta, 0.46 * dTheta);
  const psiMid = clamp(psiAt(midR), 0.08 * dTheta, psiRootOut - 0.015 * dTheta);
  const psiTipIn = clamp(psiAt(tipInR), 0.03 * dTheta, psiMid - 0.015 * dTheta);
  const useMidFlank = teeth <= 170;
  const phaseRad = (phaseDeg * Math.PI) / 180;
  const pt = (r: number, ang: number): [number, number] => [r * Math.cos(ang), r * Math.sin(ang)];
  const segments: LoopSegment[] = [];
  for (let k = 0; k < teeth; k++) {
    const tc = phaseRad + k * dTheta;
    segments.push({ kind: 'line', start: pt(rootOutR, tc - psiRootOut) });
    if (useMidFlank) {
      segments.push({ kind: 'line', start: pt(midR, tc - psiMid) });
    }
    segments.push({ kind: 'arc', start: pt(tipInR, tc - psiTipIn), center: [0, 0], direction: 'ccw' });
    segments.push({ kind: 'line', start: pt(tipInR, tc + psiTipIn) });
    if (useMidFlank) {
      segments.push({ kind: 'line', start: pt(midR, tc + psiMid) });
    }
    segments.push({ kind: 'arc', start: pt(rootOutR, tc + psiRootOut), center: [0, 0], direction: 'ccw' });
  }
  return { segments, pitchR, tipInR, rootOutR };
}

export function buildInvoluteRackPolygonPoints(
  teeth: number,
  mod: number,
  baseH: number,
  pressureAngleDeg: number,
  phaseMm = 0,
): [number, number][] {
  const p = Math.PI * mod;
  const L = teeth * p;
  const xMin = -L / 2;
  const xMax = L / 2;
  const alpha = (pressureAngleDeg * Math.PI) / 180;
  const tanA = Math.tan(alpha);
  const halfPitch = 0.24 * p;
  const yTip = mod;
  const halfTip = Math.max(0.01 * p, halfPitch - mod * tanA);
  const yValley = Math.max(-1.25 * mod, -(0.47 * p - halfPitch) / tanA);
  const halfRoot = halfPitch - yValley * tanA;
  const yFloor = -1.25 * mod - baseH;
  const tooth0Origin = xMin + 0.5 * p + phaseMm;

  const yAt = (x: number): number => {
    let u = (((x - tooth0Origin) % p) + p) % p;
    if (u > p / 2) u -= p;
    const au = Math.abs(u);
    if (au <= halfTip) return yTip;
    if (au >= halfRoot) return yValley;
    const t = (au - halfTip) / (halfRoot - halfTip);
    return yTip + t * (yValley - yTip);
  };

  const kStart = Math.floor((xMin - tooth0Origin) / p) - 1;
  const kEnd = Math.ceil((xMax - tooth0Origin) / p) + 1;
  const breaks: [number, number][] = [];
  for (let k = kStart; k <= kEnd; k++) {
    const xc = tooth0Origin + k * p;
    breaks.push(
      [xc - halfRoot, yValley],
      [xc - halfTip, yTip],
      [xc + halfTip, yTip],
      [xc + halfRoot, yValley],
    );
  }
  breaks.sort((a, b) => a[0] - b[0]);
  const upper: [number, number][] = [[xMin, yAt(xMin)]];
  for (const [bx, by] of breaks) {
    if (bx <= xMin + 1e-6 || bx >= xMax - 1e-6) continue;
    if (bx - upper[upper.length - 1][0] <= 1e-6) continue;
    upper.push([bx, by]);
  }
  upper.push([xMax, yAt(xMax)]);

  const pts: [number, number][] = [[xMin, yFloor], [xMax, yFloor]];
  for (let i = upper.length - 1; i >= 0; i--) {
    pts.push(upper[i]);
  }
  return pts;
}

export function tryEmitGearOrRackStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  pendingGearsByExtrudeIdx: Map<number, PendingGearPrim>,
  pendingRacksByExtrudeIdx: Map<number, PendingRackPrim>,
  head: ParsedCommandHead = parseCommandHead(text),
): boolean {
  if (head.id === undefined) return false;
  const id = head.id;
  const rest = head.afterId ?? '';
  if (head.verb === 'gear') {
    if (localBodies.has(id)) {
      throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    }
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_GEAR_KEYS, 'gear');
    const internal = parseStrictBool(kv.internal, 'internal', false);
    const teethExpr = kv.teeth ?? kv.n;
    if (teethExpr === undefined) {
      throw new Error('gear requires teeth=<count>');
    }
    const modExpr = kv.module ?? kv.m;
    if (modExpr === undefined) {
      throw new Error('gear requires module=<mm>');
    }
    const hExpr = kv.h ?? kv.thickness ?? kv.height ?? kv.depth;
    if (hExpr === undefined) {
      throw new Error('gear requires positive height h=<mm>');
    }
    const teethRaw = evalScalarExpr(teethExpr, env, 'gear teeth');
    const teeth = Math.round(teethRaw);
    const minTeeth = internal ? 12 : 6;
    if (!Number.isFinite(teethRaw) || Math.abs(teethRaw - teeth) > 1e-6 || teeth < minTeeth || teeth > 200) {
      throw new Error(
        internal
          ? 'gear with internal=true requires integer teeth in [12, 200]'
          : 'gear requires integer teeth in [6, 200]',
      );
    }
    const mod = evalLengthExpr(modExpr, env, 'gear module');
    if (!Number.isFinite(mod) || mod < 0.05) {
      throw new Error('gear requires finite module >= 0.05 mm');
    }
    const h = evalLengthExpr(hExpr, env, 'gear height');
    if (!Number.isFinite(h) || h <= 0) {
      throw new Error('gear requires positive height h=<mm>');
    }
    const pressureAngle = kv.pressure_angle !== undefined
      ? evalAngleExpr(kv.pressure_angle, env, 'gear pressure_angle')
      : 20;
    if (!Number.isFinite(pressureAngle) || pressureAngle < 5 || pressureAngle > 35) {
      throw new Error('gear pressure_angle must be in [5, 35] degrees');
    }
    const explicitPhase = kv.phase !== undefined;
    let rawPhaseDeg = 0;
    if (explicitPhase) {
      rawPhaseDeg = evalAngleExpr(kv.phase, env, 'gear phase');
      if (!Number.isFinite(rawPhaseDeg)) {
        throw new Error('gear phase must be a finite angle in degrees');
      }
    }
    const localPhaseDeg = normalizeAngle180(rawPhaseDeg);
    const anchorRaw = kv.anchor !== undefined ? kv.anchor.replace(/^["']|["']$/g, '').trim().toLowerCase() : 'center';
    if (anchorRaw !== 'base' && anchorRaw !== 'center' && anchorRaw !== 'top') {
      throw new Error(`Invalid gear anchor "${kv.anchor}" (expected base | center | top)`);
    }
    const zStart = anchorRaw === 'base' ? 0 : anchorRaw === 'top' ? -h : -h / 2;

    let bore = 0;
    let rim = 0;
    let skIdx: number;
    if (internal) {
      if (kv.bore !== undefined) {
        throw new Error('gear bore cannot be combined with internal=true (use rim=<mm> for outer housing wall)');
      }
      const minRim = Math.min(0.8, 0.8 * mod);
      rim = kv.rim !== undefined ? evalLengthExpr(kv.rim, env, 'gear rim') : Math.max(2.5, 2.5 * mod);
      if (!Number.isFinite(rim) || rim < minRim) {
        throw new Error(`gear rim (${rim} mm) must be >= ${minRim.toFixed(2)} mm`);
      }
      const { segments: holeSegments, rootOutR } = buildInternalInvoluteGearHoleSegments(
        teeth,
        mod,
        pressureAngle,
        localPhaseDeg,
      );
      const outerHousingR = rootOutR + rim;
      skIdx = ctx.pushNode({
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: outerHousingR,
        holes: [holeSegments],
        plane: { origin: [0, 0, zStart], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      });
    } else {
      if (kv.rim !== undefined) {
        throw new Error('gear rim is only valid when internal=true');
      }
      const { segments, rootR } = buildInvoluteGearLoopSegments(teeth, mod, pressureAngle, localPhaseDeg);
      if (kv.bore !== undefined) {
        bore = evalLengthExpr(kv.bore, env, 'gear bore');
        if (!Number.isFinite(bore) || bore < 0) {
          throw new Error('gear bore must be a non-negative finite diameter');
        }
        const minRimMargin = Math.min(0.8, 0.8 * mod);
        const maxBore = 2 * rootR - minRimMargin;
        if (bore > 0 && bore >= maxBore) {
          throw new Error(
            `gear bore (${bore} mm) must be strictly less than 2 * Rf - ${minRimMargin.toFixed(2)} (${maxBore.toFixed(2)} mm)`,
          );
        }
      }
      skIdx = ctx.pushNode({
        kind: 'sketch',
        profile: 'loop',
        segments,
        ...(bore > 0
          ? { holes: [[{ kind: 'arc', start: [bore / 2, 0], center: [0, 0], direction: 'ccw' }]] }
          : {}),
        plane: { origin: [0, 0, zStart], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      });
    }
    const extIdx = ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: h });
    pendingGearsByExtrudeIdx.set(extIdx, {
      localGearId: id,
      partPrefix: scope.prefix,
      sketchIdx: skIdx,
      extrudeIdx: extIdx,
      teeth,
      module: mod,
      height: h,
      bore,
      internal,
      rim,
      pressureAngle,
      explicitPhase,
      localPhaseDeg,
    });
    const axisRaw = kv.axis !== undefined ? kv.axis.replace(/^["']|["']$/g, '').trim().toLowerCase() : 'z';
    if (axisRaw !== 'x' && axisRaw !== 'y' && axisRaw !== 'z') {
      throw new Error(`Invalid gear axis "${kv.axis}" (expected x | y | z)`);
    }
    const axisRot: [number, number, number] = axisRaw === 'x' ? [0, 90, 0] : axisRaw === 'y' ? [-90, 0, 0] : [0, 0, 0];
    const afterAxis = axisRaw === 'z' ? extIdx : ctx.applyTransforms(extIdx, axisRot, [0, 0, 0]);
    const finalIdx = ctx.applyTransforms(
      afterAxis,
      parseAngleVec3(kv.rot, env, [0, 0, 0], 'gear rot'),
      parseVec3(kv.at, env, [0, 0, 0], 'length', 'gear at'),
    );
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: extIdx, color: look.color, material: look.material });
    return true;
  }

  if (head.verb === 'rack') {
    if (localBodies.has(id)) {
      throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    }
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_RACK_KEYS, 'rack');
    const teethExpr = kv.teeth ?? kv.n;
    if (teethExpr === undefined) {
      throw new Error('rack requires teeth=<count>');
    }
    const modExpr = kv.module ?? kv.m;
    if (modExpr === undefined) {
      throw new Error('rack requires module=<mm>');
    }
    const hExpr = kv.h ?? kv.thickness ?? kv.height ?? kv.depth;
    if (hExpr === undefined) {
      throw new Error('rack requires positive height h=<mm>');
    }
    const teethRaw = evalScalarExpr(teethExpr, env, 'rack teeth');
    const teeth = Math.round(teethRaw);
    if (!Number.isFinite(teethRaw) || Math.abs(teethRaw - teeth) > 1e-6 || teeth < 4 || teeth > 200) {
      throw new Error('rack requires integer teeth in [4, 200]');
    }
    const mod = evalLengthExpr(modExpr, env, 'rack module');
    if (!Number.isFinite(mod) || mod < 0.05) {
      throw new Error('rack requires finite module >= 0.05 mm');
    }
    const h = evalLengthExpr(hExpr, env, 'rack height');
    if (!Number.isFinite(h) || h <= 0) {
      throw new Error('rack requires positive height h=<mm>');
    }
    const minBaseH = 0.5 * mod;
    const baseH = kv.base_h !== undefined ? evalLengthExpr(kv.base_h, env, 'rack base_h') : Math.max(2.0, 2.0 * mod);
    if (!Number.isFinite(baseH) || baseH < minBaseH) {
      throw new Error(`rack base_h (${baseH} mm) must be >= 0.5 * module (${minBaseH.toFixed(2)} mm)`);
    }
    const pressureAngle = kv.pressure_angle !== undefined
      ? evalAngleExpr(kv.pressure_angle, env, 'rack pressure_angle')
      : 20;
    if (!Number.isFinite(pressureAngle) || pressureAngle < 5 || pressureAngle > 35) {
      throw new Error('rack pressure_angle must be in [5, 35] degrees');
    }
    const explicitPhase = kv.phase !== undefined;
    let rawPhaseMm = 0;
    if (explicitPhase) {
      rawPhaseMm = evalLengthExpr(kv.phase, env, 'rack phase');
      if (!Number.isFinite(rawPhaseMm)) {
        throw new Error('rack phase must be a finite linear shift in mm');
      }
    }
    const pitchMm = Math.PI * mod;
    const localPhaseMm = normalizeHalfPitchMm(rawPhaseMm, pitchMm);
    const points = buildInvoluteRackPolygonPoints(teeth, mod, baseH, pressureAngle, localPhaseMm);
    const skIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'polygon',
      points,
      plane: { origin: [0, 0, -h / 2], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    });
    const extIdx = ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: h });
    pendingRacksByExtrudeIdx.set(extIdx, {
      localRackId: id,
      partPrefix: scope.prefix,
      sketchIdx: skIdx,
      extrudeIdx: extIdx,
      teeth,
      module: mod,
      height: h,
      baseH,
      pressureAngle,
      explicitPhase,
      localPhaseMm,
    });
    const finalIdx = ctx.applyTransforms(
      extIdx,
      parseAngleVec3(kv.rot, env, [0, 0, 0], 'rack rot'),
      parseVec3(kv.at, env, [0, 0, 0], 'length', 'rack at'),
    );
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: extIdx, color: look.color, material: look.material });
    return true;
  }

  return false;
}
