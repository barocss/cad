import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep } from '@barocss/cad';
import {
  assembly,
  Location,
  part,
  type Assembly,
  type Robot,
  type StudioPart,
} from '../src/api';
import { treeOf, viewOf } from '../src/api/robotCore';
import { massProperties } from '../src/analysis/analysis';
import { solveDoc } from '../src/assembly/edit';
import {
  bodyDocOf,
  instanceJointsOf,
  setInstanceJoints,
  setInstanceRigidity,
} from '../src/assembly/flexible';
import { featureId } from '../src/doc/ids';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import {
  emptyDoc,
  withNode,
  type BodyRef,
  type ModelNode,
  type StudioDoc,
} from '../src/engine/doc';
import { evaluateDoc, evaluatePart, partBreps } from '../src/engine/evaluate';
import { flattenAssembly } from '../src/engine/flatten';
import { placedBase } from '../src/engine/placedDoc';
import {
  coordinates,
  forwardKinematics,
  framePoses,
  frameTarget,
  gravityTorques,
  IK_ANGLE_TOL_RAD,
  IK_POSITION_TOL_M,
  jacobianConditioning,
  linkBodies,
  linkMasses,
  massMatrix,
  moveMotion,
  moveState,
  moveTorques,
  pathTo,
  probeAt,
  rnea,
  solveIk,
  toolProbe,
  unknownsOf,
} from '../src/robot';
import { bomView, checkAssembly, checkBom, deriveBom } from '../src/team/assembly';

const solid = (node: number): BodyRef => ({ node, side: 'solid' });

function makeStudioPart(name: string, doc: StudioDoc, material: string, color: string): StudioPart {
  const matPart = part(name, doc).material(material);
  const matDoc = matPart.doc;
  const bodyKeys = Object.keys(matDoc.bodies ?? {});
  const styled: StudioDoc = bodyKeys.length
    ? {
        ...matDoc,
        bodies: {
          ...matDoc.bodies,
          [bodyKeys[0]]: { ...(matDoc.bodies?.[bodyKeys[0]] ?? {}), color },
        },
      }
    : matDoc;
  const breps = partBreps(styled);
  assert.equal(breps.length, 1, `${name}: expected 1 B-Rep output`);
  const rep = checkBrep(breps[0].brep, { strict: true });
  assert.equal(rep.valid, true, `${name} failed strict checkBrep: ${rep.issues.join('; ')}`);
  return part(name, styled);
}

function addNode(doc: StudioDoc, node: ModelNode): { doc: StudioDoc; idx: number; id: string } {
  const next = withNode(doc, node);
  const idx = next.nodes.length - 1;
  return { doc: next, idx, id: featureId(next.nodes, idx) };
}

/** Part 1: Precision Gantry Bed (`grey-iron`) — Base slab + X guideway rail + lightening cavities + Raised-Boss Linear Pattern + Corner Hole Rectangular Pattern */
function buildGantryBedPart() {
  let d = emptyDoc();
  d = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [440, 200] }).doc;
  const bed = addNode(d, { kind: 'extrude', sketch: 0, height: 24 }); d = bed.doc;
  const railSk = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [20, 74], max: [420, 126] }); d = railSk.doc;
  const railExt = addNode(d, { kind: 'extrude', sketch: railSk.idx, from: 24, height: 16 }); d = railExt.doc;
  const withRail = addNode(d, { kind: 'union', left: solid(bed.idx), right: solid(railExt.idx) }); d = withRail.doc;
  const pockSk1 = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [60, 24], max: [190, 56] }); d = pockSk1.doc;
  const pockExt1 = addNode(d, { kind: 'extrude', sketch: pockSk1.idx, from: 8, height: 20 }); d = pockExt1.doc;
  const cut1 = addNode(d, { kind: 'difference', parent: solid(withRail.idx), tool: solid(pockExt1.idx) }); d = cut1.doc;
  const pockSk2 = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [250, 144], max: [380, 176] }); d = pockSk2.doc;
  const pockExt2 = addNode(d, { kind: 'extrude', sketch: pockSk2.idx, from: 8, height: 20 }); d = pockExt2.doc;
  const cut2 = addNode(d, { kind: 'difference', parent: solid(cut1.idx), tool: solid(pockExt2.idx) }); d = cut2.doc;
  const bossSk = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [45, 166], max: [57, 178] }); d = bossSk.doc;
  const bossExt = addNode(d, { kind: 'extrude', sketch: bossSk.idx, from: 24, height: 6 }); d = bossExt.doc;
  const bossUnion = addNode(d, { kind: 'union', left: solid(cut2.idx), right: solid(bossExt.idx) }); d = bossUnion.doc;
  const bossPat = addNode(d, {
    kind: 'linear-feature-pattern',
    parent: solid(bossUnion.idx),
    axis: 'x',
    spacing: 55,
    count: 3,
  }); d = bossPat.doc;
  const anchorHole = addNode(d, { kind: 'hole', parent: solid(bossPat.idx), center: [22, 22], radius: 6 }); d = anchorHole.doc;
  const anchorGrid = addNode(d, {
    kind: 'rectangular-feature-pattern',
    parent: solid(anchorHole.idx),
    axis: 'x', spacing: 396, count: 2,
    axis2: 'y', spacing2: 156, count2: 2,
  }); d = anchorGrid.doc;

  const sp = makeStudioPart('gantry_bed', d, 'grey-iron', '#3b4252');
  return {
    part: sp,
    doc: sp.doc,
    faces: {
      railTop: `${railExt.id}.top`,
      railSideYMin: `${railExt.id}.side0`,
      bedTop: `${bed.id}.top`,
    },
  };
}

