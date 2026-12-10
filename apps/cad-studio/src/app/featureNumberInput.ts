import { DRAFT_EDIT } from '@barocss/cad-model/app/draftEdit';
import { PIVOT_FACE } from '@barocss/cad-model/app/pivotFaceCommand';
import type { Active } from './commandState';
import type { ModelNode } from '@barocss/cad-model/engine/doc';
import { CadNumericPolicy, CadPartLimits } from '@barocss/cad';
import { isSketchAnchoredCut } from '@barocss/cad-model/app/editFields';
import { hasLineArcTurnSections } from '@barocss/cad-model/app/lineArcScrew';
import { pairedRacetrackCavityDepthKey, rectangularSweepCavityWidthKey } from '@barocss/cad-model/app/rectangularSweepCavityEdit';
import { smoothLoftHeightKey } from '@barocss/cad-model/app/smoothLoftHeight';
import { smoothScrewAngleKey, smoothScrewWindingRule, smoothScrewPitchAdvance, smoothScrewPitchKey, smoothScrewTurns, smoothTurnAngleKey, smoothTurnAngleLimit, smoothTurnWidthBounds, smoothTurnWidthInvalid, smoothTurnWidthKey } from '@barocss/cad-model/app/smoothLoftTurn';

export type FeatureNumberRule = 'pipe-angle' | 'nonzero' | 'thread-length' | 'nonnegative-mm' | 'nonnegative' | 'positive'
  | 'align-gap' | 'align-spin' | 'open-unit' | 'smooth-turn-width' | 'draft-angle' | 'chamfer-angle' | 'scale-factor' | { signedAngleLimit: number; nonzero?: boolean } | { screwTurns: number } | { screwWinding: NonNullable<ReturnType<typeof smoothScrewWindingRule>> };

