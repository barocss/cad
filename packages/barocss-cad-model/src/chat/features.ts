import { alignRecipeProblem } from '../engine/alignRecipe';
import { constructionPlaneNodeProblem } from '../engine/constructionPlanes';
import { sewNodeProblem } from '../engine/sew';
import { ELLIPSE_SIDE_EDGE_REFUSAL, ellipseSideEdge } from '../sketch/ellipse';
import { solveShape } from '../sketch/rules';
import { thickenNodeProblem } from '../engine/thicken';
import { fillFeaturePatternProblem } from '../engine/fillFeaturePattern';
import { curveFeaturePatternProblem } from '../engine/curveFeaturePattern';
// Feature nodes written by the model (add_features / edit_feature), checked before the kernel sees
// them: every field of the node's kind with the right type, references to earlier sketches and to
// bodies that are still visible, and no unknown fields. Also deleting a feature (with the sketches only
// it used) and renumbering the later ones; persistent face and edge names carry stable feature ids
// (engine/ids.ts), so they stay as they are.
import { type BoundConstraint3D, type V3 } from '../frames/sketch3d';
import { boundConstraints, boundRefusal, followersOf, SKELETON_CODES } from '../frames/skeleton';
import { offsetFaceGroup, frameGeometry, leafBodies, parentsOf, prefixDoc, usesOf } from '../doc/graph';
import { NODE_EXTRA_FIELDS, type BodyRef, type ModelNode } from '../doc/nodeTypes';
import { isConstructionPlaneNode, resolveDim, type PartInstance, type StudioDoc } from '../doc/types';
import {
  offsetFaceNodeProblem, priorLinearFeaturePatternProblem, rectangularFeaturePatternProblem,
  featurePatternTargetProblem, cylindricalWrapNodeProblem, bandSurfaceNodeProblem, blendSurfaceNodeProblem, networkSurfaceNodeProblem,
  surfacePatchNodeProblem, surfaceExtrudeNodeProblem, surfaceRevolveNodeProblem, surfaceLoftNodeProblem, surfaceSweepNodeProblem, offsetSurfaceNodeProblem, ruledSurfaceNodeProblem, trimSurfaceNodeProblem,
  extendSurfaceNodeProblem, capSurfaceNodeProblem, reverseSurfaceNodeProblem, unstitchSurfaceNodeProblem, untrimSurfaceNodeProblem, boundaryFillNodeProblem,
  profileReliefNodeProblem, weldBeadNodeProblem,
  textNodeProblem, textReliefNodeProblem,
} from '../doc/validate';
import { BASE, mateLabel } from '../assembly/mates';
import type { CentreRef, DimPoint, DrawingDimension } from '../doc/drawingTypes';
import { bodyKeyFor, bodyNodeOf, featureId, nextSerial, nodesOfName, renameFeatureIds, serialOf } from '../doc/ids';
import { renumber } from '../doc/renumber';
import { checkBearingHousingRef } from '../engine/bearingContext';
import { remapDocCanvasPlaneRefs } from '../engine/canvases';
import { firstProblem, isRefusal, refusal } from '../engine/refusal';
import { shellNodeFieldsProblem } from '../engine/shellCornerPolicy';
import { mirrorReplacementProblem } from '../engine/mirrorReplacement';

const FRAME_SEGMENT_KEYS: readonly string[] = ['from', 'to', 'through', 'center'];
const FRAME_BEND_KEYS: readonly string[] = ['point', 'radius'];
const FRAME_FOLLOW_PART_KEYS: readonly string[] = ['part', 'sketch', 'revision'];
const FRAME_OVERRIDE_KEYS: readonly string[] = ['member', 'section', 'anchor', 'offset', 'roll', 'mirror'];
const FRAME_CORNER_KINDS: readonly string[] = ['mitre', 'butt', 'cope', 'order', 'none'];
const FRAME_CORNER_HOLESAW_KEYS: readonly string[] = ['kind', 'diameter', 'offset'];
const FRAME_CORNER_V_KEYS: readonly string[] = ['kind', 'depth', 'angle'];
const FRAME_CORNER_TOP_KEYS: readonly string[] = ['default', 'multi', 'tee', 'at', 'gap'];
const FRAME_CORNER_DEFAULT_KINDS: readonly string[] = ['mitre', 'butt', 'none'];
const FRAME_CORNER_MULTI_KINDS: readonly string[] = ['order', 'none'];
const FRAME_CORNER_TEE_KINDS: readonly string[] = ['butt', 'cope', 'none'];
const FRAME_CORNER_ENTRY_KEYS: readonly string[] = ['point', 'kind', 'through', 'trim', 'order', 'gap', 'notch'];
import { surfaceEmbossNodeProblem } from '../engine/surfaceEmboss';
import {
  dimWithParametersSchema,
  DocPlaneSchema,
  FilletSectionSchema,
  FiniteNumberSchema,
  NonZeroVec3Schema,
  PatternCountSchema,
  PositiveIntSchema,
  PositiveNumberSchema,
  SideSchema,
} from '../schema/primitives';
import { resolveEquationCurveInput, equationCurveError } from '../sketch/equationCurve';
import { isObj, isVec3 } from '../util/guards';