/** Part 2: Gantry Slider Carriage (`al6061`) — Prismatic X-Saddle + rotary bearing hub + 6-boss Circular Raised-Boss Pattern + 6-hole Bolt Circle */
function buildCarriagePart() {
  let d = emptyDoc();
  d = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 112] }).doc;
  const blk = addNode(d, { kind: 'extrude', sketch: 0, height: 30 }); d = blk.doc;
  const slotSk = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [-2, 30], max: [122, 82.5] }); d = slotSk.doc;
  const slotExt = addNode(d, { kind: 'extrude', sketch: slotSk.idx, from: -1, height: 16.6 }); d = slotExt.doc;
  const slotted = addNode(d, { kind: 'difference', parent: solid(blk.idx), tool: solid(slotExt.idx) }); d = slotted.doc;
  const pedSk = addNode(d, { kind: 'sketch', profile: 'circle', center: [60, 56], radius: 40 }); d = pedSk.doc;
  const pedExt = addNode(d, { kind: 'extrude', sketch: pedSk.idx, from: 30, height: 12 }); d = pedExt.doc;
  const withPed = addNode(d, { kind: 'union', left: solid(slotted.idx), right: solid(pedExt.idx) }); d = withPed.doc;
  const idxBossSk = addNode(d, { kind: 'sketch', profile: 'circle', center: [99.84, 79], radius: 3.2 }); d = idxBossSk.doc;
  const idxBossExt = addNode(d, { kind: 'extrude', sketch: idxBossSk.idx, from: 30, height: 5 }); d = idxBossExt.doc;
  const withIdxBoss = addNode(d, { kind: 'union', left: solid(withPed.idx), right: solid(idxBossExt.idx) }); d = withIdxBoss.doc;
  const circBossPat = addNode(d, {
    kind: 'circular-feature-pattern',
    parent: solid(withIdxBoss.idx),
    axis: 'z',
    pivot: [60, 56, 0],
    count: 6,
    span: 360,
    full: true,
  }); d = circBossPat.doc;
  const spindleBore = addNode(d, { kind: 'hole', parent: solid(circBossPat.idx), center: [60, 56], radius: 12, depth: 20 }); d = spindleBore.doc;
  const boltHole = addNode(d, { kind: 'hole', parent: solid(spindleBore.idx), center: [106, 56], radius: 2.8, depth: 26 }); d = boltHole.doc;
  const boltHolePat = addNode(d, {
    kind: 'circular-feature-pattern',
    parent: solid(boltHole.idx),
    axis: 'z',
    pivot: [60, 56, 0],
    count: 6,
    span: 360,
    full: true,
  }); d = boltHolePat.doc;

  const sp = makeStudioPart('gantry_carriage', d, 'al6061', '#5e81ac');
  return {
    part: sp,
    doc: sp.doc,
    faces: {
      slotCeiling: `${slotExt.id}.top`,
      slotWallYMin: `${slotExt.id}.side0`,
      deckTop: `${blk.id}.top`,
      pedestalTop: `${pedExt.id}.top`,
      spindleCyl: `${spindleBore.id}.side0`,
      boltHoleCyl: `${boltHole.id}.side0`,
    },
  };
}

/** Part 3: Waist Turret (`al6061`) — Rotary Z-Base Flange + Offset Y-Shoulder Clevis Tower */
function buildTurretPart() {
  let d = emptyDoc();
  d = addNode(d, { kind: 'sketch', profile: 'circle', center: [50, 50], radius: 40 }).doc;
  const disk = addNode(d, { kind: 'extrude', sketch: 0, height: 18 }); d = disk.doc;
  const towerSk = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [28, 30], max: [72, 70] }); d = towerSk.doc;
  const towerExt = addNode(d, { kind: 'extrude', sketch: towerSk.idx, from: 18, height: 74 }); d = towerExt.doc;
  const joined = addNode(d, { kind: 'union', left: solid(disk.idx), right: solid(towerExt.idx) }); d = joined.doc;
  const spindleBore = addNode(d, { kind: 'hole', parent: solid(joined.idx), center: [50, 50], radius: 12, side: 'min', depth: 14 }); d = spindleBore.doc;
  const shoulderBore = addNode(d, { kind: 'hole', parent: solid(spindleBore.idx), center: [50, 68], radius: 10, axis: 'y' }); d = shoulderBore.doc;

  const sp = makeStudioPart('waist_turret', d, 'al6061', '#81a1c1');
  return {
    part: sp,
    doc: sp.doc,
    faces: {
      bottom: `${disk.id}.bottom`,
      spindleCyl: `${spindleBore.id}.side0`,
      shoulderCyl: `${shoulderBore.id}.side0`,
      clevisSideYMax: `${towerExt.id}.side2`,
    },
  };
}

/** Part 4: Structural Upper Arm (`al6061`) — 176 mm center-to-center link + 3-pocket Linear Cut Pattern + 3-boss Raised-Boss Linear Pattern */
function buildUpperArmPart() {
  let d = emptyDoc();
  d = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [44, 28] }).doc;
  const beam = addNode(d, { kind: 'extrude', sketch: 0, height: 220 }); d = beam.doc;
  const winSk = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [10, 6], max: [34, 22] }); d = winSk.doc;
  const winExt = addNode(d, { kind: 'extrude', sketch: winSk.idx, from: 52, height: 24 }); d = winExt.doc;
  const winCut = addNode(d, { kind: 'difference', parent: solid(beam.idx), tool: solid(winExt.idx) }); d = winCut.doc;
  const winPat = addNode(d, {
    kind: 'linear-feature-pattern',
    parent: solid(winCut.idx),
    axis: 'z',
    spacing: 38,
    count: 3,
  }); d = winPat.doc;
  const clipSk = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [44, 9], max: [49, 19] }); d = clipSk.doc;
  const clipExt = addNode(d, { kind: 'extrude', sketch: clipSk.idx, from: 56, height: 12 }); d = clipExt.doc;
  const clipBoss = addNode(d, { kind: 'union', left: solid(winPat.idx), right: solid(clipExt.idx) }); d = clipBoss.doc;
  const clipPat = addNode(d, {
    kind: 'linear-feature-pattern',
    parent: solid(clipBoss.idx),
    axis: 'z',
    spacing: 38,
    count: 3,
  }); d = clipPat.doc;
  const proxBore = addNode(d, { kind: 'hole', parent: solid(clipPat.idx), center: [22, 22], radius: 10, axis: 'y' }); d = proxBore.doc;
  const distBore = addNode(d, { kind: 'hole', parent: solid(proxBore.idx), center: [22, 198], radius: 9, axis: 'y' }); d = distBore.doc;

  const sp = makeStudioPart('upper_arm', d, 'al6061', '#88c0d0');
  return {
    part: sp,
    doc: sp.doc,
    faces: {
      sideYMin: `${beam.id}.side0`,
      sideYMax: `${beam.id}.side2`,
      shoulderCyl: `${proxBore.id}.side0`,
      elbowCyl: `${distBore.id}.side0`,
    },
  };
}

/** Part 5: Forearm Housing & Barrel (`al6061`) — Y-Elbow Pivot to Z-Axial Wrist Roll Bore + 2x2 Raised-Boss Sensor Pad Pattern */
function buildForearmPart() {
  let d = emptyDoc();
  d = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [38, 26] }).doc;
  const body = addNode(d, { kind: 'extrude', sketch: 0, height: 110 }); d = body.doc;
  const barSk = addNode(d, { kind: 'sketch', profile: 'circle', center: [19, 13], radius: 18 }); d = barSk.doc;
  const barExt = addNode(d, { kind: 'extrude', sketch: barSk.idx, from: 110, height: 55 }); d = barExt.doc;
  const joined = addNode(d, { kind: 'union', left: solid(body.idx), right: solid(barExt.idx) }); d = joined.doc;
  const recSk = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [-1, 5], max: [6, 21] }); d = recSk.doc;
  const recExt = addNode(d, { kind: 'extrude', sketch: recSk.idx, from: 44, height: 44 }); d = recExt.doc;
  const recessed = addNode(d, { kind: 'difference', parent: solid(joined.idx), tool: solid(recExt.idx) }); d = recessed.doc;
  const padSk = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [38, 4], max: [42, 10] }); d = padSk.doc;
  const padExt = addNode(d, { kind: 'extrude', sketch: padSk.idx, from: 50, height: 8 }); d = padExt.doc;
  const padBoss = addNode(d, { kind: 'union', left: solid(recessed.idx), right: solid(padExt.idx) }); d = padBoss.doc;
  const padGrid = addNode(d, {
    kind: 'rectangular-feature-pattern',
    parent: solid(padBoss.idx),
    axis: 'y', spacing: 12, count: 2,
    axis2: 'z', spacing2: 24, count2: 2,
  }); d = padGrid.doc;
  const elbowBore = addNode(d, { kind: 'hole', parent: solid(padGrid.idx), center: [19, 19], radius: 9, axis: 'y' }); d = elbowBore.doc;
  const wristRollBore = addNode(d, { kind: 'hole', parent: solid(elbowBore.idx), center: [19, 13], radius: 8, depth: 20 }); d = wristRollBore.doc;

  const sp = makeStudioPart('forearm', d, 'al6061', '#8fbcbb');
  return {
    part: sp,
    doc: sp.doc,
    faces: {
      sideYMin: `${body.id}.side0`,
      sideXMax: `${body.id}.side1`,
      elbowCyl: `${elbowBore.id}.side0`,
      barrelTop: `${barExt.id}.top`,
      wristRollCyl: `${wristRollBore.id}.side0`,
    },
  };
}