export function commandNumberRule(command: string, key: string, operation?: unknown): FeatureNumberRule | undefined {
  if (command === 'face-thread') {
    if (key === 'pitch' || key === 'd' || key === 'diameter') return 'positive';
    if (key === 'len') return 'thread-length';
    if (key === 'relief' || key === 'clear') return 'nonnegative-mm';
  }
  if (command === 'hole' && key === 'drillDepth') return 'positive';
  if (command === 'pipe' && key === 'bendAngle') return 'pipe-angle';
  if (command === 'keyway' && (key === 'b' || key === 't2')) return 'positive';
  if (command === 'scale' && key === 'factor') return 'scale-factor';
  if ((command === 'draft' || command === DRAFT_EDIT || command === PIVOT_FACE) && key === 'deg') return 'draft-angle';
  if (command === 'align' && key === 'gap') return 'align-gap';
  if (command === 'align' && key === 'spinDeg') return 'align-spin';
  if (command === 'box' && (key === 'w' || key === 'd')) return 'positive';
  if (command === 'extrude' && key === 'h' && operation === 'cut') return 'positive';
  if ((command === 'box' || command === 'extrude') && key === 'h') return 'nonzero';
  if (command === 'thin-extrude' && key === 'wallThickness') return 'positive';
  if (command === 'thin-extrude' && key === 'h') return 'nonzero';
  if (command === 'thin-extrude' && key === 'height2') return 'nonnegative-mm';
  if (command === 'fillet' && key === 'endRadius') return 'nonnegative';
  if (command === 'chamfer' && (key === 'distance' || key === 'distance2')) return 'positive';
  if (command === 'chamfer' && key === 'angle') return 'chamfer-angle';
  if (command === 'fillet' && key === 'radius') return 'positive';
  if (command === 'fillet' && (key === 'rho' || key === 'tension')) return 'open-unit';
  if (command === 'mounting-boss' && (key === 'outerDiameter' || key === 'height' || key === 'holeDepth' || key === 'ribThickness' || key === 'ribHeight' || key === 'ribLength')) return 'positive';
  if (command === 'mounting-boss' && key === 'holeDiameter') return 'nonnegative-mm';
  if (command === 'lip-groove' && (key === 'lipHeight' || key === 'lipThickness')) return 'positive';
  if (command === 'lip-groove' && key === 'clearance') return 'nonnegative-mm';
  if (command === 'snap-fit' && (key === 'beamLength' || key === 'width' || key === 'baseThickness' || key === 'tipThickness' || key === 'hookUndercut')) return 'positive';
  if (command === 'snap-groove' && (key === 'width' || key === 'height' || key === 'depth' || key === 'wallThickness')) return 'positive';
  if (command === 'snap-groove' && key === 'leadIn') return 'nonnegative-mm';
  if (command === 'keyhole-slot' && (key === 'headDiameter' || key === 'neckWidth' || key === 'slotLength' || key === 'ledgeThickness')) return 'positive';
  if (command === 'keyhole-slot' && key === 'depth') return 'nonnegative-mm';
  if (command === 'captive-nut-slot' && (key === 'acrossFlats' || key === 'nutDepth' || key === 'seatDepth' || key === 'slotLength')) return 'positive';
  if (command === 'captive-nut-slot' && (key === 'boltDiameter' || key === 'depth')) return 'nonnegative-mm';
  if (command === 'panel-cutout' && (key === 'diameter' || key === 'flatSpan' || key === 'keyWidth' || key === 'keyDepth' || key === 'mountHoleSpacing')) return 'positive';
  if (command === 'panel-cutout' && (key === 'mountHoleDiameter' || key === 'depth')) return 'nonnegative-mm';
  if (command === 'cable-grommet' && (key === 'boreDiameter' || key === 'span' || key === 'flangeDiameter' || key === 'collarWall')) return 'positive';
  if (command === 'cable-grommet' && (key === 'flangeDepth' || key === 'collarHeight' || key === 'depth')) return 'nonnegative-mm';
  if (command === 'vent' && (key === 'width' || key === 'height' || key === 'sparWidth' || key === 'slotWidth')) return 'positive';
  if (command === 'vent' && key === 'rimWidth') return 'nonnegative-mm';
  if (command === 'web' && (key === 'ribThickness' || key === 'height')) return 'positive';
  if (command === 'web' && key === 'margin') return 'nonnegative-mm';
  if (command === 'plastic-rest' && (key === 'width' || key === 'length' || key === 'height' || key === 'rimWidth' || key === 'recessDepth')) return 'positive';
  if (command === 'plastic-rest' && key === 'cornerRadius') return 'nonnegative-mm';
  if (command === 'living-hinge' && (key === 'hingeLength' || key === 'hingeWidth' || key === 'slitWidth' || key === 'slitPitch' || key === 'bridgeWidth')) return 'positive';
  if (command === 'living-hinge' && key === 'depth') return 'nonnegative-mm';
  if (command === 'frame-base-plate' && (key === 'width' || key === 'length' || key === 'thickness' || key === 'boltHoleDiameter' || key === 'boltMargin')) return 'positive';
  if (command === 'frame-base-plate' && key === 'cornerRadius') return 'nonnegative-mm';
  if (command === 'frame-lug' && (key === 'width' || key === 'height' || key === 'thickness' || key === 'holeDiameter' || key === 'clevisGap')) return 'positive';
  if (command === 'frame-clamp' && (key === 'tubeDiameter' || key === 'bandWidth' || key === 'thickness' || key === 'earLength')) return 'positive';
  if (command === 'frame-clamp' && (key === 'boltHoleDiameter' || key === 'standoff')) return 'nonnegative-mm';
  if (command === 'frame-splice' && (key === 'length' || key === 'width' || key === 'thickness' || key === 'boltDiameter' || key === 'seamSpan' || key === 'boltPitch' || key === 'rowGauge')) return 'positive';
  if (command === 'pipe-flange' && (key === 'outerDiameter' || key === 'flangeThickness' || key === 'boreDiameter' || key === 'boltCircleDiameter' || key === 'boltHoleDiameter' || key === 'hubDiameter' || key === 'hubHeight' || key === 'neckDiameter')) return 'positive';
  if (command === 'pipe-flange' && (key === 'raisedFaceDiameter' || key === 'raisedFaceHeight')) return 'nonnegative-mm';
  if (command === 'lobed-knob' && (key === 'outerDiameter' || key === 'gripHeight' || key === 'scallopRadius' || key === 'scallopDepth' || key === 'hubDiameter' || key === 'hexAcrossFlats' || key === 'hexDepth')) return 'positive';
  if (command === 'lobed-knob' && (key === 'hubHeight' || key === 'boreDiameter' || key === 'boreDepth' || key === 'topChamfer')) return 'nonnegative-mm';
  if (command === 'ratchet-wheel' && (key === 'outerDiameter' || key === 'toothDepth' || key === 'thickness' || key === 'hubDiameter')) return 'positive';
  if (command === 'ratchet-wheel' && (key === 'tipLand' || key === 'hubHeight' || key === 'boreDiameter' || key === 'keywayWidth' || key === 'keywayDepth')) return 'nonnegative-mm';
  if (command === 'geneva-wheel' && (key === 'centerDistance' || key === 'pinDiameter' || key === 'thickness' || key === 'hubDiameter')) return 'positive';
  if (command === 'geneva-wheel' && (key === 'slotClearance' || key === 'lockingRadius' || key === 'hubHeight' || key === 'boreDiameter' || key === 'keywayWidth' || key === 'keywayDepth')) return 'nonnegative-mm';
  if (command === 'eye-bolt' && (key === 'eyeInnerDiameter' || key === 'ringDiameter' || key === 'shoulderDiameter' || key === 'shoulderHeight' || key === 'shankDiameter' || key === 'shankLength' || key === 'boreDiameter' || key === 'boreDepth')) return 'positive';
  if (command === 'shaft-collar' && (key === 'boreDiameter' || key === 'outerDiameter' || key === 'width' || key === 'screwDiameter' || key === 'slitWidth')) return 'positive';
  if (command === 'shaft-collar' && key === 'chamfer') return 'nonnegative-mm';
  if (command === 'bellcrank' && (key === 'arm1Length' || key === 'arm2Length' || key === 'thickness' || key === 'pivotOuterDiameter' || key === 'endOuterDiameter' || key === 'slotWidth')) return 'positive';
  if (command === 't-slot-nut' && (key === 'flangeWidth' || key === 'flangeThickness' || key === 'neckWidth' || key === 'neckHeight' || key === 'length')) return 'positive';
  if (command === 't-slot-nut' && (key === 'boreDiameter' || key === 'boreDepth' || key === 'neckBevel')) return 'nonnegative-mm';
  if (command === 'bellcrank' && (key === 'pivotBoreDiameter' || key === 'endBoreDiameter' || key === 'hubHeight' || key === 'slotLength' || key === 'keywayWidth' || key === 'keywayDepth')) return 'nonnegative-mm';
  if (command === 'clevis-fork' && (key === 'forkLength' || key === 'forkWidth' || key === 'forkHeight' || key === 'slotWidth' || key === 'slotDepth' || key === 'shankDiameter' || key === 'rodBoreDepth')) return 'positive';
  if (command === 'clevis-fork' && (key === 'pinBoreDiameter' || key === 'shankLength' || key === 'rodBoreDiameter')) return 'nonnegative-mm';
  if (command === 'turnbuckle' && (key === 'bodyLength' || key === 'bodyWidth' || key === 'bodyHeight' || key === 'windowLength' || key === 'bossDiameter')) return 'positive';
  if (command === 'turnbuckle' && (key === 'windowWidth' || key === 'bossLength' || key === 'boreDiameter')) return 'nonnegative-mm';
  if (command === 'jaw-coupling' && (key === 'outerDiameter' || key === 'hubLength' || key === 'jawHeight' || key === 'jawInnerDiameter')) return 'positive';
  if (command === 'jaw-coupling' && (key === 'boreDiameter' || key === 'keywayWidth' || key === 'keywayDepth' || key === 'setScrewDiameter')) return 'nonnegative-mm';
  if (command === 'pillow-block' && (key === 'boreDiameter' || key === 'housingOuterDiameter' || key === 'centerHeight' || key === 'housingWidth' || key === 'baseLength' || key === 'baseWidth' || key === 'baseThickness' || key === 'boltSpacing')) return 'positive';
  if (command === 'pillow-block' && (key === 'boltHoleDiameter' || key === 'boltSlotLength' || key === 'greaseBossHeight')) return 'nonnegative-mm';
  if (command === 'frame-corner-bracket' && (key === 'legLength' || key === 'legHeight' || key === 'width' || key === 'wallThickness' || key === 'gussetThickness')) return 'positive';
  if (command === 'frame-corner-bracket' && (key === 'boltDiameter' || key === 'slotLength')) return 'nonnegative-mm';
  if (command === 'wing-nut' && (key === 'hubDiameter' || key === 'hubHeight' || key === 'flangeDiameter' || key === 'wingSpan' || key === 'wingHeight' || key === 'wingThickness' || key === 'wingTipRadius')) return 'positive';
  if (command === 'wing-nut' && (key === 'boreDiameter' || key === 'boreDepth' || key === 'flangeHeight')) return 'nonnegative-mm';
  if (command === 'rod-end' && (key === 'boreDiameter' || key === 'ballWidth' || key === 'headDiameter' || key === 'headThickness' || key === 'centerToEnd' || key === 'shankDiameter' || key === 'shankBoreDiameter' || key === 'shankBoreDepth')) return 'positive';
  if (command === 'rod-end' && key === 'wrenchFlat') return 'nonnegative-mm';
  if (command === 'cell-grid' && (key === 'pitch' || key === 'cellSize' || key === 'wallWidth' || key === 'ribWidth' || key === 'depth' || key === 'width' || key === 'height')) return 'positive';
  if (command === 'shell' && key.startsWith('wall:')) return 'positive';
  if (command === 'cell-grid' && key === 'margin') return 'nonnegative-mm';
}

