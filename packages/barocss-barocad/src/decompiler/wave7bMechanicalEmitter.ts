import type { Dim, ModelNode, StudioDoc } from '@barocss/cad-model/doc';
import { composePlacementSuffix, fmtNum, numDim, transformSuffix } from './transformFolding.js';

export interface Wave7bDecompileState {
  readonly emittedRingRows: Set<string>;
}

export function createWave7bDecompileState(): Wave7bDecompileState {
  return { emittedRingRows: new Set<string>() };
}

interface Wave7bDecompileContext {
  readonly doc: StudioDoc;
  readonly params: Readonly<Record<string, number>>;
  readonly bodyIdOfNode: Map<number, string>;
  readonly foldTransformChain: (idx: number) => { terminalIdx: number; rot: [number, number, number]; at: [number, number, number] };
  readonly peekTransformChain: (idx: number) => { terminalIdx: number; rot: [number, number, number]; at: [number, number, number] };
  readonly lookSuffixFor: (idx: number) => { id: string; suffix: string };
  readonly wave7bState: Wave7bDecompileState;
}

type Mat3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

function eulerToMat3(rotDeg: readonly [number, number, number]): Mat3 {
  const rx = (rotDeg[0] * Math.PI) / 180;
  const ry = (rotDeg[1] * Math.PI) / 180;
  const rz = (rotDeg[2] * Math.PI) / 180;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  // BaroCAD applies Rx -> Ry -> Rz, so M = Rz * Ry * Rx.
  return [
    cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
    sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
    -sy, cy * sx, cy * cx,
  ];
}

function mulMat3T(a: Mat3, b: Mat3): Mat3 {
  // Computes a * b^T (for orthogonal rotation matrices, b^T = b^-1).
  return [
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    a[0] * b[3] + a[1] * b[4] + a[2] * b[5],
    a[0] * b[6] + a[1] * b[7] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[1] + a[5] * b[2],
    a[3] * b[3] + a[4] * b[4] + a[5] * b[5],
    a[3] * b[6] + a[4] * b[7] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[1] + a[8] * b[2],
    a[6] * b[3] + a[7] * b[4] + a[8] * b[5],
    a[6] * b[6] + a[7] * b[7] + a[8] * b[8],
  ];
}

function mat3ToEuler(m: Mat3): [number, number, number] {
  const sinY = Math.max(-1, Math.min(1, -m[6]));
  const ry = Math.asin(sinY);
  let rx: number;
  let rz: number;
  if (Math.abs(Math.cos(ry)) > 1e-6) {
    rx = Math.atan2(m[7], m[8]);
    rz = Math.atan2(m[3], m[0]);
  } else {
    rz = 0;
    rx = sinY > 0 ? Math.atan2(m[1], m[4]) : Math.atan2(-m[1], m[4]);
  }
  const toDeg = 180 / Math.PI;
  const clean = (v: number): number => (Math.abs(v) < 1e-7 ? 0 : v);
  return [clean(rx * toDeg), clean(ry * toDeg), clean(rz * toDeg)];
}

/** Computes `T_rel = T_child * inv(T_ref)` so `T_rel * T_ref = T_child` in exact SE(3). */
function relativeTransformSuffix(
  childRot: readonly [number, number, number],
  childAt: readonly [number, number, number],
  refRot: readonly [number, number, number],
  refAt: readonly [number, number, number],
): string {
  const rRel = mulMat3T(eulerToMat3(childRot), eulerToMat3(refRot));
  const tRel: [number, number, number] = [
    childAt[0] - (rRel[0] * refAt[0] + rRel[1] * refAt[1] + rRel[2] * refAt[2]),
    childAt[1] - (rRel[3] * refAt[0] + rRel[4] * refAt[1] + rRel[5] * refAt[2]),
    childAt[2] - (rRel[6] * refAt[0] + rRel[7] * refAt[1] + rRel[8] * refAt[2]),
  ];
  return transformSuffix(mat3ToEuler(rRel), tRel);
}

function resolveRefId(
  nodes: readonly ModelNode[],
  bodyIdOfNode: ReadonlyMap<number, string>,
  refIdx: number,
  targetKind: 'shaft' | 'oring-gland',
): string | undefined {
  const direct = bodyIdOfNode.get(refIdx);
  if (direct) return direct;
  let cur = refIdx;
  const seen = new Set<number>();
  while (cur >= 0 && cur < nodes.length && !seen.has(cur)) {
    seen.add(cur);
    const n = nodes[cur];
    if (!n) return undefined;
    if (n.kind === targetKind) return bodyIdOfNode.get(cur);
    if ((n.kind === 'translate' || n.kind === 'rotate') && n.parent.side === 'solid') {
      cur = n.parent.node;
      continue;
    }
    return undefined;
  }
  return undefined;
}