/** Part 6: In-Line Wrist Roll Tube (`ti64` Titanium) — Z-Roll Barrel + 6-Hole Collar + Transverse Y-Pitch Yoke */
function buildWristRollPart() {
  let d = emptyDoc();
  d = addNode(d, { kind: 'sketch', profile: 'circle', center: [24, 24], radius: 22 }).doc;
  const collar = addNode(d, { kind: 'extrude', sketch: 0, height: 18 }); d = collar.doc;
  const yokeSk = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [8, 10], max: [40, 38] }); d = yokeSk.doc;
  const yokeExt = addNode(d, { kind: 'extrude', sketch: yokeSk.idx, from: 18, height: 54 }); d = yokeExt.doc;
  const joined = addNode(d, { kind: 'union', left: solid(collar.idx), right: solid(yokeExt.idx) }); d = joined.doc;
  const rollBore = addNode(d, { kind: 'hole', parent: solid(joined.idx), center: [24, 24], radius: 8, side: 'min', depth: 12 }); d = rollBore.doc;
  const rimHole = addNode(d, { kind: 'hole', parent: solid(rollBore.idx), center: [40, 24], radius: 2, side: 'min', depth: 10 }); d = rimHole.doc;
  const rimPat = addNode(d, {
    kind: 'circular-feature-pattern',
    parent: solid(rimHole.idx),
    axis: 'z',
    pivot: [24, 24, 0],
    count: 6,
    span: 360,
    full: true,
  }); d = rimPat.doc;
  const pitchBore = addNode(d, { kind: 'hole', parent: solid(rimPat.idx), center: [24, 56], radius: 7, axis: 'y' }); d = pitchBore.doc;

  const sp = makeStudioPart('wrist_roll', d, 'ti64', '#b48ead');
  return {
    part: sp,
    doc: sp.doc,
    faces: {
      bottom: `${collar.id}.bottom`,
      rollCyl: `${rollBore.id}.side0`,
      yokeSideYMax: `${yokeExt.id}.side2`,
      pitchCyl: `${pitchBore.id}.side0`,
    },
  };
}

/** Part 7: Wrist Pitch Block (`ti64` Titanium) — Transverse Y-Pitch Pivot to Distal Z-Tool Roll Bore */
function buildWristPitchPart() {
  let d = emptyDoc();
  d = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 24] }).doc;
  const blk = addNode(d, { kind: 'extrude', sketch: 0, height: 60 }); d = blk.doc;
  const capSk = addNode(d, { kind: 'sketch', profile: 'circle', center: [15, 12], radius: 15 }); d = capSk.doc;
  const capExt = addNode(d, { kind: 'extrude', sketch: capSk.idx, from: 60, height: 12 }); d = capExt.doc;
  const joined = addNode(d, { kind: 'union', left: solid(blk.idx), right: solid(capExt.idx) }); d = joined.doc;
  const pitchBore = addNode(d, { kind: 'hole', parent: solid(joined.idx), center: [15, 15], radius: 7, axis: 'y' }); d = pitchBore.doc;
  const toolBore = addNode(d, { kind: 'hole', parent: solid(pitchBore.idx), center: [15, 12], radius: 6, depth: 14 }); d = toolBore.doc;

  const sp = makeStudioPart('wrist_pitch', d, 'ti64', '#a3be8c');
  return {
    part: sp,
    doc: sp.doc,
    faces: {
      sideYMin: `${blk.id}.side0`,
      pitchCyl: `${pitchBore.id}.side0`,
      distalTop: `${capExt.id}.top`,
      toolCyl: `${toolBore.id}.side0`,
    },
  };
}

/** Part 8: Tool Flange & Parallel Gripper Palm (`ss304`) — ISO Tool Disk + Prismatic X-Guide Rail */
function buildToolFlangePalmPart() {
  let d = emptyDoc();
  d = addNode(d, { kind: 'sketch', profile: 'circle', center: [32, 32], radius: 26 }).doc;
  const disk = addNode(d, { kind: 'extrude', sketch: 0, height: 14 }); d = disk.doc;
  const railSk = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [2, 22], max: [62, 42] }); d = railSk.doc;
  const railExt = addNode(d, { kind: 'extrude', sketch: railSk.idx, from: 14, height: 12 }); d = railExt.doc;
  const joined = addNode(d, { kind: 'union', left: solid(disk.idx), right: solid(railExt.idx) }); d = joined.doc;
  const shaftBore = addNode(d, { kind: 'hole', parent: solid(joined.idx), center: [32, 32], radius: 6, side: 'min', depth: 10 }); d = shaftBore.doc;

  const sp = makeStudioPart('tool_flange_palm', d, 'ss304', '#d08770');
  return {
    part: sp,
    doc: sp.doc,
    faces: {
      bottom: `${disk.id}.bottom`,
      shaftCyl: `${shaftBore.id}.side0`,
      railTop: `${railExt.id}.top`,
      railSideYMin: `${railExt.id}.side0`,
    },
  };
}

/** Parts 9 & 10: Left & Right Parallel Gripper Jaws (`steel`) — Prismatic Guide Shoe + Finger + Lightening Hole */
function buildGripperJawPart(name: string, isLeft: boolean, color: string) {
  let d = emptyDoc();
  d = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [14, 20] }).doc;
  const shoe = addNode(d, { kind: 'extrude', sketch: 0, height: 12 }); d = shoe.doc;
  const fingerMinX = isLeft ? 4 : 0;
  const fingerMaxX = isLeft ? 14 : 10;
  const finSk = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [fingerMinX, 2], max: [fingerMaxX, 18] }); d = finSk.doc;
  const finExt = addNode(d, { kind: 'extrude', sketch: finSk.idx, from: 12, height: 38 }); d = finExt.doc;
  const joined = addNode(d, { kind: 'union', left: solid(shoe.idx), right: solid(finExt.idx) }); d = joined.doc;
  const pinHole = addNode(d, { kind: 'hole', parent: solid(joined.idx), center: [10, 32], radius: 3, axis: 'x' }); d = pinHole.doc;

  const sp = makeStudioPart(name, d, 'steel', color);
  return {
    part: sp,
    doc: sp.doc,
    faces: {
      bottom: `${shoe.id}.bottom`,
      sideYMin: `${shoe.id}.side0`,
    },
  };
}