export function historyNumberRule(nodes: readonly ModelNode[], index: number, key: string): FeatureNumberRule | undefined {
  const node = nodes[index];
  if (node?.kind === 'loft' && key === smoothScrewPitchKey) {
    const screwTurns = smoothScrewTurns(nodes, index);
    if (screwTurns) return { screwTurns };
  }
  if (node?.kind === 'loft' && key === smoothScrewAngleKey) {
    const screwWinding = smoothScrewWindingRule(nodes, index);
    if (screwWinding) return { screwWinding };
  }
  if (node?.kind === 'loft' && key === smoothLoftHeightKey) return 'positive';
  if (node?.kind === 'loft' && key === smoothTurnWidthKey) return 'smooth-turn-width';
  if (node?.kind === 'loft' && key === smoothTurnAngleKey) {
    const signedAngleLimit = smoothTurnAngleLimit(node.sections.length);
    return hasLineArcTurnSections(nodes, index) ? { signedAngleLimit, nonzero: true } : { signedAngleLimit };
  }
  if (node?.kind === 'sweep-curve' && (key === rectangularSweepCavityWidthKey || key === pairedRacetrackCavityDepthKey)) return 'positive';
  if (node?.kind === 'sheet-flange' && key === 'ownBendRadius') return 'positive';
  if (node?.kind === 'keyway') return commandNumberRule('keyway', key);
  if (node?.kind === 'face-thread') return commandNumberRule('face-thread', key);
  if (node?.kind === 'scale' && key === 'k') return 'scale-factor';
  if (node?.kind === 'fillet' && ((node.section?.kind === 'conic' && key === 'rho') || (node.section?.kind === 'g2' && key === 'tension'))) return 'open-unit';
  if (node?.kind === 'chamfer' && (key === 'd' || key === 'd2')) return 'positive';
  if (node?.kind === 'chamfer' && key === 'angle') return 'chamfer-angle';
  if (node?.kind === 'align' && key === 'gap') return 'align-gap';
  if (node?.kind === 'align' && key === 'spinDeg') return 'align-spin';
  if (node?.kind === 'blind-drill-hole' && (key === 'depth' || key === 'dia')) return 'positive';
  if (node?.kind === 'mounting-boss' || node?.kind === 'lip-groove' || node?.kind === 'snap-fit' || node?.kind === 'snap-groove' || node?.kind === 'keyhole-slot' || node?.kind === 'captive-nut-slot' || node?.kind === 'panel-cutout' || node?.kind === 'cable-grommet' || node?.kind === 'vent' || node?.kind === 'web' || node?.kind === 'plastic-rest' || node?.kind === 'living-hinge' || node?.kind === 'frame-base-plate' || node?.kind === 'frame-lug' || node?.kind === 'frame-clamp' || node?.kind === 'frame-splice' || node?.kind === 'pipe-flange' || node?.kind === 'lobed-knob' || node?.kind === 'ratchet-wheel' || node?.kind === 'geneva-wheel' || node?.kind === 'handwheel' || node?.kind === 'eye-bolt' || node?.kind === 'shaft-collar' || node?.kind === 'bellcrank' || node?.kind === 't-slot-nut' || node?.kind === 'clevis-fork' || node?.kind === 'turnbuckle' || node?.kind === 'jaw-coupling' || node?.kind === 'pillow-block' || node?.kind === 'frame-corner-bracket' || node?.kind === 'wing-nut' || node?.kind === 'rod-end' || node?.kind === 'cell-grid') {
    return commandNumberRule(node.kind, key);
  }
  if (node?.kind === 'hole' && node.depth !== undefined && key === 'depth') return 'positive';
  if (key.endsWith('linkedInsetMM')) return 'positive';
  if (node?.kind === 'extrude' && key === 'h') return isSketchAnchoredCut(nodes, index) ? 'positive' : commandNumberRule('extrude', key);
  if (node?.kind === 'thin-extrude' && (key === 'wallThickness' || key === 'h' || key === 'height2')) return commandNumberRule('thin-extrude', key);
  if (node?.kind === 'extrude' && node.made?.command === 'box') return commandNumberRule('box', key);
  if (node?.kind === 'fillet' && !node.radii?.length && key === 'r') return commandNumberRule('fillet', 'radius');
  if (node?.kind === 'shell-walls' && key.startsWith('wall:')) return 'positive';
}