type Spec = Record<string, string>;
/** `?` marks an optional field. */
const SPECS: Record<string, Spec> = {
  'plane-along-path': { 'name?': 'text', source: 'any', 't?': 'num', 'distanceMm?': 'dim', 'fromEnd?': 'bool', 'flip?': 'bool' },
  'tangent-plane': { 'name?': 'text', source: 'any', 'angleDeg?': 'dim', 'elevationDeg?': 'dim', 'referencePoint?': 'any', 'parallelPlane?': 'any', 'flip?': 'bool' },
  'plane-at-angle': { 'name?': 'text', axis: 'any', angleDeg: 'dim', 'referencePlane?': 'any', 'flip?': 'bool' },
  'three-point-plane': { 'name?': 'text', points: 'any', 'flip?': 'bool' },
  midplane: { 'name?': 'text', a: 'any', b: 'any', 'alternate?': 'bool', 'flip?': 'bool' },
  text: { text: 'text', 'font?': 'any', size: 'dim', 'height?': 'dim', 'style?': 'enum:outline|single-line|skeleton', 'strokeWidth?': 'dim', 'tolerance?': 'num', 'tracking?': 'dim', 'plane?': 'plane' },
  bearing: { row: 'text', shaft: 'shaft-node', step: 'positive-index', against: 'enum:start|end', 'housing?': 'body-node', 'housingRef?': 'housing-ref', 'shaftClass?': 'text', 'housingClass?': 'text' },
  extrude: { sketch: 'sketch', height: 'dim', 'from?': 'dim', 'draft?': 'num', 'cutDepth?': 'enum:through', 'thin?': 'any' },
  'thin-extrude': {
    'sketch?': 'sketch',
    'edgeIndices?': 'any',
    'curves?': 'any',
    'path?': 'open-points',
    'plane?': 'plane',
    'planeRef?': 'any',
    'closed?': 'bool',
    wallThickness: 'dim',
    'wallSide?': 'enum:one-side|other-side|symmetric',
    'endCap?': 'enum:miter|round|square',
    'extent?': 'enum:blind|symmetric|two-sided|to-object',
    'height?': 'dim',
    'height2?': 'dim',
    'from?': 'dim',
    'draft?': 'num',
    'draft2?': 'num',
    'toObject?': 'any',
    'op?': 'enum:new|join|cut|intersect',
    'target?': 'ref',
  },
  revolve: { sketch: 'sketch', axis: 'enum:x|y', 'origin?': 'dim2', angle: 'num' },
  sweep: { sketch: 'sketch', path: 'path' },
  'sweep-curve': { sketch: 'sketch', name: 'text', 'mode?': 'enum:exact|exact-straight', path: 'any', 'pathNode?': 'num', 'pathPiece?': 'num', 'guide?': 'any', 'sectionLaw?': 'any', 'frameLaw?': 'any' },
  loft: { sections: 'sections', 'smooth?': 'bool', 'guide?': 'loft-guide', 'guides?': 'loft-guide-pair' },
  'carve-views': { views: 'sketches1', 'autoAlignCenters?': 'bool', 'extrusionMarginMM?': 'dim', 'softFilletRadius?': 'dim' },
  gear: { module: 'dim', 'helixAngle?': 'num', 'hand?': 'enum:right|left', teeth: 'positive-index', faceWidth: 'dim', 'profileShift?': 'num', 'bore?': 'dim', 'thicknessReduction?': 'dim', center: 'dim2', 'from?': 'num', 'rotation?': 'num', 'mesh?': 'any', generator: 'enum:spur-gear@0|spur-gear@1', 'toolTipRadius?': 'dim' },
  'internal-gear': { module: 'dim', 'helixAngle?': 'num', 'hand?': 'enum:right|left', teeth: 'positive-index', faceWidth: 'dim', rim: 'dim', 'profileShift?': 'num', 'thicknessReduction?': 'dim', center: 'dim2', 'from?': 'num', 'rotation?': 'num', generator: 'enum:internal-gear@0|internal-gear@1', 'shiftDefault?': 'bool', 'cutter?': 'any' },
  'bevel-gear': { module: 'dim', teeth: 'positive-index', mateTeeth: 'positive-index', 'shaftAngle?': 'num', faceWidth: 'dim', 'bore?': 'dim', 'thicknessReduction?': 'dim', center: 'dim2', 'from?': 'num', 'rotation?': 'num', 'mesh?': 'any', generator: 'enum:bevel-gear@0', 'spiral?': 'any' },
  spring: { 'type?': 'enum:extension|torsion', wire: 'dim', diameter: 'dim', activeCoils: 'pos', 'pitch?': 'dim', 'freeLength?': 'dim', hand: 'enum:right|left', 'ends?': 'enum:open|closed|closed-ground', 'shearModulus?': 'num', 'shearModulusEstimate?': 'bool', 'load?': 'num', 'hooks?': 'enum:machine-loop|crossover', 'initialTension?': 'num', 'legLengths?': 'dim2', 'youngsModulus?': 'num', 'youngsModulusEstimate?': 'bool', 'moment?': 'num', center: 'dim2', 'from?': 'num', 'rotation?': 'num', generator: 'enum:spring@0' },
  translate: { parent: 'ref', offset: 'dim3' },
  rotate: { parent: 'ref', axis: 'enum:x|y|z', angle: 'num', 'pivot?': 'dim3' },
  mirror: { parent: 'ref', plane: 'enum:xy|xz|yz', 'keep?': 'bool' },
  scale: { parent: 'ref', factor: 'pos', 'pivot?': 'dim3' },
  align: { version: 'any', parent: 'ref', source: 'any', target: 'any', gap: 'num', lineUp: 'enum:touch|centre' },
  'linear-pattern': { parent: 'ref', axis: 'enum:x|y|z', spacing: 'dim', count: 'count', 'result?': 'enum:one|separate' },
  'fill-feature-pattern': { parent: 'ref', 'source?': 'any', region: 'any', anchor: 'any', spacing: 'dim', count: 'positive-index', spacing2: 'dim', count2: 'positive-index' },
  'curve-feature-pattern': { parent: 'ref', 'source?': 'any', path: 'any', spacing: 'dim', count: 'positive-index' },
  'curve-body-pattern': { parent: 'ref', path: 'any', spacingMode: 'enum:count|spacing|ratios', 'count?': 'positive-index', 'spacing?': 'dim', 'ratios?': 'any', 'startOffset?': 'dim', 'endOffset?': 'dim', orientation: 'enum:follow-tangent|keep-orientation|surface-normal', 'bankDeg?': 'num', 'anchor?': 'enum:center|origin|relative', 'result?': 'enum:one|separate' },
  'rectangular-feature-pattern': { parent: 'ref', 'source?': 'any', axis: 'enum:x|y|z', spacing: 'dim', count: 'positive-index', axis2: 'enum:x|y|z', spacing2: 'dim', count2: 'positive-index' },
  'linear-feature-pattern': { parent: 'ref', 'source?': 'any', axis: 'enum:x|y|z', spacing: 'dim', count: 'count' },
  'circular-pattern': { parent: 'ref', axis: 'enum:x|y|z', angle: 'num', count: 'count', 'span?': 'num', 'pivot?': 'dim3' },
  union: { left: 'ref', right: 'ref' },
  intersect: { left: 'ref', right: 'ref', 'keepTool?': 'bool' },
  difference: { parent: 'ref', tool: 'ref', 'keepTool?': 'bool' },
  rib: { parent: 'ref', min: 'dim3', max: 'dim3' },
  'rectangular-relief': { parent: 'ref', min: 'dim2', max: 'dim2', depth: 'dim', mode: 'enum:emboss|engrave' },
  'mounting-boss': { parent: 'ref', face: 'text', center: 'dim2', outerDiameter: 'dim', height: 'dim', 'holeDiameter?': 'dim', 'holeDepth?': 'dim', 'draft?': 'num', 'ribCount?': 'num', 'ribThickness?': 'dim', 'ribHeight?': 'dim', 'ribLength?': 'dim', 'ribAngle?': 'num' },
  'lip-groove': { parent: 'ref', face: 'text', lipHeight: 'dim', lipThickness: 'dim', 'clearance?': 'dim', 'side?': 'enum:outer|inner', 'mode?': 'enum:lip|groove' },
  'snap-fit': { parent: 'ref', face: 'text', position: 'dim2', 'direction?': 'num', baseThickness: 'dim', tipThickness: 'dim', beamLength: 'dim', width: 'dim', hookUndercut: 'dim', 'entryAngle?': 'num', 'retentionAngle?': 'num' },
  'snap-groove': { parent: 'ref', face: 'text', center: 'dim2', 'style?': 'enum:pocket|window|loop', width: 'dim', height: 'dim', 'depth?': 'dim', 'wallThickness?': 'dim', 'leadIn?': 'dim', 'angle?': 'num' },
  'keyhole-slot': { parent: 'ref', face: 'text', center: 'dim2', 'style?': 'enum:through|stepped', headDiameter: 'dim', neckWidth: 'dim', slotLength: 'dim', 'depth?': 'dim', 'ledgeThickness?': 'dim', 'angle?': 'num' },
  'captive-nut-slot': { parent: 'ref', face: 'text', center: 'dim2', 'entry?': 'enum:top|side', acrossFlats: 'dim', nutDepth: 'dim', 'boltDiameter?': 'dim', 'seatDepth?': 'dim', 'slotLength?': 'dim', 'depth?': 'dim', 'angle?': 'num' },
  'panel-cutout': { parent: 'ref', face: 'text', center: 'dim2', 'style?': 'enum:double-d|d-flat|keyed', diameter: 'dim', 'flatSpan?': 'dim', 'keyWidth?': 'dim', 'keyDepth?': 'dim', 'mountHoleDiameter?': 'dim', 'mountHoleSpacing?': 'dim', 'depth?': 'dim', 'angle?': 'num' },
  'cable-grommet': { parent: 'ref', face: 'text', center: 'dim2', 'style?': 'enum:round|slot|twin', boreDiameter: 'dim', 'span?': 'dim', 'flangeDiameter?': 'dim', 'flangeDepth?': 'dim', 'collarHeight?': 'dim', 'collarWall?': 'dim', 'depth?': 'dim', 'angle?': 'num' },
  vent: { parent: 'ref', face: 'text', 'sketch?': 'sketch', 'boundary?': 'enum:rectangle|circle', 'center?': 'dim2', 'width?': 'dim', 'height?': 'dim', pattern: 'enum:linear|honeycomb|radial', 'rimWidth?': 'dim', sparWidth: 'dim', slotWidth: 'dim', 'depth?': 'dim', 'angle?': 'num', 'spokeCount?': 'num' },
  web: { parent: 'ref', face: 'text', pattern: 'enum:grid|cross|diagonal|radial', 'rows?': 'num', 'columns?': 'num', 'spokeCount?': 'num', ribThickness: 'dim', height: 'dim', 'draft?': 'num', 'margin?': 'dim', 'angle?': 'num' },
  'plastic-rest': { parent: 'ref', face: 'text', center: 'dim2', 'shape?': 'enum:rectangle|stadium|circle', 'mode?': 'enum:raised|recessed|stepped', width: 'dim', 'length?': 'dim', height: 'dim', 'cornerRadius?': 'dim', 'angle?': 'num', 'draft?': 'num', 'rimWidth?': 'dim', 'recessDepth?': 'dim' },
  'living-hinge': { parent: 'ref', face: 'text', center: 'dim2', 'pattern?': 'enum:staggered|straight|lattice', hingeLength: 'dim', hingeWidth: 'dim', slitWidth: 'dim', slitPitch: 'dim', bridgeWidth: 'dim', 'depth?': 'dim', 'angle?': 'num' },
  'frame-base-plate': { parent: 'ref', face: 'text', center: 'dim2', width: 'dim', length: 'dim', thickness: 'dim', 'cornerRadius?': 'dim', 'boltPattern?': 'enum:4-bolt|2-bolt|none', 'boltHoleDiameter?': 'dim', 'boltMargin?': 'dim', 'angle?': 'num', 'join?': 'bool' },
  'frame-lug': { parent: 'ref', face: 'text', center: 'dim2', 'style?': 'enum:single|clevis', width: 'dim', height: 'dim', thickness: 'dim', holeDiameter: 'dim', 'clevisGap?': 'dim', 'angle?': 'num', 'join?': 'bool' },
  'frame-splice': { parent: 'ref', face: 'text', center: 'dim2', length: 'dim', width: 'dim', thickness: 'dim', 'chamfer?': 'dim', boltDiameter: 'dim', 'boltsPerSide?': 'int', 'boltRows?': 'int', 'seamSpan?': 'dim', 'boltPitch?': 'dim', 'rowGauge?': 'dim', 'angle?': 'num', 'join?': 'bool' },
  'frame-clamp': { parent: 'ref', face: 'text', center: 'dim2', 'style?': 'enum:u-strap|p-clip', tubeDiameter: 'dim', bandWidth: 'dim', thickness: 'dim', earLength: 'dim', 'boltHoleDiameter?': 'dim', 'standoff?': 'dim', 'angle?': 'num', 'join?': 'bool' },
  'pipe-flange': { 'style?': 'enum:slip-on|weld-neck|blind', outerDiameter: 'dim', flangeThickness: 'dim', 'boreDiameter?': 'dim', boltCircleDiameter: 'dim', 'boltCount?': 'num', boltHoleDiameter: 'dim', 'raisedFaceDiameter?': 'dim', 'raisedFaceHeight?': 'dim', 'hubDiameter?': 'dim', 'hubHeight?': 'dim', 'neckDiameter?': 'dim', 'center?': 'dim2', 'from?': 'dim', 'rotation?': 'num' },
  'lobed-knob': { outerDiameter: 'dim', gripHeight: 'dim', 'lobeCount?': 'num', 'scallopRadius?': 'dim', 'scallopDepth?': 'dim', 'hubDiameter?': 'dim', 'hubHeight?': 'dim', 'boreDiameter?': 'dim', 'boreDepth?': 'dim', 'pocketSide?': 'enum:top|bottom|none', 'hexAcrossFlats?': 'dim', 'hexDepth?': 'dim', 'topChamfer?': 'dim', 'center?': 'dim2', 'from?': 'dim', 'rotation?': 'num' },
  'ratchet-wheel': { outerDiameter: 'dim', toothCount: 'num', toothDepth: 'dim', thickness: 'dim', 'tipLand?': 'dim', 'rakeAngle?': 'num', 'hand?': 'enum:ccw|cw', 'hubDiameter?': 'dim', 'hubHeight?': 'dim', 'boreDiameter?': 'dim', 'keywayWidth?': 'dim', 'keywayDepth?': 'dim', 'center?': 'dim2', 'from?': 'dim', 'rotation?': 'num' },
  'geneva-wheel': { slotCount: 'num', centerDistance: 'dim', pinDiameter: 'dim', 'slotClearance?': 'dim', thickness: 'dim', 'lockingRadius?': 'dim', 'hubDiameter?': 'dim', 'hubHeight?': 'dim', 'boreDiameter?': 'dim', 'keywayWidth?': 'dim', 'keywayDepth?': 'dim', 'center?': 'dim2', 'from?': 'dim', 'rotation?': 'num' },
  handwheel: { outerDiameter: 'dim', 'rimDiameter?': 'dim', 'spokeCount?': 'num', 'spokeWidth?': 'dim', 'spokeThickness?': 'dim', 'hubDiameter?': 'dim', 'hubHeight?': 'dim', 'boreDiameter?': 'dim', 'keywayWidth?': 'dim', 'keywayDepth?': 'dim', 'handleHeight?': 'dim', 'handleDiameter?': 'dim', 'center?': 'dim2', 'from?': 'dim', 'rotation?': 'num' },
  'eye-bolt': { 'style?': 'enum:bolt|nut', eyeInnerDiameter: 'dim', ringDiameter: 'dim', shoulderDiameter: 'dim', shoulderHeight: 'dim', 'shankDiameter?': 'dim', 'shankLength?': 'dim', 'boreDiameter?': 'dim', 'boreDepth?': 'dim', 'center?': 'dim2', 'from?': 'dim', 'rotation?': 'num' },
  'shaft-collar': { 'style?': 'enum:set-screw|split-clamp', boreDiameter: 'dim', outerDiameter: 'dim', width: 'dim', 'chamfer?': 'dim', 'screwDiameter?': 'dim', 'screwCount?': 'num', 'slitWidth?': 'dim', 'center?': 'dim2', 'from?': 'dim', 'rotation?': 'num' },
  bellcrank: { 'armAngle?': 'num', arm1Length: 'dim', arm2Length: 'dim', thickness: 'dim', 'pivotOuterDiameter?': 'dim', 'pivotBoreDiameter?': 'dim', 'endOuterDiameter?': 'dim', 'endBoreDiameter?': 'dim', 'hubHeight?': 'dim', 'slotLength?': 'dim', 'slotWidth?': 'dim', 'keywayWidth?': 'dim', 'keywayDepth?': 'dim', 'center?': 'dim2', 'from?': 'dim', 'rotation?': 'num' },
  't-slot-nut': { 'style?': 'enum:din-508|extrusion', flangeWidth: 'dim', flangeThickness: 'dim', neckWidth: 'dim', neckHeight: 'dim', length: 'dim', 'boreDiameter?': 'dim', 'boreDepth?': 'dim', 'neckBevel?': 'dim', 'center?': 'dim2', 'from?': 'dim', 'rotation?': 'num' },
  'clevis-fork': { forkLength: 'dim', forkWidth: 'dim', forkHeight: 'dim', slotWidth: 'dim', slotDepth: 'dim', 'pinBoreDiameter?': 'dim', 'shankDiameter?': 'dim', 'shankLength?': 'dim', 'rodBoreDiameter?': 'dim', 'rodBoreDepth?': 'dim', 'center?': 'dim2', 'from?': 'dim', 'rotation?': 'num' },
  turnbuckle: { 'style?': 'enum:open-body|hex-body', bodyLength: 'dim', bodyWidth: 'dim', 'bodyHeight?': 'dim', 'windowLength?': 'dim', 'windowWidth?': 'dim', 'bossDiameter?': 'dim', 'bossLength?': 'dim', 'boreDiameter?': 'dim', 'center?': 'dim2', 'from?': 'dim', 'rotation?': 'num' },
  'jaw-coupling': { outerDiameter: 'dim', hubLength: 'dim', jawHeight: 'dim', 'jawCount?': 'num', 'jawInnerDiameter?': 'dim', 'jawFillRatio?': 'num', 'boreDiameter?': 'dim', 'keywayWidth?': 'dim', 'keywayDepth?': 'dim', 'setScrewDiameter?': 'dim', 'center?': 'dim2', 'from?': 'dim', 'rotation?': 'num' },
  'pillow-block': { boreDiameter: 'dim', housingOuterDiameter: 'dim', centerHeight: 'dim', housingWidth: 'dim', baseLength: 'dim', baseWidth: 'dim', baseThickness: 'dim', 'boltSpacing?': 'dim', 'boltHoleDiameter?': 'dim', 'boltSlotLength?': 'dim', 'greaseBossHeight?': 'dim', 'center?': 'dim2', 'from?': 'dim', 'rotation?': 'num' },
  'frame-corner-bracket': { 'gussetStyle?': 'enum:twin-side|center|none', legLength: 'dim', legHeight: 'dim', width: 'dim', wallThickness: 'dim', 'gussetThickness?': 'dim', 'boltDiameter?': 'dim', 'slotLength?': 'dim', 'holesPerLeg?': 'num', 'center?': 'dim2', 'from?': 'dim', 'rotation?': 'num' },
  'wing-nut': { 'boreDiameter?': 'dim', 'boreDepth?': 'dim', hubDiameter: 'dim', hubHeight: 'dim', 'flangeDiameter?': 'dim', 'flangeHeight?': 'dim', wingSpan: 'dim', wingHeight: 'dim', wingThickness: 'dim', 'wingTipRadius?': 'dim', 'center?': 'dim2', 'from?': 'dim', 'rotation?': 'num' },
  'rod-end': { 'shankStyle?': 'enum:male|female', boreDiameter: 'dim', ballWidth: 'dim', headDiameter: 'dim', headThickness: 'dim', centerToEnd: 'dim', shankDiameter: 'dim', 'shankBoreDiameter?': 'dim', 'shankBoreDepth?': 'dim', 'wrenchFlat?': 'dim', 'center?': 'dim2', 'from?': 'dim', 'rotation?': 'num' },
  'cell-grid': { parent: 'ref', face: 'text', mode: 'enum:raised|cut', cellShape: 'enum:diamond|hex|square|circle|sketch', 'cellSketch?': 'sketch', 'pitch?': 'dim', 'pitchX?': 'dim', 'pitchY?': 'dim', 'cellSize?': 'dim', 'wallWidth?': 'dim', 'ribWidth?': 'dim', 'web?': 'dim', 'stagger?': 'num', 'cellAngle?': 'num', 'flip?': 'bool', 'cellOrigin?': 'dim2', 'clip?': 'enum:whole|free', 'minClippedAreaRatio?': 'num', 'depth?': 'dim', 'through?': 'bool', 'draft?': 'num', 'margin?': 'dim', 'angle?': 'num', 'sketch?': 'sketch', 'boundary?': 'enum:rectangle|circle', 'center?': 'dim2', 'width?': 'dim', 'height?': 'dim', 'maxCells?': 'num' },
  'offset-face': { parent: 'ref', faces: 'names1', 'distance?': 'num', 'target?': 'any' },
  'cylindrical-wrap': { parent: 'ref', faces: 'names1', rectangle: 'any', height: 'dim' },
  'project-curve': { parent: 'ref', faces: 'names1', 'sketch?': 'sketch', 'curves?': 'any', mode: 'enum:along-direction|closest-point', 'direction?': 'vec3', 'trimToFace?': 'bool', 'name?': 'text' },
  'surface-emboss': { parent: 'ref', faces: 'names1', 'sketch?': 'sketch', 'sketches?': 'any', 'text?': 'any', mode: 'enum:emboss|deboss|split-face', 'depth?': 'dim', 'projection?': 'enum:along-direction|closest-point', 'direction?': 'vec3', 'tolerance?': 'num', 'name?': 'text' },
  // (B2: thickness and side are listed only so their refusal names exact thicken, #2258.)
  'band-surface': { 'version?': 'any', a: 'any', b: 'any', 'flip?': 'bool', 'thickness?': 'any', 'side?': 'any' },
  'blend-surface': { 'version?': 'any', a: 'any', b: 'any', 'continuity?': 'enum:g0|g1|g2', 'bulge1?': 'num', 'bulge2?': 'num', 'flipA?': 'bool', 'flipB?': 'bool', 'reverse?': 'bool' },
  'network-surface': { 'version?': 'any', 'uCurves?': 'any', 'vCurves?': 'any', 'uSides?': 'any', 'vSides?': 'any', 'intersectionTolerance?': 'num', 'width?': 'dim', 'depth?': 'dim', 'uCrown?': 'dim', 'vCrown?': 'dim', 'centerHeight?': 'dim', 'twist?': 'num', 'origin?': 'vec3', 'xAxis?': 'vec3', 'normal?': 'vec3', 'mode?': 'enum:smooth|ruled', 'uSamples?': 'num', 'vSamples?': 'num', 'flip?': 'bool' },
  'surface-patch': { version: 'any', 'sides?': 'any', 'curves?': 'any', 'continuity?': 'enum:C0|G1', 'bulge?': 'num' },
  'surface-extrude': { version: 'any', 'sketch?': 'sketch', 'edgeIndices?': 'any', 'parent?': 'ref', 'edges?': 'any', 'directionAxis?': 'any', 'referenceFace?': 'text', distance: 'dim', 'direction?': 'enum:one|symmetric|two', 'distance2?': 'dim', 'draftAngle?': 'num', 'flip?': 'bool' },
  'surface-revolve': { version: 'any', sketch: 'sketch', 'axis?': 'any', 'angle?': 'num', 'direction?': 'enum:one|symmetric|two', 'angle2?': 'num', 'flip?': 'bool' },
  'rail-revolve': { 'version?': 'any', profile: 'sketch', rail: 'sketch', 'axis?': 'any', 'scaleMode?': 'enum:radial-proportional|rigid-offset', 'referenceRadius?': 'dim', 'capEnds?': 'bool', 'solid?': 'bool' },
  'surface-loft': { version: 'any', sections: 'any', 'smooth?': 'bool', 'closed?': 'bool' },
  'surface-sweep': { version: 'any', profile: 'sketch', path: 'sketch', 'orientation?': 'enum:perpendicular|parallel', 'twistAngle?': 'num', 'endScale?': 'num' },
  'offset-surface': { version: 'any', parent: 'ref', faces: 'names', distance: 'dim', 'flip?': 'bool' },
  'ruled-surface': { version: 'any', 'parent?': 'ref', 'edges?': 'any', 'referenceFace?': 'text', 'curves?': 'any', 'referenceNormal?': 'vec3', 'directionMode?': 'enum:normal|tangent|direction', length: 'dim', 'draftAngle?': 'num', 'direction?': 'vec3', 'flip?': 'bool', 'cornerMode?': 'enum:miter|split' },
  'trim-surface': { version: 'any', parent: 'ref', tool: 'any', 'keep?': 'any' },
  'extend-surface': { version: 'any', parent: 'ref', 'edges?': 'any', 'side?': 'enum:u-min|u-max|v-min|v-max', distance: 'dim', 'mode?': 'enum:linear|natural' },
  'cap-surface': { version: 'any', parent: 'ref', 'mode?': 'enum:solid|sheet' },
  'reverse-surface': { version: 'any', parent: 'ref' },
  'unstitch-surface': { version: 'any', parent: 'ref', 'faces?': 'any', 'pieces?': 'int' },
  'untrim-surface': { version: 'any', parent: 'ref', 'faces?': 'any', 'mode?': 'enum:internal|all', 'keepParent?': 'bool' },
  'boundary-fill': { version: 'any', tools: 'any', 'select?': 'any', 'consume?': 'bool' },
  'text-relief': { parent: 'ref', faces: 'names1', text: 'text', 'font?': 'any', size: 'dim', depth: 'dim', at: 'dim2', mode: 'enum:emboss|engrave', 'style?': 'enum:outline|single-line|skeleton', 'strokeWidth?': 'dim', 'tolerance?': 'num', 'tracking?': 'dim' },
  'profile-relief': { parent: 'ref', faces: 'names1', sketches: 'sketches1', depth: 'dim', mode: 'enum:emboss|engrave', 'clearance?': 'num' },
  split: { parent: 'ref', at: 'dim', axis: 'enum:x|y|z' },
  defeature: { parent: 'ref', 'removeHoles?': 'any', 'removeFillets?': 'any', 'removeChamfers?': 'any', 'removePockets?': 'any', 'removeBosses?': 'any', 'keepFaces?': 'names' },
  'split-line': { parent: 'ref', faces: 'names1', mode: 'enum:intersection|silhouette|projection', 'planeAxis?': 'enum:x|y|z', 'planeOffset?': 'dim', 'pullAxis?': 'enum:x|y|z', 'sketch?': 'sketch' },
  sew: { names: 'any', 'surfaces?': 'any', 'targets?': 'any', 'tolerance?': 'num' },
  thicken: { name: 'text', surface: 'any', thickness: 'dim', 'side?': 'enum:normal|reverse|both', 'mode?': 'enum:sampled|exact-planar|exact-cylinder' },
  shell: { parent: 'ref', thickness: 'dim', open: 'names', 'join?': 'enum:sharp|arc', 'floorThickness?': 'pos', 'ceilingThickness?': 'pos' },
  'shell-corner': { version: 'num', parent: 'ref', thickness: 'dim', open: 'names', join: 'enum:sharp|arc', 'floorThickness?': 'pos', 'ceilingThickness?': 'pos' },
  'shell-walls': { 'version?': 'num', parent: 'ref', 'opening?': 'any', 'secondOpening?': 'text', 'thirdOpening?': 'text', 'fourthOpening?': 'text', 'open?': 'names', walls: 'any', 'join?': 'enum:sharp|arc', 'sigs?': 'any' },
  draft: { parent: 'ref', faces: 'names1', angle: 'num', 'angle2?': 'num', 'pull?': 'draft-pull', 'neutral?': 'dim', 'hingeEdge?': 'text' },
  'full-round': { parent: 'ref', faces: 'names1', 'along?': 'enum:x|y' },
  'face-fillet': { parent: 'ref', faces: 'names1', radius: 'dim' },
  'face-dome': { parent: 'ref', face: 'text', height: 'pos', 'shape?': 'enum:elliptical|spherical', 'direction?': 'enum:convex|concave', 'inset?': 'num', 'continuous?': 'bool' },
  'face-thread': { parent: 'ref', face: 'text', pitch: 'pos', 'diameter?': 'pos', 'length?': 'pos', 'end?': 'enum:+|-', 'relief?': 'num', 'clearance?': 'num', 'hand?': 'enum:left', 'flankAngle?': 'dim', 'toleranceClass?': 'text', 'startOffset?': 'dim' },
  'crush-rib': { parent: 'ref', face: 'text', 'count?': 'num', 'profile?': 'enum:pointed|flat', 'height?': 'dim', 'width?': 'dim', 'leadIn?': 'dim', 'length?': 'dim', 'startOffset?': 'dim', 'angle?': 'num', 'end?': 'enum:+|-' },
  'transform-face': { parent: 'ref', faces: 'names1', mode: 'enum:translate|rotate|normal-offset|resize-cylinder', 'distance?': 'dim', 'offset?': 'dim3', 'pivot?': 'dim3', 'axis?': 'any', 'angle?': 'dim', 'radius?': 'dim' },
  // (R9, D85: a mesh body simplified; its keep and bounds are values.)
  decimate: { parent: 'ref', 'ratio?': 'num', 'triangles?': 'count', 'maxError?': 'num', 'featureAngle?': 'num' },
  'convert-mesh-to-cad': { parent: 'ref', 'planarAngle?': 'num', 'smoothAngle?': 'num', 'residualTolerance?': 'num', 'keepUnrecognizedFacets?': 'bool' },
  'base-feature': { name: 'text', brep: 'any', 'units?': 'enum:mm' },
  'fit-mesh-section': { target: 'ref', 'plane?': 'any', 'planeRef?': 'any', 'offset?': 'dim', 'lineTolerance?': 'num', 'arcTolerance?': 'num', 'minCircleVertices?': 'count' },
  chamfer: { parent: 'ref', edges: 'names1', distance: 'dim', 'distance2?': 'dim', 'angle?': 'num', 'flip?': 'bool', 'overflow?': 'enum:auto|none' },
  // (`radii`: a varying radius, R10.5a, D100; `section`: a conic or G2 section, R10.5b, D103.)
  fillet: { parent: 'ref', edges: 'names1', 'radius?': 'dim', 'radii?': 'radii', 'section?': 'section', 'keepTopEdge?': 'bool', 'rollOver?': 'bool', 'overflow?': 'enum:auto|none' },
  'blind-drill-hole': { parent: 'ref', center: 'dim2', radius: 'dim', depth: 'dim', face: 'text', 'pointAngle?': 'num' },
  hole: { parent: 'ref', center: 'dim2', radius: 'dim', 'axis?': 'enum:x|y|z', 'side?': 'enum:min|max', 'depth?': 'dim', 'thread?': 'text', 'pattern?': 'any', 'face?': 'text', 'countersink?': 'num', 'csk?': 'num', 'plane?': 'plane', 'planeRef?': 'any' },
  // (R12.1, D116: sheet metal, its rules on each feature.)
  'sheet-base': { sketch: 'sketch', thickness: 'dim', bendRadius: 'dim', 'kFactor?': 'num', 'bendTable?': 'any', 'reverse?': 'bool' },
  'sheet-corner-relief': { parent: 'ref', edges: 'names1', shape: 'enum:square|round', size: 'dim' },
  'sheet-flange': { parent: 'ref', edges: 'names1', length: 'dim', 'angleDegrees?': 'num', 'bendRadius?': 'dim', 'measure?': 'enum:outer|inner|tangent', 'position?': 'enum:material-inside|material-outside|bend-outside', 'offsets?': 'dim2', 'relief?': 'any', 'cornerOverlap?': 'enum:butt|partial|full', 'cornerGap?': 'dim', 'gap?': 'dim', 'overlapRatio?': 'num', 'flip?': 'bool' },
  'sheet-hem': { parent: 'ref', edges: 'names1', 'hemType?': 'enum:open|closed|teardrop|rolled', 'length?': 'dim', 'gap?': 'dim', 'radius?': 'dim', 'angle?': 'num', 'offsets?': 'dim2', 'flip?': 'bool' },
  'sheet-jog': { parent: 'ref', edges: 'names1', 'offset?': 'dim', 'length?': 'dim', 'angle?': 'num', 'bendRadius?': 'dim', 'offsets?': 'dim2', 'flip?': 'bool' },
  'sheet-bend': { parent: 'ref', edges: 'names1', 'distance?': 'dim', 'angle?': 'num', 'bendRadius?': 'dim', 'offsets?': 'dim2', 'flip?': 'bool' },
  'sheet-path-flange': { 'parent?': 'ref', 'edges?': 'names1', 'sketch?': 'sketch', 'segments?': 'path-segments', 'path?': 'points2', 'closed?': 'bool', 'plane?': 'plane', 'side?': 'enum:left|right', 'direction?': 'enum:up|down', 'width?': 'dim', 'height?': 'dim', 'length?': 'dim', 'angle?': 'num', 'angleDegrees?': 'num', 'thickness?': 'dim', 'bendRadius?': 'dim', 'kFactor?': 'num', 'bendTable?': 'any', 'measure?': 'enum:outer|inner|tangent', 'position?': 'enum:material-inside|material-outside|bend-outside' },
  'sheet-bead': { parent: 'ref', face: 'text', 'sketch?': 'sketch', 'segments?': 'path-segments', 'path?': 'points2', 'closed?': 'bool', width: 'dim', depth: 'dim', 'draftAngle?': 'num', 'filletRadius?': 'dim', 'endCondition?': 'enum:rounded|lance|flat', 'direction?': 'enum:up|down' },
  'sheet-louver': { parent: 'ref', face: 'text', center: 'dim2', length: 'dim', width: 'dim', height: 'dim', 'count?': 'num', 'spacing?': 'dim', 'angle?': 'num', 'direction?': 'enum:up|down' },
  'sheet-bridge-lance': { parent: 'ref', face: 'text', center: 'dim2', length: 'dim', width: 'dim', height: 'dim', 'legAngle?': 'num', 'count?': 'num', 'spacing?': 'dim', 'angle?': 'num', 'direction?': 'enum:up|down' },
  'sheet-knockout': { parent: 'ref', face: 'text', center: 'dim2', diameter: 'dim', 'outerDiameter?': 'dim', 'kerfWidth?': 'dim', 'tabCount?': 'num', 'tabWidth?': 'dim', 'angle?': 'num', 'depth?': 'dim' },
  'sheet-card-guide': { parent: 'ref', face: 'text', center: 'dim2', 'style?': 'enum:lanced|embossed', length: 'dim', slotWidth: 'dim', railHeight: 'dim', 'railWidth?': 'dim', 'leadIn?': 'dim', 'angle?': 'num' },
  'sheet-half-shear': { parent: 'ref', face: 'text', center: 'dim2', 'shape?': 'enum:round|obround', diameter: 'dim', 'slotLength?': 'dim', depth: 'dim', 'chamfer?': 'dim', 'recess?': 'bool', 'direction?': 'enum:up|down', 'angle?': 'num' },
  'sheet-lance-tab': { parent: 'ref', face: 'text', center: 'dim2', length: 'dim', width: 'dim', 'bendAngle?': 'num', 'holeDiameter?': 'dim', 'direction?': 'enum:up|down', 'angle?': 'num' },
  'sheet-flat-cut': { parent: 'ref', shape: 'enum:circle|rectangle|slot', center: 'dim2', 'diameter?': 'dim', 'width?': 'dim', 'height?': 'dim', 'length?': 'dim', 'angleDeg?': 'num', 'fixedFace?': 'text' },
  'sheet-dimple': { parent: 'ref', face: 'text', center: 'dim2', 'shape?': 'enum:round|rectangle|hex', size: 'dim', 'length?': 'dim', depth: 'dim', 'draftAngle?': 'num', 'holeDiameter?': 'dim', 'angle?': 'num', 'direction?': 'enum:up|down' },
  'sheet-convert': { parent: 'ref', face: 'text', 'thickness?': 'dim', bendRadius: 'dim', 'kFactor?': 'num', 'bendTable?': 'any' },
  'sheet-gusset': { parent: 'ref', face: 'text', width: 'dim', leg1: 'dim', 'leg2?': 'dim', 'profile?': 'enum:triangular|flat', 'stamped?': 'bool', 'count?': 'num', 'spacing?': 'dim', 'offset?': 'dim' },
  'sheet-lofted-flange': { sketchA: 'sketch', sketchB: 'sketch', thickness: 'dim', bendRadius: 'dim', 'kFactor?': 'num', 'bendTable?': 'any', 'forming?': 'enum:bent|formed', 'facetsPerQuarter?': 'num', 'side?': 'enum:outside|inside|midplane', 'seamGap?': 'dim' },
  'sheet-perforate': { parent: 'ref', face: 'text', 'boundarySketch?': 'sketch', 'sketch?': 'sketch', 'profiles?': 'any', 'plane?': 'plane', pattern: 'enum:hex|round|square|slotted', holeSize: 'dim', 'slotLength?': 'dim', pitch: 'dim', 'pitchY?': 'dim', 'margin?': 'dim', 'bendMargin?': 'dim', 'angleDegrees?': 'num' },
  'tab-and-slot': { plateA: 'ref', edges: 'names1', plateB: 'ref', faces: 'names1', length: 'dim', height: 'dim', 'count?': 'count', 'pitch?': 'dim', 'edgeOffset?': 'num', 'clearance?': 'num', 'through?': 'bool', 'slotDepth?': 'dim' },
  'finger-joint': { plateA: 'ref', plateB: 'ref', 'fingerCount?': 'count', 'fingerWidth?': 'dim', 'clearance?': 'num', 'startWithTab?': 'bool' },
  dogbone: { parent: 'ref', 'edges?': 'names', 'faces?': 'names', bitDiameter: 'dim', 'style?': 'enum:classic-dogbone|t-bone|minimal', 'flip?': 'bool' },
  // (FR1, D123: a structural member, its section by kind and dimensions — none defaulted — or a closed sketch.)
  // (FR2, D124: a frame on a skeleton; overrides set members apart.)
  // (FRf, O121: a skeleton several frames follow; a frame on one — or on a sketch's straight edges — names it in `follows`.)
  skeleton: { points: 'points3', segments: 'segments', 'name?': 'text', 'constraints?': 'any' },
  frame: { 'follows?': 'frame-follows', 'points?': 'points3', 'segments?': 'frame-segments', 'bends?': 'frame-bends', section: 'member-section', 'anchor?': 'enum:centroid|origin|bottom-left|bottom|bottom-right|left|center|right|top-left|top|top-right', 'offset?': 'dim2', 'roll?': 'num', 'mirror?': 'bool', 'up?': 'vec3', 'overrides?': 'frame-overrides', 'corners?': 'frame-corners', 'trims?': 'frame-trims' },
  'frame-member': { section: 'member-section', start: 'dim3', end: 'dim3', 'anchor?': 'enum:centroid|origin|bottom-left|bottom|bottom-right|left|center|right|top-left|top|top-right', 'offset?': 'dim2', 'roll?': 'num', 'up?': 'vec3' },
  'weld-bead': { frame: 'frame-node', on: 'any', leg: 'dim', 'inner?': 'bool' },
  'sheet-contour': { path: 'points2', 'plane?': 'plane', side: 'enum:left|right', width: 'dim', thickness: 'dim', bendRadius: 'dim', 'kFactor?': 'num', 'bendTable?': 'any' },
};
/** A member's section kinds and their fields (FR1, D123). */
const MEMBER_SECTIONS: Record<string, Spec> = {
  'rect-tube': { width: 'dim', height: 'dim', wall: 'dim', outerRadius: 'dim', 'innerRadius?': 'dim' },
  'round-tube': { diameter: 'dim', wall: 'dim' },
  angle: { legX: 'dim', legY: 'dim', thickness: 'dim', rootRadius: 'dim', toeRadius: 'dim' },
  channel: { height: 'dim', width: 'dim', web: 'dim', flange: 'dim', rootRadius: 'dim', 'toeRadius?': 'dim', 'flangeSlope?': 'dim' },
  'i-beam': { height: 'dim', width: 'dim', web: 'dim', flange: 'dim', rootRadius: 'dim', toeRadius: 'dim', flangeSlope: 'dim' },
  tslot: { size: 'dim', cells: 'enum:1|2', 'openSlots?': 'num', opening: 'dim', lip: 'dim', undercut: 'dim', depth: 'dim', bore: 'dim' },
  sketch: { sketch: 'sketch' },
  // (FRc, O117: a row of the document's section library by its id.)
  library: { id: 'library-row' },
};
const MEMBER_SECTION_HELP = 'a section {"kind": "rect-tube" | "round-tube" | "angle" | "channel" | "i-beam" | "tslot" | "sketch", …its dimensions} or {"kind": "library", "id"} (a row of the section library)';
interface CheckContext {
  readonly libraryIds: ReadonlySet<string>;
  readonly parts: readonly PartInstance[] | null;
}
const EMPTY_CHECK_CONTEXT: CheckContext = { libraryIds: new Set(), parts: [] };
const NODE_EXTRA_FIELD_SET: ReadonlySet<string> = new Set(NODE_EXTRA_FIELDS);
const PROFILE: Record<string, Spec> = {
  rectangle: { min: 'dim2', max: 'dim2' },
  circle: { center: 'dim2', radius: 'dim' },
  polygon: { points: 'points', 'closed?': 'bool' },
  loop: { segments: 'loop', 'end?': 'dim2', 'closed?': 'bool' },
  curve: { curves: 'any', 'closed?': 'bool' },
  'equation-curve': {
    mode: 'enum:parametric|explicit',
    'xExpr?': 'text',
    yExpr: 'text',
    'tMin?': 'dim',
    'tMax?': 'dim',
    'xMin?': 'dim',
    'xMax?': 'dim',
    'rangeUnit?': 'enum:mm|cm|m|in|ft|deg|rad',
    'samples?': 'num',
    'close?': 'enum:none|chord|x-axis|y-axis',
  },
  text: { texts: 'any' },
};
const ON_PLANE: Spec = { 'plane?': 'plane', 'planeRef?': 'any', 'regions?': 'loops', 'holes?': 'loops', 'texts?': 'any', 'sideTags?': 'any' };