function optDimArg(key: string, val: Dim | undefined, params: Readonly<Record<string, number>>): string {
  return val !== undefined ? `${key}=${fmtNum(numDim(val, params, 0))}` : '';
}

function placementSuffix(
  center: readonly [Dim, Dim] | undefined,
  from: Dim | undefined,
  rotation: number | undefined,
  rot: [number, number, number],
  at: [number, number, number],
  params: Readonly<Record<string, number>>,
): string {
  const localAt: [number, number, number] = [
    center ? numDim(center[0], params, 0) : 0,
    center ? numDim(center[1], params, 0) : 0,
    from !== undefined ? numDim(from, params, 0) : 0,
  ];
  const localRot: [number, number, number] = [0, 0, rotation ?? 0];
  return composePlacementSuffix(rot, at, localRot, localAt);
}

/**
 * Emits BaroCAD Wave-7B statements for native `@barocss/cad-model` mechanical, robotics,
 * and powertrain hardware nodes (`internal-gear`, `pipe-flange`, `lobed-knob`, `ratchet-wheel`,
 * `geneva-wheel`, `handwheel`, `eye-bolt`, `shaft-collar`, `t-slot-nut`, `pillow-block`,
 * `wing-nut`, `retaining-ring`, `pin`, `oring`).
 */