export function featureNumberInvalid(value: string | number, rule: FeatureNumberRule): boolean {
  const number = Number(value);
  if (!Number.isFinite(number)) return true;
  if (typeof rule === 'object') {
    if ('screwTurns' in rule) return smoothScrewPitchAdvance(number, rule.screwTurns) === undefined;
    if ('screwWinding' in rule) return !rule.screwWinding.accepts(number);
    return Math.abs(number) > rule.signedAngleLimit || (rule.nonzero === true && number === 0);
  }
  if (rule === 'pipe-angle') return number <= 0 || number > 180;
  if (rule === 'scale-factor') return number <= 0 || number > 1000;
  if (rule === 'draft-angle') return number === 0 || Math.abs(number) >= 45;
  if (rule === 'chamfer-angle') return number <= 0 || number >= 90;
  if (rule === 'nonnegative' || rule === 'nonnegative-mm' || rule === 'thread-length') return number < 0;
  if (rule === 'open-unit') return number <= 0 || number >= 1;
  if (rule === 'smooth-turn-width') return smoothTurnWidthInvalid(number);
  if (rule === 'align-gap') return Math.abs(number) > CadPartLimits.length;
  if (rule === 'align-spin') return Math.abs(number) > 360;
  return rule === 'positive' ? number <= 0 : number === 0;
}

