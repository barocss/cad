// Mechanical COTS parts, hardware, sew, and edge-blend lowering + featureOf entry.
import { followsRotatedPivotStock } from './pivotStock';
import type { CadPartFeature } from '@barocss/cad';
import { bevelSpiral, unwrapTransformNodeIndex } from '../doc/graph';
import { type Dim, type ModelNode } from '../doc/types';
import { refusal } from './refusal';
import { current, driveRows, id, ref, expectOf, beltFeature, helixOf, pressureAngleOf, setCurrentNodes } from './partConversionState';
import { lowerModelingFeature } from './partFeatureModeling';
import { lowerSheetAndFrameFeature } from './partFeatureSheetAndFrame';

export function featureOf(node: ModelNode, index: number, nodes?: readonly ModelNode[]): CadPartFeature {
  if (Object.prototype.hasOwnProperty.call(node, 'routeBundleMember')) throw refusal('BAD_REFERENCE', 'Route bundle: linked sweep nodes require document validation before kernel conversion.');
  if (nodes) setCurrentNodes(nodes);
  const at = { id: id(index) };
  const modeled = lowerModelingFeature(node, index, at);
  if (modeled !== undefined) return modeled;
  const sheetOrFrame = lowerSheetAndFrameFeature(node, index, at);
  if (sheetOrFrame !== undefined) return sheetOrFrame;
  switch (node.kind) {
    case 'shaft': {
      // (R12c.3a, D156: a shaft on its own axis.)
      return { ...at, kind: 'shaft', steps: node.steps.map(s => ({ diameter: s.diameter, length: s.length, ...(s.fillet ? { fillet: s.fillet } : {}), ...(s.undercut ? { undercut: s.undercut } : {}), ...(s.grooves?.length ? { grooves: s.grooves } : {}), ...(s.keyseats?.length ? { keyseats: s.keyseats } : {}) })),
        ...(node.chamfers ? { chamfers: node.chamfers } : {}), ...(node.holes?.length ? { holes: node.holes } : {}), center: node.center, ...(node.from ? { from: node.from } : {}), ...(node.rotation ? { rotation: node.rotation } : {}), generator: node.generator };
    }
    case 'sprocket': case 'pulley': case 'coupling': case 'belt': {
      // (R12c.6b, D161: the drive row inline; a belt's path from its wheels' pitch circles and centres.)
      const row = driveRows.get(node.row);
      if (!row) throw refusal('DRIVE_ROW_UNKNOWN', `a ${node.kind} names the drive row "${node.row}", which the document's drive rows do not hold (rows: ${[...driveRows.keys()].join(', ') || 'none'})`);
      if (node.kind === 'belt') return { ...at, ...beltFeature(node, row) } as unknown as CadPartFeature;
      const place = { center: node.center, ...(node.from ? { from: node.from } : {}), ...(node.rotation ? { rotation: node.rotation } : {}) };
      if (node.kind === 'coupling') return { ...at, kind: 'coupling', row, ...place, generator: node.generator };
      if (node.kind === 'sprocket') return { ...at, kind: 'sprocket', row, teeth: node.teeth, tip: node.tip, width: node.width, ...(node.seat ? { seat: node.seat } : {}), ...(node.bore ? { bore: node.bore } : {}), ...place, generator: node.generator };
      return { ...at, kind: 'pulley', row, ...(node.teeth !== undefined ? { teeth: node.teeth } : {}), ...(node.diameter !== undefined ? { diameter: node.diameter } : {}), ...(node.grooves !== undefined ? { grooves: node.grooves } : {}), ...(node.width !== undefined ? { width: node.width } : {}), ...(node.crown ? { crown: node.crown } : {}), ...(node.bore ? { bore: node.bore } : {}), ...place, generator: node.generator };
    }
    case 'pipe-flange': return {
      ...at,
      kind: 'pipe-flange',
      ...(node.style !== undefined ? { style: node.style } : {}),
      outerDiameter: structuredClone(node.outerDiameter),
      flangeThickness: structuredClone(node.flangeThickness),
      ...(node.boreDiameter !== undefined ? { boreDiameter: structuredClone(node.boreDiameter) } : {}),
      boltCircleDiameter: structuredClone(node.boltCircleDiameter),
      ...(node.boltCount !== undefined ? { boltCount: node.boltCount } : {}),
      boltHoleDiameter: structuredClone(node.boltHoleDiameter),
      ...(node.raisedFaceDiameter !== undefined ? { raisedFaceDiameter: structuredClone(node.raisedFaceDiameter) } : {}),
      ...(node.raisedFaceHeight !== undefined ? { raisedFaceHeight: structuredClone(node.raisedFaceHeight) } : {}),
      ...(node.hubDiameter !== undefined ? { hubDiameter: structuredClone(node.hubDiameter) } : {}),
      ...(node.hubHeight !== undefined ? { hubHeight: structuredClone(node.hubHeight) } : {}),
      ...(node.neckDiameter !== undefined ? { neckDiameter: structuredClone(node.neckDiameter) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'lobed-knob': return {
      ...at,
      kind: 'lobed-knob',
      outerDiameter: structuredClone(node.outerDiameter),
      gripHeight: structuredClone(node.gripHeight),
      ...(node.lobeCount !== undefined ? { lobeCount: node.lobeCount } : {}),
      ...(node.scallopRadius !== undefined ? { scallopRadius: structuredClone(node.scallopRadius) } : {}),
      ...(node.scallopDepth !== undefined ? { scallopDepth: structuredClone(node.scallopDepth) } : {}),
      ...(node.hubDiameter !== undefined ? { hubDiameter: structuredClone(node.hubDiameter) } : {}),
      ...(node.hubHeight !== undefined ? { hubHeight: structuredClone(node.hubHeight) } : {}),
      ...(node.boreDiameter !== undefined ? { boreDiameter: structuredClone(node.boreDiameter) } : {}),
      ...(node.boreDepth !== undefined ? { boreDepth: structuredClone(node.boreDepth) } : {}),
      ...(node.pocketSide !== undefined ? { pocketSide: node.pocketSide } : {}),
      ...(node.hexAcrossFlats !== undefined ? { hexAcrossFlats: structuredClone(node.hexAcrossFlats) } : {}),
      ...(node.hexDepth !== undefined ? { hexDepth: structuredClone(node.hexDepth) } : {}),
      ...(node.topChamfer !== undefined ? { topChamfer: structuredClone(node.topChamfer) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'ratchet-wheel': return {
      ...at,
      kind: 'ratchet-wheel',
      outerDiameter: structuredClone(node.outerDiameter),
      ...(node.toothCount !== undefined ? { toothCount: node.toothCount } : {}),
      toothDepth: structuredClone(node.toothDepth),
      thickness: structuredClone(node.thickness),
      ...(node.tipLand !== undefined ? { tipLand: structuredClone(node.tipLand) } : {}),
      ...(node.rakeAngle !== undefined ? { rakeAngle: node.rakeAngle } : {}),
      ...(node.hand !== undefined ? { hand: node.hand } : {}),
      ...(node.hubDiameter !== undefined ? { hubDiameter: structuredClone(node.hubDiameter) } : {}),
      ...(node.hubHeight !== undefined ? { hubHeight: structuredClone(node.hubHeight) } : {}),
      ...(node.boreDiameter !== undefined ? { boreDiameter: structuredClone(node.boreDiameter) } : {}),
      ...(node.keywayWidth !== undefined ? { keywayWidth: structuredClone(node.keywayWidth) } : {}),
      ...(node.keywayDepth !== undefined ? { keywayDepth: structuredClone(node.keywayDepth) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'geneva-wheel': return {
      ...at,
      kind: 'geneva-wheel',
      slotCount: node.slotCount,
      centerDistance: structuredClone(node.centerDistance),
      pinDiameter: structuredClone(node.pinDiameter),
      ...(node.slotClearance !== undefined ? { slotClearance: structuredClone(node.slotClearance) } : {}),
      thickness: structuredClone(node.thickness),
      ...(node.lockingRadius !== undefined ? { lockingRadius: structuredClone(node.lockingRadius) } : {}),
      ...(node.hubDiameter !== undefined ? { hubDiameter: structuredClone(node.hubDiameter) } : {}),
      ...(node.hubHeight !== undefined ? { hubHeight: structuredClone(node.hubHeight) } : {}),
      ...(node.boreDiameter !== undefined ? { boreDiameter: structuredClone(node.boreDiameter) } : {}),
      ...(node.keywayWidth !== undefined ? { keywayWidth: structuredClone(node.keywayWidth) } : {}),
      ...(node.keywayDepth !== undefined ? { keywayDepth: structuredClone(node.keywayDepth) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'handwheel': return {
      ...at,
      kind: 'handwheel',
      outerDiameter: structuredClone(node.outerDiameter),
      ...(node.rimDiameter !== undefined ? { rimDiameter: structuredClone(node.rimDiameter) } : {}),
      ...(node.spokeCount !== undefined ? { spokeCount: node.spokeCount } : {}),
      ...(node.spokeWidth !== undefined ? { spokeWidth: structuredClone(node.spokeWidth) } : {}),
      ...(node.spokeThickness !== undefined ? { spokeThickness: structuredClone(node.spokeThickness) } : {}),
      ...(node.hubDiameter !== undefined ? { hubDiameter: structuredClone(node.hubDiameter) } : {}),
      ...(node.hubHeight !== undefined ? { hubHeight: structuredClone(node.hubHeight) } : {}),
      ...(node.boreDiameter !== undefined ? { boreDiameter: structuredClone(node.boreDiameter) } : {}),
      ...(node.keywayWidth !== undefined ? { keywayWidth: structuredClone(node.keywayWidth) } : {}),
      ...(node.keywayDepth !== undefined ? { keywayDepth: structuredClone(node.keywayDepth) } : {}),
      ...(node.handleHeight !== undefined ? { handleHeight: structuredClone(node.handleHeight) } : {}),
      ...(node.handleDiameter !== undefined ? { handleDiameter: structuredClone(node.handleDiameter) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };    case 'eye-bolt': return {
      ...at,
      kind: 'eye-bolt',
      ...(node.style !== undefined ? { style: node.style } : {}),
      eyeInnerDiameter: structuredClone(node.eyeInnerDiameter),
      ringDiameter: structuredClone(node.ringDiameter),
      shoulderDiameter: structuredClone(node.shoulderDiameter),
      shoulderHeight: structuredClone(node.shoulderHeight),
      ...(node.shankDiameter !== undefined ? { shankDiameter: structuredClone(node.shankDiameter) } : {}),
      ...(node.shankLength !== undefined ? { shankLength: structuredClone(node.shankLength) } : {}),
      ...(node.boreDiameter !== undefined ? { boreDiameter: structuredClone(node.boreDiameter) } : {}),
      ...(node.boreDepth !== undefined ? { boreDepth: structuredClone(node.boreDepth) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };    case 'shaft-collar': return {
      ...at,
      kind: 'shaft-collar',
      ...(node.style !== undefined ? { style: node.style } : {}),
      boreDiameter: structuredClone(node.boreDiameter),
      outerDiameter: structuredClone(node.outerDiameter),
      width: structuredClone(node.width),
      ...(node.chamfer !== undefined ? { chamfer: structuredClone(node.chamfer) } : {}),
      ...(node.screwDiameter !== undefined ? { screwDiameter: structuredClone(node.screwDiameter) } : {}),
      ...(node.screwCount !== undefined ? { screwCount: node.screwCount } : {}),
      ...(node.slitWidth !== undefined ? { slitWidth: structuredClone(node.slitWidth) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'bellcrank': return {
      ...at,
      kind: 'bellcrank',
      ...(node.armAngle !== undefined ? { armAngle: node.armAngle } : {}),
      arm1Length: structuredClone(node.arm1Length),
      arm2Length: structuredClone(node.arm2Length),
      thickness: structuredClone(node.thickness),
      ...(node.pivotOuterDiameter !== undefined ? { pivotOuterDiameter: structuredClone(node.pivotOuterDiameter) } : {}),
      ...(node.pivotBoreDiameter !== undefined ? { pivotBoreDiameter: structuredClone(node.pivotBoreDiameter) } : {}),
      ...(node.endOuterDiameter !== undefined ? { endOuterDiameter: structuredClone(node.endOuterDiameter) } : {}),
      ...(node.endBoreDiameter !== undefined ? { endBoreDiameter: structuredClone(node.endBoreDiameter) } : {}),
      ...(node.hubHeight !== undefined ? { hubHeight: structuredClone(node.hubHeight) } : {}),
      ...(node.slotLength !== undefined ? { slotLength: structuredClone(node.slotLength) } : {}),
      ...(node.slotWidth !== undefined ? { slotWidth: structuredClone(node.slotWidth) } : {}),
      ...(node.keywayWidth !== undefined ? { keywayWidth: structuredClone(node.keywayWidth) } : {}),
      ...(node.keywayDepth !== undefined ? { keywayDepth: structuredClone(node.keywayDepth) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'clevis-fork': return {
      ...at,
      kind: 'clevis-fork',
      forkLength: structuredClone(node.forkLength),
      forkWidth: structuredClone(node.forkWidth),
      forkHeight: structuredClone(node.forkHeight),
      slotWidth: structuredClone(node.slotWidth),
      slotDepth: structuredClone(node.slotDepth),
      ...(node.pinBoreDiameter !== undefined ? { pinBoreDiameter: structuredClone(node.pinBoreDiameter) } : {}),
      ...(node.shankDiameter !== undefined ? { shankDiameter: structuredClone(node.shankDiameter) } : {}),
      ...(node.shankLength !== undefined ? { shankLength: structuredClone(node.shankLength) } : {}),
      ...(node.rodBoreDiameter !== undefined ? { rodBoreDiameter: structuredClone(node.rodBoreDiameter) } : {}),
      ...(node.rodBoreDepth !== undefined ? { rodBoreDepth: structuredClone(node.rodBoreDepth) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'turnbuckle': return {
      ...at,
      kind: 'turnbuckle',
      ...(node.style !== undefined ? { style: node.style } : {}),
      bodyLength: structuredClone(node.bodyLength),
      bodyWidth: structuredClone(node.bodyWidth),
      ...(node.bodyHeight !== undefined ? { bodyHeight: structuredClone(node.bodyHeight) } : {}),
      ...(node.windowLength !== undefined ? { windowLength: structuredClone(node.windowLength) } : {}),
      ...(node.windowWidth !== undefined ? { windowWidth: structuredClone(node.windowWidth) } : {}),
      ...(node.bossDiameter !== undefined ? { bossDiameter: structuredClone(node.bossDiameter) } : {}),
      ...(node.bossLength !== undefined ? { bossLength: structuredClone(node.bossLength) } : {}),
      ...(node.boreDiameter !== undefined ? { boreDiameter: structuredClone(node.boreDiameter) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'jaw-coupling': return {
      ...at,
      kind: 'jaw-coupling',
      outerDiameter: structuredClone(node.outerDiameter),
      hubLength: structuredClone(node.hubLength),
      jawHeight: structuredClone(node.jawHeight),
      ...(node.jawCount !== undefined ? { jawCount: node.jawCount } : {}),
      ...(node.jawInnerDiameter !== undefined ? { jawInnerDiameter: structuredClone(node.jawInnerDiameter) } : {}),
      ...(node.jawFillRatio !== undefined ? { jawFillRatio: node.jawFillRatio } : {}),
      ...(node.boreDiameter !== undefined ? { boreDiameter: structuredClone(node.boreDiameter) } : {}),
      ...(node.keywayWidth !== undefined ? { keywayWidth: structuredClone(node.keywayWidth) } : {}),
      ...(node.keywayDepth !== undefined ? { keywayDepth: structuredClone(node.keywayDepth) } : {}),
      ...(node.setScrewDiameter !== undefined ? { setScrewDiameter: structuredClone(node.setScrewDiameter) } : {}),
      ...(node.center !== undefined ? { center: node.center } : {}),
      ...(node.from !== undefined ? { from: node.from } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'pillow-block': return {
      ...at,
      kind: 'pillow-block',
      boreDiameter: structuredClone(node.boreDiameter),
      housingOuterDiameter: structuredClone(node.housingOuterDiameter),
      centerHeight: structuredClone(node.centerHeight),
      housingWidth: structuredClone(node.housingWidth),
      baseLength: structuredClone(node.baseLength),
      baseWidth: structuredClone(node.baseWidth),
      baseThickness: structuredClone(node.baseThickness),
      ...(node.boltSpacing !== undefined ? { boltSpacing: structuredClone(node.boltSpacing) } : {}),
      ...(node.boltHoleDiameter !== undefined ? { boltHoleDiameter: structuredClone(node.boltHoleDiameter) } : {}),
      ...(node.boltSlotLength !== undefined ? { boltSlotLength: structuredClone(node.boltSlotLength) } : {}),
      ...(node.greaseBossHeight !== undefined ? { greaseBossHeight: structuredClone(node.greaseBossHeight) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'frame-corner-bracket': return {
      ...at,
      kind: 'frame-corner-bracket',
      ...(node.gussetStyle !== undefined ? { gussetStyle: node.gussetStyle } : {}),
      legLength: structuredClone(node.legLength),
      legHeight: structuredClone(node.legHeight),
      width: structuredClone(node.width),
      wallThickness: structuredClone(node.wallThickness),
      ...(node.gussetThickness !== undefined ? { gussetThickness: structuredClone(node.gussetThickness) } : {}),
      ...(node.boltDiameter !== undefined ? { boltDiameter: structuredClone(node.boltDiameter) } : {}),
      ...(node.slotLength !== undefined ? { slotLength: structuredClone(node.slotLength) } : {}),
      ...(node.holesPerLeg !== undefined ? { holesPerLeg: node.holesPerLeg } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'wing-nut': return {
      ...at,
      kind: 'wing-nut',
      ...(node.boreDiameter !== undefined ? { boreDiameter: structuredClone(node.boreDiameter) } : {}),
      ...(node.boreDepth !== undefined ? { boreDepth: structuredClone(node.boreDepth) } : {}),
      hubDiameter: structuredClone(node.hubDiameter),
      hubHeight: structuredClone(node.hubHeight),
      ...(node.flangeDiameter !== undefined ? { flangeDiameter: structuredClone(node.flangeDiameter) } : {}),
      ...(node.flangeHeight !== undefined ? { flangeHeight: structuredClone(node.flangeHeight) } : {}),
      wingSpan: structuredClone(node.wingSpan),
      wingHeight: structuredClone(node.wingHeight),
      wingThickness: structuredClone(node.wingThickness),
      ...(node.wingTipRadius !== undefined ? { wingTipRadius: structuredClone(node.wingTipRadius) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'rod-end': return {
      ...at,
      kind: 'rod-end',
      ...(node.shankStyle !== undefined ? { shankStyle: node.shankStyle } : {}),
      boreDiameter: structuredClone(node.boreDiameter),
      ballWidth: structuredClone(node.ballWidth),
      headDiameter: structuredClone(node.headDiameter),
      headThickness: structuredClone(node.headThickness),
      centerToEnd: structuredClone(node.centerToEnd),
      shankDiameter: structuredClone(node.shankDiameter),
      ...(node.shankBoreDiameter !== undefined ? { shankBoreDiameter: structuredClone(node.shankBoreDiameter) } : {}),
      ...(node.shankBoreDepth !== undefined ? { shankBoreDepth: structuredClone(node.shankBoreDepth) } : {}),
      ...(node.wrenchFlat !== undefined ? { wrenchFlat: structuredClone(node.wrenchFlat) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };

    case 't-slot-nut': return {
      ...at,
      kind: 't-slot-nut',
      ...(node.style !== undefined ? { style: node.style } : {}),
      flangeWidth: structuredClone(node.flangeWidth),
      flangeThickness: structuredClone(node.flangeThickness),
      neckWidth: structuredClone(node.neckWidth),
      neckHeight: structuredClone(node.neckHeight),
      length: structuredClone(node.length),
      ...(node.boreDiameter !== undefined ? { boreDiameter: structuredClone(node.boreDiameter) } : {}),
      ...(node.boreDepth !== undefined ? { boreDepth: structuredClone(node.boreDepth) } : {}),
      ...(node.neckBevel !== undefined ? { neckBevel: structuredClone(node.neckBevel) } : {}),
      ...(node.center ? { center: [structuredClone(node.center[0]), structuredClone(node.center[1])] as [Dim, Dim] } : {}),
      ...(node.from !== undefined ? { from: structuredClone(node.from) } : {}),
      ...(node.rotation !== undefined ? { rotation: node.rotation } : {}),
    };
    case 'cam': {
      // (R12c.6a, D160: a disc cam on its own axis.)
      return { ...at, kind: 'cam', follower: node.follower, ...(node.motion ? { motion: node.motion } : {}), base: node.base, ...(node.roller !== undefined ? { roller: node.roller } : {}), ...(node.offset ? { offset: node.offset } : {}),
        ...(node.pivotDistance !== undefined ? { pivotDistance: node.pivotDistance } : {}), ...(node.armLength !== undefined ? { armLength: node.armLength } : {}), ...(node.faceOffset !== undefined ? { faceOffset: node.faceOffset } : {}),
        segments: node.segments, thickness: node.thickness, ...(node.bore ? { bore: node.bore } : {}), ...(node.pressureAngleLimit !== undefined ? { pressureAngleLimit: node.pressureAngleLimit } : {}),
        center: node.center, ...(node.from ? { from: node.from } : {}), ...(node.rotation ? { rotation: node.rotation } : {}), generator: node.generator };
    }
    case 'spring': {
      // (R12c.1a, D153: a compression spring on its own axis.)
      return { ...at, kind: 'spring', wire: node.wire, diameter: node.diameter, activeCoils: node.activeCoils, ...(node.pitch !== undefined ? { pitch: node.pitch } : {}), ...(node.freeLength !== undefined ? { freeLength: node.freeLength } : {}), hand: node.hand, ...(node.type ? { type: node.type } : { ends: node.ends ?? 'closed-ground' }),
        ...(node.hooks ? { hooks: node.hooks } : {}), ...(node.initialTension ? { initialTension: node.initialTension } : {}), ...(node.legLengths ? { legLengths: node.legLengths } : {}), ...(node.moment ? { moment: node.moment } : {}),
        ...(node.youngsModulus !== undefined ? { youngsModulus: node.youngsModulus, ...(node.youngsModulusEstimate ? { youngsModulusEstimate: true } : {}) } : {}),
        ...(node.shearModulus !== undefined ? { shearModulus: node.shearModulus, ...(node.shearModulusEstimate ? { shearModulusEstimate: true } : {}) } : {}), ...(node.load ? { load: node.load } : {}), center: node.center, ...(node.from ? { from: node.from } : {}), ...(node.rotation ? { rotation: node.rotation } : {}), generator: node.generator };
    }
    case 'worm': {
      // (R12b.5, D136: meshing takes axial module, diameter and hand from the wheel; standalone passes them directly.)
      const own = node.mesh
        ? { mesh: { gear: id(node.mesh.gear), ...(node.mesh.direction ? { direction: node.mesh.direction } : {}), ...(node.mesh.phase ? { phase: node.mesh.phase } : {}) } }
        : {
            ...(node.module !== undefined ? { axialModule: node.module } : {}),
            ...(node.diameter !== undefined ? { diameter: node.diameter } : {}),
            ...(node.hand !== undefined ? { hand: node.hand } : {}),
            center: node.center ?? [0, 0],
            ...(node.from ? { from: node.from } : {}),
            ...(node.rotation ? { rotation: node.rotation } : {}),
          };
      return { ...at, kind: 'worm', starts: node.starts, length: node.length, form: node.form, generator: node.generator, ...own,
        ...(node.bore !== undefined ? { bore: node.bore } : {}), ...(node.thicknessReduction !== undefined ? { thicknessReduction: node.thicknessReduction } : {}) };
    }
    case 'bevel-gear': {
      // (R12b.3, D134: a meshing bevel gear's module, teeth, mate, shaft angle and pressure angle are its driver's — kept in step.)
      const allNodes = nodes ?? current;
      const d = node.mesh ? allNodes[unwrapTransformNodeIndex(allNodes, node.mesh.gear)] : undefined, drv = d?.kind === 'bevel-gear' ? d : undefined;
      const own = node.mesh ? { mesh: { gear: id(node.mesh.gear), ...(node.mesh.direction ? { direction: node.mesh.direction } : {}), ...(node.mesh.phase ? { phase: node.mesh.phase } : {}) } }
        : { center: node.center, ...(node.from ? { from: node.from } : {}), ...(node.rotation ? { rotation: node.rotation } : {}) };
      const shaft = drv ? drv.shaftAngle : node.shaftAngle, spiral = bevelSpiral(node, allNodes);
      const pa = pressureAngleOf(node, allNodes);
      return { ...at, kind: 'bevel-gear', ...(spiral ? { spiral: { angle: spiral.angle, hand: spiral.hand, cutterRadius: spiral.cutterRadius } } : {}), module: drv ? drv.module : node.module, teeth: drv ? drv.mateTeeth : node.teeth, mateTeeth: drv ? drv.teeth : node.mateTeeth, ...(shaft !== undefined ? { shaftAngle: shaft } : {}), ...(pa !== undefined ? { pressureAngle: pa } : {}), faceWidth: node.faceWidth, generator: node.generator, ...own,
        ...(node.bore !== undefined ? { bore: node.bore } : {}), ...(node.thicknessReduction !== undefined ? { thicknessReduction: node.thicknessReduction } : {}) };
    }
    case 'gear': {
      const own = node.mesh ? { mesh: { gear: id(node.mesh.gear), ...(node.mesh.direction ? { direction: node.mesh.direction } : {}), ...(node.mesh.centerDistance !== undefined ? { centerDistance: node.mesh.centerDistance } : {}), ...(node.mesh.phase ? { phase: node.mesh.phase } : {}) } }
        : { center: node.center, ...(node.from ? { from: node.from } : {}), ...(node.rotation ? { rotation: node.rotation } : {}) };
      // (Helical: `module` is the normal module; a meshing gear takes the other's helix angle (opposite hand) and pressure angle.)
      const allNodes = nodes ?? current;
      const pa = pressureAngleOf(node, allNodes);
      const helix = helixOf(node, allNodes);
      const modules = helix ? { normalModule: node.module, helixAngle: helix.angle, hand: helix.hand } : { module: node.module };
      return { ...at, kind: 'spur-gear', ...modules, teeth: node.teeth, faceWidth: node.faceWidth, ...(pa !== undefined ? { pressureAngle: pa } : {}), generator: node.generator, ...own, ...(node.toolTipRadius !== undefined ? { toolTipRadius: node.toolTipRadius } : {}), ...(node.profileShift ? { profileShift: node.profileShift } : {}), ...(node.bore !== undefined ? { bore: node.bore } : {}), ...(node.thicknessReduction !== undefined ? { thicknessReduction: node.thicknessReduction } : {}) };
    }
    case 'sew': return node.targets?.length
      ? { ...at, kind: 'sew', targets: node.targets.map(ref), ...(node.tolerance !== undefined ? { tolerance: node.tolerance } : {}), ...(node.allowOpenShell ? { allowOpenShell: true } : {}) }
      : { ...at, kind: 'sew', surfaces: node.surfaces ?? [], ...(node.tolerance !== undefined ? { tolerance: node.tolerance } : {}), ...(node.allowOpenShell ? { allowOpenShell: true } : {}) };
    case 'draft': return { ...at, kind: 'draft', target: ref(node.parent), faces: node.faces, angle: node.angle,
      ...(node.angle2 !== undefined ? { angle2: node.angle2 } : {}),
      ...(Object.hasOwn(node, 'pull') ? { pull: structuredClone(node.pull) } : {}),
      ...(Object.hasOwn(node, 'hingeEdge') ? { hingeEdge: node.hingeEdge } : {}),
      ...(Object.hasOwn(node, 'neutral') ? { neutral: structuredClone(node.neutral) } : {}),
      // A rigid stock move can change world normals. The support-relative route proves the exact original binding.
      ...(followsRotatedPivotStock(nodes ?? current, node) ? {} : expectOf(node, node.faces)) };
    case 'face-thread': return { ...at, kind: 'face-thread', target: ref(node.parent), face: node.face,
      ...(node.mode ? { mode: node.mode } : {}), ...(node.designation !== undefined ? { designation: node.designation } : {}),
      ...(node.pitch !== undefined ? { pitch: node.pitch } : {}), ...(node.diameter !== undefined ? { diameter: node.diameter } : {}),
      ...(node.length !== undefined ? { length: node.length } : {}), ...(node.end ? { end: node.end } : {}), ...(node.relief !== undefined ? { relief: node.relief } : {}), ...(node.clearance !== undefined ? { clearance: node.clearance } : {}), ...(node.hand ? { hand: node.hand } : {}),
      ...(node.flankAngle !== undefined ? { flankAngle: node.flankAngle } : {}), ...(node.toleranceClass !== undefined ? { toleranceClass: node.toleranceClass } : {}), ...(node.startOffset !== undefined ? { startOffset: node.startOffset } : {}) };
    case 'face-dome': return {
      ...at,
      kind: 'face-dome',
      target: ref(node.parent),
      face: node.face,
      height: node.height,
      ...(node.shape ? { shape: node.shape } : {}),
      ...(node.direction ? { direction: node.direction } : {}),
      ...(node.inset !== undefined ? { inset: node.inset } : {}),
      ...(node.continuous === false ? { continuous: false } : {}),
    };
    case 'crush-rib': return {
      ...at,
      kind: 'crush-rib',
      target: ref(node.parent),
      face: node.face,
      ...(node.count !== undefined ? { count: node.count } : {}),
      ...(node.profile ? { profile: node.profile } : {}),
      ...(node.height !== undefined ? { height: node.height } : {}),
      ...(node.width !== undefined ? { width: node.width } : {}),
      ...(node.leadIn !== undefined ? { leadIn: node.leadIn } : {}),
      ...(node.length !== undefined ? { length: node.length } : {}),
      ...(node.startOffset !== undefined ? { startOffset: node.startOffset } : {}),
      ...(node.angle !== undefined ? { angle: node.angle } : {}),
      ...(node.end ? { end: node.end } : {}),
    };
    case 'face-knurl': return {
      ...at,
      kind: 'face-knurl',
      target: ref(node.parent),
      face: node.face,
      ...(node.pattern ? { pattern: node.pattern } : {}),
      ...(node.mode ? { mode: node.mode } : {}),
      ...(node.count !== undefined ? { count: node.count } : {}),
      ...(node.depth !== undefined ? { depth: node.depth } : {}),
      ...(node.helixAngle !== undefined ? { helixAngle: node.helixAngle } : {}),
      ...(node.length !== undefined ? { length: node.length } : {}),
      ...(node.startOffset !== undefined ? { startOffset: node.startOffset } : {}),
      ...(node.end ? { end: node.end } : {}),
    };
    case 'face-fillet': return { ...at, kind: 'face-fillet', target: ref(node.parent), faces: [node.faces[0], node.faces[1]], radius: node.radius, ...expectOf(node, node.faces) };
    case 'full-round': return { ...at, kind: 'full-round', target: ref(node.parent), faces: node.faces, ...(node.along ? { along: node.along } : {}), ...expectOf(node, node.faces) };
    case 'split-face': return { ...at, kind: 'split-face', target: ref(node.parent), face: node.face,
      ...(node.curveNode !== undefined ? { projectedCurve: id(node.curveNode) } : node.curves !== undefined ? { curves: structuredClone(node.curves) } : { pull: node.pull }),
      ...(node.names ? { names: node.names } : {}) } as CadPartFeature;
    case 'fillet': return {
      ...at,
      kind: 'fillet',
      target: ref(node.parent),
      edges: node.edges,
      ...(node.radii
        ? { radii: node.radii.map(p => ({ at: p.at, radius: p.radius, ...(p.atEnd ? { atEnd: true as const } : {}), ...(p.fraction !== undefined ? { fraction: p.fraction } : {}) })) }
        : node.edgeRadii
          ? { edgeRadii: node.edgeRadii.map(r => structuredClone(r)), ...(node.radius !== undefined ? { radius: node.radius } : {}) }
          : { radius: node.radius }),
      ...(node.continuity ? { continuity: node.continuity } : {}),
      ...(node.corner ? { corner: node.corner } : {}),
      ...(node.cornerSolution ? { cornerSolution: node.cornerSolution } : {}),
      ...(node.setback !== undefined ? { setback: structuredClone(node.setback) } : {}),
      ...(node.section ? { section: node.section } : {}),
      ...(node.keepTopEdge ? { keepTopEdge: true } : {}),
      ...(node.rollOver ? { rollOver: true } : {}),
      ...(node.overflow ? { overflow: node.overflow } : {}),
      ...expectOf(node, node.edges),
    };
    default:
      throw refusal('BAD_VALUE', `Unsupported builtin feature kind: ${(node as { kind: string }).kind}`);
  }
}