/** A body reference as the agent writes it (`node` an index), with the body's key (by its stable id). */
const refText = (r: BodyRef, nodes: readonly ModelNode[]) => `{node ${r.node}, side ${r.side}} (body ${bodyKeyFor(nodes, r.node, r.side)})`;

export { checkSectionRow } from '../doc/sectionRow';

/** A bounded authored rectangle must agree with the compact profile that builds its geometry. */
function checkRectangleOutline(node: Record<string, unknown>): string | null {
  const { outline, min, max, sideTags } = node;
  const exactFields = (value: unknown, fields: readonly string[]): value is Record<string, unknown> =>
    isObj(value) && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
  const point = (value: unknown): value is [number, number] =>
    Array.isArray(value) && value.length === 2 && Number.isFinite(value[0]) && Number.isFinite(value[1]);
  const same = (value: unknown, expected: readonly number[]) =>
    Array.isArray(value) && value.length === expected.length && expected.every((n, i) => value[i] === n);
  if (node.kind !== 'sketch') return 'kind must be the string sketch';
  if (node.plane !== undefined || node.holes !== undefined || node.regions !== undefined) return 'use one rectangle on the default XY plane';
  if (!point(min) || !point(max)) return 'use ordered numeric min and max bounds';
  const [x0, y0] = min, [x1, y1] = max;
  if (x0 >= x1 || y0 >= y1) return 'use ordered numeric min and max bounds';
  if (!exactFields(outline, ['points', 'lengths', 'hv'])) return 'only points, lengths and hv are supported';
  const points: [number, number][] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const given = outline.points;
  if (!Array.isArray(given) || given.length !== 4 || !points.every((p, i) => same(given[i], p))) {
    return 'points must follow the four rectangle corners counter-clockwise from min';
  }
  const hv = { h: [0, 2], v: [1, 3] };
  if (!exactFields(outline.hv, ['h', 'v']) || !same(outline.hv.h, hv.h) || !same(outline.hv.v, hv.v)) {
    return 'keep horizontal edges 0 and 2 and vertical edges 1 and 3';
  }
  if (!exactFields(outline.lengths, ['0', '1'])) return 'supply driving lengths for edges 0 and 1';
  const { 0: width, 1: depth } = outline.lengths;
  // Match the existing numerical XY solver's linear residual in mm.
  if (typeof width !== 'number' || !Number.isFinite(width) || typeof depth !== 'number' || !Number.isFinite(depth) ||
      Math.abs(width - (x1 - x0)) > 1e-7 || Math.abs(depth - (y1 - y0)) > 1e-7) return 'driving lengths must match the rectangle bounds';
  if (sideTags !== undefined) {
    if (!exactFields(sideTags, ['outer']) || !Array.isArray(sideTags.outer) || sideTags.outer.length !== 4 ||
        !Array.from(sideTags.outer).every(tag => typeof tag === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(tag)) ||
        new Set(sideTags.outer).size !== 4) return 'sideTags.outer must contain four distinct identifiers';
  }
  const solved = solveShape({ kind: 'polygon', closed: true, points, hv, lengths: { 0: width, 1: depth } });
  return solved.ok && solved.dof === 0 ? null : 'the two lengths must define a valid numerical rectangle';
}

