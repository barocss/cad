import { placementSuffix, optDimArg, relativeTransformSuffix } from './decompilerSharedHelpers.js';
import type { ModelNode, StudioDoc } from '@barocss/cad-model/doc';
import { composePlacementSuffix, fmtNum, numDim } from './transformFolding.js';

export interface RetainingHardwareDecompileState {
  readonly emittedRingRows: Set<string>;
}

export function createRetainingHardwareDecompileState(): RetainingHardwareDecompileState {
  return { emittedRingRows: new Set<string>() };
}

interface RetainingHardwareDecompileContext {
  readonly doc: StudioDoc;
  readonly params: Readonly<Record<string, number>>;
  readonly bodyIdOfNode: Map<number, string>;
  readonly foldTransformChain: (idx: number) => { terminalIdx: number; rot: [number, number, number]; at: [number, number, number] };
  readonly peekTransformChain: (idx: number) => { terminalIdx: number; rot: [number, number, number]; at: [number, number, number] };
  readonly lookSuffixFor: (idx: number) => { id: string; suffix: string };
  readonly retainingHardwareState: RetainingHardwareDecompileState;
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

/**
 * Emits BaroCAD retaining hardware & mechanical statements for native `@barocss/cad-model` mechanical, robotics,
 * and powertrain hardware nodes (`internal-gear`, `pipe-flange`, `lobed-knob`, `ratchet-wheel`,
 * `geneva-wheel`, `handwheel`, `eye-bolt`, `shaft-collar`, `t-slot-nut`, `pillow-block`,
 * `wing-nut`, `retaining-ring`, `pin`, `oring`).
 */
export function tryDecompileRetainingHardwareNode(
  node: ModelNode,
  i: number,
  ctx: RetainingHardwareDecompileContext,
  lines: string[],
): boolean {
  const { doc, params, bodyIdOfNode, foldTransformChain, peekTransformChain, lookSuffixFor, retainingHardwareState } = ctx;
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
    const faceW = numDim(node.faceWidth, params, 10);
    const localAt: [number, number, number] = [
      node.center ? numDim(node.center[0], params, 0) : 0,
      node.center ? numDim(node.center[1], params, 0) : 0,
      numDim(node.from ?? 0, params, 0) + faceW / 2,
    ];
    const localRot: [number, number, number] = [0, 0, node.rotation ?? 0];
    lines.push(`${parts.join(' ')}${composePlacementSuffix(rot, at, localRot, localAt)}${suffix}`);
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
      if (row && !retainingHardwareState.emittedRingRows.has(row.id)) {
        retainingHardwareState.emittedRingRows.add(row.id);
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