/** Part 11: Stereo Vision & Safety LiDAR Pod (`pom`) — Dual Stereo Lens Bores + Laser Emitter Dome Boss */
function buildVisionPodPart() {
  let d = emptyDoc();
  d = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [18, 34] }).doc;
  const box = addNode(d, { kind: 'extrude', sketch: 0, height: 26 }); d = box.doc;
  const lidarSk = addNode(d, { kind: 'sketch', profile: 'circle', center: [9, 17], radius: 6 }); d = lidarSk.doc;
  const lidarExt = addNode(d, { kind: 'extrude', sketch: lidarSk.idx, from: 26, height: 7 }); d = lidarExt.doc;
  const joined = addNode(d, { kind: 'union', left: solid(box.idx), right: solid(lidarExt.idx) }); d = joined.doc;
  const lens1 = addNode(d, { kind: 'hole', parent: solid(joined.idx), center: [9, 13], radius: 3.5, axis: 'x', depth: 6 }); d = lens1.doc;
  const lens2 = addNode(d, { kind: 'hole', parent: solid(lens1.idx), center: [25, 13], radius: 3.5, axis: 'x', depth: 6 }); d = lens2.doc;
  const sp = makeStudioPart('stereo_vision_pod', d, 'pom', '#ebcb8b');
  return { part: sp, doc: sp.doc };
}

/** Part 12: Machined Bed Hold-Down Clamp (`steel`) & Part 13: Socket-Head Turret Bolt (`ss304`) */
function buildBedClampPart() {
  let d = emptyDoc();
  d = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [28, 22] }).doc;
  const base = addNode(d, { kind: 'extrude', sketch: 0, height: 14 }); d = base.doc;
  const lipSk = addNode(d, { kind: 'sketch', profile: 'rectangle', min: [0, 14], max: [28, 28] }); d = lipSk.doc;
  const lipExt = addNode(d, { kind: 'extrude', sketch: lipSk.idx, from: 8, height: 6 }); d = lipExt.doc;
  const joined = addNode(d, { kind: 'union', left: solid(base.idx), right: solid(lipExt.idx) }); d = joined.doc;
  const bore = addNode(d, { kind: 'hole', parent: solid(joined.idx), center: [14, 9], radius: 3.3 }); d = bore.doc;
  const sp = makeStudioPart('bed_clamp', d, 'steel', '#4c566a');
  return { part: sp, doc: sp.doc, bottomFace: `${base.id}.bottom` };
}

function buildSocketBoltPart() {
  let d = emptyDoc();
  d = addNode(d, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 2.4 }).doc;
  const shank = addNode(d, { kind: 'extrude', sketch: 0, height: 10 }); d = shank.doc;
  const headSk = addNode(d, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 4.2 }); d = headSk.doc;
  const headExt = addNode(d, { kind: 'extrude', sketch: headSk.idx, from: 10, height: 4.5 }); d = headExt.doc;
  const joined = addNode(d, { kind: 'union', left: solid(shank.idx), right: solid(headExt.idx) }); d = joined.doc;
  const socket = addNode(d, { kind: 'hole', parent: solid(joined.idx), center: [0, 0], radius: 1.8, depth: 3 }); d = socket.doc;
  const sp = makeStudioPart('m5_socket_bolt', d, 'ss304', '#d8dee9');
  return { part: sp, doc: sp.doc, shankCyl: `${shank.id}.side0`, underHead: `${headExt.id}.bottom` };
}