/** Why the node cannot be appended to `nodes`, or null. */
export function checkNode(node: unknown, nodes: readonly ModelNode[], parameters: Record<string, number>, sections: readonly { id: string }[] = [], parts: readonly PartInstance[] | null = []): string | null {
  if (!isObj(node)) return 'A feature is an object with a "kind".';
  const ctx: CheckContext = { libraryIds: new Set(sections.map(r => r.id)), parts };
  const kind = String(node.kind);
  if (kind === 'import' || kind === 'mesh' || kind === 'point-cloud') return 'STEP, STL, OBJ and point cloud files are opened from a file, not written in chat.';
  let spec: Spec;
  if (kind === 'sketch') {
    const p = PROFILE[String(node.profile)];
    if (node.profile === 'band' || 'band' in node || 'construction' in node) return 'A band sketch and construction shapes are made in the Studio sketcher, not written in chat (v1).';
    if (!p) return `A sketch's "profile" is one of ${Object.keys(PROFILE).join(', ')}.`;
    if (node.profile === 'polygon' && node.closed === false) {
      spec = { profile: 'any', points: 'open-points', 'closed?': 'bool', ...ON_PLANE };
    } else if (node.profile === 'loop' && node.closed === false) {
      spec = { profile: 'any', segments: 'open-loop', 'end?': 'dim2', 'closed?': 'bool', ...ON_PLANE };
    } else {
      spec = { profile: 'any', ...p, ...ON_PLANE, ...(node.profile === 'rectangle' ? { 'outline?': 'any' } : {}) };
    }
    if (node.profile === 'rectangle' && node.outline !== undefined) {
      const why = checkRectangleOutline(node);
      if (why) return `sketch.outline: ${why}`;
    }
    if (node.profile === 'equation-curve') {
      if (typeof node.yExpr === 'string') {
        const mode = node.mode === 'explicit' ? 'explicit' : 'parametric';
        const hasReq = mode === 'parametric'
          ? typeof node.xExpr === 'string' && node.tMin !== undefined && node.tMax !== undefined
          : node.xMin !== undefined && node.xMax !== undefined;
        if (!hasReq) return mode === 'parametric' ? 'sketch: parametric equation-curve requires xExpr, tMin, and tMax.' : 'sketch: explicit equation-curve requires xMin and xMax.';
        const resolved = resolveEquationCurveInput(node as never, parameters);
        if ('error' in resolved) return `sketch: ${resolved.error}`;
        const eqErr = equationCurveError(resolved, parameters);
        if (eqErr) return `sketch: ${eqErr}`;
      }
    }
  } else {
    if (!SPECS[kind]) return `Unknown feature kind "${kind}". Kinds: sketch, ${Object.keys(SPECS).join(', ')}.`;
    spec = SPECS[kind];
  }
  const fields = new Map(Object.entries(spec).map(([k, t]) => [k.replace(/\?$/, ''), { type: t, optional: k.endsWith('?') }]));
  // (`id`, a feature's stable id, and `rematched` may come along from a document read back; the studio keeps them.)
  // (O142: bought or made, the person's override — true or false.)
  if ('bought' in node && typeof (node as { bought?: unknown }).bought !== 'boolean') return `${kind}: bought is true or false (unset: the BOM's default for its kind).`;
  for (const key of Object.keys(node)) if (key !== 'kind' && !NODE_EXTRA_FIELD_SET.has(key) && !fields.has(key)) return `${kind}: unknown field "${key}" (fields: ${[...fields.keys()].join(', ')}).`;
  const leaves = leafBodies(nodes);
  if (kind === 'bearing' && node.housing !== undefined && node.housingRef !== undefined) return '[BEARING_HOUSING_REFERENCE] housing and housingRef are mutually exclusive';
  for (const [key, { type, optional }] of fields) {
    const v = node[key];
    if (v === undefined) { if (optional) continue; return `${kind}: "${key}" is required.`; }
    const why = checkValue(v, type, nodes, parameters, leaves, ctx);
    if (why) return `${kind}.${key}: ${why}`;
  }
  if (kind === 'loft' && Object.hasOwn(node, 'guides')) {
    if (node.guides === undefined) return 'loft.guides: give two quadratic Bézier guides or omit the field';
    if (Object.hasOwn(node, 'guide')) return 'loft.guides: use either guide or guides';
    if (node.smooth === true) return 'loft.guides: use ruled sections';
    if (!Array.isArray(node.sections) || (node.sections.length !== 2 && node.sections.length !== 3))
      return 'loft.sections: two guides need two or three sections';
    const position = Object.hasOwn(node.sections[0], 'frame') ? 'frame' : 'z';
    if (node.sections.some(section => !Object.hasOwn(section, position) || Object.keys(section).some(key => key !== 'sketch' && key !== position)))
      return 'loft.sections: use either heights or explicit frames for every section';
  }
  if (kind === 'fillet' && node.radius === undefined && node.radii === undefined) return 'fillet: "radius" or "radii" is required.';
  if (kind === 'finger-joint' && node.fingerCount === undefined && node.fingerWidth === undefined) return 'finger-joint: "fingerCount" or "fingerWidth" is required.';
  if (kind === 'dogbone' && (!Array.isArray(node.edges) || !node.edges.length) && (!Array.isArray(node.faces) || !node.faces.length)) return 'dogbone: give at least one edge or pocket face.';
  if (kind === 'sheet-path-flange') {
    if (node.height === undefined && node.length === undefined) return 'sheet-path-flange: "height" or "length" is required.';
    if (node.parent !== undefined && (!Array.isArray(node.edges) || !node.edges.length)) return 'sheet-path-flange: attached mode requires "edges".';
    if (node.parent === undefined && node.sketch === undefined && node.segments === undefined && node.path === undefined) {
      return 'sheet-path-flange: give "parent" + "edges", or a standalone "sketch", "segments", or "path".';
    }
    if (node.parent === undefined && (node.thickness === undefined || node.bendRadius === undefined || (node.kFactor === undefined && node.bendTable === undefined))) {
      return 'sheet-path-flange: standalone mode requires thickness, bendRadius, and kFactor or bendTable.';
    }
  }
  if (kind === 'sheet-bead' && node.sketch === undefined && node.segments === undefined && node.path === undefined) {
    return 'sheet-bead: give "sketch", "segments", or "path".';
  }
  if (kind === 'tab-and-slot' && node.through === false && node.slotDepth === undefined) return 'tab-and-slot: "slotDepth" is required when "through" is false.';
  if (kind === 'thin-extrude') {
    const srcCount = (node.sketch !== undefined ? 1 : 0) + (node.curves !== undefined ? 1 : 0) + (node.path !== undefined ? 1 : 0);
    if (srcCount !== 1) return 'thin-extrude: give exactly one of "sketch", "curves", or "path".';
    if (node.op && node.op !== 'new' && node.target === undefined) return 'thin-extrude: "target" is required when "op" is join, cut, or intersect.';
  }
  if ((kind === 'fillet' || kind === 'chamfer') && (node.edges as string[]).some(e => ellipseSideEdge(nodes, e))) return `${kind}.edges: ${ELLIPSE_SIDE_EDGE_REFUSAL}`;
  if (kind === 'align') return alignRecipeProblem(node, nodes.length, nodes);
  if (kind === 'mirror') return mirrorReplacementProblem(node);
  if (kind === 'sew') return sewNodeProblem(node);
  if (kind === 'thicken') return thickenNodeProblem(node, parameters);
  if (kind === 'text') return textNodeProblem(node, parameters);
  if (kind === 'shell' || kind === 'shell-corner') return shellNodeFieldsProblem(node);
  if (kind === 'offset-face') return offsetFaceNodeProblem(node, nodes.length);
  if (kind === 'transform-face') {
    if (node.mode === 'translate' && node.offset === undefined) return 'transform-face.offset: required for translate mode.';
    if (node.mode === 'normal-offset' && (node.distance === undefined || !Array.isArray(node.faces) || node.faces.length !== 2)) return 'Normal offset requires two faces and a distance.';
    if (node.mode === 'resize-cylinder' && node.radius === undefined) return 'transform-face.radius: required for resize-cylinder mode.';
    if (node.mode === 'rotate' && (node.axis === undefined || node.angle === undefined)) return 'transform-face: axis and angle are required for rotate mode.';
  }
  if (kind === 'cylindrical-wrap') return cylindricalWrapNodeProblem(node, parameters);
  if (kind === 'band-surface') return bandSurfaceNodeProblem(node, nodes, parameters);
  if (kind === 'blend-surface') return blendSurfaceNodeProblem(node, nodes, parameters);
  if (kind === 'network-surface') return networkSurfaceNodeProblem(node, nodes, parameters);
  if (kind === 'surface-patch') return surfacePatchNodeProblem(node, nodes, parameters);
  if (kind === 'surface-extrude') return surfaceExtrudeNodeProblem(node, nodes, parameters);
  if (kind === 'surface-revolve') return surfaceRevolveNodeProblem(node, nodes, parameters);
  if (kind === 'surface-loft') return surfaceLoftNodeProblem(node, nodes);
  if (kind === 'surface-sweep') return surfaceSweepNodeProblem(node, nodes);
  if (kind === 'offset-surface') return offsetSurfaceNodeProblem(node, nodes, parameters);
  if (kind === 'ruled-surface') return ruledSurfaceNodeProblem(node, nodes, parameters);
  if (kind === 'trim-surface') return trimSurfaceNodeProblem(node, nodes, parameters);
  if (kind === 'extend-surface') return extendSurfaceNodeProblem(node, nodes, parameters);
  if (kind === 'cap-surface') return capSurfaceNodeProblem(node, nodes);
  if (kind === 'reverse-surface') return reverseSurfaceNodeProblem(node, nodes);
  if (kind === 'unstitch-surface') return unstitchSurfaceNodeProblem(node, nodes);
  if (kind === 'untrim-surface') return untrimSurfaceNodeProblem(node, nodes);
  if (kind === 'boundary-fill') return boundaryFillNodeProblem(node, nodes, parameters);
  if (kind === 'text-relief') return textReliefNodeProblem(node, parameters);
  if (kind === 'profile-relief') return profileReliefNodeProblem(node, nodes, parameters);
  if (kind === 'weld-bead') return weldBeadNodeProblem(node, nodes, parameters);
  if (kind === 'surface-emboss') {
    const why = surfaceEmbossNodeProblem(node, parameters);
    if (why) return why;
  }
  if (kind === 'fill-feature-pattern') return fillFeaturePatternProblem(node, nodes, parameters);
  if (kind === 'curve-feature-pattern') return curveFeaturePatternProblem(node, nodes, parameters);
  if (kind === 'rectangular-feature-pattern') return rectangularFeaturePatternProblem(node, nodes, parameters);
  if (kind === 'linear-feature-pattern') {
    if (node.source !== undefined) return priorLinearFeaturePatternProblem(node, nodes, parameters);
    const parentProblem = featurePatternTargetProblem(node.parent, nodes, 'Linear feature pattern');
    if (parentProblem) return parentProblem;
    if ((node.count as number) > 64) return 'linear-feature-pattern.count: a whole number from 2 to 64';
  }
  // (FRf, O121: a frame follows a skeleton or a sketch, or has its own points and segments; a skeleton's segments name its points.)
  if (kind === 'frame' && node.follows === undefined && (node.points === undefined || node.segments === undefined)) return 'frame: give "points" and "segments", or "follows" {"skeleton": k} | {"sketch": k}.';
  if (kind === 'frame' && node.points !== undefined && node.segments !== undefined) {
    const P = (node.points as unknown[]).length, segments = node.segments as unknown[];
    for (const [k, g] of segments.entries()) {
      const indices = Array.isArray(g) ? g : [((g as Record<string, unknown>).from), ((g as Record<string, unknown>).to), ...('through' in (g as object) ? [((g as Record<string, unknown>).through)] : [])];
      if (indices.some(i => (i as number) >= P)) return `frame: segment ${k} names a point it does not have (${P} points).`;
    }
    const claimed = new Set<number>();
    for (const b of (node.bends ?? []) as { point: number; radius: unknown }[]) {
      if (b.point >= P) return 'frame.bends: a bend point must name an existing point.';
      const incident = segments.flatMap((g, i) => (Array.isArray(g) ? g.includes(b.point) : (g as { from: number }).from === b.point || (g as { to: number }).to === b.point) ? [i] : []);
      if (incident.length !== 2 || incident.some(i => claimed.has(i) || !Array.isArray(segments[i]))) return 'frame.bends: each bend needs exactly two unclaimed straight segments.';
      incident.forEach(i => claimed.add(i));
    }
  }
  if (kind === 'skeleton') { const P = (node.points as unknown[]).length, bad = (node.segments as number[][]).findIndex(g => g.some(i => i >= P)); if (bad >= 0) return `skeleton: segment ${bad} names a point it does not have (${P} points).`; }
  // (FRg, O122: its constraints by kind, indices in range; a point bound to a parameter is not solved for.)
  if (kind === 'skeleton' && node.constraints !== undefined) {
    if (!Array.isArray(node.constraints)) return 'skeleton.constraints: a list of 3D constraints ({"kind": "length", "segment": k, "value": mm} …)';
    if ((node.points as unknown[][]).some(p => p.some(v => typeof v !== 'number'))) return 'skeleton: a skeleton with constraints has numbers for its points (the solver moves them)';
    // (O140: a length's, distance's or angle's value may be a parameter's: checked as it is now.)
    let b: ReturnType<typeof boundConstraints>;
    try { b = boundConstraints(node.constraints as BoundConstraint3D[], parameters); } catch (e) { if (isRefusal(e, ...SKELETON_CODES)) return e.message; throw e; }
    const why = boundRefusal(node.points as V3[], node.segments as [number, number][], b);
    if (why) return `[SKETCH3D_INPUT] skeleton.${why}`;
  }
  if (
    kind === 'plane-along-path'
    || kind === 'tangent-plane'
    || kind === 'plane-at-angle'
    || kind === 'three-point-plane'
    || kind === 'midplane'
    || kind === 'offset-plane'
  ) return constructionPlaneNodeProblem(node, nodes.length, nodes, parameters);
  return null;
}