export function featureNumberRange(rule: FeatureNumberRule): string {
  if (typeof rule === 'object') {
    if ('screwWinding' in rule) return `Nonzero turn from −${rule.screwWinding.limit}° to +${rule.screwWinding.limit}° within the model range`;
    if ('screwTurns' in rule) return `Positive pitch within the model range, with an axial advance above ${CadNumericPolicy.linearTolerance} mm`;
    return `${rule.nonzero ? 'Nonzero turn from' : 'From'} −${rule.signedAngleLimit}° to +${rule.signedAngleLimit}°`;
  }
  if (rule === 'pipe-angle') return 'Greater than 0° and at most 180°';
  if (rule === 'scale-factor') return 'Unitless factor · greater than 0 and at most 1000';
  if (rule === 'draft-angle') return 'Greater than −45° and less than 45°, excluding 0°';
  if (rule === 'chamfer-angle') return 'Greater than 0° and less than 90°';
  if (rule === 'thread-length') return '0 mm or greater · use 0 for the whole face';
  if (rule === 'nonnegative-mm') return '0 mm or greater';
  if (rule === 'nonnegative') return '0 mm or greater · use 0 for the same radius';
  if (rule === 'open-unit') return 'Unitless section shape · greater than 0 and less than 1';
  if (rule === 'smooth-turn-width') return `Greater than ${smoothTurnWidthBounds.min} mm and at most ${smoothTurnWidthBounds.max} mm`;
  if (rule === 'align-gap') return `From −${CadPartLimits.length} to ${CadPartLimits.length} mm`;
  if (rule === 'align-spin') return 'From −360° to 360°';
  return rule === 'positive' ? 'Greater than 0 mm' : 'Any number except 0 mm';
}