export function tryDecompileWave7bMechanicalNode(
  node: ModelNode,
  i: number,
  ctx: Wave7bDecompileContext,
  lines: string[],
): boolean {
  const { doc, params, bodyIdOfNode, foldTransformChain, peekTransformChain, lookSuffixFor, wave7bState } = ctx;
  const nodes = doc.nodes ?? [];

  if (node.kind === 'internal-gear') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `internal_gear ${id}`,
      optDimArg('module', node.module, params),
      `teeth=${node.teeth}`,
      optDimArg('face', node.faceWidth, params),
      optDimArg('rim', node.rim, params),
      node.helixAngle !== undefined && Math.abs(node.helixAngle) > 1e-6 ? `helix_angle=${fmtNum(node.helixAngle)}` : '',
      node.helixAngle !== undefined && Math.abs(node.helixAngle) > 1e-6 && node.hand ? `hand=${node.hand}` : '',
      node.pressureAngle !== undefined && Math.abs(node.pressureAngle - 20) > 1e-4 ? `pressure_angle=${fmtNum(node.pressureAngle)}` : '',
      node.profileShift !== undefined && Math.abs(node.profileShift) > 1e-6 ? `profile_shift=${fmtNum(node.profileShift)}` : '',
      node.thicknessReduction !== undefined && numDim(node.thicknessReduction, params, 0) > 0
        ? optDimArg('reduction', node.thicknessReduction, params)
        : '',
      node.cutter ? `cutter_teeth=${node.cutter.teeth}` : '',
      node.cutter?.shift !== undefined ? `cutter_shift=${fmtNum(node.cutter.shift)}` : '',
      node.cutter?.tipRadius !== undefined ? optDimArg('cutter_tip_r', node.cutter.tipRadius, params) : '',
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${placementSuffix(node.center, node.from, node.rotation, rot, at, params)}${suffix}`);
    return true;
  }

  if (node.kind === 'pipe-flange') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `pipe_flange ${id}`,
      node.style && node.style !== 'slip-on' ? `style=${node.style}` : '',
      optDimArg('od', node.outerDiameter, params),
      optDimArg('t', node.flangeThickness, params),
      optDimArg('bore', node.boreDiameter, params),
      optDimArg('bcd', node.boltCircleDiameter, params),
      node.boltCount !== undefined ? `bolt_count=${node.boltCount}` : '',
      optDimArg('bolt_d', node.boltHoleDiameter, params),
      optDimArg('rf_d', node.raisedFaceDiameter, params),
      optDimArg('rf_h', node.raisedFaceHeight, params),
      optDimArg('hub_d', node.hubDiameter, params),
      optDimArg('hub_h', node.hubHeight, params),
      optDimArg('neck_d', node.neckDiameter, params),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${placementSuffix(node.center, node.from, node.rotation, rot, at, params)}${suffix}`);
    return true;
  }

  if (node.kind === 'lobed-knob') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `lobed_knob ${id}`,
      optDimArg('od', node.outerDiameter, params),
      optDimArg('grip_h', node.gripHeight, params),
      node.lobeCount !== undefined ? `lobes=${node.lobeCount}` : '',
      optDimArg('scallop_r', node.scallopRadius, params),
      optDimArg('scallop_d', node.scallopDepth, params),
      optDimArg('hub_d', node.hubDiameter, params),
      optDimArg('hub_h', node.hubHeight, params),
      optDimArg('bore', node.boreDiameter, params),
      optDimArg('bore_depth', node.boreDepth, params),
      node.pocketSide && node.pocketSide !== 'top' ? `pocket_side=${node.pocketSide}` : '',
      optDimArg('hex_af', node.hexAcrossFlats, params),
      optDimArg('hex_depth', node.hexDepth, params),
      optDimArg('top_chamfer', node.topChamfer, params),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${placementSuffix(node.center, node.from, node.rotation, rot, at, params)}${suffix}`);
    return true;
  }

  if (node.kind === 'ratchet-wheel') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `ratchet_wheel ${id}`,
      optDimArg('od', node.outerDiameter, params),
      node.toothCount !== undefined ? `teeth=${node.toothCount}` : '',
      optDimArg('tooth_d', node.toothDepth, params),
      optDimArg('t', node.thickness, params),
      optDimArg('tip_land', node.tipLand, params),
      node.rakeAngle !== undefined ? `rake=${fmtNum(node.rakeAngle)}` : '',
      node.hand && node.hand !== 'ccw' ? `hand=${node.hand}` : '',
      optDimArg('hub_d', node.hubDiameter, params),
      optDimArg('hub_h', node.hubHeight, params),
      optDimArg('bore', node.boreDiameter, params),
      optDimArg('kw_w', node.keywayWidth, params),
      optDimArg('kw_d', node.keywayDepth, params),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${placementSuffix(node.center, node.from, node.rotation, rot, at, params)}${suffix}`);
    return true;
  }

  if (node.kind === 'geneva-wheel') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `geneva_wheel ${id}`,
      `slots=${node.slotCount}`,
      optDimArg('center_dist', node.centerDistance, params),
      optDimArg('pin_d', node.pinDiameter, params),
      optDimArg('clearance', node.slotClearance, params),
      optDimArg('t', node.thickness, params),
      optDimArg('lock_r', node.lockingRadius, params),
      optDimArg('hub_d', node.hubDiameter, params),
      optDimArg('hub_h', node.hubHeight, params),
      optDimArg('bore', node.boreDiameter, params),
      optDimArg('kw_w', node.keywayWidth, params),
      optDimArg('kw_d', node.keywayDepth, params),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${placementSuffix(node.center, node.from, node.rotation, rot, at, params)}${suffix}`);
    return true;
  }

  if (node.kind === 'handwheel') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `handwheel ${id}`,
      optDimArg('od', node.outerDiameter, params),
      optDimArg('rim_d', node.rimDiameter, params),
      node.spokeCount !== undefined ? `spokes=${node.spokeCount}` : '',
      optDimArg('spoke_w', node.spokeWidth, params),
      optDimArg('spoke_t', node.spokeThickness, params),
      optDimArg('hub_d', node.hubDiameter, params),
      optDimArg('hub_h', node.hubHeight, params),
      optDimArg('bore', node.boreDiameter, params),
      optDimArg('kw_w', node.keywayWidth, params),
      optDimArg('kw_d', node.keywayDepth, params),
      optDimArg('handle_h', node.handleHeight, params),
      optDimArg('handle_d', node.handleDiameter, params),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${placementSuffix(node.center, node.from, node.rotation, rot, at, params)}${suffix}`);
    return true;
  }

  if (node.kind === 'eye-bolt') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `eye_bolt ${id}`,
      node.style && node.style !== 'bolt' ? `style=${node.style}` : '',
      optDimArg('eye_id', node.eyeInnerDiameter, params),
      optDimArg('ring_d', node.ringDiameter, params),
      optDimArg('shoulder_d', node.shoulderDiameter, params),
      optDimArg('shoulder_h', node.shoulderHeight, params),
      optDimArg('shank_d', node.shankDiameter, params),
      optDimArg('shank_len', node.shankLength, params),
      optDimArg('bore', node.boreDiameter, params),
      optDimArg('bore_depth', node.boreDepth, params),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${placementSuffix(node.center, node.from, node.rotation, rot, at, params)}${suffix}`);
    return true;
  }

  if (node.kind === 'shaft-collar') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `shaft_collar ${id}`,
      node.style && node.style !== 'split-clamp' ? `style=${node.style}` : '',
      optDimArg('bore', node.boreDiameter, params),
      optDimArg('od', node.outerDiameter, params),
      optDimArg('w', node.width, params),
      optDimArg('chamfer', node.chamfer, params),
      optDimArg('screw_d', node.screwDiameter, params),
      node.screwCount !== undefined ? `screw_count=${node.screwCount}` : '',
      optDimArg('slit_w', node.slitWidth, params),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${placementSuffix(node.center, node.from, node.rotation, rot, at, params)}${suffix}`);
    return true;
  }

  if (node.kind === 't-slot-nut') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `t_slot_nut ${id}`,
      node.style && node.style !== 'din-508' ? `style=${node.style}` : '',
      optDimArg('flange_w', node.flangeWidth, params),
      optDimArg('flange_t', node.flangeThickness, params),
      optDimArg('neck_w', node.neckWidth, params),
      optDimArg('neck_h', node.neckHeight, params),
      optDimArg('len', node.length, params),
      optDimArg('bore', node.boreDiameter, params),
      optDimArg('bore_depth', node.boreDepth, params),
      optDimArg('neck_bevel', node.neckBevel, params),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${placementSuffix(node.center, node.from, node.rotation, rot, at, params)}${suffix}`);
    return true;
  }

  if (node.kind === 'pillow-block') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `pillow_block ${id}`,
      optDimArg('bore', node.boreDiameter, params),
      optDimArg('housing_od', node.housingOuterDiameter, params),
      optDimArg('center_h', node.centerHeight, params),
      optDimArg('housing_w', node.housingWidth, params),
      optDimArg('base_len', node.baseLength, params),
      optDimArg('base_w', node.baseWidth, params),
      optDimArg('base_t', node.baseThickness, params),
      optDimArg('bolt_spacing', node.boltSpacing, params),
      optDimArg('bolt_d', node.boltHoleDiameter, params),
      optDimArg('slot_len', node.boltSlotLength, params),
      optDimArg('grease_h', node.greaseBossHeight, params),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${placementSuffix(node.center, node.from, node.rotation, rot, at, params)}${suffix}`);
    return true;
  }

  if (node.kind === 'wing-nut') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `wing_nut ${id}`,
      optDimArg('bore', node.boreDiameter, params),
      optDimArg('bore_depth', node.boreDepth, params),
      optDimArg('hub_d', node.hubDiameter, params),
      optDimArg('hub_h', node.hubHeight, params),
      optDimArg('flange_d', node.flangeDiameter, params),
      optDimArg('flange_h', node.flangeHeight, params),
      optDimArg('wing_span', node.wingSpan, params),
      optDimArg('wing_h', node.wingHeight, params),
      optDimArg('wing_t', node.wingThickness, params),
      optDimArg('wing_tip_r', node.wingTipRadius, params),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${placementSuffix(node.center, node.from, node.rotation, rot, at, params)}${suffix}`);
    return true;
  }

  if (node.kind === 'retaining-ring') {
    const shaftId = resolveRefId(nodes, bodyIdOfNode, node.shaft, 'shaft');
    if (!shaftId) return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const refChain = peekTransformChain(node.shaft);
    let rowArgs = '';
    if (node.row !== undefined) {
      const q = (s: string) => JSON.stringify(s);
      const row = doc.rings?.rows.find((r) => r.id === node.row);
      if (row && !wave7bState.emittedRingRows.has(row.id)) {
        wave7bState.emittedRingRows.add(row.id);
        const srcArg = row.source ? ` source=${q(row.source)}` : '';
        rowArgs = `row=${q(row.id)} shaft_d=${fmtNum(row.shaftDiameter)} groove_d=${fmtNum(row.grooveDiameter)} groove_w=${fmtNum(row.grooveWidth)}${srcArg}`;
      } else {
        rowArgs = `row=${q(node.row)}`;
      }
    }
    const parts = [
      `retaining_ring ${id} shaft=${shaftId} groove=${node.groove}`,
      `t=${fmtNum(node.thickness)} od=${fmtNum(node.outerDiameter)}`,
      rowArgs,
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${relativeTransformSuffix(rot, at, refChain.rot, refChain.at)}${suffix}`);
    return true;
  }

  if (node.kind === 'pin') {
    const shaftId = resolveRefId(nodes, bodyIdOfNode, node.shaft, 'shaft');
    if (!shaftId) return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const refChain = peekTransformChain(node.shaft);
    const parts = [
      `pin ${id} shaft=${shaftId} hole=${node.hole}`,
      node.diameter !== undefined ? `d=${fmtNum(node.diameter)}` : '',
      node.length !== undefined ? `len=${fmtNum(node.length)}` : '',
      node.fit ? 'fit=true' : '',
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${relativeTransformSuffix(rot, at, refChain.rot, refChain.at)}${suffix}`);
    return true;
  }

  if (node.kind === 'oring') {
    const glandId = resolveRefId(nodes, bodyIdOfNode, node.gland, 'oring-gland');
    if (!glandId) return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const refChain = peekTransformChain(node.gland);
    lines.push(`oring ${id} gland=${glandId}${relativeTransformSuffix(rot, at, refChain.rot, refChain.at)}${suffix}`);
    return true;
  }

  return false;
}