function checkValue(v: unknown, type: string, nodes: readonly ModelNode[], parameters: Record<string, number>, leaves: readonly BodyRef[], ctx: CheckContext = EMPTY_CHECK_CONTEXT): string | null {
  const dimSchema = dimWithParametersSchema(parameters);
  const dim = (x: unknown) => resolveDim(x, parameters) !== null;
  const strictDim = (x: unknown) => dimSchema.safeParse(x).success;
  const pair = (x: unknown) => Array.isArray(x) && x.length === 2 && x.every(dim);
  const loop = (x: unknown, minSegs = 2): string | null => {
    if (!Array.isArray(x) || x.length < minSegs) return `a loop is a list of at least ${minSegs} segment(s)`;
    for (const g of x) {
      if (!isObj(g) || !pair(g.start)) return 'each segment has a "start" [x, y]';
      if (g.kind === 'line') {
        if (Object.keys(g).some(k => k !== 'kind' && k !== 'start' && k !== 'end') || (g.end !== undefined && !pair(g.end))) {
          return 'a line segment has kind, start [x, y], and optional end [x, y]';
        }
      } else if (g.kind === 'arc') {
        if (!pair(g.center) || (g.direction !== 'ccw' && g.direction !== 'cw') || (g.end !== undefined && !pair(g.end))) {
          return 'an arc segment has start, center [x, y], direction "ccw" or "cw", and optional end [x, y]';
        }
      } else if (g.kind === 'nurbs') {
        if (typeof g.degree !== 'number' || !Number.isInteger(g.degree) || g.degree < 1 || g.degree > 5) return 'a nurbs segment needs integer degree 1..5';
        if (!Array.isArray(g.knots) || !g.knots.every(k => typeof k === 'number' && Number.isFinite(k))) return 'a nurbs segment needs numeric knots';
        if (!Array.isArray(g.controlPoints) || g.controlPoints.length < 2 || !g.controlPoints.every(pair)) return 'a nurbs segment needs controlPoints [x, y]';
        if (!Array.isArray(g.weights) || g.weights.length !== g.controlPoints.length || !g.weights.every(w => typeof w === 'number' && Number.isFinite(w) && w > 0)) return 'a nurbs segment needs positive weights matching controlPoints';
      } else return 'a segment kind is "line", "arc", or "nurbs"';
    }
    return null;
  };
  if (type.startsWith('enum:')) return type.slice(5).split('|').includes(String(v)) ? null : `one of ${type.slice(5).split('|').join(', ')}`;
  switch (type) {
    case 'any': return null;
    case 'housing-ref': return firstProblem(checkBearingHousingRef(v));
    case 'positive-index': return PositiveIntSchema.safeParse(v).success ? null : 'a positive safe integer';
    case 'shaft-node': return typeof v === 'number' && Number.isInteger(v) && nodes[v]?.kind === 'shaft' ? null : 'an existing shaft node index';
    case 'body-node': return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < nodes.length && nodes[v].kind !== 'sketch' && nodes[v].kind !== 'driven-sketch' ? null : 'an existing body node index';
    case 'text': return typeof v === 'string' ? null : 'text';
    case 'num': return FiniteNumberSchema.safeParse(v).success ? null : 'a number';
    case 'pos': return PositiveNumberSchema.safeParse(v).success ? null : 'a positive number';
    case 'bool': return typeof v === 'boolean' ? null : 'true or false';
    case 'count': return PatternCountSchema.safeParse(v).success ? null : 'a whole number of at least 2';
    case 'dim': return dim(v) ? null : 'a number (mm) or {"parameter": name} of a defined parameter';
    case 'dim2': return pair(v) ? null : 'two numbers [a, b]';
    case 'dim3': return Array.isArray(v) && v.length === 3 && v.every(dim) ? null : 'three numbers [x, y, z]';
    case 'points': return Array.isArray(v) && v.length >= 3 && v.every(pair) ? null : 'at least three [x, y] points';
    case 'open-points': return Array.isArray(v) && v.length >= 2 && v.length <= 1024 && v.every(pair) ? null : '2 to 1024 [x, y] points';
    case 'points2': return Array.isArray(v) && v.length >= 2 && v.length <= 64 && v.every(pair) ? null : '2 to 64 [x, y] points';
    case 'loop': return loop(v, 2);
    case 'open-loop': return loop(v, 1);
    case 'path-segments': {
      if (!Array.isArray(v) || v.length < 1 || v.length > 256) return '1 to 256 path segments ({kind:"line", start, end?} or {kind:"arc", start, end?, center, direction:"ccw"|"cw"})';
      for (const g of v) {
        if (!isObj(g) || !pair(g.start) || (g.end !== undefined && !pair(g.end))) return 'each segment needs start [x, y] (and optional end [x, y])';
        if (g.kind === 'line') { if (Object.keys(g).some(k => k !== 'kind' && k !== 'start' && k !== 'end')) return 'a line segment has only kind, start and optional end'; }
        else if (g.kind === 'arc') { if (!pair(g.center) || (g.direction !== 'ccw' && g.direction !== 'cw') || Object.keys(g).some(k => k !== 'kind' && k !== 'start' && k !== 'end' && k !== 'center' && k !== 'direction')) return 'an arc segment has start, optional end, center [x, y] and direction "ccw" or "cw"'; }
        else return 'a segment kind is "line" or "arc"';
      }
      return null;
    }
    case 'loops': { if (!Array.isArray(v)) return 'a list of loops'; for (const l of v) { const w = loop(l); if (w) return w; } return null; }
    case 'plane': {
      return DocPlaneSchema.safeParse(v).success ? null : 'a plane {origin, normal, xAxis}, each [x, y, z]';
    }
    case 'radii': return Array.isArray(v) && v.length >= 2 && v.length <= 16 && v.every(p => isObj(p) && Array.isArray(p.at) && p.at.length === 3 && p.at.every(x => typeof x === 'number' && Number.isFinite(x)) && dim(p.radius) && (p.atEnd === undefined || p.atEnd === true) && (p.fraction === undefined || (!p.atEnd && typeof p.fraction === 'number' && p.fraction > 1e-9 && p.fraction < 1 - 1e-9))) ? null : '2 to 16 points {"at": [x, y, z] on the edges, "radius": r, "atEnd"?: true, "fraction"?: interior straight-edge fraction}';
    case 'section': {
      return FilletSectionSchema.safeParse(v).success ? null : '{"kind": "conic", "rho": 0–1 exclusive} or {"kind": "g2", "tension"?: 0–1 exclusive}';
    }
    case 'vec3': return NonZeroVec3Schema.safeParse(v).success ? null : 'three numbers [x, y, z], not all 0';
    case 'draft-pull': return (typeof v === 'string' && ['x', 'y', 'z', '-x', '-y', '-z'].includes(v)) || NonZeroVec3Schema.safeParse(v).success ? null : 'x, y, z, -x, -y, -z, or three numbers [x, y, z], not all 0';
    case 'points3': return Array.isArray(v) && v.length >= 2 && v.length <= 1024 && v.every(p => Array.isArray(p) && p.length === 3 && p.every(dim)) ? null : '2 to 1024 [x, y, z] points';
    case 'frame-segments': {
      const index = (x: unknown) => Number.isInteger(x) && (x as number) >= 0;
      const segment = (g: unknown) => {
        if (Array.isArray(g)) return g.length === 2 && Array.from(g).every(index);
        if (!isObj(g) || !index(g.from) || !index(g.to)) return false;
        if (Object.hasOwn(g, 'through') === Object.hasOwn(g, 'center')) return false;
        return Object.keys(g).every(k => FRAME_SEGMENT_KEYS.includes(k)) &&
          (Object.hasOwn(g, 'through') ? index(g.through) : Array.isArray(g.center) && g.center.length === 3 && Array.from(g.center).every(strictDim));
      };
      return Array.isArray(v) && v.length >= 1 && v.length <= 256 && Array.from(v).every(segment) ? null : '1 to 256 [from,to], {from,to,center:[x,y,z]} or {from,to,through:point}; no extra fields';
    }
    case 'frame-bends': {
      const entry = (b: unknown) => {
        if (!isObj(b) || !Number.isInteger(b.point) || (b.point as number) < 0 || !dim(b.radius) || Object.keys(b).some(k => !FRAME_BEND_KEYS.includes(k))) return false;
        const value = resolveDim(b.radius, parameters);
        return value !== null && value > 0;
      };
      return Array.isArray(v) && v.length <= 256 && Array.from(v).every(entry) ? null : 'a list of {point:nonnegative index,radius:positive length or parameter}; no extra fields';
    }
    case 'segments': return Array.isArray(v) && v.length >= 1 && v.length <= 256 && v.every(g => Array.isArray(g) && g.length === 2 && g.every(i => Number.isInteger(i) && i >= 0)) ? null : '1 to 256 [from, to] point indices';
    case 'frame-follows': {
      // (FRf2, O125: a placed part's sketch by its stable id — the base part's frames only; the revision pinned when linked.)
      if (isObj(v) && typeof v.part === 'string') {
        if (typeof v.sketch !== 'string' || Object.keys(v).some(k => !FRAME_FOLLOW_PART_KEYS.includes(k)) || (v.revision !== undefined && typeof v.revision !== 'string')) return 'a frame follows a placed part\'s sketch as {"part": id, "sketch": its feature id, "revision"?: the part\'s revision}';
        const g = frameGeometry(nodes, { kind: 'frame', follows: v, points: [], segments: [] } as never, parameters, ctx.parts);
        return 'code' in g ? `[${g.code}] ${g.error}` : null;
      }
      if (!isObj(v) || Object.keys(v).length !== 1 || !(Number.isInteger(v.skeleton) || Number.isInteger(v.sketch))) return 'a frame follows {"skeleton": k} or {"sketch": k} (an earlier feature), or {"part": id, "sketch": feature id}';
      const k = (v.skeleton ?? v.sketch) as number, src = nodes[k], want = v.skeleton !== undefined ? 'skeleton' : 'sketch';
      if (src?.kind !== want) return `[FRAME_${want.toUpperCase()}_UNKNOWN] feature ${k} is ${src ? `a ${src.kind}` : 'not there (an earlier feature)'}, not a ${want}`;
      const g = frameGeometry(nodes, { kind: 'frame', follows: v, points: [], segments: [] } as never, parameters);
      return 'code' in g ? `[${g.code}] ${g.error}` : null;
    }
    case 'frame-overrides': {
      if (!Array.isArray(v)) return 'a list of {"member": k, …}';
      for (const o of v) {
        if (!isObj(o) || !Number.isInteger(o.member) || (o.member as number) < 0) return 'each override names its "member" (the segment\'s index)';
        const extra = Object.keys(o).find(k => !FRAME_OVERRIDE_KEYS.includes(k));
        if (extra) return `an override has no "${extra}"`;
        const why = (o.section !== undefined && checkValue(o.section, 'member-section', nodes, parameters, leaves, ctx)) || (o.anchor !== undefined && checkValue(o.anchor, SPECS.frame['anchor?'], nodes, parameters, leaves, ctx)) || (o.offset !== undefined && checkValue(o.offset, 'dim2', nodes, parameters, leaves, ctx)) || (o.roll !== undefined && checkValue(o.roll, 'num', nodes, parameters, leaves, ctx)) || (o.mirror !== undefined && checkValue(o.mirror, 'bool', nodes, parameters, leaves, ctx));
        if (why) return `override of member ${o.member}: ${why}`;
      }
      return null;
    }
    case 'frame-corners': {
      const resolved = (x: unknown) => resolveDim(x, parameters) ?? NaN;
      const length = (x: unknown, positive = false) => dim(x) && Number.isFinite(resolved(x)) && (positive ? resolved(x) > 0 : resolved(x) >= 0);
      const notch = (x: unknown) => {
        if (!isObj(x)) return false;
        if (x.kind === 'holesaw') return Object.keys(x).every(k => FRAME_CORNER_HOLESAW_KEYS.includes(k)) && length(x.diameter, true) && (x.offset === undefined || dim(x.offset) && Number.isFinite(resolved(x.offset)));
        return x.kind === 'v' && Object.keys(x).every(k => FRAME_CORNER_V_KEYS.includes(k)) && length(x.depth, true) && length(x.angle, true) && resolved(x.angle) < 180;
      };
      if (!isObj(v) || Object.keys(v).some(k => !FRAME_CORNER_TOP_KEYS.includes(k))) return 'corners has default, multi, tee, gap and at only';
      if (v.default !== undefined && !FRAME_CORNER_DEFAULT_KINDS.includes(String(v.default))) return 'corners.default: mitre, butt or none';
      if (v.multi !== undefined && !FRAME_CORNER_MULTI_KINDS.includes(String(v.multi))) return 'corners.multi: order or none';
      if (v.tee !== undefined && !FRAME_CORNER_TEE_KINDS.includes(String(v.tee))) return 'corners.tee: butt, cope or none';
      if (v.gap !== undefined && !length(v.gap)) return 'corners.gap: a nonnegative finite length or parameter';
      const entry = (e: unknown) => isObj(e) && Number.isInteger(e.point) && (e.point as number) >= 0 && FRAME_CORNER_KINDS.includes(String(e.kind)) && (e.through === undefined || Number.isInteger(e.through) && (e.through as number) >= 0) && (e.trim === undefined || e.trim === 'face' || e.trim === 'envelope') && (e.order === undefined || Array.isArray(e.order) && Array.from(e.order).every(m => Number.isInteger(m))) && (e.gap === undefined || length(e.gap)) && (e.notch === undefined || e.kind === 'cope' && notch(e.notch) && resolved(e.gap ?? v.gap ?? 0) === 0) && Object.keys(e).every(k => FRAME_CORNER_ENTRY_KEYS.includes(k));
      if (v.at !== undefined && (!Array.isArray(v.at) || !Array.from(v.at).every(entry))) return 'corners.at: exact point/kind/through/trim/order/gap/notch records; notch needs cope and zero gap, holesaw diameter/offset in mm or V depth mm/included angle 0–180 exclusive';
      if (Array.isArray(v.at) && new Set(v.at.map(e => (e as { point: number }).point)).size !== v.at.length) return 'corners.at: each point occurs once';
      return null;
    }
    case 'frame-trims': {
      if (!Array.isArray(v)) return 'a list of {"member": k, "end": "start" | "end", "plane": {origin, normal}} or {…, "body": Ref}';
      for (const t of v) {
        if (!isObj(t) || !Number.isInteger(t.member) || (t.end !== 'start' && t.end !== 'end')) return 'each trim names its "member" and its "end" (start or end)';
        if ((t.plane === undefined) === (t.body === undefined)) return 'a trim takes a "plane" or a "body" (one of them)';
        if (t.plane !== undefined) { const why = checkValue(t.plane, 'trim-plane', nodes, parameters, leaves, ctx); if (why) return why; }
        if (t.body !== undefined) { const why = checkValue(t.body, 'ref', nodes, parameters, leaves, ctx); if (why) return `trim body: ${why}`; }
        if (Object.keys(t).some(k => !['member', 'end', 'plane', 'body'].includes(k))) return 'a trim has member, end and a plane or a body';
      }
      return null;
    }
    case 'trim-plane': {
      return isObj(v) && isVec3(v.origin) && isVec3(v.normal) && Object.keys(v).every(k => k === 'origin' || k === 'normal') ? null : 'a trim plane {"origin": [x, y, z], "normal": [x, y, z]}';
    }
    case 'member-section': {
      // (Each kind's dimensions, every one given: the kernel takes no default size or radius, D122.)
      if (!isObj(v)) return MEMBER_SECTION_HELP;
      const fields = MEMBER_SECTIONS[String(v.kind)];
      if (!fields) return MEMBER_SECTION_HELP;
      for (const [key, t] of Object.entries(fields)) {
        const optional = key.endsWith('?'), k = optional ? key.slice(0, -1) : key;
        if (v[k] === undefined) { if (optional) continue; return `a ${String(v.kind)} section needs "${k}"`; }
        const why = checkValue(v[k], t, nodes, parameters, leaves, ctx); if (why) return `section ${k}: ${why}`;
      }
      const extra = Object.keys(v).find(k => k !== 'kind' && !(k in fields) && !(`${k}?` in fields));
      return extra ? `a ${String(v.kind)} section has no "${extra}"` : null;
    }
    case 'library-row': return typeof v === 'string' && ctx.libraryIds.has(v) ? null : `[FRAME_SECTION_UNKNOWN] no row "${String(v)}" in the section library (rows: ${[...ctx.libraryIds].join(', ') || 'none — load them with features.frame_sections'})`;
    case 'names': return Array.isArray(v) && v.every(n => typeof n === 'string') ? null : 'a list of face or edge names';
    case 'names1': return Array.isArray(v) && v.length > 0 && v.every(n => typeof n === 'string') ? null : 'a non-empty list of edge names';
    case 'sketch': {
      if (!Number.isInteger(v) || (v as number) < 0 || (v as number) >= nodes.length) return `the index of an earlier sketch (0–${nodes.length - 1})`;
      return (nodes[v as number].kind === 'sketch' || nodes[v as number].kind === 'driven-sketch') ? null : `feature ${v} is a ${nodes[v as number].kind}, not a sketch`;
    }
    case 'sketches1': {
      if (!Array.isArray(v) || v.length < 1 || v.length > 64) return '1 to 64 distinct earlier sketch indices';
      if (new Set(v).size !== v.length) return 'distinct earlier sketch indices (no duplicates)';
      for (const idx of v) {
        const w = checkValue(idx, 'sketch', nodes, parameters, leaves, ctx);
        if (w) return w;
      }
      return null;
    }
    case 'frame-node': return typeof v === 'number' && Number.isInteger(v) && nodes[v]?.kind === 'frame' ? null : 'an existing frame node index';
    case 'loft-guide-pair': {
      if (!Array.isArray(v) || v.length !== 2) return 'two ordered quadratic Bézier guides';
      for (const [i, guide] of v.entries()) {
        if (!isObj(guide) || guide.kind !== 'quadratic-bezier') return `guide ${i + 1} must be quadratic-bezier`;
        const why = checkValue(guide, 'loft-guide', nodes, parameters, leaves);
        if (why) return `guide ${i + 1}: ${why}`;
      }
      return null;
    }
    case 'loft-guide': {
      // (CG1.3: a general guide, a polynomial B-spline on sections stacked by z; its knots and shape are the kernel's to admit.)
      if (isObj(v) && v.kind === 'nurbs') {
        if (Object.keys(v).sort().join(',') !== 'controlPoints,degree,kind,knots') return 'a nurbs guide is {kind, degree, knots, controlPoints}';
        const p = v.degree;
        if (typeof p !== 'number' || !Number.isInteger(p) || p < 1 || p > 5) return 'a nurbs guide degree from 1 to 5';
        if (!Array.isArray(v.controlPoints) || v.controlPoints.length < p + 1 || v.controlPoints.length > 64 || !Array.from(v.controlPoints).every(q => Array.isArray(q) && q.length === 3 && [0, 1, 2].every(i => typeof q[i] === 'number' && Number.isFinite(q[i])))) return `${p + 1} to 64 finite world-mm control points`;
        if (!Array.isArray(v.knots) || v.knots.length !== v.controlPoints.length + p + 1 || !Array.from(v.knots).every(x => typeof x === 'number' && Number.isFinite(x))) return 'finite knots, as many as the control points plus the degree plus one';
        return null;
      }
      if (!isObj(v) || Object.keys(v).length !== 2 || !Object.hasOwn(v, 'kind') || !Object.hasOwn(v, 'controlPoints') || (v.kind !== 'quadratic-bezier' && v.kind !== 'cubic-bezier')) return 'an explicit quadratic-bezier, cubic-bezier or nurbs guide';
      const count = v.kind === 'quadratic-bezier' ? 3 : 4;
      if (!Array.isArray(v.controlPoints) || v.controlPoints.length !== count || !Array.from(v.controlPoints).every(p => Array.isArray(p) && p.length === 3 && [0, 1, 2].every(i => typeof p[i] === 'number' && Number.isFinite(p[i])))) return `exactly ${count} finite world-mm control points`;
      return null;
    }
    case 'sections': {
      if (!Array.isArray(v) || v.length < 2) return 'at least two {sketch, z} sections';
      for (const s of v) {
        if (!isObj(s)) return 'each section is {sketch, z}';
        if (Object.hasOwn(s, 'frame')) {
          const frame = s.frame;
          if (Object.keys(s).some(key => key !== 'sketch' && key !== 'frame') || !isObj(frame) || Object.keys(frame).length !== 3 || !['origin', 'xAxis', 'yAxis'].every(key => {
            const p = frame[key];
            return Object.hasOwn(frame, key) && Array.isArray(p) && p.length === 3 && [0, 1, 2].every(i => typeof p[i] === 'number' && Number.isFinite(p[i]));
          })) return 'each framed section is {sketch, frame:{origin,xAxis,yAxis}} with finite 3D points and no z';
        } else if (!dim(s.z)) return 'each section is {sketch, z}';
        const w = checkValue(s.sketch, 'sketch', nodes, parameters, leaves); if (w) return w;
      }
      return null;
    }
    case 'path': {
      if (!Array.isArray(v) || !v.length) return 'a list of steps';
      for (const s of v) {
        if (isObj(s) && s.kind === 'straight' && dim(s.length)) continue;
        if (isObj(s) && s.kind === 'bend' && dim(s.radius) && typeof s.angle === 'number' && ['x', '-x', 'y', '-y'].includes(String(s.toward))) continue;
        return 'each step is {kind:"straight", length} or {kind:"bend", radius, angleDegrees, toward: "x"|"-x"|"y"|"-y"}';
      }
      return null;
    }
    case 'ref': {
      if (!isObj(v) || !Number.isInteger(v.node) || !SideSchema.safeParse(v.side).success) return 'a body reference {node, side: "solid"} (split halves: "negative" / "positive"; solids of a STEP file: "part0", "part1", …)';
      const r = v as unknown as BodyRef;
      return leaves.some(l => l.node === r.node && l.side === r.side) ? null : `${refText(r, nodes)} is not a visible body${leaves.length ? ` (bodies now: ${leaves.map(l => refText(l, nodes)).join(', ')})` : ' (there are no bodies yet)'}`;
    }
  }
  return `unchecked type ${type}`;
}