test('#5070: 9-DOF industrial robot workcell assembly, redundant 7-DOF IK, S-curve RNEA dynamics, and checkAssembly pass', async () => {
  const bed = buildGantryBedPart();
  const carriage = buildCarriagePart();
  const turret = buildTurretPart();
  const upperArm = buildUpperArmPart();
  const forearm = buildForearmPart();
  const wristRoll = buildWristRollPart();
  const wristPitch = buildWristPitchPart();
  const toolFlange = buildToolFlangePalmPart();
  const jawLeft = buildGripperJawPart('gripper_jaw_left', true, '#bf616a');
  const jawRight = buildGripperJawPart('gripper_jaw_right', false, '#d08770');
  const visionPod = buildVisionPodPart();
  const bedClamp = buildBedClampPart();
  const bolt = buildSocketBoltPart();

  const allParts = [bed, carriage, turret, upperArm, forearm, wristRoll, wristPitch, toolFlange, jawLeft, jawRight, visionPod, bedClamp, bolt];
  const totalUniqueFeatureNodes = allParts.reduce((acc, p) => acc + p.doc.nodes.length, 0);
  assert.ok(totalUniqueFeatureNodes >= 110);

  const robotAsm: Assembly = assembly('titan_9dof_robot', bed.part)
    .addPart('carriage', carriage.part, { at: Location.at([140, 44, 24]) })
    .addMate('coincident', { part: 'base', face: bed.faces.railTop }, { part: 'carriage', face: carriage.faces.slotCeiling })
    .addMate('coincident', { part: 'base', face: bed.faces.railSideYMin }, { part: 'carriage', face: carriage.faces.slotWallYMin })
    .addPart('turret', turret.part, { at: Location.at([150, 50, 66]) })
    .addMate('concentric', { part: 'carriage', face: carriage.faces.spindleCyl }, { part: 'turret', face: turret.faces.spindleCyl })
    .addMate('coincident', { part: 'carriage', face: carriage.faces.pedestalTop }, { part: 'turret', face: turret.faces.bottom })
    .addPart('upper_arm', upperArm.part, { at: Location.at([178, 120, 112]) })
    .addMate('concentric', { part: 'turret', face: turret.faces.shoulderCyl }, { part: 'upper_arm', face: upperArm.faces.shoulderCyl })
    .addMate('coincident', { part: 'turret', face: turret.faces.clevisSideYMax }, { part: 'upper_arm', face: upperArm.faces.sideYMin })
    .addPart('forearm', forearm.part, { at: Location.at([181, 148, 291]) })
    .addMate('concentric', { part: 'upper_arm', face: upperArm.faces.elbowCyl }, { part: 'forearm', face: forearm.faces.elbowCyl })
    .addMate('distance', { part: 'upper_arm', face: upperArm.faces.sideYMax }, { part: 'forearm', face: forearm.faces.sideYMin }, { distance: 0.2 })
    .addPart('wrist_roll', wristRoll.part, { at: Location.at([176, 137, 456]) })
    .addMate('concentric', { part: 'forearm', face: forearm.faces.wristRollCyl }, { part: 'wrist_roll', face: wristRoll.faces.rollCyl })
    .addMate('coincident', { part: 'forearm', face: forearm.faces.barrelTop }, { part: 'wrist_roll', face: wristRoll.faces.bottom })
    .addPart('wrist_pitch', wristPitch.part, { at: Location.at([185, 175, 497]) })
    .addMate('concentric', { part: 'wrist_roll', face: wristRoll.faces.pitchCyl }, { part: 'wrist_pitch', face: wristPitch.faces.pitchCyl })
    .addMate('coincident', { part: 'wrist_roll', face: wristRoll.faces.yokeSideYMax }, { part: 'wrist_pitch', face: wristPitch.faces.sideYMin })
    .addPart('tool_flange', toolFlange.part, { at: Location.at([168, 155, 569]) })
    .addMate('concentric', { part: 'wrist_pitch', face: wristPitch.faces.toolCyl }, { part: 'tool_flange', face: toolFlange.faces.shaftCyl })
    .addMate('coincident', { part: 'wrist_pitch', face: wristPitch.faces.distalTop }, { part: 'tool_flange', face: toolFlange.faces.bottom })
    .addPart('jaw_left', jawLeft.part, { at: Location.at([174, 177, 595]) })
    .addMate('coincident', { part: 'tool_flange', face: toolFlange.faces.railTop }, { part: 'jaw_left', face: jawLeft.faces.bottom })
    .addMate('coincident', { part: 'tool_flange', face: toolFlange.faces.railSideYMin }, { part: 'jaw_left', face: jawLeft.faces.sideYMin }, { flip: true })
    .addPart('jaw_right', jawRight.part, { at: Location.at([212, 177, 595]) })
    .addMate('coincident', { part: 'tool_flange', face: toolFlange.faces.railTop }, { part: 'jaw_right', face: jawRight.faces.bottom })
    .addMate('coincident', { part: 'tool_flange', face: toolFlange.faces.railSideYMin }, { part: 'jaw_right', face: jawRight.faces.sideYMin }, { flip: true })
    .addPart('vision_pod', visionPod.part, { at: Location.at([223.5, 144, 345]) })
    .lock('vision_pod', 'forearm')
    .frames({
      tcp: { link: 'tool_flange', at: Location.at([32, 32, 68]), kind: 'tool' },
      wrist_stereo_cam: { link: 'vision_pod', at: Location.at([18, 17, 13]), kind: 'sensor' },
    });

  assert.deepEqual(robotAsm.problems(), []);

  const rawRobot: Robot = robotAsm.robot();
  const discovered = rawRobot.joints();
  const prismaticJoints = discovered.joints.filter(j => j.type === 'prismatic');
  const rotaryJoints = discovered.joints.filter(j => j.type === 'continuous' || j.type === 'revolute');
  const fixedJoints = discovered.joints.filter(j => j.type === 'fixed');
  assert.equal(discovered.joints.length, 10);
  assert.equal(prismaticJoints.length, 3);
  assert.equal(rotaryJoints.length, 6);
  assert.equal(fixedJoints.length, 1);

  const jGantry = discovered.joints.find(j => j.child.includes('p1') || j.key.includes('p1'))!.key;
  const [jWaist, jShoulder, jElbow, jWristRoll, jWristPitch, jToolRoll] = rotaryJoints.map(j => j.key);
  const [jJawL, jJawR] = prismaticJoints.filter(j => j.key !== jGantry).map(j => j.key);

  const limitedRobot = rawRobot.setJoints({
    joints: {
      [jGantry]: { lower: -140, upper: 140, effort: 1200, velocity: 500 },
      [jWaist]: { lower: -180, upper: 180, effort: 180000, velocity: 150 },
      [jShoulder]: { lower: -95, upper: 95, effort: 240000, velocity: 120 },
      [jElbow]: { lower: -135, upper: 135, effort: 140000, velocity: 150 },
      [jWristRoll]: { lower: -180, upper: 180, effort: 60000, velocity: 240 },
      [jWristPitch]: { lower: -120, upper: 120, effort: 60000, velocity: 240 },
      [jToolRoll]: { lower: -360, upper: 360, effort: 35000, velocity: 360 },
      [jJawL]: { lower: -12, upper: 16, effort: 250, velocity: 120 },
      [jJawR]: { lower: -16, upper: 12, effort: 250, velocity: 120 },
    },
  });

  const homePose = limitedRobot.pose({});
  const reachPose = limitedRobot.pose({
    [jGantry]: 80,
    [jWaist]: 35,
    [jShoulder]: 45,
    [jElbow]: 30,
    [jWristRoll]: -25,
    [jWristPitch]: 20,
    [jToolRoll]: 90,
    [jJawL]: 6,
    [jJawR]: -6,
  });
  const homeTcp = homePose.frames!.find(f => f.frame === 'tcp')!;
  const reachTcp = reachPose.frames!.find(f => f.frame === 'tcp')!;
  const reachCam = reachPose.frames!.find(f => f.frame === 'wrist_stereo_cam')!;
  assert.ok(homeTcp && reachTcp && reachCam);
  const tcpShift = Math.hypot(
    reachTcp.position[0] - homeTcp.position[0],
    reachTcp.position[1] - homeTcp.position[1],
    reachTcp.position[2] - homeTcp.position[2],
  );
  assert.ok(tcpShift > 150);

  const inertiaReport = limitedRobot.inertia();
  const totalRobotMassKg = inertiaReport.links.reduce((acc, l) => acc + l.mass, 0) / 1000;
  assert.ok(totalRobotMassKg > 5 && totalRobotMassKg < 250);
  for (const link of inertiaReport.links) {
    assert.ok(link.mass > 0);
    assert.equal(link.issues.length, 0);
    assert.ok(link.principal.moments.every((m: number) => m > 0));
  }

  const gravUpright = limitedRobot.gravity({ [jShoulder]: 0, [jElbow]: 0 });
  const gravHorizontal = limitedRobot.gravity({ [jShoulder]: 85, [jElbow]: 0 });
  assert.ok(Math.abs(gravHorizontal.torques[jGantry]) < 1e-6);
  assert.ok(Math.abs(gravHorizontal.torques[jShoulder]) / 1000 > Math.abs(gravUpright.torques[jShoulder]) / 1000 + 0.5);

  const pickCycle = limitedRobot.path(
    [
      { [jGantry]: 0, [jWaist]: 0, [jShoulder]: 0, [jElbow]: 0, [jWristPitch]: 0, [jJawL]: 0, [jJawR]: 0 },
      { [jGantry]: 60, [jWaist]: 25, [jShoulder]: 30, [jElbow]: 25, [jWristPitch]: -15, [jJawL]: 5, [jJawR]: -5 },
      { [jGantry]: -40, [jWaist]: -30, [jShoulder]: 20, [jElbow]: 35, [jWristPitch]: -10, [jJawL]: 2, [jJawR]: -2 },
    ],
    {
      profile: 's-curve',
      limits: { default: { velocity: 90, acceleration: 220, jerk: 9000 / 10 } },
    },
  );
  assert.deepEqual(pickCycle.problems(), []);
  const cycleDuration = pickCycle.duration();
  assert.ok(cycleDuration > 0.4);
  assert.ok(Number.isFinite(pickCycle.poseAt(cycleDuration * 0.5)[jWaist]));
  for (const seg of pickCycle.check()) {
    assert.equal(seg.clear, true);
  }
  const foldCollision = rawRobot.path([{ [jElbow]: 0 }, { [jElbow]: 175 }]).check();
  assert.equal(foldCollision[0].clear, false);

  const urdfOut = limitedRobot.urdf('titan_9dof_robot');
  const mjcfOut = limitedRobot.mjcf('titan_9dof_robot');
  const sdfOut = limitedRobot.sdf('titan_9dof_robot');
  const usdOut = limitedRobot.usd('titan_9dof_robot');
  assert.ok(urdfOut.urdf.length > 2500);
  assert.deepEqual(urdfOut.check, []);
  assert.ok(urdfOut.files.filter(f => f.path.endsWith('.stl')).length >= 10);
  assert.ok(mjcfOut.mjcf.length > 2000);
  assert.deepEqual(mjcfOut.check, []);
  assert.ok(sdfOut.ok && sdfOut.sdf.length > 2000);
  assert.ok(usdOut.ok && usdOut.usda.length > 1000);

  let workcell = robotAsm
    .addPart('turret_bolt', bolt.part, { at: Location.at([246, 100, 54.4]) })
    .addMate('concentric', { part: 'carriage', face: carriage.faces.boltHoleCyl }, { part: 'turret_bolt', face: bolt.shankCyl })
    .addMate('coincident', { part: 'carriage', face: carriage.faces.deckTop }, { part: 'turret_bolt', face: bolt.underHead })
    .lock('turret_bolt', 'carriage')
    .pattern('turret_bolt', { kind: 'circular', axis: [0, 0, 1], origin: [200, 100, 54.4], count: 6, angle: 60 })
    .addPart('bed_clamp', bedClamp.part, { at: Location.at([50, 4, 24]) })
    .addMate('coincident', { part: 'base', face: bed.faces.bedTop }, { part: 'bed_clamp', face: bedClamp.bottomFace })
    .pattern('bed_clamp', { kind: 'linear', direction: [1, 0, 0], spacing: 100, count: 4 })
    .addPart('workpiece_pallet', part('workpiece_pallet').box({ w: 68, d: 36, h: 14 }).hole(b => b.faces().facing('+z'), { d: 14, x: 34, y: 18 }).material('al6061'), { at: Location.at([310, 26, 24]) })
    .addMate('distance', { part: 'base', face: bed.faces.bedTop }, { part: 'workpiece_pallet', face: b => b.faces().facing('-z') }, { distance: 0 })
    .addMate('coincident', { part: 'base', face: bed.faces.railSideYMin }, { part: 'workpiece_pallet', face: b => b.faces().facing('+y') });

  const boltCopies = workcell.placements().filter(p => p.name.startsWith('turret_bolt'));
  assert.equal(boltCopies.length, 6);
  workcell = workcell.skipOccurrence(boltCopies[3].name);
  assert.equal(workcell.placements().filter(p => p.name.startsWith('turret_bolt')).length, 5);

  workcell = workcell.cut({
    name: 'Clamp dowel pin bore',
    profile: { kind: 'circle', radius: 4 },
    at: [64, 13, 42],
    dir: [0, 0, -1],
    depth: 30,
    parts: ['bed_clamp'],
  });
  assert.equal(workcell.cuts().length, 1);
  const masterClampEv = evaluateDoc(bedClamp.doc, 1);
  assert.ok(masterClampEv.ok);
  const masterClampVolMM3 = Number(massProperties(bedClamp.doc, masterClampEv.bodies)[0].volume);
  const clampOcc0 = workcell.doc.instances!.find(i => i.name === 'bed_clamp')!;
  const clampOcc1 = workcell.doc.instances!.find(i => i.name !== 'bed_clamp' && i.name.startsWith('bed_clamp'))!;
  const cutClampDoc = placedBase(clampOcc0, workcell.doc);
  const uncutClampDoc = placedBase(clampOcc1, workcell.doc);
  const cutClampEv = evaluateDoc(cutClampDoc, 1);
  const uncutClampEv = evaluateDoc(uncutClampDoc, 1);
  assert.ok(cutClampEv.ok && uncutClampEv.ok);
  const cutClampVolMM3 = Number(massProperties(cutClampDoc, cutClampEv.bodies)[0].volume);
  const uncutClampVolMM3 = Number(massProperties(uncutClampDoc, uncutClampEv.bodies)[0].volume);
  assert.ok(Math.abs(uncutClampVolMM3 - masterClampVolMM3) < 1e-3);
  assert.ok(uncutClampVolMM3 - cutClampVolMM3 > 200);

  const bomDataBefore: unknown = await workcell.bom();
  const clampBodyKey = Object.keys(bedClamp.doc.bodies ?? {})[0];
  workcell = workcell.setPartLook('bed_clamp', clampBodyKey, { material: 'ti64', color: '#88c0d0' });
  const bomDataAfter: unknown = await workcell.bom();
  assert.ok(JSON.stringify(bomDataBefore) !== JSON.stringify(bomDataAfter));

  const allPlacedNames = workcell.parts().filter(p => p.id !== 'base').map(p => p.name);
  const stage1 = ['carriage', 'turret'];
  const stage2 = ['upper_arm', 'forearm', 'vision_pod'];
  const stage3 = ['wrist_roll', 'wrist_pitch', 'tool_flange', 'jaw_left', 'jaw_right'];
  const stage4 = allPlacedNames.filter(n => ![...stage1, ...stage2, ...stage3].includes(n));
  workcell = workcell
    .step({ name: 'Stage 1 — Gantry Saddle & Waist Turret', note: 'Mount slider saddle onto X-rail and torque waist bearing.', parts: stage1, explode: 0.25 })
    .step({ name: 'Stage 2 — Articulated Arm & Stereo Vision', note: 'Pin upper arm & forearm clevises and lock vision pod.', parts: stage2, explode: 0.35 })
    .step({ name: 'Stage 3 — 3-Axis Titanium Wrist & Parallel Gripper', note: 'Assemble titanium wrist and dual jaws.', parts: stage3, explode: 0.5 })
    .step({ name: 'Stage 4 — Fastener Ring & Bed Clamps', note: 'Install 5-bolt turret ring, 4 bed clamps, and pallet.', parts: stage4, explode: 0.8 });

  assert.equal(workcell.steps().length, 4);
  const s1State = workcell.stepState(1);
  assert.deepEqual(s1State.installed, stage1);
  assert.deepEqual(s1State.active, stage2);
  assert.deepEqual(s1State.unassigned, []);
  assert.deepEqual(s1State.unresolved, []);

  const meshes0 = workcell.meshes({ explode: 0 });
  const meshes1 = workcell.meshes({ explode: 1.0 });
  assert.equal(meshes0.length, workcell.parts().length);
  const totalTriangles = meshes0.reduce((acc, m) => acc + m.indices.length / 3, 0);
  assert.ok(totalTriangles > 5000);
  const spread = (ms: typeof meshes0) => {
    const centres = ms.map(m => {
      let sx = 0, sy = 0, sz = 0;
      const n = m.positions.length / 3;
      for (let i = 0; i < n; i++) {
        sx += m.positions[i * 3];
        sy += m.positions[i * 3 + 1];
        sz += m.positions[i * 3 + 2];
      }
      return [sx / n, sy / n, sz / n];
    });
    let sumDist = 0;
    for (let i = 1; i < centres.length; i++) {
      sumDist += Math.hypot(centres[i][0] - centres[0][0], centres[i][1] - centres[0][1], centres[i][2] - centres[0][2]);
    }
    return sumDist;
  };
  assert.ok(spread(meshes1) > spread(meshes0) * 1.4);

  const clearanceJson: unknown = await workcell.clearance({ near: 2.0 });
  assert.ok(clearanceJson && typeof clearanceJson === 'object');
  const csvRes: unknown = await workcell.purchaseCsv(true);
  assert.ok(csvRes && typeof csvRes === 'object');

  const palletDistanceMate = workcell.doc.mates!.find(m => m.kind === 'distance' && m.distance === 0)!;
  workcell = workcell
    .inputs({
      pallet_elevation: {
        type: 'number',
        unit: 'mm',
        default: 0,
        min: 0,
        max: 40,
        bindings: [{ to: 'mate', mate: palletDistanceMate.id, field: 'distance' }],
      },
    })
    .variants({
      nominal: { pallet_elevation: 0 },
      elevated_pallet: { pallet_elevation: 18 },
    });
  assert.deepEqual((workcell.doc.variability?.variants ?? []).map((v: { name: string }) => v.name), ['nominal', 'elevated_pallet']);
  const masterPalletZ = workcell.placements().find(p => p.name === 'workpiece_pallet')!.position[2];
  const elevatedWorkcell = workcell.variant({ pallet_elevation: 18 });
  assert.deepEqual(elevatedWorkcell.problems(), []);
  const elevatedPalletZ = elevatedWorkcell.placements().find(p => p.name === 'workpiece_pallet')!.position[2];
  assert.ok(Math.abs(Math.abs(elevatedPalletZ - masterPalletZ) - 18) < 1e-6);

  const gripperSubAsm = assembly('parallel_gripper_subasm', toolFlange.part)
    .addPart('sub_jaw_l', jawLeft.part, { at: Location.at([4, 22, 26]) })
    .addMate('coincident', { part: 'base', face: toolFlange.faces.railTop }, { part: 'sub_jaw_l', face: jawLeft.faces.bottom })
    .addMate('coincident', { part: 'base', face: toolFlange.faces.railSideYMin }, { part: 'sub_jaw_l', face: jawLeft.faces.sideYMin }, { flip: true })
    .addPart('sub_jaw_r', jawRight.part, { at: Location.at([46, 22, 26]) })
    .addMate('coincident', { part: 'base', face: toolFlange.faces.railTop }, { part: 'sub_jaw_r', face: jawRight.faces.bottom })
    .addMate('coincident', { part: 'base', face: toolFlange.faces.railSideYMin }, { part: 'sub_jaw_r', face: jawRight.faces.sideYMin }, { flip: true });
  assert.deepEqual(gripperSubAsm.problems(), []);

  let dualGripperTestDoc: StudioDoc = {
    ...bed.doc,
    instances: [
      { id: 'grip_closed', name: 'Gripper Closed', doc: gripperSubAsm.doc, position: [60, 60, 40], rotation: [0, 0, 0], grounded: true },
      { id: 'grip_open', name: 'Gripper Open', doc: gripperSubAsm.doc, position: [260, 60, 40], rotation: [0, 0, 0], grounded: true },
    ],
  };
  const [subJL, subJR] = instanceJointsOf(dualGripperTestDoc, 'grip_open').joints.map(j => j.key);
  dualGripperTestDoc = setInstanceRigidity(dualGripperTestDoc, { part: 'grip_open', rigidity: 'flexible' }).doc;
  dualGripperTestDoc = setInstanceJoints(dualGripperTestDoc, { part: 'grip_open', joints: { [subJL]: -8, [subJR]: 8 } }).doc;
  const closedPosed = bodyDocOf(dualGripperTestDoc.instances![0]);
  const openPosed = bodyDocOf(dualGripperTestDoc.instances![1]);
  const closedGap = Math.abs(closedPosed.instances![1].position[0] - closedPosed.instances![0].position[0]);
  const openGap = Math.abs(openPosed.instances![1].position[0] - openPosed.instances![0].position[0]);
  assert.ok(Math.abs((openGap - closedGap) - 16) < 1e-6);

  const editedBedDoc: StudioDoc = {
    ...bed.doc,
    nodes: bed.doc.nodes.map((n, idx) =>
      idx === 1 && n.kind === 'extrude'
        ? { ...n, height: 28 }
        : n.kind === 'extrude' && n.from === 24
          ? { ...n, from: 28 }
          : n,
    ),
  };
  const rebuiltAfterResize = solveDoc({ ...workcell.doc, nodes: editedBedDoc.nodes });
  assert.deepEqual(rebuiltAfterResize.problems, []);
  const oldCarriageZ = workcell.placements().find(p => p.name === 'carriage')!.position[2];
  const newCarriageZ = rebuiltAfterResize.doc.instances!.find(i => i.name === 'carriage')!.position[2];
  assert.ok(Math.abs((newCarriageZ - oldCarriageZ) - 4) < 1e-6);

  const flattened = flattenAssembly(workcell.doc);
  const flatEv = evaluateDoc(flattened, 1);
  assert.equal(flatEv.ok, true);
  assert.equal(flatEv.bodies.length, workcell.parts().length);

  // Redundant 7-DOF Inverse Kinematics + 9x9 Mass Matrix + S-Curve RNEA Dynamic Torque Verification
  const tree = treeOf(limitedRobot.doc);
  const flangeId = robotAsm.doc.instances!.find(i => i.name === 'tool_flange')!.id;
  assert.equal(unknownsOf(pathTo(tree, flangeId)).length, 7);

  const deg = (d: number) => (d * Math.PI) / 180;
  const angleBetween = (A: readonly number[] | Float64Array, B: readonly number[] | Float64Array) => {
    let tr = 0;
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) tr += A[i * 3 + j] * B[i * 3 + j];
    return Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2)));
  };

  const ikScenarios: { name: string; mode: 'pose' | 'position'; qGoal: Record<string, number> }[] = [
    { name: 'Pick_Station_PlusXY', mode: 'pose', qGoal: { [jGantry]: 75, [jWaist]: deg(32), [jShoulder]: deg(42), [jElbow]: deg(28), [jWristRoll]: deg(-20), [jWristPitch]: deg(18), [jToolRoll]: deg(60) } },
    { name: 'Drop_Station_MinusXY', mode: 'pose', qGoal: { [jGantry]: -65, [jWaist]: deg(-40), [jShoulder]: deg(35), [jElbow]: deg(38), [jWristRoll]: deg(30), [jWristPitch]: deg(-22), [jToolRoll]: deg(-45) } },
    { name: 'Pallet_Low_Reach', mode: 'pose', qGoal: { [jGantry]: 110, [jWaist]: deg(-22), [jShoulder]: deg(62), [jElbow]: deg(24), [jWristRoll]: deg(15), [jWristPitch]: deg(-35), [jToolRoll]: deg(80) } },
    { name: 'Overhead_Inspection', mode: 'pose', qGoal: { [jGantry]: -20, [jWaist]: deg(55), [jShoulder]: deg(-25), [jElbow]: deg(45), [jWristRoll]: deg(-40), [jWristPitch]: deg(25), [jToolRoll]: deg(120) } },
    { name: 'Fixture_3D_Position_Only', mode: 'position', qGoal: { [jGantry]: 95, [jWaist]: deg(48), [jShoulder]: deg(50), [jElbow]: deg(32), [jWristRoll]: deg(-15), [jWristPitch]: deg(12), [jToolRoll]: deg(30) } },
  ];

  const probe = toolProbe(tree, flangeId, [32, 32, 68]);
  const probePt = new Float64Array(3);
  for (const sc of ikScenarios) {
    const fkWant = forwardKinematics(tree, sc.qGoal);
    const tcpWant = framePoses(tree, fkWant.motions).get('tcp')!;
    const ikRes = solveIk(tree, frameTarget(tree, 'tcp', { R: Float64Array.from(tcpWant.R), t: Float64Array.from(tcpWant.o) }, sc.mode));
    assert.equal(ikRes.reached, true);
    const fkGot = forwardKinematics(tree, ikRes.q);
    const tcpGot = framePoses(tree, fkGot.motions).get('tcp')!;
    const posErrMM = Math.hypot(tcpGot.o[0] - tcpWant.o[0], tcpGot.o[1] - tcpWant.o[1], tcpGot.o[2] - tcpWant.o[2]);
    assert.ok(posErrMM <= IK_POSITION_TOL_M * 1000);
    if (sc.mode === 'pose') assert.ok(angleBetween(tcpGot.R, tcpWant.R) <= IK_ANGLE_TOL_RAD);
    const cond = jacobianConditioning(tree, flangeId, ikRes.q, [32, 32, 68], sc.mode);
    assert.ok(cond.sigmaMax > 0 && probeAt(probe, ikRes.q, probePt) > 0);
  }
  assert.equal(
    solveIk(tree, frameTarget(tree, 'tcp', { R: Float64Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1]), t: Float64Array.from([5000, 5000, 5000]) })).reached,
    false,
  );

  const rView = viewOf(limitedRobot.doc);
  const solvedRobotDoc = solveDoc(limitedRobot.doc).doc;
  const partLookup = (id: string) => {
    if (id === 'base') return { doc: solvedRobotDoc, bodies: rView.bodies, position: [0, 0, 0], rotation: [0, 0, 0] };
    const inst = solvedRobotDoc.instances?.find(x => x.id === id);
    if (!inst) return null;
    return { doc: inst.doc, bodies: rView.parts.get(id) ?? [], position: inst.position, rotation: inst.rotation };
  };
  const bodiesMap = linkBodies(tree, partLookup);
  const massesMap = linkMasses(tree, partLookup);

  const qTest = { [jGantry]: 50, [jWaist]: deg(30), [jShoulder]: deg(55), [jElbow]: deg(35), [jWristRoll]: deg(-25), [jWristPitch]: deg(20), [jToolRoll]: deg(45), [jJawL]: 6, [jJawR]: -6 };
  const mm = massMatrix(tree, bodiesMap, qTest);
  assert.equal(mm.keys.length, 9);
  for (let i = 0; i < 9; i++) {
    assert.ok(mm.M[i][i] > 0);
    for (let j = i + 1; j < 9; j++) assert.ok(Math.abs(mm.M[i][j] - mm.M[j][i]) < 1e-8);
  }
  const zeroRates = Object.fromEntries(coordinates(tree).map(k => [k, 0]));
  const rneaStatic = rnea(tree, bodiesMap, qTest, zeroRates, zeroRates);
  const gravStatic = gravityTorques(tree, massesMap, qTest);
  for (const k of coordinates(tree)) assert.ok(Math.abs(rneaStatic[k] - gravStatic.torques[k]) < 1e-6);

  const qStart = Object.fromEntries(coordinates(tree).map(k => [k, 0]));
  const qEnd = { [jGantry]: 120, [jWaist]: deg(65), [jShoulder]: deg(80), [jElbow]: deg(50), [jWristRoll]: deg(-45), [jWristPitch]: deg(35), [jToolRoll]: deg(90), [jJawL]: 8, [jJawR]: -8 };
  const dynLimits = (key: string) => {
    const j = tree.joints.find(x => x.key === key)!;
    return j.type === 'prismatic' ? { velocity: 450, acceleration: 1800, jerk: 9000 } : { velocity: deg(150), acceleration: deg(600), jerk: deg(3600) };
  };
  const dynReport = moveTorques(tree, bodiesMap, qStart, qEnd, 's-curve', dynLimits);
  assert.ok(dynReport.duration > 0.3 && dynReport.duration < 5);
  assert.ok(dynReport.joints[jGantry].peak > 5);
  const staticEnd = gravityTorques(tree, massesMap, qEnd);
  assert.ok(dynReport.joints[jShoulder].peak > Math.abs(staticEnd.torques[jShoulder]));
  for (const k of coordinates(tree)) {
    const jr = dynReport.joints[k];
    assert.ok(jr.peak > 0 && jr.rms > 0 && jr.rms <= jr.peak + 1e-9);
  }

  const mot = moveMotion(tree, qStart, qEnd, 's-curve', dynLimits);
  const prof = mot.profile!;
  for (let idx = 0; idx <= 6; idx++) {
    const t = (prof.duration * idx) / 6;
    const seg = prof.segments.find((sg, sIdx) => t <= sg.t1 + 1e-12 || sIdx === prof.segments.length - 1)!;
    const st = moveState(mot, seg, Math.min(Math.max(t, seg.t0), seg.t1));
    const tau = rnea(tree, bodiesMap, st.q, st.qd, st.qdd);
    assert.ok(Number.isFinite(tau[jShoulder]));
  }

  const evalPart = async (d: StudioDoc) => evaluatePart(d, 1);
  const wholeCheck = await checkAssembly(workcell.doc, evalPart, { requireComplete: true });
  assert.equal(wholeCheck.verdict, 'pass', JSON.stringify(wholeCheck.findings));
  assert.equal(wholeCheck.findings.filter(f => f.code === 'PARTS_MEET' || f.code === 'PARTS_TOUCH').length, 0);

  const bView = await bomView(workcell.doc, evalPart);
  const derivedBom = deriveBom(bView);
  assert.deepEqual(checkBom(bView, derivedBom), []);
  assert.ok(Math.abs(wholeCheck.mass - derivedBom.totalMass) < 1e-2);

  const zipBytes = encodeStudioFile(workcell.doc);
  const reopened = await readStudioFile(zipBytes);
  assert.ok('doc' in reopened);
  assert.equal(reopened.doc.instances?.length, workcell.doc.instances?.length);
  assert.equal(reopened.doc.mates?.length, workcell.doc.mates?.length);
});