export function featureNumberBounds(rule: FeatureNumberRule | undefined): { min?: number; max?: number } {
  if (typeof rule === 'object') {
    if ('screwTurns' in rule) return {
      min: CadNumericPolicy.linearTolerance / rule.screwTurns,
      max: CadNumericPolicy.coordinateAbs / Math.max(1, rule.screwTurns),
    };
    const limit = 'screwWinding' in rule ? rule.screwWinding.limit : rule.signedAngleLimit;
    return { min: -limit, max: limit };
  }
  if (rule === 'pipe-angle') return { min: 0, max: 180 };
  if (rule === 'scale-factor') return { min: 0, max: 1000 };
  if (rule === 'draft-angle') return { min: -45, max: 45 };
  if (rule === 'chamfer-angle') return { min: 0, max: 90 };
  if (rule === 'open-unit') return { min: 0, max: 1 };
  if (rule === 'smooth-turn-width') return smoothTurnWidthBounds;
  if (rule === 'align-gap') return { min: -CadPartLimits.length, max: CadPartLimits.length };
  if (rule === 'align-spin') return { min: -360, max: 360 };
  return rule === 'positive' || rule === 'nonnegative' || rule === 'nonnegative-mm' || rule === 'thread-length' ? { min: 0 } : {};
}

/** Only the active section participates; hidden section drafts are not Apply inputs. */
export function filletSectionNumberProblem(active: Pick<Active, 'cmd' | 'values'>): { key: 'rho' | 'tension'; text: string } | undefined {
  if (active.cmd.id !== 'fillet') return;
  const key = active.values.shape === 'conic' ? 'rho' : active.values.shape === 'g2' ? 'tension' : undefined;
  if (key && featureNumberInvalid(active.values[key], 'open-unit')) return { key, text: featureNumberRange('open-unit') + '.' };
}