export { renumber };
/** A node's names (fillet and chamfer edges, shell openings, draft faces, holes, sigs) with feature ids replaced. */
export function renameNode(node: ModelNode, rename: (id: string) => string): ModelNode {
  const r = (name: string) => renameFeatureIds(name, rename);
  const withExtras = <T extends ModelNode>(out: T): T => {
    const next = { ...out } as T & { sigs?: Record<string, unknown>; rematched?: Record<string, string> };
    if (out.sigs) next.sigs = Object.fromEntries(Object.entries(out.sigs).map(([name, sig]) => [r(name), sig]));
    if (out.rematched) next.rematched = Object.fromEntries(Object.entries(out.rematched).map(([k, v]) => [r(k), r(v)]));
    return next;
  };
  if (node.kind === 'region-extrude') return withExtras({ ...node, sourceFeature: rename(node.sourceFeature) });
  if ((node.kind === 'union' || node.kind === 'difference') && node.made?.command === 'offset-face'
    && typeof node.made.values?.face === 'string') return withExtras({ ...node, made: { ...node.made, values: { ...node.made.values, face: r(node.made.values.face) } } });
  if (node.kind === 'plane-along-path' && node.source.kind === 'edge') return withExtras({
    ...node,
    source: { ...node.source, edge: r(node.source.edge) },
  });
  if (node.kind === 'tangent-plane' || node.kind === 'plane-at-angle' || node.kind === 'three-point-plane' || node.kind === 'midplane' || node.kind === 'offset-plane') {
    const rPlanar = (s: Extract<ModelNode, { kind: 'midplane' }>['a']): typeof s =>
      s.kind === 'face' ? { ...s, faces: s.faces.map(r) } : s;
    const rPt = (p: Extract<ModelNode, { kind: 'three-point-plane' }>['points'][number]): typeof p =>
      p.kind === 'edge-end' ? { ...p, edge: r(p.edge) } : p;
    if (node.kind === 'tangent-plane') {
      return withExtras({
        ...node,
        source: { ...node.source, faces: node.source.faces.map(r) },
        ...(node.referencePoint ? { referencePoint: rPt(node.referencePoint) } : {}),
        ...(node.parallelPlane ? { parallelPlane: rPlanar(node.parallelPlane) } : {}),
      });
    }
    if (node.kind === 'plane-at-angle') {
      return withExtras({
        ...node,
        axis: node.axis.kind === 'edge' ? { ...node.axis, edge: r(node.axis.edge) } : node.axis,
        ...(node.referencePlane ? { referencePlane: rPlanar(node.referencePlane) } : {}),
      });
    }
    if (node.kind === 'three-point-plane') {
      return withExtras({ ...node, points: [rPt(node.points[0]), rPt(node.points[1]), rPt(node.points[2])] });
    }
    if (node.kind === 'offset-plane') {
      return withExtras({ ...node, source: rPlanar(node.source) });
    }
    return withExtras({ ...node, a: rPlanar(node.a), b: rPlanar(node.b) });
  }
  if (node.kind === 'align') return withExtras({
    ...node,
    source: { ...node.source, feature: rename(node.source.feature), face: r(node.source.face) },
    target: 'plane' in node.target ? node.target : { ...node.target, feature: rename(node.target.feature), face: r(node.target.face) },
  });
  if (node.kind === 'revolve' && node.axisRef) return withExtras({
    ...node, axisRef: { ...node.axisRef, sourceFeature: rename(node.axisRef.sourceFeature), edge: r(node.axisRef.edge) },
  });
  if (node.kind === 'sketch' && node.pocketFloor) return withExtras({
    ...node, pocketFloor: { ...node.pocketFloor, sourceFeature: rename(node.pocketFloor.sourceFeature), face: r(node.pocketFloor.face) },
  });
  if (node.kind === 'thin-extrude' && node.toObject?.kind === 'body' && node.toObject.faces?.length) {
    return withExtras({ ...node, toObject: { ...node.toObject, faces: node.toObject.faces.map(r) } });
  }
  if (node.kind === 'fillet' || node.kind === 'chamfer') return withExtras({ ...node, edges: node.edges.map(r) });
  if (node.kind === 'sheet-flange' || node.kind === 'sheet-hem' || node.kind === 'sheet-jog' || node.kind === 'sheet-bend' || node.kind === 'sheet-corner-relief') return withExtras({ ...node, edges: [r(node.edges[0])] });
  if (node.kind === 'sheet-path-flange' && node.edges) return withExtras({ ...node, edges: node.edges.map(r) });
  if (node.kind === 'tab-and-slot') return withExtras({ ...node, edges: [r(node.edges[0])], faces: [r(node.faces[0])] });
  if (node.kind === 'dogbone') return withExtras({ ...node, ...(node.edges ? { edges: node.edges.map(r) } : {}), ...(node.faces ? { faces: node.faces.map(r) } : {}) });
  if (node.kind === 'shell' || node.kind === 'shell-corner') return withExtras({ ...node, open: node.open.map(r) });
  if (node.kind === 'shell-walls') {
    if ('version' in node && node.version === 2) {
      return withExtras({
        ...node,
        open: node.open.map(r),
        walls: Object.fromEntries(Object.entries(node.walls).map(([name, thickness]) => [r(name), thickness])),
      });
    }
    return withExtras({
      ...node,
      opening: node.opening === null ? null : r(node.opening),
      ...(node.secondOpening !== undefined ? { secondOpening: r(node.secondOpening) } : {}),
      ...(node.thirdOpening !== undefined ? { thirdOpening: r(node.thirdOpening) } : {}),
      ...(node.fourthOpening !== undefined ? { fourthOpening: r(node.fourthOpening) } : {}),
      walls: Object.fromEntries(Object.entries(node.walls).map(([name, thickness]) => [r(name), thickness])),
    });
  }
  if (node.kind === 'delete-face') return withExtras({ ...node, faces: node.faces.map(r) as [string, ...string[]] });
  if (node.kind === 'transform-face') return withExtras({ ...node, faces: node.faces.map(r) });
  if (node.kind === 'replace-face') return withExtras({
    ...node, faces: [r(node.faces[0])],
    target: { ...node.target, feature: rename(node.target.feature), face: r(node.target.face) },
  });
  if (node.kind === 'offset-face') {
    const { target, distance, ...rest } = node;
    const recipe = { ...rest, faces: [r(node.faces[0])] as [string] };
    return withExtras(target
      ? { ...recipe, target: { ...target, feature: rename(target.feature), face: r(target.face) } }
      : { ...recipe, distance });
  }
  if (node.kind === 'draft' && node.hingeEdge !== undefined) return withExtras({ ...node, faces: node.faces.map(r), hingeEdge: r(node.hingeEdge) });
  if (node.kind === 'draft' || node.kind === 'full-round' || node.kind === 'project-curve' || node.kind === 'surface-emboss') return withExtras({ ...node, faces: node.faces.map(r) });
  if (node.kind === 'cylindrical-wrap' || node.kind === 'text-relief' || node.kind === 'profile-relief') return withExtras({ ...node, faces: [r(node.faces[0])] });
  if (node.kind === 'face-fillet') return withExtras({ ...node, faces: [r(node.faces[0]), r(node.faces[1])] });
  if (node.kind === 'band-surface' || node.kind === 'blend-surface') return withExtras({ ...node, a: { ...node.a, edges: node.a.edges.map(r) }, b: { ...node.b, edges: node.b.edges.map(r) } });
  if (node.kind === 'surface-patch') return withExtras({ ...node, ...(node.sides ? { sides: node.sides.map(s => ({ ...s, edges: s.edges.map(r), ...(s.face ? { face: r(s.face) } : {}) })) } : {}) });
  if (node.kind === 'offset-surface') return withExtras({ ...node, faces: node.faces.map(r) });
  if (node.kind === 'ruled-surface') return withExtras({ ...node, ...(node.edges ? { edges: node.edges.map(r) } : {}), ...(node.referenceFace ? { referenceFace: r(node.referenceFace) } : {}) });
  if (node.kind === 'extend-surface') return withExtras({ ...node, ...(node.edges ? { edges: node.edges.map(r) } : {}) });
  if (node.kind === 'hole' && node.face !== undefined) return withExtras({ ...node, face: r(node.face) });
  if (node.kind === 'keyway' || node.kind === 'oring-gland' || node.kind === 'connector-opening' || node.kind === 'face-thread' || node.kind === 'face-dome' || node.kind === 'crush-rib' || node.kind === 'blind-drill-hole' || node.kind === 'split-face' || node.kind === 'sheet-bead' || node.kind === 'sheet-louver' || node.kind === 'sheet-bridge-lance' || node.kind === 'sheet-extruded-hole' || node.kind === 'sheet-knockout' || node.kind === 'sheet-dimple' || node.kind === 'sheet-convert' || node.kind === 'sheet-gusset' || node.kind === 'sheet-perforate' || node.kind === 'vent' || node.kind === 'web' || node.kind === 'plastic-rest' || node.kind === 'living-hinge' || node.kind === 'snap-groove' || node.kind === 'keyhole-slot' || node.kind === 'frame-base-plate' || node.kind === 'frame-lug' || node.kind === 'frame-clamp' || node.kind === 'frame-splice' || node.kind === 'cell-grid') return withExtras({ ...node, face: r(node.face) });
  return withExtras(node);
}
/** The persistent names a node is built on. */
const named = (n: ModelNode): readonly string[] => n.kind === 'plane-along-path' && n.source.kind === 'edge' ? [n.source.edge]
  : n.kind === 'tangent-plane' ? [...n.source.faces, ...(n.referencePoint?.kind === 'edge-end' ? [n.referencePoint.edge] : []), ...(n.parallelPlane?.kind === 'face' ? n.parallelPlane.faces : [])]
  : n.kind === 'plane-at-angle' ? [...(n.axis.kind === 'edge' ? [n.axis.edge] : []), ...(n.referencePlane?.kind === 'face' ? n.referencePlane.faces : [])]
  : n.kind === 'three-point-plane' ? n.points.flatMap(p => p.kind === 'edge-end' ? [p.edge] : [])
  : n.kind === 'midplane' ? [...(n.a.kind === 'face' ? n.a.faces : []), ...(n.b.kind === 'face' ? n.b.faces : [])]
  : n.kind === 'offset-plane' ? (n.source.kind === 'face' ? n.source.faces : [])
  : n.kind === 'draft' && n.hingeEdge !== undefined ? [...n.faces, n.hingeEdge]
  : n.kind === 'band-surface' || n.kind === 'blend-surface' ? [...n.a.edges, ...n.b.edges] : n.kind === 'surface-patch' ? (n.sides ?? []).flatMap(s => s.edges) : (n.kind === 'ruled-surface' || n.kind === 'extend-surface') && n.edges ? n.edges : n.kind === 'tab-and-slot' ? [...n.edges, ...n.faces] : n.kind === 'dogbone' ? [...(n.edges ?? []), ...(n.faces ?? [])] : n.kind === 'sheet-path-flange' ? (n.edges ?? []) : n.kind === 'fillet' || n.kind === 'chamfer' || n.kind === 'sheet-flange' || n.kind === 'sheet-hem' || n.kind === 'sheet-jog' || n.kind === 'sheet-bend' || n.kind === 'sheet-corner-relief' ? n.edges : n.kind === 'shell' || n.kind === 'shell-corner' ? n.open : n.kind === 'shell-walls' ? ('version' in n && n.version === 2 ? [...n.open, ...Object.keys(n.walls)] : [...[n.opening, n.secondOpening, n.thirdOpening, n.fourthOpening].filter((f): f is string => typeof f === 'string'), ...Object.keys(n.walls)]) : n.kind === 'draft' || n.kind === 'full-round' || n.kind === 'face-fillet' || n.kind === 'offset-face' || n.kind === 'replace-face' || n.kind === 'delete-face' || n.kind === 'transform-face' || n.kind === 'cylindrical-wrap' || n.kind === 'project-curve' || n.kind === 'surface-emboss' || n.kind === 'offset-surface' || n.kind === 'text-relief' || n.kind === 'profile-relief' ? n.faces : n.kind === 'hole' && n.face !== undefined ? [n.face] : n.kind === 'keyway' || n.kind === 'oring-gland' || n.kind === 'connector-opening' || n.kind === 'face-thread' || n.kind === 'face-dome' || n.kind === 'face-knurl' || n.kind === 'crush-rib' || n.kind === 'blind-drill-hole' || n.kind === 'split-face' || n.kind === 'sheet-bead' || n.kind === 'sheet-louver' || n.kind === 'sheet-bridge-lance' || n.kind === 'sheet-extruded-hole' || n.kind === 'sheet-knockout' || n.kind === 'sheet-dimple' || n.kind === 'sheet-convert' || n.kind === 'sheet-gusset' || n.kind === 'sheet-perforate' || n.kind === 'vent' || n.kind === 'web' || n.kind === 'plastic-rest' || n.kind === 'living-hinge' || n.kind === 'snap-groove' || n.kind === 'keyhole-slot' || n.kind === 'captive-nut-slot' || n.kind === 'panel-cutout' || n.kind === 'cable-grommet' || n.kind === 'frame-base-plate' || n.kind === 'frame-lug' || n.kind === 'frame-clamp' || n.kind === 'frame-splice' || n.kind === 'cell-grid' ? [n.face] : [];

/** A drawing dimension's edge names, renamed (null when one of them is gone). */
function renameDimension(d: DrawingDimension, rename: (name: string) => string | null): DrawingDimension | null {
  if ('edge' in d) { const edge = rename(d.edge); return edge === null ? null : { ...d, edge }; }
  // (A pitch circle's members, and a point at its centre: R14.5.)
  const ring = (r: readonly CentreRef[]) => { const out = r.map(m => { const e = rename(m.edge); return e === null ? null : { ...m, edge: e }; }); return out.some(m => m === null) ? null : out as CentreRef[]; };
  if (d.kind === 'pcd') { const r = ring(d.ring); return r ? { ...d, ring: r } : null; }
  if (d.kind === 'arc-length') { const edge = rename(d.arc.edge); return edge === null ? null : { ...d, arc: { ...d.arc, edge } }; }
  if (d.kind === 'chamfer') {
    const c = rename(d.chamfer.edge), a = rename(d.adjacent.edge);
    return c === null || a === null ? null : { ...d, chamfer: { ...d.chamfer, edge: c }, adjacent: { ...d.adjacent, edge: a } };
  }
  if (d.kind === 'radial-thickness' || d.kind === 'circle-separation') {
    const f = rename(d.first.edge), s = rename(d.second.edge);
    return f === null || s === null ? null : { ...d, first: { ...d.first, edge: f }, second: { ...d.second, edge: s } };
  }
  if (d.kind === 'cylinder-diameter') {
    const face = rename(d.cylinder.face);
    return face === null ? null : { ...d, cylinder: { ...d.cylinder, face } };
  }
  const point = (p: DimPoint): DimPoint | null => {
    if (p.at === 'com') return p;
    if (p.at === 'pcd') { const r = ring(p.ring ?? []); return r ? { ...p, edge: r[0].edge, ring: r } : null; }
    if (p.at === 'virtual-sharp' && p.second) {
      const e1 = rename(p.edge), e2 = rename(p.second.edge);
      return e1 === null || e2 === null ? null : { ...p, edge: e1, second: { ...p.second, edge: e2 } };
    }
    const e = rename(p.edge); return e === null ? null : { ...p, edge: e };
  };
  const a = d.kind === 'linear' ? point(d.a) : (() => { const e = rename(d.a.edge); return e === null ? null : { ...d.a, edge: e }; })();
  const b = d.kind === 'linear' ? point(d.b) : (() => { const e = rename(d.b.edge); return e === null ? null : { ...d.b, edge: e }; })();
  return a === null || b === null ? null : { ...d, a, b } as DrawingDimension;
}
/**
 * Records by body key (`b<k>`, `b<k>_<side>`, keyed by the stable id `n<k>` of the feature that made the body):
 * those of features gone dropped, those of `moved` ids put under the id given. Nothing else changes as features
 * are deleted or moved: the keys are not indices.
 */
function rekey<T>(rec: Record<string, T>, gone: ReadonlySet<string>, moved: ReadonlyMap<string, string> = new Map()): Record<string, T> {
  return Object.fromEntries(Object.entries(rec).flatMap(([k, v]) => {
    const m = /^b(\d+)(_.*)?$/.exec(k); if (!m) return [[k, v]];
    const id = `n${m[1]}`, to = moved.get(id);
    return to !== undefined ? [[`b${serialOf(to)}${m[2] ?? ''}`, v]] : gone.has(id) ? [] : [[k, v]];
  }));
}

/**
 * The document without feature `index` (and the sketches only it used), or why it cannot go. Everything
 * that names features by index follows: later nodes, mates on the part's own faces, drawing dimensions
 * (those that measured a removed feature are dropped: `droppedDimensions`) and render settings by body.
 */
export function deleteFeature(doc: StudioDoc, index: number): { doc: StudioDoc; removed: number[]; droppedDimensions: number } | { error: string } {
  const nodes = doc.nodes;
  if (!Number.isInteger(index) || index < 0 || index >= nodes.length) return { error: `There is no feature ${index} (features 0–${nodes.length - 1}).` };
  const users = (i: number) => nodes.flatMap((n, k) => usesOf(n, nodes).includes(i) ? [k] : []);
  const removed = new Set([index]);
  const offset = offsetFaceGroup(nodes, index);
  if (offset) {
    removed.add(offset.start);
    removed.add(offset.start + 1);
  }
  if (nodes.some(node => node.kind === 'rounded-rectangle-inset') && (removed.has(0) || removed.has(1) || removed.has(2))) {
    return { error: 'Rounded inset: deleting a feature in this stored recipe is not supported; detach it first.' };
  }
  if (nodes[index].kind !== 'region-extrude') {
    for (const s of parentsOf(nodes[index])) if ((nodes[s]?.kind === 'sketch' || nodes[s]?.kind === 'driven-sketch') && users(s).every(k => k === index)) removed.add(s);
  }
  // The explicit target is independent of the geometry source. A removed index must not bind it to a different body.
  const linkedTargetUser = nodes.findIndex((node, i) => !removed.has(i) && node.kind === 'sketch' && node.association
    && node.on && node.on.node !== node.association.source.node && removed.has(node.on.node));
  if (linkedTargetUser >= 0) return { error: `Linked sketch ${linkedTargetUser + 1} uses this feature as its separate target. Delete the linked sketch before deleting its target.` };
  const blocking = [...removed].flatMap(users).filter(k => !removed.has(k));
  // (FRf, O121: a skeleton or sketch frames follow: refused, typed, naming them.)
  const followers = followersOf(nodes, index);
  if (followers.length) return { error: `[FRAME_SKELETON_IN_USE] feature ${index} (a ${nodes[index].kind}) is followed by ${followers.join(', ')}: give those frames their own points, or delete them, first.` };
  if (blocking.length) return { error: `Feature ${index} is used by feature${blocking.length > 1 ? 's' : ''} ${[...new Set(blocking)].join(', ')}; delete ${blocking.length > 1 ? 'those' : 'that'} first.` };
  const kept = nodes.map((_, i) => i).filter(i => !removed.has(i));
  const newIndex = new Map(kept.map((old, k) => [old, k]));
  // (A name made by a removed feature: the index of that feature, else undefined.)
  const gone = (name: string) => nodesOfName(nodes, name).find(k => removed.has(k));
  for (const i of kept) for (const name of named(nodes[i])) {
    const by = gone(name);
    if (by !== undefined) return { error: `Feature ${i} refers to the face or edge "${name}" made by feature ${by}; delete or edit feature ${i} first.` };
  }
  const map = (old: number) => newIndex.get(old) ?? old;
  for (const [k, mate] of (doc.mates ?? []).entries()) for (const r of [mate.a, mate.b]) {
    const by = r.part === BASE ? gone(r.face) : undefined;
    if (by !== undefined) return { error: `${mateLabel(mate, k)} uses the face "${r.face}" made by feature ${by}; delete that mate first.` };
  }
  const next = kept.map(i => {
    const renumbered = renumber(nodes[i], map);
    if (renumbered.kind === 'sweep' && Array.isArray(renumbered.path)) {
      const orig = nodes[i] as Extract<ModelNode, { kind: 'sweep' }>;
      let changed = false;
      const cleanedPath = renumbered.path.map((st, si) => {
        const origSt = orig.path[si];
        if (origSt?.kind === 'straight' && origSt.branch?.childSweepNode !== undefined && removed.has(origSt.branch.childSweepNode)) {
          changed = true;
          const restBranch = { ...(st.kind === 'straight' && st.branch ? st.branch : origSt.branch) };
          delete (restBranch as { childSweepNode?: number }).childSweepNode;
          return { ...st, branch: restBranch };
        }
        return st;
      });
      if (changed) return { ...renumbered, path: cleanedPath };
    }
    return renumbered;
  });
  const remappedCanvases = remapDocCanvasPlaneRefs(doc, {
    beforeNodes: nodes,
    afterNodes: next,
    mapIndex: old => newIndex.get(old),
    removed,
  });
  if ('error' in remappedCanvases) return { error: remappedCanvases.error };
  const out: StudioDoc = { ...doc, nodes: next };
  if (remappedCanvases.changed && remappedCanvases.canvases !== undefined) {
    out.canvases = remappedCanvases.canvases;
  }
  let droppedDimensions = 0;
  if (doc.drawing) {
    const dimensions = doc.drawing.dimensions.flatMap(d => { const r = renameDimension(d, name => gone(name) !== undefined ? null : name); if (!r) droppedDimensions++; return r ? [r] : []; });
    out.drawing = { ...doc.drawing, dimensions };
  }
  const goneIds = new Set([...removed].map(i => featureId(nodes, i)));
  if (doc.render) out.render = { ...doc.render, appearances: rekey(doc.render.appearances, goneIds), animation: { ...doc.render.animation, tracks: rekey(doc.render.animation.tracks, goneIds) } };
  if (doc.bodies) out.bodies = rekey(doc.bodies, goneIds);
  return { doc: prefixDoc(out, next.length), removed: [...removed].sort((a, b) => a - b), droppedDimensions };
}

/**
 * The nodes that make a body (`top`, its node) and nothing else uses: deleting them all removes the body
 * and the features and sketches only it was built from.
 */
export function bodyNodes(nodes: readonly ModelNode[], top: number): number[] {
  const users = (i: number) => nodes.flatMap((n, k) => parentsOf(n).includes(i) ? [k] : []);
  if (!nodes[top] || users(top).length) return [];
  const set = new Set([top]);
  for (let grew = true; grew;) {
    grew = false;
    for (const i of [...set]) for (const p of parentsOf(nodes[i])) if (!set.has(p) && users(p).every(k => set.has(k))) { set.add(p); grew = true; }
  }
  return [...set].sort((a, b) => b - a);
}
/** The document without these features, deleted last first (so earlier indices hold), or why one cannot go. */
/**
 * The features that depend on feature `index`, directly or through others: built on it, or naming a
 * face or edge it made (a fillet's edges, a shell's open faces). Sketches are left out (a deleted
 * feature takes its own sketch with it).
 */
export function featureDependents(doc: StudioDoc, index: number): number[] {
  const nodes = doc.nodes, gone = new Set([index]);
  const offset = offsetFaceGroup(nodes, index);
  if (offset) { gone.add(offset.start); gone.add(offset.start + 1); }
  for (let k = index + 1; k < nodes.length; k++) {
    const n = nodes[k];
    if (usesOf(n, nodes).some(p => gone.has(p)) || named(n).some(name => nodesOfName(nodes, name).some(i => gone.has(i)))) gone.add(k);
  }
  return [...gone].filter(k => k > index && nodes[k].kind !== 'sketch' && nodes[k].kind !== 'driven-sketch').sort((a, b) => a - b);
}

/**
 * The steps of the history as moved: a feature with the sketches only it uses, or a shape made in
 * several steps (a bolt: `made.nodes`) — [first, last] index ranges in order.
 */
function steps(nodes: readonly ModelNode[]): [number, number][] {
  const users = (i: number) => nodes.flatMap((n, k) => parentsOf(n).includes(i) ? [k] : []), out: [number, number][] = [];
  let i = nodes.length - 1;
  while (i >= 0) {
    const n = nodes[i];
    if (n.kind === 'sketch' || n.kind === 'driven-sketch') { out.unshift([i, i]); i--; continue; }
    const groupStart = 'made' in n && n.made?.command === 'offset-face' ? offsetFaceGroup(nodes, i)?.start
      : 'made' in n && n.made?.nodes ? i - n.made.nodes + 1 : undefined;
    let first = groupStart ?? i;
    // Its own sketches just before it.
    while (first > 0 && (nodes[first - 1].kind === 'sketch' || nodes[first - 1].kind === 'driven-sketch') && users(first - 1).length && users(first - 1).every(k => k >= first && k <= i)) first--;
    out.unshift([first, i]); i = first - 1;
  }
  return out;
}
/**
 * The document with the history step holding feature `index` moved one step earlier (`-1`) or later
 * (`+1`), references by index renumbered (names keep their stable ids); or why not: a feature cannot come before what it
 * is built on (or names the faces of), nor after what builds on it.
 */
export function moveFeature(doc: StudioDoc, index: number, dir: -1 | 1): { doc: StudioDoc } | { error: string } {
  const nodes = doc.nodes, all = steps(nodes), at = all.findIndex(([a, b]) => index >= a && index <= b);
  if (at < 0) return { error: `There is no feature ${index}.` };
  const other = all[at + dir];
  if (!other) return { error: dir < 0 ? 'It is the first step already.' : 'It is the last step already.' };
  const [early, late] = dir < 0 ? [other, all[at]] : [all[at], other];
  if (nodes[1]?.kind === 'rounded-rectangle-inset' && early[0] <= 2) {
    return { error: 'Rounded inset: the inset recipe and its Extrude must stay at the start of History.' };
  }
  const inEarly = (k: number) => k >= early[0] && k <= early[1];
  for (let k = late[0]; k <= late[1]; k++) {
    const n = nodes[k], uses = [...usesOf(n, nodes), ...((n.kind === 'sketch' || n.kind === 'driven-sketch') && n.on ? [n.on.node] : [])].filter(inEarly);
    const names = named(n).flatMap(name => nodesOfName(nodes, name)).filter(inEarly);
    if (uses.length || names.length) return { error: `${dir < 0 ? 'It' : 'The next step'} is built on ${dir < 0 ? 'the step before it' : 'it'}: it cannot come first.` };
  }
  // The new order: the late step's nodes, then the early step's.
  const order = [...nodes.keys()].filter(k => k < early[0]);
  for (let k = late[0]; k <= late[1]; k++) order.push(k);
  for (let k = early[0]; k <= early[1]; k++) order.push(k);
  for (let k = late[1] + 1; k < nodes.length; k++) order.push(k);
  const newIndex = new Map(order.map((old, k) => [old, k])), map = (old: number) => newIndex.get(old) ?? old;
  const next = order.map(old => renumber(nodes[old], map));
  const remappedCanvases = remapDocCanvasPlaneRefs(doc, {
    beforeNodes: nodes,
    afterNodes: next,
    mapIndex: old => newIndex.get(old),
  });
  if ('error' in remappedCanvases) return { error: remappedCanvases.error };
  // (Body looks, appearances and tracks are keyed by stable ids: nothing to move.)
  const out: StudioDoc = remappedCanvases.changed && remappedCanvases.canvases !== undefined
    ? { ...doc, nodes: next, canvases: remappedCanvases.canvases }
    : { ...doc, nodes: next };
  return { doc: prefixDoc(out, next.length) };
}

export function deleteFeatures(doc: StudioDoc, indices: readonly number[]): { doc: StudioDoc; droppedDimensions: number } | { error: string } {
  let cur = doc, dropped = 0;
  const left = new Set(indices);
  for (const i of [...indices].sort((a, b) => b - a)) {
    if (!left.has(i)) continue;
    const r = deleteFeature(cur, i);
    if ('error' in r) return r;
    r.removed.forEach(k => left.delete(k));
    cur = r.doc; dropped += r.droppedDimensions;
  }
  return { doc: cur, droppedDimensions: dropped };
}

/**
 * A copy of a body as a body of its own: every feature it is built from, appended again (renumbered, its
 * face and edge names too), then moved by `offset`. Its look (colour) comes along. `top`: its new node.
 */
export function duplicateBody(doc: StudioDoc, body: BodyRef, offset: [number, number, number] | ((copy: BodyRef) => ModelNode)): { doc: StudioDoc; top: number } {
  const nodes = doc.nodes, chain = new Set<number>(), stack = [body.node];
  while (stack.length) {
    const i = stack.pop()!, node = nodes[i];
    if (chain.has(i) || !node) continue;
    chain.add(i);
    // A copied Revolve shares its earlier axis source unless its body graph already copies that source.
    const next = node.kind === 'extrude' && node.cutDepth === 'through'
      ? usesOf(node, nodes)
      : (node.kind === 'linear-feature-pattern' || node.kind === 'rectangular-feature-pattern' || node.kind === 'fill-feature-pattern' || node.kind === 'curve-feature-pattern') && node.source
        ? usesOf(node, nodes)
        : parentsOf(node);
    stack.push(...next);
  }
  if ([...chain].some(i => nodes[i].kind === 'rounded-rectangle-inset')) throw refusal('BAD_REFERENCE', 'Rounded rectangle inset: duplicating a body made from the stored recipe is not supported; detach the inset first.');
  if ([...chain].some(i => nodes[i].kind === 'align')) throw refusal('BAD_REFERENCE', 'Align: duplicating a body with a bound target face is not supported.');
  if ([...chain].some(i => { const node = nodes[i]; return node.kind === 'offset-face' && node.target; })) throw refusal('BAD_REFERENCE', 'Offset face: duplicating a body with a reference plane is not supported.');
  if ([...chain].some(i => nodes[i].kind === 'replace-face')) throw refusal('BAD_REFERENCE', 'Replace face: duplicating a body with a reference plane is not supported.');
  if ([...chain].some(i => nodes[i].kind === 'face-end-extrude')) throw refusal('BAD_REFERENCE', 'Extrude to face: duplicating a body with a bound end face is not supported.');
  const order = [...chain].sort((a, b) => a - b), at = new Map(order.map((old, k) => [old, nodes.length + k]));
  const map = (i: number) => at.get(i) ?? i;
  // The copies are new features: fresh ids, and the names inside them (a fillet's edges) renamed to the copies'.
  let serial = nextSerial(doc);
  const ids = new Map(order.map(i => [featureId(nodes, i), `n${serial++}`]));
  const copies = order.map(i => ({ ...renameNode(renumber(nodes[i], map), id => ids.get(id) ?? id), id: ids.get(featureId(nodes, i))! }));
  const top = nodes.length + order.length;
  const copy: BodyRef = { node: map(body.node), side: body.side };
  let out: StudioDoc = { ...doc, nodes: [...nodes, ...copies, typeof offset === 'function' ? offset(copy) : { kind: 'translate', parent: copy, offset }], nextId: serial };
  // The copy's look: the original's colour (not its name), keyed by the copy's first feature.
  const looks = doc.bodies ?? {}, rootKey = Object.keys(looks).find(k => { const at = bodyNodeOf(nodes, k); return at && chain.has(at.node) && at.side === 'solid'; });
  if (rootKey && looks[rootKey].color) out = { ...out, bodies: { ...looks, [bodyKeyFor(out.nodes, map(bodyNodeOf(nodes, rootKey)!.node))]: { color: looks[rootKey].color } } };
  return { doc: prefixDoc(out, out.nodes.length), top };
}

/**
 * The document with nodes `start … start + count − 1` replaced by `next` (a shape rebuilt with a different
 * number of steps): later nodes' references and body looks are renumbered (the rebuilt nodes keep the old
 * ones' ids in order); what pointed into the old range points at its last node's replacement (the shape's solid).
 */
export function replaceRange(doc: StudioDoc, start: number, count: number, next: ModelNode[]): StudioDoc {
  // (The rebuilt nodes keep the replaced ones' ids in order, so the names the shape's faces had stay theirs; the
  // last, the shape's solid, keeps the last one's, so its body keeps its key. Others are new.)
  const old = doc.nodes.slice(start, start + count).map((_, j) => featureId(doc.nodes, start + j)), last = next.length - 1;
  next = next.map((n, j) => ({ ...n, id: j === last ? old[count - 1] : j < count - 1 ? old[j] : undefined }));
  const shift = next.length - count, top = start + next.length - 1;
  const map = (i: number) => i < start ? i : i < start + count ? top : i + shift;
  const after = doc.nodes.slice(start + count).map(n => renumber(n, map));
  const nextNodes = [...doc.nodes.slice(0, start), ...next, ...after];
  const keepsSinglePlaneInPlace = count === 1 && next.length === 1 && isConstructionPlaneNode(doc.nodes[start]) && isConstructionPlaneNode(next[0]);
  const removedInRange = keepsSinglePlaneInPlace
    ? undefined
    : new Set(Array.from({ length: count }, (_, j) => start + j));
  const remappedCanvases = remapDocCanvasPlaneRefs(doc, {
    beforeNodes: doc.nodes,
    afterNodes: nextNodes,
    mapIndex: map,
    removed: removedInRange,
  });
  if ('error' in remappedCanvases) throw refusal('BAD_REFERENCE', remappedCanvases.error);
  const out: StudioDoc = { ...doc, nodes: nextNodes };
  if (remappedCanvases.changed && remappedCanvases.canvases !== undefined) {
    out.canvases = remappedCanvases.canvases;
  }
  // (Looks keyed by a replaced node no longer there go to the shape's solid, as references into the range do.)
  const dropped = new Map(old.slice(Math.max(0, last), count - 1).map(id => [id, old[count - 1]]));
  if (doc.bodies && dropped.size) out.bodies = rekey(doc.bodies, new Set(), dropped);
  return prefixDoc(out, out.nodes.length);
}
