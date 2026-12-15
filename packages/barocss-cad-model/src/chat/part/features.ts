// The v2 `features` group's handlers (R3, moved verbatim from chat/tools.ts's runPartTool): the feature tree's
// commands, raw nodes, edits and deletes, materials, and the person's rows (stock, frame stock, sections, welds).
import { commandById, commands, givenValues, shownFields, type Ctx, type Values } from '../../app/commands';
import { agentRotatePivot } from './agentRotatePivot';
import { agentVertexMove } from './agentVertexMove';
import { boxVertexChange, boxVertexDimension, hasBoxVertexFootprintValues } from './agentBoxVertexFootprint';
import { canSetAgentClosedShellCaps, canSetAgentShellCap, canSetAgentShellCorner } from '../../app/shellCorner';
import { PIVOT_FACE } from '../../app/pivotFaceCommand';
import { isEditableBox, isEditableCylinder, updateBoxFootprint } from '../../app/editCommand';
import { sweepFixedAxes } from '../../app/profileCommands';
import { editFields, type BindableField } from '../../app/editFields';
import { followDraftCornerFillet } from '../../app/draftCornerFinish';
import { editSavedOffsetFaceCommand } from '../../app/offsetFaceEdit';
import { currentOffsetBody } from '../../app/nativeOffsetFace';
import { smoothScrewAngleField, smoothScrewAngleKey, smoothScrewWindingRule, smoothScrewPitchAdvance, smoothScrewPitchField, smoothScrewPitchKey, smoothScrewTurns, smoothTurnAngleKey, smoothTurnAngleLimit, smoothTurnWidthBounds, smoothTurnWidthInvalid, smoothTurnWidthKey } from '../../app/smoothLoftTurn';
import { hasLineArcScrewSections, hasLineArcTurnSections } from '../../app/lineArcScrew';
import { dropStaleMade, prefixDoc, withNode } from '../../doc/graph';
import { exactSemicylinderRadialBoreSource, exactSemicylinderWallAfterReplacement, isAnnularReplacementSource } from '../../doc/validateFaceEdits';
import { featureLabel } from '../../doc/labels';
import type { ModelNode, StudioDoc } from '../../doc/types';
import { snapshotOf } from '../../engine/evaluate';
import { detachFaceEndExtrude } from '../../engine/faceEndExtrude';
import { currentFaceEndDistance } from '../../engine/part';
import { canonicalizeShellCornerNode, isShellNode } from '../../engine/shellCornerPolicy';
import { isExactThickenEdit } from '../../engine/exactThickenEdit';
import { DIRECT_RULED_COMMAND, proposeDirectRuledCommand } from '../directRuledProposal';
import { DIRECT_GUIDED_FILL_COMMAND, proposeDirectGuidedFillCommand } from '../directGuidedFillProposal';
import { DIRECT_THICKEN_COMMAND, proposeDirectThickenCommand } from '../directThickenProposal';
import { loadPersonRows } from '../rows';
import { ROWS_NOT_FROM_PERSON } from '../../engine/rowFiles';
import type { RowKind } from '../../engine/rowDefinitions';
import { datumPlane, readReferences } from '../references';
import { checkNode, deleteFeature } from '../features';
import { lookKeyChain, lookOf, withLook } from '../../app/bodies';
import { APPEARANCES, FINISH_KINDS, defaultRender, type Appearance, type AppearanceFinish, type FinishKind, type Hex } from '../../engine/render';
import { MATERIALS } from '../../library/materials';
import { resolveNames, resolveSelectors } from '../names';
import { rematchNames } from '../../engine/rematch';
import { editSections } from '../../frames/sections';
import { checkSkeletonEdit, SKELETON_CODES, solvedSkeleton, withFollowed } from '../../frames/skeleton';
import { weldList, type WeldRecord } from '../../frames/welds';
import { beadOwnershipError, type BeadOwnership } from '../../frames/beadOwnership';
import { bearingContextOf } from '../../engine/bearingContext';
import { type ChatState, type Evaluate, type ToolOutcome, type PartHandler, type CallOptions, json, accept, fail, checkValues, strings, list, inRange } from '../toolKit';
import { isObj, isVec3 } from '../../util/guards';
import { revisionOf } from '../../util/revision';
import { mountRowsOf } from '../../engine/mountRows';
import { mountAxis } from '../../app/mounts';
import { firstProblem, isRefusal } from '../../engine/refusal';
import { REFERENCE_CODES } from '../../engine/schema/references';
import { addParameters, bindParameter, parameterUses, PARAMETER_CODES, removeParameter, renameParameter, withParameters, type Binding } from '../../engine/parameters';
import { bodyKeyFor, featureId } from '../../doc/ids';
import { pairedRacetrackCavityDepthKey, rectangularSweepCavityWidthKey } from '../../app/rectangularSweepCavityEdit';
import { sweepSourceRevision } from '../sweepSource';
import { isReferencePlaneEdit } from '../../app/offsetPlanePick';
import { preparePairedFixedSpanHoleEdit } from '../../app/patternHoleSpacing';
import { editSketchCorner, sketchEditChamfers, sketchEditCorners, sketchEditFillets, sketchEditTwoDistanceChamfers } from './sketchCorner';
import { editSavedPivotHinge, readSavedPivotHinge, savedPivotHingeKey } from './pivotHingeEdit';
import { editSavedSweepPath, readSavedSweepPath } from './sweepPathEdit';
import { editSweepCavityDepth, editSweepCavityWidth, readSweepCavityDepth, readSweepCavityWidth } from './sweepCavityWidthEdit';
import { extrudeReviewedDraft, extrudeToReviewedFace } from './reviewedExtrude';
import { reviewedShellWallsProblem } from './reviewedShellWalls';

/** Commands the chat can run (the ones that build; sketch-mode and measure UI actions are tools of their own). */
// (Loft takes sketches picked in the studio, Align a face clicked there; chat writes a loft node with
// add_features, and moves with move or rotate, instead.)
// (Loft, Thicken, Sew and Band Surface need picked-source contexts absent from these tool arguments.
// Surface snapshots can be supplied as checked nodes through features.add or through the public Part API.)
const HIDDEN_CHAT_COMMANDS = new Set([
  'loft', 'place-on-face', 'thicken', 'sew', 'band-surface', 'blend-surface', 'network-surface',
  'surface-patch', 'surface-extrude', 'surface-revolve', 'rail-revolve', 'surface-loft', 'surface-sweep', 'offset-surface', 'ruled-surface', 'trim-surface', 'extend-surface', 'cap-surface', 'reverse-surface', 'unstitch-surface', 'untrim-surface', 'boundary-fill',
]);
export const CHAT_COMMANDS = commands.filter(c => c.build && !HIDDEN_CHAT_COMMANDS.has(c.id)).map(c => c.id);

/** What each command needs selected and what its values mean. */
export const COMMAND_DOCS: Record<string, { selection: string; values: Record<string, string> }> = {
  'plane-along-path': {
    selection: 'Select a B-rep edge or choose a path source (Direct curve, 2D sketch, 3D skeleton edge, or selected edge) to construct a perpendicular RMF workplane along the curve.',
    values: {
      path: 'path selector (direct:<id>, sketch:<index>, skeleton:<node>:<edge>, or edge:<node>:<side>:<edgeName>)',
      mode: 'ratio | distance',
      t: 'normalized arc-length ratio in [0, 1] when mode is ratio',
      distanceMm: 'exact arc-length distance in mm when mode is distance',
      fromEnd: 'measure from the end of the curve instead of the start',
      flip: 'reverse the plane normal and local X axis while keeping a right-handed frame',
    },
  },
  'tangent-plane': {
    selection: 'Select a cylindrical, conical, or spherical face to construct an associative tangent workplane.',
    values: {
      face: 'curved face selector (<bodyIdx>:<faceName>)',
      mode: 'angle | point | parallel',
      angleDeg: 'azimuth angle around surface axis in degrees (when mode is angle)',
      elevationDeg: 'elevation/latitude angle in degrees for spherical faces',
      pointSource: 'custom | edge-end/sketch/skeleton point selector',
      pointText: 'X, Y, Z coordinates when mode is point and pointSource is custom',
      parallel: 'planar face or datum plane selector when mode is parallel',
      flip: 'forward | flipped to select the alternate solution or opposite normal',
    },
  },
  'plane-at-angle': {
    selection: 'Select a linear edge, sketch segment, skeleton segment, or datum axis to rotate a workplane by angleDeg.',
    values: {
      axis: 'linear edge, sketch/skeleton segment, or datum:x|datum:y|datum:z',
      angleDeg: 'rotation angle about the axis in degrees',
      referencePlane: 'auto or planar face / construction plane / datum plane defining 0° reference',
      flip: 'forward | flipped to reverse the rotation direction',
    },
  },
  'three-point-plane': {
    selection: 'Select or specify three non-collinear vertices, edge endpoints, sketch/skeleton points, or 3D points.',
    values: {
      p1Source: 'custom or point candidate selector for point 1',
      p1Text: 'X, Y, Z coordinates for point 1 when p1Source is custom',
      p2Source: 'custom or point candidate selector for point 2',
      p2Text: 'X, Y, Z coordinates for point 2 when p2Source is custom',
      p3Source: 'custom or point candidate selector for point 3',
      p3Text: 'X, Y, Z coordinates for point 3 when p3Source is custom',
      flip: 'forward | flipped to reverse the plane normal',
    },
  },
  midplane: {
    selection: 'Select two parallel or non-parallel planar faces or datum/construction planes to construct an exact bisecting plane.',
    values: {
      faceA: 'first planar face or plane selector',
      faceB: 'second planar face or plane selector',
      bisector: 'primary | alternate bisecting solution for intersecting planes',
      flip: 'forward | flipped to reverse the plane normal',
    },
  },
  'offset-plane': {
    selection: 'Select a planar face, datum plane, or existing construction plane to construct a parallel offset plane.',
    values: {
      source: 'planar face, construction plane, or datum:xy|datum:xz|datum:yz selector',
      offset: 'signed offset distance in mm along the reference normal',
      flip: 'forward | flipped to reverse the plane normal and offset direction',
    },
  },
  'construct-point': {
    selection: 'Select or pick a point-cloud scan point, vertex, or sketch/skeleton point to create a construction point.',
    values: {
      pointSource: 'custom or point candidate selector',
      pointText: 'X, Y, Z coordinates when pointSource is custom',
    },
  },
  'construct-axis': {
    selection: 'Select or pick two vertices, point-cloud scan points, or points to create a construction axis.',
    values: {
      p1Source: 'custom or point candidate selector for start point',
      p1Text: 'X, Y, Z coordinates for point 1 when p1Source is custom',
      p2Source: 'custom or point candidate selector for end point',
      p2Text: 'X, Y, Z coordinates for point 2 when p2Source is custom',
    },
  },
  rib: {
    selection: 'Pass one exact original top or bottom native face name in faces and expectedRevision from query.rebuild for the same base part. Use proposals.propose to stage the attached Rib for Studio review.',
    values: { length: 'positive X length in mm', width: 'positive Y width in mm', height: 'positive outward protrusion in mm', x: 'world X centre in mm', y: 'world Y centre in mm' },
  },
  'mounting-boss': {
    selection: 'faces: [one planar face on a solid body]',
    values: { preset: 'custom | m2 | m2.5 | m3 | m4 | m5 (heat-set brass threaded insert preset)', outerDiameter: 'outer diameter in mm', height: 'boss height in mm', holeDiameter: 'pilot hole diameter in mm (0 for solid)', holeDepth: 'pilot hole depth in mm', draft: 'draft angle in degrees (0–25)', ribCount: 'radial stiffening rib count (0–12)', ribThickness: 'rib wall thickness in mm', ribHeight: 'rib height in mm', ribLength: 'rib radial length beyond outer radius in mm', ribAngle: 'rib angular orientation offset in degrees', x: 'face-plane U centre in mm', y: 'face-plane V centre in mm' },
  },
  'lip-groove': {
    selection: 'faces: [one open planar rim face of a shelled enclosure body]',
    values: { mode: 'lip | groove', side: 'inner | outer', lipHeight: 'lip height or groove depth in mm', lipThickness: 'radial flange thickness in mm', clearance: 'mating radial clearance in mm' },
  },
  'snap-fit': {
    selection: 'faces: [one planar mounting face on a solid body]',
    values: { beamLength: 'cantilever beam length in mm', width: 'beam width in mm', baseThickness: 'root thickness in mm', tipThickness: 'neck thickness at tip in mm', hookUndercut: 'hook barb undercut overhang in mm', entryAngle: 'lead-in ramp angle in degrees (5–85)', retentionAngle: 'retention ledge angle in degrees (15–90)', direction: 'hook overhang angle in face plane in degrees', x: 'face-plane U position in mm', y: 'face-plane V position in mm' },
  },
  vent: {
    selection: 'faces: [one planar wall face on a solid body] (optionally with one boundary sketch)',
    values: { pattern: 'linear | honeycomb | radial', boundary: 'rectangle | circle', width: 'boundary width or circle diameter in mm', height: 'boundary height in mm', rimWidth: 'solid outer rim width in mm', sparWidth: 'solid rib/spar width in mm', slotWidth: 'opening slot/cell width in mm', depth: 'recessed blind cut depth in mm (0 or omitted for through-wall)', spokeCount: 'radial spoke count (3–16, radial only)', angle: 'pattern rotation angle in degrees', x: 'face-plane U centre in mm', y: 'face-plane V centre in mm' },
  },
  web: {
    selection: 'faces: [one planar face on a solid body (e.g. inside floor of a shelled enclosure or plate top)]',
    values: { pattern: 'grid (default) | cross | diagonal | radial', rows: 'row rib count (0–12, grid only)', columns: 'column rib count (0–12, grid only)', spokeCount: 'radial spoke count (3–16, radial only)', ribThickness: 'rib wall thickness in mm', height: 'rib height along face normal in mm', draft: 'mold draft angle in degrees (0–15)', margin: 'optional inset clearance from face boundary in mm (0 reaches walls)', angle: 'pattern rotation angle in degrees' },
  },
  'plastic-rest': {
    selection: 'faces: [one planar face on a solid body (e.g. enclosure wall or cover)]',
    values: { mode: 'raised (default) | recessed | stepped (raised pad with recessed PCB seat)', shape: 'rectangle (default) | stadium | circle', width: 'pad width or circle diameter in mm', length: 'pad length in mm (rectangle/stadium)', height: 'pad elevation or recess depth in mm', cornerRadius: 'rectangle corner radius in mm', draft: 'mold release draft angle in degrees (0–25)', rimWidth: 'outer rim width in mm (stepped mode)', recessDepth: 'inner seat pocket depth in mm (stepped mode)', angle: 'pad rotation in degrees', x: 'center U on face in mm', y: 'center V on face in mm' },
  },
  'living-hinge': {
    selection: 'faces: [one planar face on a solid body (e.g. enclosure wall, lid, or laser-cut sheet)]',
    values: { pattern: 'staggered (default kerf-bend) | straight (parallel slots) | lattice (2-3 split kerf)', hingeLength: 'bend axis length in mm', hingeWidth: 'flexure zone width across slits in mm', slitWidth: 'individual kerf slit width in mm', slitPitch: 'center-to-center spacing between slit columns in mm', bridgeWidth: 'flexure bridge width between slit ends in mm', depth: 'cut depth in mm (0 = through wall)', angle: 'hinge rotation angle in degrees', x: 'center U on face in mm', y: 'center V on face in mm' },
  },
  'snap-groove': {
    selection: 'faces: [one planar face on a solid enclosure wall]',
    values: { style: 'pocket (default blind catch) | window (through-wall opening) | loop (raised U-bridge catch)', width: 'clear catch opening width in mm', height: 'catch length along hook insertion in mm', depth: 'pocket depth or bridge clear passage height in mm', wallThickness: 'bridge loop arch wall thickness in mm (loop style)', leadIn: 'entry ramp lead-in length in mm (pocket/window styles)', angle: 'catch rotation in degrees', x: 'center U on face in mm', y: 'center V on face in mm' },
  },
  'keyhole-slot': {
    selection: 'faces: [one planar face on a solid enclosure, wall, or bracket]',
    values: { style: 'through (default keyhole cut) | stepped (keyhole cut + recessed full-headDiameter screw-head undercut behind locking ledge)', headDiameter: 'circular screw-head entry bore diameter in mm', neckWidth: 'narrow locking slot width in mm (smaller than headDiameter)', slotLength: 'center-to-center distance from entry bore to rounded slot tip in mm', ledgeThickness: 'retaining wall lip thickness in mm (stepped style)', depth: 'cut depth in mm (0 = auto through-wall)', angle: 'slot direction angle on face in degrees', x: 'entry bore center U on face in mm', y: 'entry bore center V on face in mm' },
  },
  'captive-nut-slot': {
    selection: 'faces: [one planar face on a solid enclosure, housing wall, or 3D-printed bracket]',
    values: { entry: 'top (default drop-in hex counterbore + coaxial bolt bore) | side (captive internal hex slide trap behind retaining roof + lateral entry channel + coaxial bolt bore)', acrossFlats: 'hex nut across-flats width in mm (e.g. 8.2 for M5)', nutDepth: 'hex nut pocket depth or slide cavity height in mm', boltDiameter: 'coaxial bolt clearance bore diameter in mm (0 = hex pocket only)', seatDepth: 'retaining roof wall thickness above captive nut slot in mm (side entry)', slotLength: 'lateral slide-in distance from nut center to wall edge in mm (side entry)', depth: 'bolt bore depth in mm (0 = auto through-wall)', angle: 'nut/slot orientation angle on face in degrees', x: 'nut center U on face in mm', y: 'nut center V on face in mm' },
  },
  'panel-cutout': {
    selection: 'faces: [one planar face on a solid enclosure wall, bulkhead, or mounting plate]',
    values: { style: 'double-d (default two symmetric flats) | d-flat (single anti-rotation flat) | keyed (circular bore with radial keyway notch)', diameter: 'main circular cutout diameter in mm', flatSpan: 'distance across flats (double-d) or flat to opposite circular arc (d-flat) in mm', keyWidth: 'anti-rotation keyway notch width in mm (keyed style)', keyDepth: 'radial keyway notch depth beyond bore radius in mm (keyed style)', mountHoleDiameter: 'optional twin flange mounting hole diameter in mm (0 = none)', mountHoleSpacing: 'center-to-center spacing between twin mounting holes in mm', depth: 'cut depth in mm (0 = auto through-wall)', angle: 'cutout orientation angle on face in degrees', x: 'cutout center U on face in mm', y: 'cutout center V on face in mm' },
  },
  'cable-grommet': {
    selection: 'faces: [one planar face on a solid enclosure wall, bulkhead, or chassis plate]',
    values: { style: 'round (default circular cable pass-through) | slot (stadium drop-in cable slot) | twin (dual parallel cable pass-through)', boreDiameter: 'cable bore diameter (or slot width) in mm', span: 'overall slot length (slot) or center-to-center cable pitch (twin) in mm', flangeDiameter: 'optional recessed snap-in grommet flange outer diameter/width in mm', flangeDepth: 'optional recessed grommet shoulder counterbore depth in mm (0 = flush)', collarHeight: 'optional raised anti-chafe guide collar sleeve height above host face in mm (0 = none)', collarWall: 'radial wall thickness of the raised anti-chafe collar in mm', depth: 'bore cut depth in mm (0 = auto through-wall)', angle: 'grommet orientation angle on face in degrees', x: 'grommet center U on face in mm', y: 'grommet center V on face in mm' },
  },
  'frame-base-plate': {
    selection: 'faces: [one planar end face on a frame member, frame leg, or structural column]',
    values: { width: 'plate width in mm', length: 'plate length in mm', thickness: 'plate thickness along outward face normal in mm', cornerRadius: 'plate corner radius in mm', boltPattern: '4-bolt (default) | 2-bolt | none', boltHoleDiameter: 'anchor bolt clearance hole diameter in mm', boltMargin: 'distance from outer edge to bolt hole center in mm', angle: 'plate rotation in degrees', result: 'separate (default weldment plate) | join (union with member)', x: 'center U on face in mm', y: 'center V on face in mm' },
  },
  'frame-lug': {
    selection: 'faces: [one planar face on a frame member, tube wall, or base plate]',
    values: { style: 'single (default lifting ear) | clevis (twin parallel clevis bracket with welded base pad)', width: 'lug ear width in mm', height: 'reach from wall face to pin bore center in mm', thickness: 'ear plate thickness in mm', holeDiameter: 'coaxial pin bore diameter in mm', clevisGap: 'clear gap between twin clevis ears in mm (clevis style)', angle: 'lug rotation in degrees', result: 'separate (default weldment lug) | join (union with member)', x: 'center U on face in mm', y: 'center V on face in mm' },
  },
  'frame-clamp': {
    selection: 'faces: [one planar face on a frame member, tube wall, or base plate]',
    values: { style: 'u-strap (default two-bolt DIN 3567 saddle clamp) | p-clip (single-ear offset corner clamp)', tubeDiameter: 'clamped pipe or tube outer diameter in mm', bandWidth: 'clamp strap axial width in mm', thickness: 'clamp band wall thickness in mm', earLength: 'flat mounting foot length per ear in mm', boltHoleDiameter: 'anchor bolt clearance hole diameter in mm (0 = unpunched)', standoff: 'optional vertical lift of tube bottom above mounting plane in mm', angle: 'clamp rotation in degrees', result: 'separate (default weldment clamp) | join (union with member)', x: 'center U on face in mm', y: 'center V on face in mm' },
  },
  'frame-splice': {
    selection: 'faces: [one planar face on a frame member, beam, or tube wall]',
    values: { length: 'splice plate length across joint in mm', width: 'splice plate width in mm', thickness: 'plate thickness in mm', chamfer: '45-degree corner chamfer in mm', boltDiameter: 'bolt clearance hole diameter in mm', boltsPerSide: 'bolt columns on each side of the splice seam (1-4)', boltRows: '1 (single row) | 2 (double row, default)', seamSpan: 'center-to-center spacing across splice seam in mm', boltPitch: 'axial spacing between bolt columns on each side in mm', rowGauge: 'transverse spacing between bolt rows in mm', angle: 'plate rotation in degrees', result: 'separate (default bolted plate) | join (union with member)', x: 'center U on face in mm', y: 'center V on face in mm' },
  },
  'pipe-flange': {
    selection: 'none: creates a standalone ANSI/DIN bolted pipe flange solid',
    values: { style: 'slip-on (default collar) | weld-neck (tapered conical neck) | blind (solid cover)', outerDiameter: 'flange outer diameter in mm', flangeThickness: 'main flange disc thickness in mm', boreDiameter: 'inner pipe bore diameter in mm', boltCircleDiameter: 'bolt hole circle pitch diameter (PCD) in mm', boltCount: 'number of equally spaced bolt holes (3–16)', boltHoleDiameter: 'bolt clearance hole diameter in mm', raisedFaceDiameter: 'raised sealing face diameter in mm (0 = flat)', raisedFaceHeight: 'raised sealing face height in mm (0 = flat)', hubDiameter: 'hub base diameter in mm', hubHeight: 'hub collar/neck height in mm', neckDiameter: 'weld-neck top outer diameter in mm', rotation: 'bolt pattern rotation in degrees', x: 'center X in mm', y: 'center Y in mm', z: 'base Z in mm' },
  },
  'lobed-knob': {
    selection: 'none: creates a standalone DIN 6336 ergonomic star / lobed clamping knob solid',
    values: { outerDiameter: 'grip outer diameter in mm', gripHeight: 'lobed grip height in mm', lobeCount: 'number of ergonomic finger lobes (3–8, default 5)', scallopRadius: 'finger-cutout arc radius in mm', scallopDepth: 'radial depth of finger scallops in mm', hubDiameter: 'lower mounting hub diameter in mm', hubHeight: 'lower mounting hub height in mm (0 = flat base)', boreDiameter: 'center shaft bore diameter in mm (0 = solid)', boreDepth: 'blind bore depth from bottom in mm (0 = through)', pocketSide: 'top (default captive hex nut pocket on top) | bottom (captive hex pocket in base) | none', hexAcrossFlats: 'hex-nut pocket width across flats in mm', hexDepth: 'hex-nut pocket depth in mm', topChamfer: 'top perimeter bevel chamfer in mm', rotation: 'knob rotation about Z in degrees', x: 'center X in mm', y: 'center Y in mm', z: 'base Z in mm' },
  },
  'ratchet-wheel': {
    selection: 'none: creates a standalone parametric asymmetric sawtooth ratchet / escapement wheel solid',
    values: { hand: 'ccw (default standard) | cw (reversed)', outerDiameter: 'outer tooth tip diameter in mm', toothCount: 'number of asymmetric sawteeth (6–60)', toothDepth: 'radial tooth depth from tip to root in mm', thickness: 'ratchet wheel plate thickness in mm', tipLand: 'flat circumferential tip land width in mm (0 = sharp)', rakeAngle: 'pawl-catching face rake angle in degrees (-15° to 35°)', hubDiameter: 'coaxial mounting hub outer diameter in mm', hubHeight: 'coaxial hub height above wheel in mm (0 = flat wheel)', boreDiameter: 'center shaft bore diameter in mm (0 = solid)', keywayWidth: 'shaft keyway slot width in mm (0 = plain bore)', keywayDepth: 'shaft keyway radial depth in mm', rotation: 'wheel rotation in degrees', x: 'center X in mm', y: 'center Y in mm', z: 'base Z in mm' },
  },
  'geneva-wheel': {
    selection: 'none: creates a standalone parametric external Geneva / Maltese-cross intermittent indexing wheel solid',
    values: { slotCount: 'number of radial indexing slots / stations (3–12)', centerDistance: 'driver-to-wheel center distance C in mm', pinDiameter: 'driver crank pin diameter in mm', slotClearance: 'per-side radial slot clearance in mm', thickness: 'wheel plate thickness in mm', lockingRadius: 'concave dwell locking crescent radius in mm (0 = auto)', hubDiameter: 'coaxial mounting hub outer diameter in mm', hubHeight: 'coaxial hub height above wheel in mm (0 = flat wheel)', boreDiameter: 'center shaft bore diameter in mm (0 = solid)', keywayWidth: 'shaft keyway slot width in mm (0 = plain bore)', keywayDepth: 'shaft keyway radial depth in mm', rotation: 'wheel rotation in degrees', x: 'center X in mm', y: 'center Y in mm', z: 'base Z in mm' },
  },
  handwheel: {
    selection: 'none: creates a standalone DIN 950 spoked machine handwheel with optional revolving crank handle',
    values: { outerDiameter: 'handwheel outer rim diameter in mm', rimDiameter: 'rim cross-section diameter/width in mm', spokeCount: 'number of equally spaced radial spokes (2–6, default 3)', spokeWidth: 'radial spoke width in mm', spokeThickness: 'radial spoke axial thickness in mm', hubDiameter: 'central mounting hub outer diameter in mm', hubHeight: 'central hub height in mm', boreDiameter: 'center shaft bore diameter in mm (0 = solid)', keywayWidth: 'shaft keyway slot width in mm (0 = plain bore)', keywayDepth: 'shaft keyway radial depth in mm', handleHeight: 'revolving crank grip height above rim in mm (0 = plain wheel)', handleDiameter: 'revolving crank handle outer grip diameter in mm', rotation: 'wheel rotation in degrees', x: 'center X in mm', y: 'center Y in mm', z: 'base Z in mm' },
  },
  'eye-bolt': {
    selection: 'none: creates a standalone DIN 580 forged shoulder lifting eye bolt or DIN 582 lifting eye nut solid',
    values: { style: 'bolt (default DIN 580 stud shank) | nut (DIN 582 tapped base bore)', eyeInnerDiameter: 'inner diameter of the lifting eye ring in mm', ringDiameter: 'cross-section thickness of the forged ring in mm', shoulderDiameter: 'seating collar shoulder outer diameter in mm', shoulderHeight: 'seating collar height above Z=0 in mm', shankDiameter: 'lower stud shank diameter in mm (bolt style)', shankLength: 'lower stud shank length below Z=0 in mm (bolt style)', boreDiameter: 'base mounting bore diameter in mm (nut style)', boreDepth: 'base blind bore depth in mm (nut style)', rotation: 'eye orientation about Z in degrees', x: 'center X in mm', y: 'center Y in mm', z: 'shoulder seat Z in mm' },
  },
  't-slot-nut': {
    selection: 'none: creates a standalone DIN 508 machined T-slot nut or drop-in aluminum extrusion profile T-nut',
    values: { style: 'din-508 (default precision machined T-slot nut) | extrusion (2020/3030/4040 beveled profile T-nut)', flangeWidth: 'base flange width across slot in mm', flangeThickness: 'base flange thickness in mm', neckWidth: 'upper locating neck width in mm', neckHeight: 'upper locating neck height in mm', length: 'nut length along T-slot in mm', boreDiameter: 'center bore diameter in mm (0 = solid blank)', boreDepth: 'blind stud-stop bore depth in mm (0 = through bore)', neckBevel: 'top neck edge bevel in mm', rotation: 'orientation about Z in degrees', x: 'center X in mm', y: 'center Y in mm', z: 'base Z in mm' },
  },
  'shaft-collar': {
    selection: 'none: creates a standalone single-split clamping shaft collar or DIN 705 set-screw shaft collar solid',
    values: { style: 'split-clamp (default radial saw-cut slit + tangential bolt & counterbore) | set-screw (DIN 705 solid collar with 1 or 2 radial set-screw bores)', boreDiameter: 'shaft bore diameter in mm', outerDiameter: 'collar outer diameter in mm', width: 'collar axial width in mm', chamfer: 'outer end bevel chamfer in mm', screwDiameter: 'clamping bolt or set-screw bore diameter in mm', screwCount: 'number of radial set screws (1 or 2, set-screw style)', slitWidth: 'radial clamping slit width in mm (split-clamp style)', rotation: 'collar rotation about Z in degrees', x: 'center X in mm', y: 'center Y in mm', z: 'base Z in mm' },
  },
  bellcrank: {
    selection: 'none: creates a standalone parametric 60°–180° bellcrank or slotted rocker lever arm solid',
    values: { armAngle: 'included angle between Arm 1 and Arm 2 in degrees (60°–180°, default 90°)', arm1Length: 'center-to-center length of Arm 1 in mm', arm2Length: 'center-to-center length of Arm 2 in mm', thickness: 'lever plate thickness in mm', pivotOuterDiameter: 'central pivot boss outer diameter in mm', pivotBoreDiameter: 'central pivot shaft bore diameter in mm (0 = solid)', endOuterDiameter: 'arm end pin boss outer diameter in mm', endBoreDiameter: 'arm end pin bore diameter in mm (0 = solid)', hubHeight: 'raised coaxial pivot hub height above plate in mm (0 = flat plate)', slotLength: 'optional stroke-adjustment slot length along Arm 1 in mm (0 = solid)', slotWidth: 'optional adjustment slot width in mm', keywayWidth: 'pivot shaft keyway width in mm (0 = plain bore)', keywayDepth: 'pivot shaft keyway radial depth in mm', rotation: 'lever rotation in degrees', x: 'center X in mm', y: 'center Y in mm', z: 'base Z in mm' },
  },
  'clevis-fork': {
    selection: 'none: creates a standalone DIN 71752 / ISO 8140 U-yoke clevis fork rod end solid',
    values: { forkLength: 'U-yoke length from rear shoulder to rounded ear tip in mm', forkWidth: 'overall yoke width across both fork cheeks in mm', forkHeight: 'yoke height / rounded ear diameter in mm', slotWidth: 'mating tang slot width in mm', slotDepth: 'mating tang slot depth from fork tip in mm', pinBoreDiameter: 'transverse clevis pin bore diameter in mm (0 = solid)', shankDiameter: 'coaxial rear cylindrical shank diameter in mm', shankLength: 'coaxial rear shank length in mm (0 = weld-on flat back)', rodBoreDiameter: 'female axial rod bore diameter in mm (0 = solid male stud)', rodBoreDepth: 'female axial rod bore depth in mm', rotation: 'fork rotation about Z in degrees', x: 'shoulder center X in mm', y: 'shoulder center Y in mm', z: 'base Z in mm' },
  },
  turnbuckle: {
    selection: 'none: creates a standalone open-body forged rigging turnbuckle or machined hex-body tensioner sleeve solid',
    values: { style: 'open-body (default forged open frame with central wrench window & end bosses) | hex-body (machined hex sleeve with wrench flats & optional cross-hole)', bodyLength: 'overall turnbuckle body length in mm', bodyWidth: 'overall frame width (open-body) or hex across-flats width (hex-body) in mm', bodyHeight: 'frame wall thickness in mm (open-body)', windowLength: 'central stadium window length in mm (open-body)', windowWidth: 'central window width (open-body) or tommy-bar cross-hole diameter (hex-body) in mm', bossDiameter: 'coaxial cylindrical end boss outer diameter in mm (open-body)', bossLength: 'coaxial cylindrical end boss length per end in mm (open-body, 0 = flat)', boreDiameter: 'coaxial axial rod bore diameter in mm (0 = solid)', rotation: 'rotation about Z in degrees', x: 'center X in mm', y: 'center Y in mm', z: 'base Z in mm' },
  },
  'jaw-coupling': {
    selection: 'none: creates a standalone Lovejoy / Rotex curved-jaw spider coupling hub solid with axial drive jaws, keyed shaft bore, and radial set-screw',
    values: { outerDiameter: 'hub outer diameter in mm', hubLength: 'lower cylindrical hub height in mm', jawHeight: 'axial interlocking jaw height above hub in mm', jawCount: 'number of axial drive jaws (2–6, default 3)', jawInnerDiameter: 'central elastomer-spider clearance pocket diameter in mm', jawFillRatio: 'angular fill ratio per jaw (0.25–0.65, default 0.44)', boreDiameter: 'coaxial shaft bore diameter in mm (0 = solid)', keywayWidth: 'shaft keyway width in mm (0 = plain bore)', keywayDepth: 'shaft keyway radial depth in mm', setScrewDiameter: 'radial set-screw bore diameter in mm (0 = none)', rotation: 'rotation about Z in degrees', x: 'center X in mm', y: 'center Y in mm', z: 'base Z in mm' },
  },
  'pillow-block': {
    selection: 'none: creates a standalone bolted pedestal pillow-block bearing housing solid',
    values: { boreDiameter: 'coaxial bearing bore diameter in mm', housingOuterDiameter: 'arch housing outer diameter in mm', centerHeight: 'shaft axis height above mounting base in mm', housingWidth: 'axial housing bore width in mm', baseLength: 'overall mounting base length along X in mm', baseWidth: 'mounting base width along Y in mm', baseThickness: 'mounting base foot thickness in mm', boltSpacing: 'center-to-center mounting bolt span along X in mm', boltHoleDiameter: 'mounting bolt hole/slot width in mm (0 = no holes)', boltSlotLength: 'mounting bolt adjustment slot travel in mm (0 = round holes)', greaseBossHeight: 'top lubrication boss height in mm (0 = none)', rotation: 'housing rotation about Z in degrees', x: 'base center X in mm', y: 'base center Y in mm', z: 'base Z in mm' },
  },
  'frame-corner-bracket': {
    selection: 'none: creates a standalone 90° gusseted structural frame corner L-bracket solid with mounting holes or adjustment slots on both legs',
    values: { gussetStyle: 'twin-side (default twin flush side stiffening ribs) | center (single interior central web) | none (plain bent L-bracket)', legLength: 'horizontal bottom leg length along X in mm', legHeight: 'vertical leg height along Z in mm', width: 'overall bracket width along Y in mm', wallThickness: 'mounting leg plate thickness in mm', gussetThickness: 'stiffening gusset rib thickness in mm', boltDiameter: 'mounting bolt clearance hole/slot width in mm (0 = none)', slotLength: 'mounting adjustment slot travel along each leg in mm (0 = round holes)', holesPerLeg: 'mounting holes per leg (1 or 2)', rotation: 'rotation about Z in degrees', x: 'corner origin X in mm', y: 'center Y in mm', z: 'base Z in mm' },
  },
  'wing-nut': {
    selection: 'none: creates a standalone ergonomic butterfly wing nut / thumb fastener solid with twin sweeping rounded grip wings, central hub, optional washer flange, and coaxial bore',
    values: { boreDiameter: 'coaxial tapped bore diameter in mm (0 = solid knob)', boreDepth: 'blind bore depth from bottom in mm (0 = through bore)', hubDiameter: 'central cylindrical hub outer diameter in mm', hubHeight: 'central hub height in mm', flangeDiameter: 'integral bottom washer flange outer diameter in mm', flangeHeight: 'integral bottom washer flange thickness in mm (0 = no flange)', wingSpan: 'overall butterfly wing tip-to-tip span along X in mm', wingHeight: 'overall wing crest height above base in mm', wingThickness: 'wing blade thickness along Y in mm', wingTipRadius: 'rounded outer ear tip radius in mm', rotation: 'rotation about Z in degrees', x: 'center X in mm', y: 'center Y in mm', z: 'base Z in mm' },
  },
  'rod-end': {
    selection: 'none: creates a standalone ISO 12240-4 spherical rod end bearing (Heim joint) solid with protruding ball race, forged eye, hex wrench collar, and male or female shank',
    values: { shankStyle: 'male (external stud shank) | female (internally tapped barrel shank)', boreDiameter: 'spherical ball coaxial through-bore diameter in mm', ballWidth: 'axial protruding width of inner ball race along Z in mm', headDiameter: 'outer forged eye housing diameter in mm', headThickness: 'axial eye housing thickness along Z in mm', centerToEnd: 'distance from eye bore center to shank end along +X in mm', shankDiameter: 'shank outer diameter in mm', shankBoreDiameter: 'female shank internal bore diameter in mm (female style only)', shankBoreDepth: 'female shank internal bore depth in mm (female style only)', wrenchFlat: 'hexagonal wrench collar across-flats width in mm (0 = none)', rotation: 'rotation about Z in degrees', x: 'eye center X in mm', y: 'eye center Y in mm', z: 'base Z in mm' },
  },
  'cell-grid': {
    selection: 'faces: [one planar, cylindrical, or smooth curved face on a solid body] (optionally with one planar boundary sketch and/or one custom cellSketch)',
    values: { mode: 'raised (default: knurl/grip bumps) | cut (pocket or through perforations)', cellShape: 'diamond | hex | square | circle | sketch', cellSketch: 'single closed sketch profile (lines/arcs, no holes) when cellShape is sketch', cellSize: 'cell aperture/island width in mm', wallWidth: 'rib/wall width between cells in mm', web: 'minimum web/wall thickness between adjacent cells in mm (alias of wallWidth)', pitch: 'optional center-to-center pitch in mm', pitchX: 'X-axis lattice pitch in mm', pitchY: 'Y-axis lattice pitch in mm', stagger: 'odd-row shift ratio in [0, 1] (0.5 = brick/hex stagger)', cellAngle: 'individual cell rotation in degrees', flip: 'yes | no: mirror alternating cells where (row + col) is odd', cellOrigin: '[x, y] prototype origin in cellSketch coordinates (defaults to centroid)', clip: 'whole (default: intact cells only) | free (trim cells at outer & keep-out boundaries)', depth: 'raised bump height or blind cut depth in mm', through: 'yes | no (cut mode only)', draft: 'optional taper angle in degrees [0, 45)', margin: 'boundary inset margin in mm', angle: 'pattern rotation angle in degrees', boundary: 'face | rectangle | circle', width: 'optional region width or circle diameter in mm', height: 'optional region height in mm' },
  },
  'ruled-turn': {
    selection: 'Use features.command with values.sketch and expectedRevision from query.rebuild. Requires one standalone rectangle.',
    values: { sketch: 'stable sketch ID from query.summary', height: 'positive height in mm', angle: 'signed degrees from −450 to +450' },
  },
  'smooth-turn': {
    selection: 'Use features.command with values.sketch and expectedRevision from query.rebuild. Requires one standalone rectangle, straight triangle or circular segment made from one line and one circular arc. The circular segment turns about its fixed area centroid.',
    values: { sketch: 'stable sketch ID from query.summary', height: 'positive height in mm', angle: 'signed degrees from −450 to +450. Use a nonzero angle for a circular segment.' },
  },
  'smooth-screw': {
    selection: 'Use values.sketch and expectedRevision from query.rebuild. Requires one standalone rectangle, straight triangle, convex polygon with 4 to 64 straight sides, or circular segment made from one line and one circular arc. The sketch must have no holes. For a circular segment, place the axis outside the full supporting disc.',
    values: { sketch: 'stable sketch ID from query.summary', axisX: 'axis point X in sketch mm', axisY: 'axis point Y in sketch mm',
      pitch: 'positive mm per revolution', angle: 'nonzero signed degrees from −450 to +450' },
  },
  'delete-face': { selection: 'Select one through-bore wall, both distinct bore walls of a single flat two-hole plate, a cylindrical boss top, full-span box chamfer or fillet, or inside L-bracket fillet. Use the exact native_name when shown.', values: {} },
  defeature: { selection: 'bodies: [one solid body] or faces: [optional faces to keep]', values: { holeMaxDiameter: 'remove holes with diameter <= value in mm (0 = keep)', filletMaxRadius: 'remove edge fillets with radius <= value in mm (0 = keep)', chamferMaxWidth: 'remove chamfers with width <= value in mm (0 = keep)', pocketMaxDepth: 'remove pockets with depth <= value in mm (0 = keep)', bossMaxDiameter: 'remove external bosses with diameter <= value in mm (0 = keep)', keepSelectedFaces: 'yes | no: protect currently selected faces from removal' } },
  'split-line': { selection: 'faces: [one or more faces on a solid body]', values: { mode: 'intersection (plane slices face) | silhouette (mold parting line along pull direction) | projection (project sketch onto faces)', planeAxis: 'cutting plane normal axis: x | y | z (intersection mode)', planeOffset: 'cutting plane position along planeAxis in mm (intersection mode)', pullAxis: 'mold pull or projection direction: x | y | z (silhouette / projection mode)' } },
  text: { selection: 'none: creates a standalone solid', values: { text: 'one scalar run, without shaping or kerning', font: 'JSON FontSource descriptor of an already loaded static TTF, prepared by fontFromBytes or the Studio font chooser', size: 'em height in model units', height: 'positive extrusion height', tolerance: 'explicit quadratic-to-chord deviation', tracking: 'extra spacing between scalars' } },
  'cylindrical-wrap': { selection: 'faces: [one selected merged cylinder wall]; the operation binds its original +Y native half and uses its first quarter', values: { u0: 'native U start, strictly above 0', u1: 'native U end, strictly below 0.5 and above u0', v0: 'native V start, strictly above 0', v1: 'native V end, strictly below 1 and above v0', height: 'positive outward height, must equal the source radius; one rectangle only, no text or holes' } },
  'project-curve': { selection: 'faces: [one or more target faces on a solid body] plus a source sketch (or explicit 3D curve)', values: { mode: 'along-direction (default) | closest-point', sketch: 'sketch node index to project', dirX: 'optional ray direction X', dirY: 'optional ray direction Y', dirZ: 'optional ray direction Z', trim: 'yes (default) | no — trim at face boundaries or refuse if the curve leaves the face', name: 'optional label for the projected curve feature' } },
  'surface-emboss': { selection: 'faces: [one or more curved/freeform target faces on a solid body] plus a finished closed sketch', values: { mode: 'emboss (default) | deboss | split-face', depth: 'normal offset depth in mm (required for emboss/deboss)', projection: 'along-direction (default) | closest-point', dx: 'optional ray direction X', dy: 'optional ray direction Y', dz: 'optional ray direction Z', name: 'optional label for the feature' } },
  'subd-from-body': { selection: 'bodies: [one solid B-Rep body] (or a single solid body in the part)', values: { sharpAngle: 'dihedral crease angle threshold in degrees (default 45)', level: 'Catmull-Clark subdivision level 1–3 (default 2)' } },
  'split-face': { selection: 'faces: [one or more target faces on a solid body] (plus a finished sketch for projected curve mode)', values: { mode: 'project (default) | parting', sketch: 'sketch node index to project (project mode)', projection: 'along-direction | closest-point (project mode)', dx: 'projection or pull direction X', dy: 'projection or pull direction Y', dz: 'projection or pull direction Z', name: 'optional label for the split feature' } },
  'text-relief': { selection: 'faces: [one uniquely named flat +Z top face of one supported upright solid]', values: { text: 'one scalar run without shaping or kerning', font: 'JSON FontSource of an already loaded static TTF', size: 'em height', depth: 'positive relief depth; engrave keeps a bottom web', tolerance: 'quadratic chord deviation, also added to boundary clearance', tracking: 'extra scalar spacing', x: 'world X of the baseline', y: 'world Y of the baseline', mode: 'emboss | engrave' } },
  'profile-relief': { selection: 'faces: [one uniquely named flat +Z top face of one line-only upright slab] and 1..64 closed component sketches', values: { sketch: 'sketch node index when sketches are not pre-selected', mode: 'emboss | engrave', depth: 'positive relief depth; engrave keeps a bottom web', clearance: 'additional nonnegative clearance above linear tolerance (default 0)' } },
  extrude: { selection: 'For a distance Draft, give one stable sketch ID and the current expectedRevision. For To face, also give one exact native face name in faces. Without a sketch ID, Extrude uses the newest unused finished sketch or the selected planar face.', values: {
    direction: 'one-side (default) | symmetric (centered about from, total length h) | two-sided (h along +normal and h2 along -normal)',
    h: 'distance along the sketch normal (total distance in symmetric mode)', h2: 'second-side distance along -normal in two-sided mode (mm)', from: 'optional start offset along sketch normal (mm)', draft: 'wall draft degrees (0: straight)', op: 'join | new | cut (only for a sketch drawn on a body face)',
    depth: 'distance | through (a cut only) | to-face (new body at a named native face)',
    sketch: 'stable finished sketch ID from query.summary. For a distance Draft on a standalone sketch, send sketch, numeric h and nonzero numeric draft, with optional depth: distance. For To face, send only sketch and depth: to-face.',
  } },
  'thin-extrude': { selection: 'Uses one selected or newest unused finished sketch (open polyline/arc/spline/curve or closed outer loop), a picked flat face, or selected direct curves.', values: {
    wallThickness: 'constant wall thickness in mm (> 0)',
    wallSide: 'one-side | other-side | symmetric (offset direction from centerline)',
    endCap: 'miter | round | square (open chain end cap style)',
    extent: 'blind | symmetric | two-sided | to-object',
    h: 'extrusion distance (or side-1 distance for two-sided)',
    height2: 'side-2 distance when extent is two-sided',
    from: 'start offset along sketch normal in mm',
    draft: 'wall draft angle in degrees',
    draft2: 'side-2 draft angle when extent is two-sided',
    op: 'new | join | cut | intersect (boolean operation against target or base body)',
  } },
  revolve: { selection: 'none: the newest finished sketch no feature uses yet', values: { axis: 'y | x: the sketch axis to turn about', axisOffset: 'optional signed offset of the sketch axis (mm; shifts Sketch Y along X or Sketch X along Y)', direction: 'one-side (default) | symmetric (centred on sketch plane) | two-sided (Angle 1 forward + Angle 2 backward)', deg: 'angle (or total angle for symmetric / side-1 angle for two-sided), up to 360', deg2: 'side-2 angle in degrees when direction is two-sided (deg + deg2 <= 360)', op: 'join | new | cut (sketch on a body face)' } },
  pipe: { selection: 'none: the newest finished sketch no feature uses yet', values: { h: 'first straight run before the bend (mm)', h2: 'second straight run after the bend (mm; defaults to h if omitted)', bend: 'bend radius', bendAngle: 'bend angle', toward: 'x | -x | y | -y', wall: 'optional hollow wall thickness in mm (0: solid pipe; > 0 offsets a single-loop section inward)', op: 'join | new | cut (sketch on a body face)' } },
  'sweep-curve': { selection: 'none: provide the sketch and Direct curve IDs from query.summary', values: {
    sketch: 'stable ID of a finished sketch. On a straight path or single arc use one closed line-and-arc outline and up to one strictly interior circular hole. A single arc needs clearance from the bend axis. Line–arc, arc–line, line–arc–line, arc–line–arc and both coplanar two-arc paths accept a disk with an optional concentric bore or a bend-aligned rectangle. A pair of perpendicular quarter arcs accepts a circular disk with an optional concentric bore and optional straight tangent inlet and outlet spans. A closed circle accepts a disk with an optional concentric bore or an aligned rectangle with an optional centered rectangular opening. A closed racetrack accepts a disk with an optional concentric bore or a bend-aligned rectangle with one centered opening or two radially centered, axially separated rectangular cavities. A bend-aligned rectangular duct accepts one centered rectangular opening. Closed-circle and line–arc ducts accept two rectangular openings that are radially centered and axially separated. An arc–line duct also accepts this paired section. A line–arc–line duct also accepts this paired section. An opposite-turn arc–line–arc duct accepts this paired section. Same-turn arc–line–arc ducts also accept this paired section. Line–arc–line–arc ducts accept this paired section with same-turn or opposite-turn bends when the straight lead stays separate from the second bend. Line–arc–line–arc–line ducts accept this paired section with opposite-turn bends and tangent straight connections at both ends. Two directly joined opposite-turn arcs accept this paired section. Two directly joined unequal-radius same-turn arcs accept this paired section. For the fitted open cubic path, use one square or one convex mixed outline with axis-aligned lines and quarter arcs. Use no holes. The mixed outline is limited to eight sides and its control coordinates must bind exactly within the bounding rectangle. A fitted closed cubic path needs one square with at most one centered square opening. Leave positive clearance around its whole perimeter. Leave clearance from the bend axes and positive wall clearance around every opening.',
    path: 'stable ID of one visible Direct curve; its current path is copied',
    pathRevision: 'revision of that curve from query.summary; changed geometry requires a new proposal',
    guide: 'optional visible Direct closed cubic curve ID for a fitted closed path. Its knots must match the rail. The projected rail-to-guide vector orients the section X axis.',
    guideRevision: 'required with guide. Use its current revision from query.summary.',
    sweepFrame: 'fitted closed cubic only. automatic (default), frenet, fixed, or binormal. Frenet uses the principal normal for section X. Binormal uses the rail binormal for section X. Both need nonzero curvature. Fixed projects a world direction into the section plane. Omit a section guide for nonautomatic frames.',
    sweepFixedX: 'world X component of the fixed direction (default 0). Applies only to fixed.',
    sweepFixedY: 'world Y component of the fixed direction (default 0). Applies only to fixed.',
    sweepFixedZ: 'world Z component of the fixed direction (default 1). Applies only to fixed.',
    sweepTwist: 'fitted closed cubic only. Signed midpoint twist in degrees (−180 to 180). Returns to zero at the seam.',
    sweepScale: 'fitted closed cubic only. Positive midpoint scale factor. Returns to 1 at the seam.',
    representation: 'required: exact-straight for one straight segment, or exact for a 30°–120° circular arc with an optional tangent lead or tail, or with both. Exact also accepts two coplanar tangent circular arcs of opposite curvature or two coplanar tangent unequal-radius arcs that turn in the same direction (30°–120° per arc). Exact accepts two tangent quarter arcs in perpendicular planes with a circular disk or a concentric annulus and optional straight tangent inlet and outlet spans. One straight tangent span can separate two coplanar bends that turn in the same or opposite directions. A closed circle uses four rational quadratic quarter spans. A closed racetrack uses two equal straight spans and two equal semicircles made from tangent quarter spans. Join mixed line-and-arc paths as rational quadratic spans. For a fitted native open path, use a regular nonplanar clamped degree 3–5 NURBS rail with up to 20 knot spans, positive weights, interior knot multiplicity at most its degree, and continuous velocity at every join. Fitted open sweep accepts a square or any simple closed line-and-arc loop with up to eight segments and no holes. A fitted closed cubic path has matching endpoints, common positive weights and two to eight well-spaced spans. Velocity and acceleration must match at each join, including the seam. The solver distributes the closure correction by rail length. Read sweep_fit from query.summary for the sampled deviation and closed-path correction. The path starts at the outer profile’s area centroid. Creates a new body.',
  } },
  'offset-face': { selection: 'Distance: faces [source]. An original upright rectangular or convex polygon extrusion accepts a signed distance on an exact wall. A paired line–arc–line Exact Sweep accepts a signed distance at its original straight inlet or outlet. A paired arc–line accepts its original straight outlet. An opposite-turn paired line–arc–line–arc–line Exact Sweep accepts its original straight inlet or outlet. A perpendicular quarter-arc Exact Sweep with a concentric bore and both straight spans accepts a signed distance at either original straight end. To plane: faces [source, reference] in that order, on distinct current solids. On a paired Exact Sweep, only the original five-span inlet and outlet accept To plane. The original perpendicular annular inlet and outlet also accept To plane.', values: { offsetMode: 'distance (default) | to-plane (direct native source face and a parallel reference face)', d: 'distance along the face normal: + out (material added), − in (taken off)' } },
  'replace-face': { selection: 'Give faces [source, reference] on distinct current solids. The source can be a supported extrusion face, a straight cylinder or tube cap, a rectangular through-bore plate cap, the original Exact semicylinder upper cap, or either original straight cap of a five-span paired Exact Sweep. The reference must be tilted. For a paired sweep cap it must stay inside its original straight span. Either original cap can follow one inward tilted replacement of the opposite cap.', values: {} },
  box: { selection: 'none (or a top face to stack on)', values: { w: 'width along X', d: 'depth along Y', h: 'height along Z', x: 'min corner X', y: 'min corner Y', z: 'base Z' } },
  cylinder: { selection: 'none', values: { r: 'radius', h: 'height', x: 'centre X', y: 'centre Y', z: 'base Z' } },
  sphere: { selection: 'none', values: { r: 'radius', x: 'centre X', y: 'centre Y', z: 'Z it stands on (its bottom)' } },
  cone: { selection: 'none', values: { r: 'base radius', rt: 'top radius (0: a point)', h: 'height', x: 'centre X', y: 'centre Y', z: 'base Z' } },
  torus: { selection: 'none', values: { R: 'ring radius (axis to tube centre)', r: 'tube radius', x: 'centre X', y: 'centre Y', z: 'Z it lies on' } },
  // (R12.1, D116: sheet metal; the prefilled rules are estimates — ask for the shop's K-factor, or say it is one.)
  'sheet-plate': { selection: 'none: the newest finished sketch no feature uses yet', values: { t: 'sheet thickness', r: 'bend radius (inner)', k: 'K-factor 0–1 (the neutral layer at R + K·T; 0.5 is an estimate, not material data)', side: 'up | down: along the sketch normal or against it' } },
  'sheet-convert': { selection: 'faces: [one planar skin face of a solid plate or sheet body]', values: { r: 'inner bend radius (mm)', k: 'K-factor 0–1 (0.5 is an estimate)' } },
  'sheet-corner-relief': { selection: 'edges: [the edge of a sheet plate\u2019s square corner, between its two thickness faces] (before flanging its two edges)', values: { shape: 'square | round', size: 'side or radius (mm): at least the bend\u2019s setback R + T for square flanges on both edges (round: √2 that)' } },
  'sheet-flange': { selection: 'edges: [one straight edge on the skin of a sheet-metal body]', values: { length: 'flange length, to the outer virtual sharp by default', angle: 'bend angle, 1–179 (90: square)', direction: 'up (normal) | down (reverse)', position: 'material-inside | material-outside | bend-outside', measure: 'outer | inner | tangent: where the length is measured to', r: 'bend radius (0: the sheet\u2019s)', o0: 'offset from the edge\u2019s start (part width)', o1: 'offset from its end', relief: 'rectangular | obround | none (at an end inside the edge)', rw: 'relief width (0: T, an estimate)', rd: 'relief depth past the bend (0: T, an estimate)', cornerOverlap: 'none | butt | partial | full corner closure mode where adjacent flanges meet', cornerGap: 'positive corner seam gap (mm)', overlapRatio: 'overlap fraction in (0, 1) for partial overlap' } },
  'sheet-hem': { selection: 'edges: [one straight edge on the skin of a sheet-metal body]', values: { hemType: 'open (180° with gap) | closed (tight 180° fold) | teardrop (185–250° return loop) | rolled (185–270° curled rim)', direction: 'up (normal) | down (reverse)', length: 'return leg length in mm (open, closed, teardrop)', gap: 'gap between folded walls in mm (open)', radius: 'inner roll radius in mm (teardrop, rolled)', angle: 'roll bend angle in degrees (teardrop 185–250, rolled 185–270)', o0: 'offset from the edge\u2019s start (mm)', o1: 'offset from the edge\u2019s end (mm)' } },
  'sheet-jog': { selection: 'edges: [one straight edge on the skin of a sheet-metal body]', values: { offset: 'Z-step offset height perpendicular to the plate (mm)', length: 'parallel return flange length (mm)', angle: 'ramp bend angle in degrees (15–90, default 90)', direction: 'up (normal) | down (reverse)', o0: 'offset from the edge\u2019s start (mm)', o1: 'offset from the edge\u2019s end (mm)' } },
  'sheet-bend': { selection: 'edges: [one straight edge on the skin of a sheet-metal body]', values: { distance: 'inward distance from the picked edge to the interior bend line (mm)', angle: 'bend angle in degrees (1–175, default 90)', direction: 'up (normal) | down (reverse)', o0: 'offset from the edge\u2019s start (mm)', o1: 'offset from the edge\u2019s end (mm)' } },
  'sheet-path-flange': { selection: 'edges: [connected sheet edges (lines and tangent arcs)] — OR none with a finished sketch path', values: { height: 'flange leg height/length (mm)', angle: 'bend angle, 1–179 (90: square)', position: 'material-inside | material-outside | bend-outside (attached)', measure: 'outer | inner | tangent', direction: 'up | down', width: 'base strip width (standalone)', t: 'thickness (standalone)', r: 'bend radius (0: sheet default when attached)', k: 'K-factor 0–1 (standalone)', side: 'left | right (standalone)' } },
  'sheet-gusset': { selection: 'faces: [one cylindrical bend face (inner or outer) of a sheet-metal body]', values: { profile: 'triangular | flat', style: 'stamped | solid', width: 'gusset width along bend axis (mm)', leg1: 'leg 1 span from bend tangent (mm)', leg2: 'leg 2 span from bend tangent (mm)', count: 'number of gussets along bend (1–8)', spacing: 'center-to-center spacing along bend (mm)', offset: 'axial offset from bend midpoint (mm)' } },
  'sheet-lofted-flange': { selection: 'optional: 2 closed sketches, or none to use built-in square-to-round / hopper transition', values: { shape: 'square-to-round | round-to-round | square-to-square', baseW: 'base width/diameter (mm)', baseD: 'base depth (mm)', topD: 'top diameter/width (mm)', height: 'transition height (mm)', t: 'sheet thickness (mm)', r: 'bend radius (mm)', forming: 'bent | formed', facets: 'facets per corner (1–12)', side: 'outside | inside | midplane', seamGap: 'open seam slit width (mm, 0 for closed)', k: 'K-factor (0–1)' } },
  'sheet-bead': { selection: 'faces: [one planar sheet skin face] (plus optional finished sketch path)', values: { width: 'bead base width (mm)', depth: 'forming depth (mm)', draftAngle: 'side wall draft angle in degrees (0–84)', filletRadius: 'punch/die blend radius (mm)', endCondition: 'rounded | lance | flat', direction: 'up | down' } },
  'sheet-louver': { selection: 'faces: [one planar sheet skin face]', values: { length: 'louver hood span length (mm)', width: 'louver depth from back hinge to open mouth (mm)', height: 'raised hood height above sheet (mm; > thickness + 0.1)', count: 'stacked louver count (1–12)', spacing: 'center-to-center pitch between stacked louvers (mm)', angle: 'opening direction rotation angle in degrees', direction: 'up | down', u: 'face-plane U centre in mm', v: 'face-plane V centre in mm' } },
  'sheet-extruded-hole': { selection: 'faces: [one planar sheet skin face]', values: { innerDiameter: 'finished collar bore inner diameter (mm)', height: 'drawn collar protrusion height above sheet (mm)', wallThickness: 'drawn collar wall thickness (mm; 0.35T..T)', flare: 'optional root transition bevel/flare size (mm; 0 for sharp 90° collar)', count: 'collar count (1–12)', spacing: 'center-to-center pitch between collars (mm)', angle: 'array direction angle in degrees', direction: 'up | down', u: 'face-plane U centre in mm', v: 'face-plane V centre in mm' } },
  'sheet-bridge-lance': { selection: 'faces: [one planar sheet skin face]', values: { length: 'bridge span length (mm)', width: 'strap width (mm)', height: 'raised clearance height above sheet (mm; > thickness + 0.2)', legAngle: 'ramp leg angle in degrees (30–85)', count: 'bridge count (1–12)', spacing: 'center-to-center pitch between bridges (mm)', angle: 'rotation angle in degrees', direction: 'up | down', u: 'face-plane U centre in mm', v: 'face-plane V centre in mm' } },
  'sheet-knockout': { selection: 'faces: [one planar sheet skin face]', values: { diameter: 'primary knockout diameter in mm (e.g. 20 for M20 conduit)', outerDiameter: 'optional concentric outer knockout diameter in mm (0 for single)', kerfWidth: 'arc kerf slot width in mm', tabCount: 'retaining micro-tabs per ring (2–4)', tabWidth: 'micro-tab bridge width in mm', angle: 'tab orientation angle in degrees', depth: 'cut depth in mm (0 = through thickness)', u: 'face-plane U centre in mm', v: 'face-plane V centre in mm' } },
  'sheet-card-guide': { selection: 'faces: [one planar sheet skin face]', values: { style: 'lanced (default stamped bridge rails with relief slots) | embossed (sealed closed-bottom rails)', length: 'guide rail length in mm', slotWidth: 'clear PCB / panel slot gap between twin rails in mm', railHeight: 'raised rail height above sheet face in mm', railWidth: 'individual rail wall width in mm', leadIn: 'entry ramp lead-in length in mm', angle: 'guide orientation angle in degrees', u: 'face-plane U centre in mm', v: 'face-plane V centre in mm' } },
  'sheet-half-shear': { selection: 'faces: [one planar sheet skin face]', values: { shape: 'round (default cylindrical locating dowel) | obround (anti-rotation stadium locator)', diameter: 'dowel outer diameter or obround width in mm', slotLength: 'overall obround length in mm (obround only)', depth: 'sheared protrusion height in mm (≤ 85% of thickness when recessed)', chamfer: 'lead-in bevel on round dowel tip in mm', recess: 'yes (default stamped opposite-face recess) | no (solid projection boss)', direction: 'up (outward along picked face normal) | down (opposite face)', angle: 'in-plane orientation in degrees (obround)', u: 'face-plane U centre in mm', v: 'face-plane V centre in mm' } },
  'sheet-lance-tab': { selection: 'faces: [one planar sheet skin face]', values: { length: 'tab blade length from hinge root to tip in mm (≥ 4)', width: 'tab blade width in mm (≥ 2.5)', bendAngle: 'tab lift bend angle in degrees (20–90)', holeDiameter: 'optional mounting/wire-tie hole diameter centered on the lifted blade in mm (0 for solid tab)', direction: 'up (outward along picked face normal) | down (opposite face)', angle: 'in-plane orientation angle in degrees', u: 'face-plane U centre in mm', v: 'face-plane V centre in mm' } },
  'sheet-flat-cut': { selection: 'bodies: [one sheet-metal body] or faces: [any face of a sheet-metal body]', values: { shape: 'circle (round through hole) | rectangle (rectangular cutout) | slot (stadium slot cutout)', diameter: 'circle cut diameter in mm (circle shape)', width: 'cut width in mm (rectangle or slot shape)', height: 'cut height in mm (rectangle shape)', length: 'overall slot length in mm (slot shape)', angleDeg: 'in-plane rotation angle in degrees (rectangle or slot)', u: 'flat-pattern X centre in mm', v: 'flat-pattern Y centre in mm' } },
  'sheet-dimple': { selection: 'faces: [one planar sheet skin face]', values: { shape: 'round | rectangle | hex', size: 'outer diameter (round), across-flats width (hex), or X width (rectangle) in mm', length: 'Y length for rectangle shape in mm', depth: 'stamped emboss height / pocket depth above or below sheet (mm)', draftAngle: 'side-wall draft angle in degrees (0–60)', holeDiameter: 'optional central through pilot hole diameter in mm (0 for closed dimple)', angle: 'in-plane rotation angle in degrees (rectangle / hex)', direction: 'up | down', u: 'face-plane U centre in mm', v: 'face-plane V centre in mm' } },
  'sheet-perforate': { selection: 'faces: [one planar sheet skin face] (plus optional closed sketch boundary)', values: { pattern: 'hex | round | square | slotted', holeSize: 'hole diameter or across-flats / slot width (mm)', slotLength: 'total slot length for slotted pattern (mm)', pitch: 'center-to-center hole pitch along X (mm)', pitchY: 'optional row pitch along Y (mm; 0 matches pitch)', margin: 'inset clearance from sketch/face edges (mm)', bendMargin: 'clearance from adjacent bend zones (mm)', angle: 'pattern orientation angle in degrees' } },
  'tab-and-slot': { selection: 'edges: [one straight tab edge on plate A], faces: [one planar mating face on plate B]', values: { length: 'tab length along the edge (mm)', height: 'tab protrusion depth into plate B (mm)', spacingMode: 'count | pitch', count: 'evenly spaced tab count (when spacingMode is count)', pitch: 'center-to-center spacing (when spacingMode is pitch)', edgeOffset: 'margin from each end of the edge (mm)', clearance: 'slot per-side clearance (mm)', slotType: 'through | blind', slotDepth: 'blind slot depth into plate B (mm, when slotType is blind)' } },
  'finger-joint': { selection: 'bodies: [plate A, plate B] (two crossing planar plates)', values: { mode: 'count | width', fingerCount: 'alternating finger count along seam (when mode is count)', fingerWidth: 'target finger width (mm, when mode is width)', clearance: 'kerf/fit clearance (mm)', startWithTab: 'tab | slot: whether plate A starts with a finger tab' } },
  dogbone: { selection: 'edges: [concave pocket corners] or faces: [pocket walls/floor] on one body', values: { bitDiameter: 'CNC router bit diameter (mm)', style: 'classic-dogbone | t-bone | minimal', flip: 'auto | flip: swap flush wall for t-bone reliefs' } },
  'sheet-profile': { selection: 'none', values: { shape: 'l | u | z | hat', a: 'base length to the outside of the first bend (a Z\u2019s second bend and a hat\u2019s brims measure to their inside)', b: 'leg height (a hat: crown height), outside', c: 'lip (z and hat)', angle: 'bend angle of an L (90: square)', w: 'width along Y', t: 'sheet thickness', r: 'bend radius (inner)', k: 'K-factor 0–1 (0.5 is an estimate)', x: 'X of the base\u2019s left outer corner (a hat: the crown\u2019s)', y: 'min Y', z: 'Z of that corner' } },
  // (FR1, D123: a structural member; the prefilled radii and the T-slot's slot sizes are estimates — say so, or ask for the stock's.)
  // (FR2, D124: a frame on a preset skeleton or the picked straight edges.)
  frame: { selection: 'none for a preset skeleton; straight edges for "edges" (their ends become the points, shared where they meet)', values: { skeleton: 'table | box | rectangle | edges | l | tee', W: 'width along X', D: 'depth along Y', H: 'height along Z (table, box)', x: 'X of the corner', y: 'Y of the corner', z: 'Z of the corner', section: 'rect-tube | round-tube | angle | channel | i-beam | tslot', w: 'width (rect-tube, channel flanges)', h: 'height (rect-tube, channel)', t: 'wall (tubes)', ro: 'outer corner radius (rect-tube; the prefill is an estimate)', d: 'diameter (round-tube)', a: 'leg along the section x (angle)', b: 'leg along the section y (angle)', th: 'thickness (angle)', tw: 'web (channel)', tf: 'flanges (channel)', r1: 'root radius (angle, channel; an estimate if left)', r2: 'toe radius (angle; an estimate if left)', toe: 'toe radius (channel, i-beam; prefill 0 is an estimate)', slope: 'flange slope rise/run (channel, i-beam); flange thickness is at overhang midpoint', cells: '1 (20 × 20) | 2 (20 × 40) for tslot (its slot sizes are the tslot-20 library\u2019s estimates)', anchor: 'the section point on every line', roll: 'degrees about each line', corners: 'mitre | butt | none: how two members meeting at a point are finished (a butt: the larger section runs through)', multi: 'order | none: three or more members ending at a point (an ordered trim: the first runs through)', tee: 'butt | cope | none: a member ending on another\u2019s length', gap: 'nonnegative joint clearance mm; mitre halves plane setback, butt/tee holds branch off; unsupported with notch', branchOffset: 'T layout only: branch endpoint Z eccentricity mm', notch: 'none | holesaw | v; replaces cope at one joint', notchPoint: '1-based joint point; 0 selects L point2 or T point4 automatically', notchDiameter: 'hole saw diameter mm, must cover branch', notchOffset: 'signed mm along unit cross(through axis, branch inward), measured from through skeleton line', notchDepth: 'V depth mm from joint endpoint towards the branch other end', notchAngle: 'V included angle degrees, strictly between0 and180' } },
  'frame-member': { selection: 'none', values: { path: 'straight | centerarc | througharc | tangentbend; circular arcs and one tangent bend only; curved butt/cope/direct trim are refused', cx: 'arc center X (centerarc)', cy: 'arc center Y (centerarc)', cz: 'arc center Z (centerarc)', vx: 'point on arc X (througharc)', vy: 'point on arc Y (througharc)', vz: 'point on arc Z (througharc)', bx: 'virtual bend corner X (tangentbend)', by: 'virtual bend corner Y (tangentbend)', bz: 'virtual bend corner Z (tangentbend)', radius: 'centerline bend radius (tangentbend); each leg must extend past its tangent point', section: 'rect-tube | round-tube | angle | channel | i-beam | tslot', w: 'width (rect-tube, channel flanges)', h: 'height (rect-tube, channel)', t: 'wall (tubes)', ro: 'outer corner radius (rect-tube; the prefill is an estimate)', d: 'diameter (round-tube)', a: 'leg along the section x (angle)', b: 'leg along the section y (angle)', th: 'thickness (angle)', tw: 'web (channel)', tf: 'flanges (channel)', r1: 'root radius (angle, channel; an estimate if left)', r2: 'toe radius (angle; an estimate if left)', toe: 'toe radius (channel, i-beam; prefill 0 is an estimate)', slope: 'flange slope rise/run (channel, i-beam); flange thickness is at overhang midpoint', cells: '1 (20 × 20) | 2 (20 × 40) for tslot (its slot sizes are the tslot-20 library\u2019s estimates)', x0: 'start X', y0: 'start Y', z0: 'start Z', x1: 'end X', y1: 'end Y', z1: 'end Z', anchor: 'the section point on the line: centroid | origin | bottom-left | bottom | bottom-right | left | center | right | top-left | top | top-right', roll: 'degrees about the line' } },
  gear: { selection: 'none', values: { m: 'module (mm): the pitch diameter is m × teeth', teeth: 'teeth, 6–200 (under 18 undercut without a profile shift: the refusal gives the least x)', b: 'face width (mm)', shift: 'profile shift coefficient x, −0.5 to 1 (0: none; + thickens the tooth, moves tip and root out by x·m)', helix: 'helix angle β in degrees, 0 (spur) to 45; helical: m is the normal module', hand: 'right | left (helical only; a meshing gear takes the opposite hand itself)', bore: 'bore diameter (0: none), leaving a rim of at least one module below the root', backlash: 'tooth thickness reduction / backlash allowance in mm (0: zero backlash)', x: 'centre X', y: 'centre Y', z: 'Z it stands on' } },
  'gear-mesh': { selection: 'bodies: [one spur gear, as made] — or [one internal gear]: the new gear then meshes inside it (ratio +z1/z2, the same way) — or [one bevel gear]: its mate (teeth the selected one\'s mate teeth, the same apex; dir and bore only)', values: { shift: 'profile shift x of the new gear, −0.5 to 1 (the centre distance becomes the working one)', teeth: 'teeth of the new gear, 6–200 (ratio −z1/z2 to the selected one; inside a ring, fewer than its teeth — about 2/5 clears the interference conditions)', dir: 'direction from the selected gear\'s axis to the new one\'s, degrees from +X (a bevel mate: the way its axis leans, about the selected gear\'s axis)', bore: 'bore diameter (0: none)' } },
  // (R12b.2a, D132: an internal gear.)
  'oring-gland': { selection: 'faces: [one face: a shaft\'s outside (piston), a bore (rod) or a flat face]; the user\'s O-ring rows loaded (none built in: if none, say so)', values: { ring: 'an O-ring row\'s id from the user\'s rows', seal: 'radial glands: the bore\'s Ø (piston) or the rod\'s Ø (rod) it seals on', dg: 'the groove\'s bottom Ø (radial) or inner Ø (face); the prefill from 20 % squeeze is an estimate: say so', w: 'groove width (prefill from 80 % fill, an estimate)', at: 'radial: the groove\'s start along the face', h: 'face: the groove\'s depth' } },
  bearing: { selection: 'bodies: [the shaft]; the user\'s bearing rows loaded (none built in: if none, say so)', values: { row: 'a bearing row\'s id from the user\'s rows', step: 'the shaft\'s step it sits on (its Ø the row\'s bore)', against: 'start | end: the shoulder it stands against', housing: 'none | a body node\'s index whose bore takes it', sc: 'none | the shaft seat\'s class from the user\'s fit tables', hc: 'none | the housing seat\'s class' } },
  key: { selection: 'bodies: [the shaft] (a shaft with a keyseat)', values: { seat: 'its keyseat, from 1', h: 'the key\'s height (the user\'s key data, else say the prefill is an estimate)', b: 'width (0: the seat\'s)', l: 'length (0: the seat\'s)', ends: 'auto (the seat\'s) | round | square', hub: 'none | a keyway node\'s index (its clearance over the key is checked)' } },
  keyway: { selection: 'faces: [one bore: a cylindrical hole\'s face of the hub]', values: { b: 'width (the key\'s data, else an estimate)', t2: 'depth t2 from the bore\'s surface (the same)', angle: 'degrees about the bore from its reference direction (+X projected); over the key\'s seat' } },
  'retaining-ring': { selection: 'bodies: [the shaft] (a shaft with a ring groove)', values: { groove: 'its groove, from 1', s: 'ring thickness (the ring\'s row, else an estimate)', D: 'outer diameter of its envelope (the same)', row: 'the id of the person\'s ring row it is checked against (Library panel, RINGS; O139), or none: an estimate' } },
  pin: { selection: 'bodies: [the shaft] (a shaft with a cross hole)', values: { hole: 'its cross hole, from 1', d: 'diameter (0: the hole\'s; larger needs fit classes)', L: 'length (0: shaft step diameter); flat ends, not trimmed to the curved shaft surface' } },
  shaft: { selection: 'none', values: { n: 'steps, 1–5', d1: 'step 1 diameter (mm)', l1: 'step 1 length (mm)', d2: 'step 2 diameter', l2: 'step 2 length', d3: 'step 3 diameter', l3: 'step 3 length', d4: 'step 4 diameter (n ≥ 4)', l4: 'step 4 length', d5: 'step 5 diameter (n 5)', l5: 'step 5 length', r: 'shoulder fillet radius (0: none)', c: 'end chamfers (0: none)', ks: 'the step with a keyseat (0: none)', kb: 'keyseat width — the key\'s from the user\'s own data, else say the prefill is an estimate', kt: 'keyseat depth t1 (the same)', kl: 'keyseat length', ko: 'keyseat start from its step\'s start', ke: 'end-mill (default) | square | disc', kr: 'disc cutter radius (ke disc)', gs: 'the step with a ring groove (0: none)', gd: 'groove bottom diameter (the ring\'s data, else an estimate)', gw: 'groove width', ga: 'groove start from its step\'s start', x: 'axis X', y: 'axis Y', z: 'Z it starts at' } },
  'fit-class': { selection: 'faces: [one cylindrical face — a bore or a shaft]', values: { class: 'a tolerance class from the loaded fit tables (a hole\'s capital letter H7, a shaft\'s small g6), or none to clear it; the user loads the tables (none built in): if none is loaded, say so' } },
  'fit-pair': { selection: 'faces: [the bore, the shaft], both with fit classes', values: { op: 'declare (default) | remove; the clearance and the pair at its limit sizes go into the shaft body\'s notes; a clearance fit the geometry contradicts is refused' } },
  // (FRk1, D165: weldment plates on a frame's members.)
  gusset: { selection: 'bodies: [two members of one frame that meet: a corner, or one ending on the other]', values: { l1: 'leg along the first member (mm)', l2: 'leg along the second (mm)', t: 'thickness (mm)', clip: 'corner clip along each leg (mm, 0: none)', offset: 'off the members\' plane (mm)', along: 'at a T only: 1 or -1, which way the leg runs on the member passing through' } },
  'end-cap': { selection: 'bodies: [one frame member with a square end]', values: { end: 'end | start', fit: 'over (the end\'s outline) | inset (a plug in its bore)', t: 'thickness (mm)' } },
  'weld-bead': { selection: 'bodies: [one frame member with a square joint, or one gusset]', values: { end: 'member pick only: end | start', leg: 'fillet weld leg length (mm)', inner: 'member pick only: yes | no (include inner bore fillet)' } },
  // (R12c.7, D162: a connector opening from the user's rows; envelopes only.)
  connector: { selection: 'faces: [one flat face]; the user\'s connector rows loaded (none built in: if none, say so)', values: { row: 'a connector row\'s id (its opening, its body, its keep-out)', u: 'off the face\'s centre along its width (mm)', v: 'off the face\'s centre across it (mm)', rot: 'rotation of its width about the face\'s normal (degrees)' } },
  // (R12c.6b, D161: drive elements from the user's drive rows — none built in: if none, say so.)
  sprocket: { selection: 'none; the user\'s chain rows loaded (none built in: if none, say so)', values: { row: 'a chain row\'s id', teeth: 'teeth, 6–200', tip: 'tip Ø (mm): between where the flanks leave the seats and where they meet (the refusal gives both)', w: 'tooth width across the chain (mm)', seat: 'seat Ø, at least the roller\'s', bore: 'bore Ø (0: none)', x: 'centre X', y: 'centre Y', z: 'Z it stands on' } },
  pulley: { selection: 'none; the user\'s belt rows loaded (none built in)', values: { row: 'a belt row\'s id (its kind — timing, v, flat — makes the pulley)', teeth: 'timing: grooves', d: 'V: the datum Ø; flat: the face Ø (mm)', n: 'V: grooves', w: 'timing and flat: face width (mm)', crown: 'flat: crown height (mm, 0 flat)', bore: 'bore Ø (mm)', x: 'centre X', y: 'centre Y', z: 'Z it stands on' } },
  'belt-drive': { selection: 'bodies: [two sprockets, or two pulleys, made for one chain or belt row, in one plane]', values: { links: 'a chain: whole | even', snap: 'a chain: move (the second sprocket to the whole links\' distance) | stay (a warning)' } },
  coupling: { selection: 'none; the user\'s coupling rows loaded (none built in)', values: { row: 'a coupling row\'s id (its envelope; a bought item)', x: 'centre X', y: 'centre Y', z: 'Z it starts at', rot: 'rotation (degrees)' } },
  // (R12c.6a, D160: a disc cam; the pressure-angle limits are rules of thumb, estimates — say so.)
  cam: { selection: 'none', values: { follower: 'roller | flat', motion: 'translating (default) | oscillating', rb: 'base circle radius (mm)', rr: 'roller radius (mm; a roller)', e: 'translating: the follower\'s line off the centre (mm)', a: 'oscillating: the pivot\'s distance from the centre (mm)', l: 'oscillating roller: pivot to roller centre (mm)', c: 'oscillating flat face: its distance from the pivot toward the cam (mm)', h: 'lift (mm), or the arm\'s swing (degrees) when oscillating', br: 'rise angle (degrees)', lr: 'rise law: cycloidal | polynomial-345 | modified-trapezoid | harmonic (uniform is refused: its velocity steps at a dwell)', d1: 'dwell after the rise (degrees; the rest of 360° is the dwell before it)', bf: 'return angle (degrees)', lf: 'return law (the same)', t: 'thickness (mm)', bore: 'bore Ø (0: none)', x: 'centre X', y: 'centre Y', z: 'Z it stands on' } },
  spring: { selection: 'none', values: { type: 'compression (default) | extension | torsion', d: 'wire diameter (mm)', D: 'mean coil diameter (mm; above d; outer = D + d, inner = D − d)', n: 'active coils (may be fractional; a torsion spring\'s fraction sets the angle between its legs)', p: 'compression: the body\'s pitch (mm); below the geometric solid pitch (a hair above d) is refused as overlapping coils', pw: 'extension and torsion: the pitch, 0 close-wound (the default)', ends: 'compression: closed-ground (the default: a dead coil each end at the solid pitch, cut flat) | closed | open', hooks: 'extension: machine-loop (default) | crossover', Fi: 'extension: initial tension (N), the user\'s figure only', L0: 'torsion: start leg length (mm)', L1: 'torsion: end leg length (mm)', hand: 'right | left', G: 'compression and extension: shear modulus G (MPa) for the rate; the default is steel\'s, an estimate (say so); 0: no rate', E: 'torsion: Young\'s modulus E (MPa); the default is steel\'s, an estimate (say so)', F: 'compression and extension: working load (N); 0: none', M: 'torsion: working moment (N·mm); 0: none', x: 'axis X', y: 'axis Y', z: 'Z it stands on (its lowest point, or the ground plane)' } },
  'worm-pair': { selection: 'none', values: { m: 'axial module m_x (mm; the wheel\'s transverse module)', starts: 'worm threads, 1–4', d1: 'worm reference diameter (mm; q = d1 / m_x; the lead angle γ = atan(starts m_x / d1), at most 45°)', hand: 'right | left (worm and wheel of one hand)', wheel: 'cylindrical (a helical gear, the default) | throated (enveloping the worm, cut by a hob of its thread; the worm is then ZA)', form: 'ZI (involute helicoid, the default) | ZA (straight axial sides); ZN, ZK and ZC are refused; a throated wheel takes ZA', z2: 'wheel teeth, 10–200 (ratio z2 : starts)', b: 'wheel face width (mm)', bore: 'wheel bore (0: none)', wbore: 'worm bore (0: none)', backlash: 'optional wheel tooth thickness reduction / backlash allowance (mm >= 0; 0 for zero-backlash)', x: 'wheel centre X', y: 'wheel centre Y', z: 'Z the wheel stands on (the worm lies in its mid-plane, along +Y of the line of centres, long enough for the mesh zone)' } },
  'worm-wheel': { selection: 'none', values: { m: 'axial module m_x (mm)', starts: 'mating worm threads, 1–4', d1: 'mating worm reference diameter (mm)', hand: 'right | left', z2: 'wheel teeth, 10–200', b: 'wheel face width (mm)', bore: 'wheel bore (0: none)', backlash: 'optional tooth thickness reduction / backlash allowance (mm >= 0; 0 for zero-backlash)', x: 'wheel centre X', y: 'wheel centre Y', z: 'Z it stands on' } },
  'bevel-gear': { selection: 'none', values: { m: 'module at the heel (mm): the reference diameter there is m × teeth', teeth: 'teeth, 5–200 (too few for its mate are undercut and refused, naming Tredgold\'s virtual teeth)', mate: 'the mating gear\'s teeth: with the shaft angle they fix its pitch cone', sigma: 'shaft angle Σ between the two axes, degrees (90 a right-angle pair; a pitch cone of 90° or more — crown or internal bevel — is refused)', b: 'face width along the cone (mm; over a third of the cone distance is warned of)', bore: 'bore diameter (0: none)', backlash: 'optional tooth thickness reduction / backlash allowance (mm >= 0; 0 for zero-backlash)', spiral: 'mean spiral angle β_m, 0–45° (0: straight). A spiral bevel gear is an IDEAL MODEL — the conjugate of its mate on every sphere, line contact, not a face-milled or face-hobbed tooth (no crowning, no machine settings): its body carries ideal_model; say so to the user', hand: 'left | right (spiral only; seen from its apex the tooth turns clockwise toward the heel for right; its mate takes the other)', rc: 'the tooth trace\'s cutter radius, mm (spiral only; 0: the mean cone distance, an estimate — ask for the shop\'s)', x: 'apex X', y: 'apex Y', z: 'Z its toe stands on' } },
  'internal-gear': { selection: 'none', values: { m: 'module (mm): the pitch diameter is m × teeth', teeth: 'teeth, 8–200 (unshifted under 34 its tip falls inside its base circle: the refusal gives the least x)', b: 'face width (mm)', rim: 'the rim\'s outer diameter (mm): at least the root circle plus a module', backlash: 'optional tooth thickness reduction / backlash allowance (mm >= 0; 0 for zero-backlash)', shift: 'profile shift coefficient x2, −0.5 to 0.75 (its tip at r − (1 − x2) m)', helix: 'helix angle β, 0–45° (0: straight); its pinion takes the same hand', hand: 'right | left (helical only)', cutter: 'teeth of the pinion-type cutter that cuts its root (24 by default, an estimate: ask for the shop\'s; 0 the schematic root; a helical ring\'s is schematic). Too many cutter teeth for the ring is refused, naming why (K1\'s Table 4.8 limit)', x: 'centre X', y: 'centre Y', z: 'Z it stands on' } },
  'gear-rack': { selection: 'none (a rack on its own; with one spur gear selected it meshes with it: then teeth, h and dir only)', values: { m: 'module (mm)', teeth: 'teeth along it, 1–500 (its length teeth × π m)', b: 'face width (mm)', h: 'height from the pitch line to the back (at least 2.25 m)', backlash: 'optional tooth thickness reduction / backlash allowance (mm >= 0; 0 for zero-backlash)', x: 'start of the pitch line X', y: 'pitch line Y', z: 'Z it stands on' } },
  'subd-box': { selection: 'none', values: { w: 'width X', d: 'depth Y', h: 'height Z', n: 'quads along each side (1–12; fewer, rounder)', x: 'centre X', y: 'centre Y', z: 'Z it stands on' } },
  'subd-sphere': { selection: 'none', values: { r: 'sphere radius (mm)', n: 'quads along each cube face (1–8; 6×n² total quads)', x: 'centre X', y: 'centre Y', z: 'Z it stands on' } },
  'subd-cylinder': { selection: 'none', values: { r: 'cylinder radius (mm)', h: 'height along Z (mm)', n: 'cap grid subdivisions per side (2–8; 2×n² cap quads + 4×n×nh wall quads)', nh: 'quad rings along height (1–16)', creased: 'no (smooth capsule) | yes (sharp creased end rims)', x: 'centre X', y: 'centre Y', z: 'Z it stands on' } },
  'subd-cone': { selection: 'none', values: { r: 'base radius (mm)', rt: 'top radius (mm; 0 for pointed cone)', h: 'height along Z (mm)', n: 'cap grid subdivisions per side (2–8)', nh: 'rings along height (1–16)', creased: 'no (smooth) | yes (sharp creased end rims)', x: 'centre X', y: 'centre Y', z: 'Z it stands on' } },
  'subd-torus': { selection: 'none', values: { R: 'ring radius (axis to tube centre)', r: 'tube radius', nu: 'quads round the ring (4–64)', nv: 'quads round the tube (4–32)', x: 'centre X', y: 'centre Y', z: 'Z it lies on' } },
  'subd-tube': { selection: 'none', values: { r: 'outer radius', ri: 'inner radius', h: 'length along Z', nu: 'quads round (6–64; the first column centred on +X)', nh: 'quads along each wall (1–24)', x: 'axis X', y: 'axis Y', z: 'Z it starts at' } },
  'subd-plane': { selection: 'none', values: { w: 'width along X', d: 'depth along Y', nx: 'quads along X (1–24)', ny: 'quads along Y (1–24)', x: 'centre X', y: 'centre Y', z: 'plane Z' } },
  tube: { selection: 'none', values: { r: 'outer radius', ri: 'inner radius', h: 'length', x: 'centre X', y: 'centre Y', z: 'base Z' } },
  wedge: { selection: 'none', values: { w: 'width X (high end at x)', d: 'depth Y', h: 'height Z', x: 'corner X', y: 'corner Y', z: 'base Z' } },
  prism: { selection: 'none', values: { n: 'sides (3–12)', s: 'size across the flats', h: 'height', x: 'centre X', y: 'centre Y', z: 'base Z' } },
  coil: { selection: 'none', values: { section: 'circular | square | triangular', d: 'start coil diameter', revs: 'revolutions (0.5–10)', h: 'total height', s: 'section size', taper: 'conical taper angle deg (-45..45)', hand: 'right | left', x: 'centre X', y: 'centre Y', z: 'start Z' } },
  capsule: { selection: 'none', values: { r: 'hemisphere & barrel radius (mm)', h: 'total tip-to-tip length (>= 2*r, mm)', axis: 'z (vertical, default) | x (horizontal) | y (horizontal)', x: 'centre X', y: 'centre Y', z: 'Z it stands on (its bottom)' } },
  ellipsoid: { selection: 'none', values: { shape: 'full (default) | dome (flat-bottomed half-ellipsoid)', rx: 'semi-axis radius along X (mm)', ry: 'semi-axis radius along Y (mm)', rz: 'semi-axis radius along Z (mm; full height is 2*rz, dome height is rz)', x: 'centre X', y: 'centre Y', z: 'Z it stands on (its bottom)' } },
  hole: { selection: 'faces: [one flat face facing ±X/±Y/±Z]', values: { type: 'through | blind | blind-drill (conical drill point on a +Z top face) | counterbore | countersink | tapped', d: 'diameter (tapped: the tap drill, set from thread)', depth: 'flat-bottom blind depth (also tapped with tend blind)', drillDepth: 'positive cylindrical depth for blind-drill; the conical point adds to total depth', pointAngle: 'blind-drill included point angle in degrees (default 118 HSS; e.g. 90 spot, 135 stainless, 140 carbide; 60–170)', cd: 'counterbore diameter', ch: 'counterbore depth', csd: 'countersink diameter at the face', csa: 'countersink included angle in degrees (default 90 ISO; e.g. 82 ANSI, 100 aerospace; 30–150)', thread: 'tapped: M3 | M4 | M5 | M6 | M8 | M10 | M12 (coarse, cosmetic thread)', tend: 'tapped: through | blind', pat: 'one | row | circle (copies on the face, the first at x, y)', pn: 'copies in all (2–64)', pa: 'row: step along the first axis', pb: 'row: step along the second axis', qa: 'circle: its centre, first axis', qb: 'circle: its centre, second axis', x: 'centre, first axis of the face plane (Z face: X; X face: Y; Y face: X)', y: 'centre, second axis (Z face: Y; X face: Z; Y face: Z)' } },
  chamfer: { selection: 'edges: [edges of one body]', values: { profile: 'equal (default, 45°) | two-distance | distance-angle', distance: 'chamfer distance (or Distance 1 in two-distance mode)', distance2: 'second chamfer distance in two-distance mode (mm)', angle: 'chamfer angle in distance-angle mode (degrees, 0–90 exclusive)', flip: 'no (default) | yes (swap legs in two-distance or distance-angle mode)' } },
  draft: {
    selection: 'faces: flat side faces of one body square to the pull axis. Use disjoint faces, two adjacent or three distinct sides of an exact rectangular box at its pull-start plane, or every side of an extruded body with +Z pull. With a fixed interior neutral and z or -z pull, select two to five consecutive original walls or all six original walls of an upright convex hexagonal extrusion by name. The complete six-wall cycle also supports authored Z rotations and translations with a fixed world Z neutral. For one original coaxial annular extrusion, select either or both complete walls by name with z or -z pull. On a placed cardinal XY sketch, select both complete walls.',
    values: {
      deg: 'draft angle in degrees, below 45 in size. Positive removes material in the pull direction, which widens an inner bore or narrows an outside wall.',
      pull: 'pull axis: z (default) | -z | x | -x | y | -y',
      neutral: 'optional fixed world coordinate along the pull axis in mm. Omit for the body end by default.',
      neutralMode: 'optional explicit neutral selection: fixed | auto. Sending neutral alone selects fixed.',
    },
  },
  [PIVOT_FACE]: { selection: 'Give the current expectedRevision, one exact native face in faces, and its original straight edge in edges. Use a rectangular extrusion, or a side wall and original cap edge of a convex polygon extrusion. The stock can include Move and Rotate.', values: { deg: 'signed angle in degrees, nonzero and below 45 in size. Positive tilts inward.' } },
  'face-thread': { selection: 'faces: [one whole cylindrical face: a shaft or a hole (its tap drill)]', values: { pitch: 'thread pitch (the user\'s size data, else say it is an estimate)', d: 'nominal diameter: a hole\'s thread only (a shaft\'s is its own)', len: 'threaded length from the end (0: the whole face)', end: '+ (the end further along the axis) | -', relief: 'groove width where the thread stops at a shoulder (default one pitch)', clear: 'a hole\'s thread only: its clearance on a bolt\'s, mm (default 0.04, a modelled nut\'s)', hand: 'right (default) | left', flankAngle: 'included flank angle in degrees (default 60; e.g. 90 for 3D-printable 45° flanks)', toleranceClass: 'optional ISO metric tolerance class (e.g. M8-6g, M8-6H)', startOffset: 'smooth unthreaded start offset from the start end face (mm >= 0)' } },
  'face-dome': { selection: 'faces: [one planar face of a solid body (circular, rectangular, or polygonal)]', values: { height: 'dome rise or dish depth (mm)', shape: 'elliptical | spherical', direction: 'convex (raised) | concave (dished)', inset: 'optional flat rim seating flange inset (mm)', continuous: 'smooth (multi-ring pillow) | faceted (architectural)' } },
  'crush-rib': { selection: 'faces: [one internal cylindrical bore face of a boss or housing]', values: { count: 'number of equally spaced crush ribs around the bore (3–12, default 3)', profile: 'pointed (triangular crest) | flat (trapezoidal crest)', height: 'radial inward protrusion height (mm; reduces pin ID by 2*height)', width: 'base chord width at bore wall (mm)', leadIn: 'entry chamfer ramp length at mouth end (mm)', len: 'axial rib length (0: auto bore span)', startOffset: 'entry offset from mouth end (mm)', angle: 'angular phase rotation in degrees', end: '+ | - (entry end)' } },
  'face-knurl': { selection: 'faces: [one whole external cylindrical face: a shaft, knob, or grip ring]', values: { pattern: 'diamond | straight | diagonal-right | diagonal-left', mode: 'raised (proud of OD) | cut (flush crests, recessed valleys)', count: 'number of teeth around circumference (8–64)', depth: 'knurl tooth/pyramid depth (mm)', helixAngle: 'helix angle in degrees for diamond/diagonal (15–45)', len: 'knurled axial length from end (0: auto span)', startOffset: 'plain unknurled land from end (mm)', end: '+ | -' } },
  'face-fillet': { selection: 'faces: [two faces of one body: two flat ones not parallel; a flat one and a round one across its axis (a boss, a rim, a hole: whole round) or along it (a tube on a plate, a shaft\'s flat); two parallel round ones (bosses joined); a cone, sphere or torus with a plane or cylinder about its axis (a tapered boss, a countersink, a ball on a stem, a dome, a bead); or planes and cylinders at any angle (a pipe tee, a tilted pin or hole: the rolling ball, slower). They need not touch — a chamfer or step between them is replaced; every corner they make is rounded]', values: { r: 'fillet radius (mm)' } },
  'transform-face': { selection: 'faces: [one or more planar or cylindrical faces of one solid body]', values: { mode: 'translate | rotate | normal-offset | resize-cylinder', distance: 'signed normal distance for two adjacent planes (mm)', radius: 'new radius for cylindrical hole or boss face in resize-cylinder mode (mm > 0)', dx: 'translate X (mm)', dy: 'translate Y (mm)', dz: 'translate Z (mm)', px: 'rotate pivot X (mm)', py: 'rotate pivot Y (mm)', pz: 'rotate pivot Z (mm)', ax: 'rotate axis X', ay: 'rotate axis Y', az: 'rotate axis Z', angle: 'rotate angle (degrees)' } },
  'direct-move-edge': { selection: 'edges: [one or more edges on one solid body, including Split Line edges]', values: { mode: 'translate | slide | tilt', dx: 'translate X (mm)', dy: 'translate Y (mm)', dz: 'translate Z (mm)', distance: 'slide distance in mm along adjacent face', angle: 'tilt angle in degrees', propagation: 'none | tangent-chain | face-loop', autoReblend: 'no | yes (unblend and reblend adjacent fillets/chamfers)' } },
  'full-round': { selection: 'faces: [flat tops of one body facing +Z, each an axis-aligned rectangle: a rib or wall top]', values: { along: 'auto (each face\'s longer side) | x | y' } },
  fillet: { selection: 'edges: [edges of one body]', values: { radius: 'fillet radius (with endRadius: at the chain\'s start)', endRadius: 'optional: the radius at the other end of one open chain (0: the same); the radius varies along it', stationMode: 'ends (default) | interior | two-interior. Interior controls need one original straight edge. Two interior controls need a convex edge outside a tangent chain.', stationAt: 'first interior position in percent from the authored start, strictly between 0 and 100', stationRadius: 'positive radius in mm at the first interior position', station2At: 'two-interior only: second position in percent, after stationAt and below 100', station2Radius: 'two-interior only: positive radius in mm at station2At', shape: 'optional section: circular (default) | conic | g2 (curving as the faces do at the contacts)', rho: 'conic: 0–1 exclusive (0.5 a parabola; smaller flatter, larger fuller)', tension: 'g2: 0–1 exclusive (default 0.5)', keepTopEdge: 'yes | no (default): keep the opposite cliff edge intact on a narrow/low wall', rollOver: 'yes | no (default): roll a fillet wider than a narrow step smoothly over its sharp edge' } },
  decimate: { selection: 'bodies: [one mesh body] (an imported STL, OBJ or scan: facet faces)', values: { target: 'ratio (default: keep percentage) | triangles (exact triangle budget)', keep: 'per cent of the triangles to keep (1–99, ratio mode)', triangles: 'target triangle count (≥ 4, triangles mode)', maxError: 'mm: no collapse past it (0: none)', crease: 'degrees: also keep edges sharper than this (0: only the regions\u2019 boundaries and open edges)' } },
  'convert-mesh-to-cad': { selection: 'bodies: [one mesh body]', values: { planarAngle: 'planar merge deg (0.5–15)', smoothAngle: 'smooth edge deg (10–85)', keepUnrecognizedFacets: 'keep | planar' } },
  'remove-history': { selection: 'bodies: [one exact B-rep body to freeze into a standalone base feature]', values: {} },
  'fit-mesh-section': { selection: 'bodies: [one mesh or solid body]', values: { plane: 'xy | xz | yz', offset: 'plane offset mm' } },
  shell: { selection: 'Choose distinct faces to open on one body, or choose one body for a closed hollow. For an original full capsule Revolve, use one or both complete hemisphere names from query.summary. Pass expectedRevision from query.rebuild for the reviewed part.', values: {
    t: 'uniform wall thickness in mm',
    join: 'default | sharp | arc. Sharp and Round need expectedRevision from query.rebuild and one exact original upright L body ID or its single original end cap name.',
    wallMode: 'uniform | per-face | separate-floor | separate-ceiling | separate-caps. Give expectedRevision from query.rebuild. For a closed rectangular Shell, name its original body and supply all six thicknesses. For an open rectangular Shell, name one or two original faces, three original faces sharing a corner or including an opposite pair, or four original faces leaving two adjacent walls. Give every kept wall thickness. For separate-floor, name the single exact original top cap of an upright L or circular extrusion and supply t and floorThickness. For separate-ceiling, name the single exact original bottom cap of an upright L or circular extrusion and supply t and ceilingThickness. For separate-caps, name one original upright L or cylindrical body and supply t, floorThickness, and ceilingThickness. On an L body the inner corner can be Default, Sharp, or Round.',
    floorThickness: 'positive literal floor thickness in mm for separate-floor or separate-caps',
    ceilingThickness: 'positive literal ceiling thickness in mm for separate-ceiling or separate-caps',
    bottomWall: 'bottom thickness in mm', frontWall: 'front thickness in mm', rightWall: 'right thickness in mm',
    backWall: 'back thickness in mm', leftWall: 'left thickness in mm', topWall: 'top thickness in mm',
  } },
  move: { selection: 'Choose one body for ordinary Move. For mode=vertex-to-vertex, give two exact native straight edges from query.summary in source, destination order and the current expectedRevision from query.rebuild. Use proposals.propose for Studio review.',
    values: { x: 'ΔX', y: 'ΔY', z: 'ΔZ', ax: 'to X (the box corner; the HUD keeps it with ΔX — give one of the two)', ay: 'to Y', az: 'to Z', mode: 'vertex-to-vertex: place one original native vertex at the other', sourceEndpoint: 'from | to on the first edge', destinationEndpoint: 'from | to on the second edge' } },
  rotate: { selection: 'Choose one body for ordinary Rotate. For about=edge or about=vertex, give one exact native edge name from query.summary in edges and expectedRevision from query.rebuild for the same standalone solid. Stage with proposals.propose for Studio review.',
    values: { axis: 'x | y | z for ordinary Rotate or about=vertex', angle: 'signed degrees (for about=edge or about=vertex, nonzero with magnitude below 360)', px: 'pivot x mm (default: the body\'s centre)', py: 'pivot y mm', pz: 'pivot z mm', about: 'edge: use the exact straight X, Y or Z edge as the axis and give angle. vertex: use one exact native endpoint as the pivot and give endpoint, axis and angle.', endpoint: 'from | to, matching the named edge in query.summary, for about=vertex' } },
  scale: { selection: 'bodies: [one body]', values: { mode: 'uniform (default) | non-uniform (independent X / Y / Z scale factors)', factor: 'uniform factor (1 = unchanged)', sx: 'Scale X factor in non-uniform mode (> 0, <= 1000)', sy: 'Scale Y factor in non-uniform mode (> 0, <= 1000)', sz: 'Scale Z factor in non-uniform mode (> 0, <= 1000)', px: 'pivot x mm (default: the body\'s centre)', py: 'pivot y mm', pz: 'pivot z mm' } },
  align: { selection: 'bodies: [two or more body keys or placed instance IDs] (first selected is the anchor; or one body key to drop onto the floor Z=0), or faces: [sourceFace, targetFace] on two distinct bodies (planar, oblique/drafted, cylindrical, or conical)', values: { axis: 'x | y | z', mode: 'min | center | max', reference: 'anchor (first selected, default) | bounds (collective selection bounds)' } },
  distribute: { selection: 'bodies: [three or more body keys or placed instance IDs] (the two outer bodies along the axis stay fixed)', values: { axis: 'x | y | z', mode: 'gaps (equal clear gaps between bounding boxes, default) | centers (equal center-to-center spacing)' } },
  'center-between-faces': { selection: 'bodies: [one body key or placed instance ID] and faces: [face1, face2] (two opposing parallel planar faces on a frame, housing, or walls)', values: { lineUp: 'plane (midpoint plane along face normal, default) | center (midpoint plane and transverse face center)' } },
  'snap-move': { selection: 'edges: [sourceEdge, targetEdge, ...] (one or more target edges across bodies; 2+ targets default to Copy mode)', values: { mode: 'move (default for 1 target) | copy (place copies at each target point)', sourceAnchor: 'midpoint (default) | start | end on the source edge', targetAnchor: 'midpoint (default) | start | end on the target edge', axisLock: 'none (free XYZ, default) | x | y | z | xy | xz | yz' } },
  mount: { selection: 'faces: [one flat face facing ±X/±Y/±Z]', values: { row: 'a mount row\'s id (the person\'s datasheet rows, loaded with features.load_rows kind mounts)', x: 'the output axis on the face, first axis (as hole)', y: 'the output axis, second axis', turn: '0 | 90 | 180 | 270 (degrees about the face\'s normal)', pilot: 'through | recess (the pilot its depth, the shaft through), for a row with a pilot depth' } },
  fastener: { selection: 'none', values: { kind: 'hex-bolt (ISO 4017) | socket-screw (ISO 4762) | csk-screw (ISO 10642, countersunk: the head sinks below z, its top flush) | hex-nut (ISO 4032) | washer (ISO 7089)', size: 'M3 | M4 | M5 | M6 | M8 | M10 | M12 (coarse pitch)', length: 'bolt/screw length in mm, from the size\'s standard lengths (ISO 4017 for hex bolts, ISO 4762 for cap screws, ISO 10642 for countersunk screws, overall; as text, e.g. "20")', joint: 'free (on its own) | nut (through a clearance hole: washer + nut under the far face, `grip` below the seat) | tapped (into a tapped hole)', grip: 'with joint nut: the clamped thickness in mm below the seat (the bolt must reach grip + washer + nut + 2 pitches)', x: 'axis X', y: 'axis Y', z: 'seat Z: heads, nuts and washers sit on it, a shank goes down from it (a hole\'s rim)', insert: 'part (its features join this part) | instance (a part of its own placed in the assembly: in the bill of materials, mated like any part)', model: 'hex-bolt and hex-nut: cosmetic (a plain cylinder, the thread drawn) | modelled (the ISO 68-1 thread as helical B-spline faces: true shape and mass)' } },
  duplicate: { selection: 'bodies: [one body]', values: { dx: 'copy offset X', dy: 'copy offset Y', dz: 'copy offset Z' } },
  mirror: { selection: 'bodies: [one body]', values: { plane: 'yz | xz | xy', at: 'where the plane crosses its axis (yz: X; 0: through the origin)', result: 'combined (default: original + reflection unioned) | separate (non-sheet: keep original and add a separate mirrored body) | reflected (reflected body only; sheet requires at = 0)' } },
  'linear-pattern': { selection: 'bodies: [one body]', values: { axis: 'x | y | z', distanceMode: 'spacing (default) | span (One body only)', spacing: 'mm between copies in spacing mode', span: 'positive first-to-last distance in mm in span mode', count: 'copies including the original', count2: 'optional second-direction row count (1: single row, 2–20: 2D rectangular grid in spacing mode)', axis2: 'second grid direction axis (x | y | z, distinct from axis, when count2 > 1)', spacing2: 'mm between copies along axis2 (when count2 > 1)', result: 'one (one output) | separate (each its own body) | join-plate (rectangular boss on its original plate, X or Y, spacing mode)' } },
  'fill-feature-pattern': { selection: 'bodies: [one current unsuppressed cut, hole, union boss, or detail feature result]', values: { source: 'optional stable feature ID of an earlier Subtract in a contiguous chain of original rectangular through-Subtracts on the same stock, or the first original circular through-Subtract followed by one original rectangular through-Subtract. Requires expectedRevision from query.rebuild.', region: 'stable sketch index to capture one closed straight world XY region snapshot; later sketch edits do not change it', anchorX: 'authored reference X', anchorY: 'authored reference Y', spacing: 'positive X distance at most 10000', count: 'columns 1–64', spacing2: 'positive Y distance at most 10000', count2: 'rows 1–64; count × count2 at most 64 including original' } },
  'curve-feature-pattern': { selection: 'bodies: [one current unsuppressed cut, hole, union boss, or detail feature result]', values: {
    source: 'Optional stable feature ID from query.summary. On upright rectangular stock, choose an earlier original rectangular through-cut in a chain of rectangular through-cuts, or the original circular through-cut followed by one or more original rectangular or circular through-cuts. Select the current result on that chain and supply expectedRevision from query.rebuild.',
    path: 'Stable direct curve object ID from query.summary. An explicit source needs one open, level XY path with straight spans, a single polynomial quadratic or a canonical axis-aligned quarter arc. With an explicit source, copies keep their orientation and must clear the stock boundary and all cuts.',
    spacing: 'positive distance at most 10000; total distance must fit the current path', count: 'whole number 1–64 including original',
  } },
  'rectangular-feature-pattern': { selection: 'bodies: [one current unsuppressed cut, hole, union boss, or detail feature result]', values: { source: 'optional stable feature ID (for example n4) of an earlier Subtract in a contiguous chain of original rectangular through-Subtracts on the same stock. An XY grid also accepts one original circular through-Subtract followed by one original rectangular through-Subtract on upright rectangular stock. Requires expectedRevision from query.rebuild. Omit to repeat the current cut.', axis: 'x | y | z; with an explicit source, x | y', spacing: 'positive distance between cuts (at most 10000)', count: 'whole number 1–64', axis2: 'different from axis; with an explicit source, x | y', spacing2: 'positive distance between cuts (at most 10000)', count2: 'whole number 1–64; count × count2 at most 64 including original' } },
  'linear-feature-pattern': { selection: 'bodies: [one current unsuppressed cut, hole, union boss, or detail feature result]', values: { source: 'optional stable feature ID of an earlier Subtract in a contiguous chain of original rectangular through-Subtracts on the same stock. Signed X or Y also accepts one original circular through-Subtract followed by one original rectangular through-Subtract on upright rectangular stock. Requires expectedRevision from query.rebuild.', axis: 'x | y | z; with an explicit source, x | y', spacing: 'positive mm between cuts; with an explicit source, nonzero signed mm. Magnitude at most 10000.', count: 'whole number 2–64, including the original cut' } },
  'circular-pattern': { selection: 'bodies: [one body]', values: { axis: 'z | x | y (quarter turns)', count: 'copies including the original', span: 'degrees the copies spread over about Z (360: an even full turn)', px: 'Z axis position X (default 0)', py: 'Z axis position Y (default 0)', result: 'one (joined) | separate (each its own body)' } },
  'curve-body-pattern': { selection: 'bodies: [one body] (and optionally edges: [B-rep edge(s) of a guide body])', values: { guide: 'direct:<objectId> | sketch:<nodeIndex> | skeleton:<nodeIndex> | edge:<bodyIndex>:<edgeIndices>', spacingMode: 'count | spacing | ratios', count: 'copies 1–64 (count mode)', spacing: 'fixed arc-length spacing in mm (spacing mode)', ratios: 'comma-separated normalized arc-length ratios in [0, 1] (ratios mode)', startOffset: 'arc-length margin from curve start in mm (default 0)', endOffset: 'arc-length margin from curve end in mm (default 0)', orientation: 'follow-tangent (RMF, no inflection flip) | keep-orientation | surface-normal (host face normal + edge tangent)', face: 'optional host face name for surface-normal mode on a B-rep edge', bankDeg: 'twist angle around the local curve tangent in degrees (default 0)', result: 'one (unioned body) | separate (separate bodies)' } },
  hollow: { selection: 'none: the part (one body): the kernel\u2019s exact closed shell first, else (planar faces) a voxel cavity; the print direction (axis-aligned) decides its bottom, where the drains go', values: { t: 'wall thickness', h: 'voxel size of the depth field: the drains\u2019 placement, and the cavity when the shell refuses (at most t/2)', drain: 'drain hole diameter, one into each cavity from the bottom' } },
  lattice: { selection: 'none: the part (one body) hollowed by hollow (its exact closed shell); the lattice is a separate mesh body inside it, in the mass and 3MF', values: { kind: 'TPMS topology: gyroid (default) | schwarz-p | schwarz-d | lidinoid', cell: 'the TPMS period L', thickness: 'the band k: the lattice is |f| \u2264 k, 0 < k < 1.5 (k 0.6: about 39% solid for gyroid)', h: 'voxel size of the field (at most cell/4)' } },
  'split-bed': { selection: 'none: the part (one body); the printer and print direction (axis-aligned) decide the bed', values: { printer: 'printer profile id (defaults to the document printer or a built-in printer whose bed the part exceeds)', connector: 'dowel (a separate pin, a bore in both pieces) | plug (a pin made one with the lower piece)', d: 'pin diameter', length: 'pin length (half in each piece)', count: 'connectors per cut, 1–8', fit: 'radial clearance of each bore over its pin (default: the printing process\u2019s fit gap)', wall: 'least material round a bore' } },
  split: { selection: 'bodies: [one body]', values: { axis: 'normal of the cutting plane: x | y | z | n (any direction: nx, ny, nz)', at: 'plane position (axis n: the value of nx·x + ny·y + nz·z on the plane — x + y = at for 1, 1, 0, a mitre)', nx: 'axis n: the normal\'s X', ny: 'its Y', nz: 'its Z' } },
  union: { selection: 'bodies: [two or more bodies]', values: {} },
  difference: { selection: 'bodies: [body to cut, tool body]', values: { keepTool: 'optional boolean: true keeps the tool body alongside the cut result' } },
  'subtract-keep-tool': { selection: 'bodies: [body to cut, tool body]', values: {} },
  intersect: { selection: 'bodies: [two bodies]', values: { keepTool: 'optional boolean: true keeps the second (tool) body alongside the intersection' } },
  'explode-text': {
    selection: 'Select a text feature or a sketch containing unexploded text (or omit selection when target is given).',
    values: {
      target: 'node index (stringified integer) of a text node or text-bearing sketch node',
      curveMode: 'arcs-and-lines (default smooth G1 circular arcs and lines) | lines (chord segments)',
      tolerance: 'optional curve flatness tolerance override in mm (0 keeps existing tolerance)',
    },
  },
};

/**
 * The person-row actions' first steps (set_stock, set_frame_stock, set_frame_sections; R3b): rows written by the agent
 * refused (rows rule b); something to do — a file, ids to remove, or the action's own setting (`other`) — else said.
 */
function rowsAsked(args: Record<string, unknown>, other: string | null): { remove: string[] } | { error: string } {
  if (args.rows !== undefined) return { error: ROWS_NOT_FROM_PERSON };
  const remove = strings(args.remove);
  if (args.file === undefined && (other === null || args[other] === undefined) && !remove.length) return { error: other ? `Give file, remove, ${other} or any of them.` : 'Give file, remove or both.' };
  return { remove };
}
/** The document with the person's file of rows loaded, when the call gives one (as it is, when not). */
const fileRows = (state: ChatState, args: Record<string, unknown>, kind: RowKind): { doc: StudioDoc } | { error: string } =>
  args.file === undefined ? { doc: state.doc } : loadPersonRows(state.doc, kind, args.file, undefined, state.rowFiles);
/** The rows less the named ids; an id the list does not have is refused with the list (O155). */
function removeRows<T extends { id: string }>(rows: readonly T[] | undefined, remove: readonly string[], code: string): { rows: T[] } | { error: string } {
  const was = rows ?? [], unknown = remove.filter(id => !was.some(r => r.id === id));
  if (unknown.length) return { error: `[${code}] no row ${unknown.map(x => `"${x}"`).join(', ')} to remove (rows: ${was.map(r => r.id).join(', ') || 'none'}).` };
  return { rows: was.filter(r => !remove.includes(r.id)) };
}

const featureRevisionAction = { EDIT: 'editing', COMMAND: 'running the command', DELETE: 'deleting the feature' } as const;

function checkFeatureRevision(state: ChatState, expectedRevision: unknown, action: keyof typeof featureRevisionAction) {
  if (expectedRevision === undefined) return;
  if (typeof expectedRevision !== 'string' || !/^[a-f0-9]{16}$/.test(expectedRevision))
    return fail(state, 'Set expectedRevision to the 16-digit revision from query.render or query.rebuild for the same part.', { code: action + '_INPUT' });
  const revision = revisionOf(state.doc);
  if (revision !== expectedRevision)
    return fail(state, `The part changed since the requested revision. Review the current part again before ${featureRevisionAction[action]}.`, {
      code: action + '_STALE', expectedRevision, revision, kept: 'the part is unchanged',
    });
}

async function runCommandTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  if (args.command === DIRECT_RULED_COMMAND.command) return proposeDirectRuledCommand(state, args, evaluate, options);
  if (args.command === DIRECT_GUIDED_FILL_COMMAND.command) return proposeDirectGuidedFillCommand(state, args, evaluate, options);
  if (args.command === DIRECT_THICKEN_COMMAND.command) return proposeDirectThickenCommand(state, args, evaluate, options);
  const refusal = checkFeatureRevision(state, args.expectedRevision, 'COMMAND');
  if (refusal) return refusal;
  const cmd = commandById(String(args.command));
  if (!cmd?.build) return fail(state, `Unknown command "${String(args.command)}". Commands: ${CHAT_COMMANDS.join(', ')}.`);
  const rib = cmd.id === 'rib';
  if (rib) {
    const face = Array.isArray(args.faces) && args.faces.length === 1 ? args.faces[0] : undefined;
    if (state.partOf || args.expectedRevision === undefined || typeof face !== 'string'
      || list(args.edges).length || list(args.bodies).length || args.point !== undefined
      || state.bodies.flatMap(body => body.mesh.faces.filter(candidate => candidate.nativePlaneName === face)).length !== 1)
      return fail(state, 'Rib needs the current expectedRevision and one exact original native face name in the base part.', { code: 'COMMAND_INPUT' });
    if (args.values !== undefined && (!isObj(args.values) || Object.values(args.values).some(value => !Number.isFinite(value))))
      return fail(state, 'Rib values must be finite numbers in mm.', { code: 'COMMAND_INPUT' });
  }
  if (cmd.id === PIVOT_FACE) {
    const face = Array.isArray(args.faces) && args.faces.length === 1 ? args.faces[0] : undefined;
    const edge = Array.isArray(args.edges) && args.edges.length === 1 ? args.edges[0] : undefined;
    if (args.expectedRevision === undefined || typeof face !== 'string' || typeof edge !== 'string'
      || list(args.bodies).length || args.point !== undefined
      || state.bodies.flatMap(body => body.mesh.faces.filter(candidate => candidate.nativePlaneName === face)).length !== 1
      || state.bodies.flatMap(body => body.mesh.edges.filter(candidate => candidate.nativeLine && candidate.names.length === 1 && candidate.names[0] === edge)).length !== 1)
      return fail(state, 'Pivot face needs the current expectedRevision and exact, unique names for one native face and its straight edge.', { code: 'COMMAND_INPUT' });
  }
  if (cmd.id === 'extrude' && isObj(args.values)) {
    if (args.values.depth === 'to-face') return extrudeToReviewedFace(state, args, args.values, evaluate, options);
    if (Object.hasOwn(args.values, 'sketch')) return extrudeReviewedDraft(state, args, args.values, evaluate, options);
  }
  const sketchTurn = cmd.id === 'ruled-turn' || cmd.id === 'smooth-turn' || cmd.id === 'smooth-screw';
  if (sketchTurn) {
    if (args.expectedRevision === undefined)
      return fail(state, `${cmd.label} needs expectedRevision from query.rebuild for the same part.`, { code: 'COMMAND_INPUT' });
    if (args.faces !== undefined || args.edges !== undefined || args.bodies !== undefined || args.point !== undefined)
      return fail(state, `${cmd.label} takes one stable sketch ID in values.sketch and no face, edge, body or point selection.`, { code: 'COMMAND_INPUT' });
  }
  // (Faces and edges by name or by selector, A1.2: each selector resolves to its name, reported back.)
  const rawBodies = list(args.bodies);
  const instanceTargets = (
    ((cmd.id === 'align' || cmd.id === 'distribute')
      && rawBodies.length >= (cmd.id === 'distribute' ? 3 : 2)
      && !list(args.faces).length && !list(args.edges).length)
    || (cmd.id === 'center-between-faces' && rawBodies.length === 1 && !list(args.edges).length)
  ) && rawBodies.every(entry => typeof entry === 'string' && !state.bodies.some(body => body.key === entry) && state.doc.instances?.some(inst => inst.id === entry));
  const sel = resolveSelectors(state.doc.nodes, state.bodies, { faces: list(args.faces), edges: list(args.edges), bodies: instanceTargets ? [] : rawBodies });
  if (sel.error) return fail(state, sel.error);
  const deleteFace = cmd.id === 'delete-face';
  if (deleteFace && sel.names.faces.length > 2) return fail(state, 'Delete face takes one original face or two distinct bore walls of the same flat two-hole plate.');
  const { selection, unknown } = resolveNames(state.bodies, sel.names, deleteFace);
  if (unknown.length) {
    const names = unknown.map(n => `"${n}"`).join(', ');
    if (deleteFace) return fail(state, `Delete face could not resolve a unique target named ${names}. Use the exact native face name from query.summary or query.render.`);
    return fail(state, `No face, edge or body named ${names} on the current part. Use the names from the last result or get_part_summary.`);
  }
  if (deleteFace && selection.faces.length !== sel.names.faces.length)
    return fail(state, 'Delete face needs distinct original faces; duplicate names or aliases of the same face are not supported.');
  if (cmd.id === 'shell' && new Set(sel.names.faces).size !== sel.names.faces.length)
    return fail(state, 'Shell needs distinct face names for its openings. Send each opening once.', { code: 'COMMAND_INPUT' });
  const point = Array.isArray(args.point) && args.point.length === 3 ? args.point.map(Number) as [number, number, number] : undefined;
  let given = isObj(args.values) ? args.values : {};
  if (cmd.id === 'draft' && Object.hasOwn(given, 'neutral') && !Object.hasOwn(given, 'neutralMode'))
    given = { ...given, neutralMode: 'fixed' };
  const perFaceShell = cmd.id === 'shell' && given.wallMode === 'per-face';
  const separateShellCaps = cmd.id === 'shell' && given.wallMode === 'separate-caps';
  const separateShellCap = cmd.id === 'shell'
    ? given.wallMode === 'separate-floor' ? 'floor' : given.wallMode === 'separate-ceiling' ? 'ceiling' : undefined
    : undefined;
  if (separateShellCap) {
    const thickness = given[`${separateShellCap}Thickness`], opening = separateShellCap === 'floor' ? 'top' : 'bottom';
    if (state.partOf || args.expectedRevision === undefined || args.bodies !== undefined || args.edges !== undefined ||
      args.point !== undefined || typeof thickness !== 'number' || !Number.isFinite(thickness) || thickness <= 0 ||
      !canSetAgentShellCap({ doc: state.doc, bodies: state.bodies, selection }, args.faces, separateShellCap)) {
      return fail(state, `A separate Shell ${separateShellCap} needs a revision, one exact original upright L or circular ${opening} face and a positive numeric ${separateShellCap} thickness.`, { code: 'COMMAND_INPUT' });
    }
  }
  if (separateShellCaps) {
    const caps = [given.floorThickness, given.ceilingThickness];
    if (state.partOf || args.expectedRevision === undefined || args.faces !== undefined || args.edges !== undefined || args.point !== undefined
      || caps.some(value => typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
      || !canSetAgentClosedShellCaps({ doc: state.doc, bodies: state.bodies, selection }, args.bodies))
      return fail(state, 'Separate Shell floor and ceiling need a revision, one exact original upright L or cylindrical body ID and two positive numeric thicknesses.', { code: 'COMMAND_INPUT' });
  }
  if (cmd.id === 'shell' && (given.join === 'sharp' || given.join === 'arc')) {
    if (args.expectedRevision === undefined)
      return fail(state, 'An explicit Shell inner corner needs expectedRevision from query.rebuild for the same part.', { code: 'COMMAND_INPUT' });
    if (state.partOf || args.point !== undefined || !canSetAgentShellCorner({ doc: state.doc, bodies: state.bodies, selection }, args.bodies, args.faces))
      return fail(state, 'An explicit Shell inner corner needs one exact original body ID for a closed upright L extrusion, or its single original end cap name.', { code: 'COMMAND_INPUT' });
  }
  const toPlane = isReferencePlaneEdit(cmd.id, { offsetMode: typeof given.offsetMode === 'string' ? given.offsetMode : '' });
  const [sourceFace, referenceFace] = selection.faces;
  if (toPlane && (sel.names.faces.length !== 2 || selection.faces.length !== 2 ||
      sel.names.faces.some(name => state.bodies.flatMap(body => body.mesh.faces.filter(face => face.name === name && face.nativePlaneName === name)).length !== 1)))
    return fail(state, `${cmd.id === 'offset-face' ? 'Offset face to plane' : cmd.label} needs two unique native face names in source, reference order.`);
  const rawSketches = Array.isArray(args.sketches)
    ? args.sketches.filter((i): i is number => typeof i === 'number' && Number.isInteger(i) && i >= 0 && i < state.doc.nodes.length)
    : undefined;
  let ctx: Ctx = { doc: state.doc, bodies: state.bodies, selection: { ...(toPlane ? { ...selection, faces: [sourceFace] } : selection), ...(rawSketches?.length ? { sketches: rawSketches } : {}) }, ...(instanceTargets ? { instanceSelection: rawBodies as string[] } : {}), pick: point };
  let cutSource: { source: string; target: string; body: string } | undefined;
  let rotatePivot: { edge: string; endpoint?: 'from' | 'to' } | undefined;
  let moveReferences: Values | undefined;
  if (cmd.id === 'rotate' && Object.hasOwn(given, 'about')) {
    const pivot = agentRotatePivot(ctx, args, given, state.partOf);
    if ('error' in pivot) return fail(state, pivot.error, { code: 'COMMAND_INPUT' });
    rotatePivot = pivot;
    given = pivot.values;
  } else if (cmd.id === 'move' && given.mode === 'vertex-to-vertex') {
    const move = agentVertexMove(ctx, args, given, state.partOf);
    if ('error' in move) return fail(state, move.error, { code: 'COMMAND_INPUT' });
    ctx = move.context;
    moveReferences = move.references;
    given = {};
  } else if (cmd.id === 'sweep-curve') {
    const { sketch, path, pathRevision, representation, guide, guideRevision, ...other } = given;
    if (typeof sketch !== 'string' || typeof path !== 'string' || !sketch.trim() || !path.trim()
      || typeof pathRevision !== 'string' || !/^[0-9a-f]{64}$/.test(pathRevision))
      return fail(state, 'Sweep needs a stable sketch ID, a visible Direct curve ID and its revision from query.summary.');
    if (args.faces !== undefined || args.edges !== undefined || args.bodies !== undefined || args.point !== undefined)
      return fail(state, 'Sweep takes its profile and path from values.sketch and values.path.');
    if (representation !== 'exact' && representation !== 'exact-straight')
      return fail(state, 'Sweep representation must be exact or exact-straight.');
    const matches = state.doc.nodes.flatMap((_, index) => featureId(state.doc.nodes, index) === sketch ? [index] : []);
    const index = matches[0], node = state.doc.nodes[index];
    if (matches.length !== 1 || node?.kind !== 'sketch' || node.suppressed)
      return fail(state, 'Sweep needs one active finished sketch with the given ID.');
    const source = await sweepSourceRevision(state.doc, path);
    if ('error' in source) return fail(state, source.error);
    if (source.revision !== pathRevision) return fail(state, 'The Sweep path geometry changed. Read the current curve and make a new proposal.');
    if ((other.sweepFrame === 'frenet' || other.sweepFrame === 'fixed' || other.sweepFrame === 'binormal') && (guide !== undefined || guideRevision !== undefined))
      return fail(state, 'Choose a section frame or a section guide.');
    if (other.sweepFrame !== 'fixed' && sweepFixedAxes.some(({ key }) => Object.hasOwn(other, key)))
      return fail(state, 'The fixed direction components need sweepFrame set to fixed.');
    if (guide !== undefined || guideRevision !== undefined) {
      if (representation !== 'exact' || typeof guide !== 'string' || guide === path
        || typeof guideRevision !== 'string' || !/^[0-9a-f]{64}$/.test(guideRevision))
        return fail(state, 'Guided Sweep needs a distinct guide curve ID and its revision from query.summary.');
      const copied = await sweepSourceRevision(state.doc, guide);
      if ('error' in copied) return fail(state, copied.error);
      if (copied.revision !== guideRevision) return fail(state, 'The Sweep guide geometry changed. Read the current curve and make a new proposal.');
    }
    ctx = { ...ctx, selection: { ...selection, sketches: [index] }, direct: [path] };
    given = { ...other, representation, ...(typeof guide === 'string' ? { guide } : {}) };
  } else if (sketchTurn) {
    const { sketch, ...other } = given;
    if (typeof sketch !== 'string' || !sketch.trim())
      return fail(state, `${cmd.label} needs one stable sketch ID in values.sketch.`, { code: 'COMMAND_INPUT' });
    const matches = state.doc.nodes.flatMap((_, index) => featureId(state.doc.nodes, index) === sketch ? [index] : []);
    if (matches.length !== 1)
      return fail(state, `${cmd.label} needs one current sketch with that ID from query.summary.`, { code: 'COMMAND_INPUT' });
    ctx = { ...ctx, selection: { ...selection, sketches: matches } };
    given = other;
  } else if ((cmd.id === 'rectangular-feature-pattern' || cmd.id === 'linear-feature-pattern' || cmd.id === 'fill-feature-pattern' || cmd.id === 'curve-feature-pattern') && Object.hasOwn(given, 'source')) {
    const { source, ...other } = given;
    if (args.expectedRevision === undefined)
      return fail(state, 'An explicit cut source needs expectedRevision from query.rebuild for the same part.', { code: 'COMMAND_INPUT' });
    const body = state.bodies[selection.bodies[0]];
    if (sel.names.bodies.length !== 1 || !body || body.ref?.side !== 'solid' ||
      (args.faces !== undefined && (!Array.isArray(args.faces) || args.faces.length > 0)) ||
      (args.edges !== undefined && (!Array.isArray(args.edges) || args.edges.length > 0)) || args.point !== undefined)
      return fail(state, 'An explicit cut source needs one current solid body and no face, edge or point selection.', { code: 'COMMAND_INPUT' });
    if (typeof source !== 'string' || !source.trim())
      return fail(state, 'Set values.source to the stable ID of the earlier Subtract from query.summary.', { code: 'COMMAND_INPUT' });
    const matches = state.doc.nodes.flatMap((_, index) => featureId(state.doc.nodes, index) === source ? [index] : []);
    const [index] = matches;
    if (matches.length !== 1 || index === body.ref.node)
      return fail(state, 'An explicit cut source must name one earlier feature distinct from the selected body’s current Subtract.', { code: 'COMMAND_INPUT' });
    ctx = { ...ctx, rectangularCutSource: { node: index, side: 'solid' } };
    given = other;
    cutSource = { source, target: featureId(state.doc.nodes, body.ref.node), body: body.key };
  }
  if (perFaceShell) {
    const problem = reviewedShellWallsProblem(ctx, sel.names, args, given);
    if (problem) return fail(state, problem, { code: 'COMMAND_INPUT' });
  }
  const avail = cmd.available(ctx);
  if (!avail.ok) return fail(state, `${cmd.label} can’t run: ${avail.reason}`);
  const fieldMode: Values | undefined = cmd.id === 'sweep-curve' ? { representation: String(given.representation) }
    : perFaceShell || separateShellCap || separateShellCaps ? { wallMode: String(given.wallMode) } : undefined;
  const fields = cmd.fields?.(ctx, fieldMode) ?? [];
  const bad = Object.keys(given).filter(k => !fields.some(f => f.key === k));
  if (bad.length) return fail(state, `${cmd.label} has no value ${bad.map(k => `"${k}"`).join(', ')}; its values are ${fields.map(f => `${f.key} (${f.label})`).join(', ') || 'none'}.`);
  let values: Values = givenValues(cmd, ctx, cmd.defaults?.(ctx) ?? {}, Object.fromEntries(Object.entries(given).map(([k, v]) => [k, typeof v === 'number' ? v : String(v)])));
  const why = checkValues(fields, values);
  if (why) return fail(state, `${cmd.label}: ${why}`);
  if (toPlane) {
    const picked = cmd.onPick?.(ctx, values, { face: referenceFace, edge: null });
    if (!picked || typeof picked.error === 'string') return fail(state, typeof picked?.error === 'string' ? picked.error : 'The reference plane is unavailable.');
    values = picked;
  }
  // (A command's own refusal — its build throws it — comes back as the tool's, the part unchanged; O14's typed ones among them.)
  let next: StudioDoc;
  try { next = cmd.build(ctx, values); } catch (e) { return fail(state, `${cmd.label}: ${e instanceof Error ? e.message : String(e)}`); }
  const shown: Values = { ...moveReferences };
  if (cutSource) shown.source = cutSource.source;
  if (rotatePivot) {
    shown.edge = rotatePivot.edge;
    if (rotatePivot.endpoint) shown.endpoint = rotatePivot.endpoint;
  }
  for (const field of shownFields(fields, values)) shown[field.key] = field.kind === 'file' ? field.filename(values[field.key]) ?? 'Font file' : values[field.key];
  const offset = next.nodes[state.doc.nodes.length];
  if (toPlane && offset?.kind === 'offset-face' && offset.target && state.doc.nodes[offset.parent.node]?.kind === 'sweep-curve') {
    shown.sourceFace = offset.faces[0];
    shown.referenceFeature = offset.target.feature;
    shown.referenceFace = offset.target.face;
  }
  // (O14: a mount reports its row's source and its output axis — for a concentric mate, or set_frames as it is.)
  if (cmd.id === 'mount') {
    const row = mountRowsOf(state.doc).get(String(values.row))!, f = selection.faces[0], face = state.bodies[f.body].mesh.faces[f.face], k = [0, 1, 2].find(i => Math.abs(Math.abs(face.normal[i]) - 1) < 1e-6)!;
    const mount = { row: row.id, ...(row.designation ? { designation: row.designation } : {}), type: row.type, ...(row.source ? { source: row.source } : { estimate: true }), ...(row.unchecked?.length ? { unchecked: row.unchecked } : {}),
      axis: mountAxis(row, face, face.centroid[k], Number(values.x), Number(values.y), Number(values.turn ?? 0)), shaft: row.shaft };
    return accept(state, next, evaluate, options, `${cmd.label} ${json(shown)}`, { ...(sel.resolved.length ? { resolved: sel.resolved } : {}), mount, added: next.nodes.slice(state.doc.nodes.length).map((n, k) => `${state.doc.nodes.length + k}: ${featureLabel(n, state.doc.nodes.length + k, next.nodes)}`) });
  }
  if (cmd.id === 'remove-history') {
    const prevNodes = new Set(state.doc.nodes);
    const baseIndex = next.nodes.findIndex(n => n.kind === 'base-feature' && !prevNodes.has(n));
    const collapsed = Math.max(0, state.doc.nodes.length - next.nodes.length + (baseIndex >= 0 ? 1 : 0));
    const baseFeature = baseIndex >= 0 ? `${baseIndex}: ${featureLabel(next.nodes[baseIndex]!, baseIndex, next.nodes)}` : undefined;
    return accept(state, next, evaluate, options, `${cmd.label}`, {
      ...(sel.resolved.length ? { resolved: sel.resolved } : {}),
      ...(baseFeature ? { baseFeature } : {}),
      collapsed,
    });
  }
  return accept(state, next, evaluate, options, `${cmd.label} ${json(shown)}`, { ...(sel.resolved.length ? { resolved: sel.resolved } : {}), ...(cutSource ? { cutSource } : {}), added: next.nodes.slice(state.doc.nodes.length).map((n, k) => `${state.doc.nodes.length + k}: ${featureLabel(n, state.doc.nodes.length + k, next.nodes)}`) });
}
const canonicalizeFeatureShell = (node: ModelNode): ModelNode =>
  isShellNode(node)
    ? (canonicalizeShellCornerNode(node as unknown as Record<string, unknown>) as ModelNode)
    : node;

async function addFeaturesTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  const list = Array.isArray(args.features) ? args.features : null;
  if (!list?.length) return fail(state, '"features" is a non-empty list of feature nodes.');
  let doc = state.doc;
  // (A sketch on a datum plane, A6.3: "plane": {"datum": id} is that plane, in the part's coordinates.)
  for (const [k, node] of list.entries()) {
    const pl = isObj(node) ? (node as Record<string, unknown>).plane : undefined;
    if (isObj(pl) && typeof pl.datum === 'string') { try { list[k] = { ...(node as object), plane: datumPlane(readReferences(doc.references), pl.datum) }; } catch (e) { return fail(state, isRefusal(e, ...REFERENCE_CODES) ? e.message : String(e)); } }
  }
  const solves: Record<string, unknown>[] = [];
  for (const [k, node] of list.entries()) {
    const why = checkNode(node, doc.nodes, doc.parameters, doc.frames?.sections, state.partOf ? null : doc.instances ?? []);
    if (why) return fail(state, `Feature ${k + 1} of ${list.length} (would be index ${doc.nodes.length}): ${why}`, { kept: 'nothing was added' });
    // (A new feature takes the next stable id: one the call brings is not used, ids are never handed out twice.)
    let solved: ReturnType<typeof solvedSkeleton>;
    try { solved = solvedSkeleton(node as ModelNode, doc.parameters); }
    catch (e) { if (isRefusal(e, ...SKELETON_CODES)) return fail(state, `Feature ${k + 1} of ${list.length}: ${e.message}`, { kept: 'nothing was added' }); throw e; }
    if (solved.solve) solves.push({ feature: doc.nodes.length, ...solved.solve });
    doc = withNode(doc, canonicalizeFeatureShell({ ...withFollowed(doc, solved.node), id: undefined }));
  }
  return accept(state, doc, evaluate, options, `added ${list.length} feature${list.length > 1 ? 's' : ''}`, { added: doc.nodes.slice(state.doc.nodes.length).map((n, k) => `${state.doc.nodes.length + k}: ${featureLabel(n, state.doc.nodes.length + k, doc.nodes)}`), ...(solves.length ? { skeletons: solves } : {}) });
}
const savedWallDistanceKey = 'offsetDistance';

function isReviewedTubeWall(state: ChatState, index: number, node: Extract<ModelNode, { kind: 'offset-face' }>) {
  const { doc, bodies } = state, [face] = node.faces, [body] = bodies;
  if (index !== doc.nodes.length - 1 || node.target !== undefined || node.parent.side !== 'solid' ||
    node.sigs?.[face]?.k !== 'curved' || !isAnnularReplacementSource(doc.nodes, node.parent.node) ||
    doc.instances?.length || doc.variability || doc.configurations ||
    bodies.length !== 1 || Object.keys(doc.outputs).length !== 1 || body.ref?.node !== index || body.ref.side !== 'solid' ||
    doc.outputs[body.key]?.node !== index || doc.outputs[body.key]?.side !== 'solid') return false;
  const cylinders = body.mesh.faces.filter(candidate => candidate.exact?.kind === 'cylinder');
  const matches = cylinders.filter(candidate => candidate.nativeFaces?.some(native => native.name === face));
  if (matches.length !== 1) return false;
  const [wall] = matches;
  if (wall.nativeBoreDiameter !== undefined) return true;

  // Confirm the outside wall against the one independently verified, smaller bore.
  const boreDiameter = cylinders.find(candidate => candidate.nativeBoreDiameter !== undefined)?.nativeBoreDiameter;
  return cylinders.length === 2 && boreDiameter !== undefined && wall.nativeFaces?.length === 2 &&
    wall.exact?.kind === 'cylinder' && 2 * wall.exact.r > boreDiameter;
}

function isReviewedLinkedCapWall(state: ChatState, index: number, node: Extract<ModelNode, { kind: 'offset-face' }>) {
  const { doc, bodies } = state, { nodes, parameters } = doc, [face] = node.faces;
  if (index !== nodes.length - 1 || node.target !== undefined || node.parent.side !== 'solid' ||
    node.sigs?.[face]?.k !== 'curved' || doc.instances?.length || doc.variability || doc.configurations ||
    bodies.length !== 2 || Object.keys(doc.outputs).length !== 2) return false;
  const parent = node.parent.node;
  const bore = exactSemicylinderRadialBoreSource(nodes, parent, parameters);
  const paired = bore ? undefined : exactSemicylinderWallAfterReplacement(nodes, parent, parameters, face);
  const replace = bore ? nodes[bore.replacementIndex] : paired?.prior;
  if (replace?.kind !== 'replace-face') return false;
  const donor = replace.target.body.node;
  if (![index, donor].every(owner => {
    const key = bodyKeyFor(nodes, owner, 'solid');
    const matches = bodies.filter(body => body.key === key && body.ref?.node === owner && body.ref.side === 'solid');
    return matches.length === 1 && doc.outputs[key]?.node === owner && doc.outputs[key]?.side === 'solid';
  })) return false;

  try {
    if (bore && (face !== bore.wallFace || node.suppressed || node.held !== undefined ||
      Object.keys(node.rematched ?? {}).length || !bodies.every(body => currentOffsetBody(doc, body)))) return false;
    const snapshot = snapshotOf(doc), id = featureId(nodes, index);
    const outputs = snapshot.outputs.filter(output => output.id === id && output.feature === id);
    if (outputs.length !== 1) return false;
    const [output] = outputs;
    if (bore) {
      // Native evaluation already certifies the two openings and original incidence.
      // Bind that result to this saved edit, its original Difference and the current donor.
      const cutId = featureId(nodes, parent), donorId = featureId(nodes, donor);
      const native = snapshot.document.features.find(feature => feature.id === id);
      const cut = snapshot.document.features.find(feature => feature.id === cutId);
      return snapshot.outputs.length === 2 && snapshot.outputs.some(source =>
        source.id === donorId && source.feature === donorId && source.bodyCount === 1 && source.representation !== 'faceted') &&
        native?.kind === 'offset-face' && native.target === cutId && native.face === face &&
        native.distance === node.distance && native.expect?.[face]?.kind === 'curved' &&
        cut?.kind === 'difference' && cut.target === featureId(nodes, bore.stockIndex) && cut.tool === featureId(nodes, bore.toolIndex) &&
        output.bodyCount === 1 && output.brep.source.family === 'analytic-boolean' && output.brep.source.id === cutId;
    }
    if (!paired) return false;
    const [outer, inner] = paired.source.skins;
    return isExactThickenEdit(doc, snapshot, index, output.brep, [outer, inner]);
  } catch {
    return false;
  }
}

function reviewedWallDistance(state: ChatState, index: number) {
  const { doc, bodies } = state, node = doc.nodes[index];
  if (state.partOf || node?.kind !== 'offset-face' || node.faces.length !== 1 || typeof node.distance !== 'number') return;
  const rightTaperWall = node.faces[0] === featureId(doc.nodes, node.parent.node) + '.side1';
  const nativeRadial = isReviewedTubeWall(state, index, node) || isReviewedLinkedCapWall(state, index, node);
  if (!rightTaperWall && !nativeRadial) return;
  const ctx: Ctx = { doc, bodies, selection: { bodies: [], faces: [], edges: [] } };
  const cmd = editSavedOffsetFaceCommand(doc, index);
  if (!cmd?.build || (!nativeRadial && cmd.handles?.(ctx, { d: node.distance })?.length !== 1)) return;
  return { ctx, build: cmd.build, distance: node.distance };
}

async function editReviewedWallDistance(state: ChatState, index: number, distance: unknown, evaluate: Evaluate, options: CallOptions) {
  if (typeof distance !== 'number' || !Number.isFinite(distance))
    return fail(state, 'Set values.offsetDistance to a finite signed distance in mm.', { code: 'EDIT_INPUT' });
  const edit = reviewedWallDistance(state, index);
  if (!edit) return fail(state, 'This edit needs the current terminal right wall Offset of an ordinary rectangular taper, a radial wall Offset of a coaxial tube, or a terminal wall Offset of an Exact semicylinder with a linked inclined upper-cap replacement, with or without one certified radial through bore.', { code: 'EDIT_INPUT' });
  let next: StudioDoc;
  try { next = edit.build(edit.ctx, { d: distance }); }
  catch (error) {
    if (isRefusal(error, 'VALUE', 'BAD_REFERENCE')) return fail(state, error.message, { code: 'EDIT_INPUT' });
    throw error;
  }
  if (next === state.doc) return fail(state, 'The saved wall already has this Offset distance.', { code: 'EDIT_INPUT' });
  return accept(state, next, evaluate, options, `edited ${index}: ${featureLabel(next.nodes[index], index, next.nodes)}`);
}

function featureEditFields(state: ChatState, index: number, parameters?: StudioDoc['parameters']) {
  const { nodes } = state.doc;
  // (O167, F6: a part-scoped edit offers what the bearing command offers — the draft's context and its fit tables.)
  const circularTurn = hasLineArcTurnSections(nodes, index);
  const fields = editFields(nodes, index, parameters, undefined, { context: bearingContextOf(state.doc), fits: state.doc.fits, doc: state.doc })
    .filter(field => !circularTurn || field.key !== smoothTurnAngleKey);
  const circularSegment = hasLineArcScrewSections(nodes, index);
  const screwPitch = circularSegment ? undefined : smoothScrewPitchField(nodes, index);
  const screwAngle = circularSegment ? undefined : smoothScrewAngleField(nodes, index);
  if (screwPitch) fields.push(screwPitch);
  if (screwAngle) fields.push(screwAngle);
  return fields;
}

async function listFeatureEditFields(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate): Promise<ToolOutcome> {
  const { doc } = state, { nodes } = doc, { index } = args;
  if (typeof index !== 'number' || !Number.isInteger(index) || !nodes[index])
    return fail(state, `No feature at index ${String(index)}. Use get_part_summary to find its current index.`, { code: 'EDIT_FIELDS_INDEX' });
  const wall = reviewedWallDistance(state, index);
  const fields = featureEditFields(state, index, doc.parameters).map(field => {
    const { key, label, kind } = field;
    const value = field.get(nodes);
    if (field.kind === 'number') {
      const parameter = (field as BindableField).param?.(nodes);
      return { key, label, kind, value: Number.isFinite(value) ? value : null, unit: field.unit,
        integerRange: field.integerRange, ...(parameter ? { parameter } : {}) };
    }
    return { key, label, kind, value, ...(field.kind === 'choice' ? { options: field.options as readonly { value: string; label: string }[] } : {}) };
  });
  if (wall) fields.push({ key: savedWallDistanceKey, label: 'Offset distance', kind: 'number', unit: 'mm', value: wall.distance });
  const pivot = await readSavedPivotHinge(state, index, evaluate);
  if (pivot) fields.push({ ...pivot.field, value: pivot.values[savedPivotHingeKey] });
  const sweepPath = readSavedSweepPath(state, index);
  if (sweepPath) fields.push({ ...sweepPath.field, value: '' });
  for (const cavity of [readSweepCavityWidth(state, index), readSweepCavityDepth(state, index)]) if (cavity) fields.push({ key: cavity.key, label: cavity.label, kind: cavity.kind, unit: cavity.unit,
    value: cavity.get(nodes), integerRange: cavity.integerRange });
  const label = featureLabel(nodes[index], index, nodes);
  const corners = args.includeSketchCorners === true ? { sketchCorners: sketchEditCorners(doc, index) } : {};
  const chamfers = args.includeSketchCorners === true ? sketchEditChamfers(doc, index) : [];
  const twoDistanceChamfers = args.includeSketchCorners === true ? sketchEditTwoDistanceChamfers(doc, index) : [];
  const fillets = args.includeSketchCorners === true ? sketchEditFillets(doc, index) : [];
  return { state, content: json({ index, id: featureId(nodes, index), label, revision: revisionOf(doc), fields, ...corners,
    ...(chamfers.length ? { sketchChamfers: chamfers } : {}),
    ...(twoDistanceChamfers.length ? { sketchTwoDistanceChamfers: twoDistanceChamfers } : {}),
    ...(fillets.length ? { sketchFillets: fillets } : {}) }),
    isError: false, changed: false, summary: `${fields.length} edit fields for ${label}` };
}

async function editFeatureTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  const refusal = checkFeatureRevision(state, args.expectedRevision, 'EDIT');
  if (refusal) return refusal;
  let given = isObj(args.values) ? args.values : {}, index = Number(args.index);
  const sweepFrameKeys = ['sweepFrame', ...sweepFixedAxes.map(axis => axis.key)], keys = Object.keys(given);
  const editsSweepFrame = keys.some(key => sweepFrameKeys.includes(key));
  if (editsSweepFrame && (args.expectedRevision === undefined || args.feature !== undefined || keys.some(key => !sweepFrameKeys.includes(key))))
    return fail(state, 'A Sweep frame edit needs the current part revision and only sweepFrame or fixed direction components.');
  if ((Object.hasOwn(given, 'sweepTwist') || Object.hasOwn(given, 'sweepScale'))
    && (args.expectedRevision === undefined || args.feature !== undefined
      || Object.keys(given).some(key => key !== 'sweepTwist' && key !== 'sweepScale')))
    return fail(state, 'A Sweep section edit needs the current part revision and only sweepTwist or sweepScale values.');
  if (state.doc.nodes[index]?.kind === 'sweep-curve' && (Object.hasOwn(given, 'sweepGuide') || Object.hasOwn(given, 'guideRevision'))) {
    const { sweepGuide, guideRevision } = given;
    if (args.expectedRevision === undefined || args.feature !== undefined || Object.keys(given).length !== 2
      || typeof sweepGuide !== 'string' || typeof guideRevision !== 'string' || !/^[0-9a-f]{64}$/.test(guideRevision))
      return fail(state, 'A Sweep guide edit needs the expected part revision and only sweepGuide and its guideRevision.');
    const copied = await sweepSourceRevision(state.doc, sweepGuide);
    if ('error' in copied) return fail(state, copied.error);
    if (copied.revision !== guideRevision) return fail(state, 'The Sweep guide geometry changed. Read the current curve and make a new proposal.');
    given = { sweepGuide };
  }
  if (Object.hasOwn(given, pairedRacetrackCavityDepthKey))
    return editSweepCavityDepth(state, args, given, evaluate, options);
  if (Object.hasOwn(given, rectangularSweepCavityWidthKey))
    return editSweepCavityWidth(state, args, given, evaluate, options);
  if (Object.hasOwn(given, 'pathRevision') || (Object.hasOwn(given, 'path') && state.doc.nodes[index]?.kind === 'sweep-curve'))
    return editSavedSweepPath(state, args, given, evaluate, options);
  let boxFeature: ModelNode | undefined;
  if (hasBoxVertexFootprintValues(given)) {
    const dimension = boxVertexDimension(given);
    if (!options.proposal) return fail(state, `Use proposals.propose and approve the Box vertex ${dimension} edit in Studio.`, { code: 'EDIT_INPUT' });
    const box = boxVertexChange(state, args, given);
    if ('error' in box) return fail(state, box.error, { code: 'EDIT_INPUT' });
    if ('height' in box) {
      index = 1;
      given = { h: box.height };
    } else boxFeature = box.feature;
  }
  const detach = Object.hasOwn(given, 'detachToDistance');
  if (detach && (given.detachToDistance !== true || args.expectedRevision === undefined || typeof args.index !== 'number'
    || args.feature !== undefined || Object.keys(given).length !== 1 || args.sketchChamfer !== undefined
    || args.sketchRound !== undefined || args.retainBoxCommand !== undefined)) {
    return fail(state, 'To detach Extrude to face, pass its index, the current expectedRevision and only values.detachToDistance set to true.', { code: 'EDIT_INPUT' });
  }
  const turnField = [smoothTurnAngleKey, smoothTurnWidthKey].find(key => Object.hasOwn(given, key));
  if (turnField && (args.expectedRevision === undefined || args.feature !== undefined || Object.keys(given).length !== 1))
    return fail(state, `Edit a Smooth Turn with only values.${turnField} and the current expectedRevision from query.render or query.rebuild.`,
      { code: 'EDIT_INPUT' });
  const screwField = [smoothScrewPitchKey, smoothScrewAngleKey].find(key => Object.hasOwn(given, key));
  if (screwField && (args.expectedRevision === undefined || args.feature !== undefined || Object.keys(given).length !== 1))
    return fail(state, `Edit a Smooth Screw with only values.${screwField} and the current expectedRevision from query.render or query.rebuild.`,
      { code: 'EDIT_INPUT' });
  const editWallDistance = Object.hasOwn(given, savedWallDistanceKey);
  if (editWallDistance && (args.expectedRevision === undefined || args.feature !== undefined || Object.keys(given).length !== 1))
    return fail(state, 'Edit a supported saved wall Offset with only values.offsetDistance and the current expectedRevision from query.render or query.rebuild.',
      { code: 'EDIT_INPUT' });
  const editPivotHinge = Object.hasOwn(given, savedPivotHingeKey);
  if (editPivotHinge && (args.expectedRevision === undefined || typeof args.index !== 'number' || args.feature !== undefined
    || args.sketchChamfer !== undefined || args.sketchRound !== undefined || args.retainBoxCommand !== undefined
    || Object.keys(given).length !== 1))
    return fail(state, 'Edit a saved Pivot face with only values.hingeEdge, its index and the current expectedRevision.', { code: 'EDIT_INPUT' });
  const nodes = state.doc.nodes;
  if (!Number.isInteger(index) || !nodes[index]) return fail(state, `There is no feature ${String(args.index)} (features 0–${nodes.length - 1}).`);
  const chamfer = args.sketchChamfer !== undefined;
  const round = args.sketchRound !== undefined;
  if ((chamfer || round) && ((chamfer && round) || args.expectedRevision === undefined || args.feature !== undefined
    || args.values !== undefined || args.retainBoxCommand !== undefined))
    return fail(state, 'Pass only index, expectedRevision and one sketch corner edit.', { code: 'EDIT_INPUT' });
  const retainBox = boxFeature !== undefined || args.retainBoxCommand === true;
  if (args.retainBoxCommand !== undefined && (!retainBox || args.feature === undefined || args.values !== undefined || nodes.length !== 2 || index !== 0))
    return fail(state, 'Retaining the Box command requires a replacement sketch for one standard Box.');
  if (editWallDistance) return editReviewedWallDistance(state, index, given[savedWallDistanceKey], evaluate, options);
  if (editPivotHinge) return editSavedPivotHinge(state, index, given[savedPivotHingeKey], evaluate, options);
  let next: ModelNode[];
  if (detach) {
    const node = nodes[index];
    if (state.partOf || node.kind !== 'face-end-extrude' || node.suppressed)
      return fail(state, 'Select an active Extrude to face in the base part.', { code: 'BAD_REFERENCE' });
    let replacement: ModelNode;
    try { replacement = detachFaceEndExtrude(node, currentFaceEndDistance(state.doc, index)); }
    catch (error) {
      if (isRefusal(error, 'BAD_REFERENCE', 'VALUE')) return fail(state, error.message, { code: error.code, kept: 'the part is unchanged' });
      throw error;
    }
    next = dropStaleMade(nodes, nodes.map((n, i) => i === index ? replacement : n));
  } else if (chamfer || round) {
    const result = round
      ? editSketchCorner(state.doc, index, 'ROUND', args.sketchRound)
      : editSketchCorner(state.doc, index, 'CHAMFER', args.sketchChamfer);
    if ('error' in result) return fail(state, result.error, { code: result.code, kept: 'the part is unchanged' });
    if (result.node === nodes[index]) return fail(state,
      round ? 'The selected Fillets already have this radius.' : 'The selected Chamfers already have this distance.', { code: 'EDIT_INPUT' });
    next = dropStaleMade(nodes, nodes.map((node, at) => at === index ? result.node : node));
  } else if (boxFeature !== undefined || args.feature !== undefined) {
    const replacement = boxFeature ?? args.feature;
    const why = checkNode(replacement, nodes.slice(0, index), state.doc.parameters, state.doc.frames?.sections, state.partOf ? null : state.doc.instances ?? []);
    if (why) return fail(state, `Feature ${index}: ${why}`);
    // (The replacement is the same feature: it keeps its id, so the names of its faces stay.)
    next = nodes.map((n, i) => i === index ? canonicalizeFeatureShell({ ...withFollowed(state.doc, replacement as ModelNode), id: n.id }) : n);
    if (retainBox) {
      const updated = updateBoxFootprint(nodes, next, index);
      if (updated === next) return fail(state, 'Change a Box extent while retaining its minimum corner and command limits.');
      next = updated;
    }
  } else {
    let fields = featureEditFields(state, index);
    if (!Object.keys(given).length) {
      const wall = reviewedWallDistance(state, index);
      if (wall) return fail(state, `Pass only values.offsetDistance (signed mm, current value ${wall.distance}) and the current expectedRevision.`);
      return fail(state, `Pass "values" or a whole "feature". Feature ${index}'s values: ${fields.map(f => `${f.key} (${f.label} = ${String(f.get(nodes))})`).join(', ') || 'none — replace it with "feature"'}.`);
    }
    next = [...nodes];
    const edits = Object.entries(given);
    if (editsSweepFrame) edits.sort(([a], [b]) => Number(b === 'sweepFrame') - Number(a === 'sweepFrame'));
    for (const [key, v] of edits) {
      const f = fields.find(x => x.key === key);
      if (!f) return fail(state, `Feature ${index} has no value "${key}"; its values are ${fields.map(x => `${x.key} (${x.label})`).join(', ') || 'none'}.`);
      if (f.kind === 'number') {
        if (key === smoothTurnWidthKey && (typeof v !== 'number' || smoothTurnWidthInvalid(v)))
          return fail(state, `The existing Smooth Turn takes a width greater than ${smoothTurnWidthBounds.min} mm and at most ${smoothTurnWidthBounds.max} mm.`,
            { code: 'EDIT_INPUT' });
        if (typeof v !== 'number' || !Number.isFinite(v)) return fail(state, `"${key}" must be a number.`);
        if (key === smoothTurnWidthKey && v === f.get(nodes))
          return fail(state, 'The saved Smooth Turn already has this width.', { code: 'EDIT_INPUT' });
        if (key === smoothScrewPitchKey) {
          const turns = smoothScrewTurns(nodes, index);
          if (!turns || smoothScrewPitchAdvance(v, turns) === undefined)
            return fail(state, 'Enter a positive pitch that keeps the axial advance within the model range.', { code: 'EDIT_INPUT' });
          if (v === f.get(nodes))
            return fail(state, 'The saved Smooth Screw already has this pitch.', { code: 'EDIT_INPUT' });
        }
        if (key === smoothScrewAngleKey) {
          if (!smoothScrewWindingRule(nodes, index)?.accepts(v))
            return fail(state, 'Enter a nonzero Screw angle within its saved station count and model range.', { code: 'EDIT_INPUT' });
          if (v === f.get(nodes))
            return fail(state, 'The saved Smooth Screw already has this angle.', { code: 'EDIT_INPUT' });
        }
        const node = nodes[index];
        if (key === smoothTurnAngleKey && node.kind === 'loft') {
          const limit = smoothTurnAngleLimit(node.sections.length);
          if (Math.abs(v) > limit)
            return fail(state, `The existing Smooth Turn takes an angle from −${limit}° to +${limit}°.`, { code: 'EDIT_INPUT' });
        }
        if (key === 'h' && v >= 1 && Object.keys(given).length === 1 && node.kind === 'extrude' && node.made &&
          (isEditableBox(nodes, index - 1) || (nodes.length === 2 && isEditableCylinder(nodes, index - 1)))) {
          const { made } = node;
          next[index] = { ...node, height: v, made: { ...made, values: { ...made.values, h: v } } };
        } else next = f.set(next, v);
      }
      else if (f.kind === 'choice') {
        if (!f.options.some(o => o.value === v)) return fail(state, `"${key}" is one of ${f.options.map(o => o.value).join(', ')}.`);
        next = f.set(next, String(v));
        if (key === 'sweepFrame') fields = featureEditFields({ ...state, doc: { ...state.doc, nodes: next } }, index);
      }
      else next = f.set(next, Boolean(v));
    }
  }
  // (FRg, O122: a skeleton with constraints solved again from its edit.)
  let solved: ReturnType<typeof solvedSkeleton>;
  try { solved = solvedSkeleton(next[index], state.doc.parameters); }
  catch (e) { if (isRefusal(e, ...SKELETON_CODES)) return fail(state, `Feature ${index}: ${e.message}`, { kept: 'the part is unchanged' }); throw e; }
  next = next.map((n, k) => k === index ? solved.node : n);
  // (FRf, O121: a skeleton frames follow keeps every point and segment they use.)
  const held = firstProblem(checkSkeletonEdit(nodes, index, next[index]));
  if (held) return fail(state, held);
  const paired = preparePairedFixedSpanHoleEdit(state.doc, next, index);
  if ('error' in paired) return fail(state, `${paired.error.title}. ${paired.error.hint}`, { kept: 'the part is unchanged' });
  const candidate = prefixDoc({ ...state.doc, nodes: paired.nodes }, paired.nodes.length);
  if (!state.partOf && nodes[index].kind === 'draft' && args.feature === undefined && Object.keys(given).length === 1 && Object.hasOwn(given, 'deg')) {
    const proved = followDraftCornerFillet(state.doc, candidate, index);
    if (proved !== candidate) {
      if (!options.proposal || args.expectedRevision === undefined)
        return fail(state, 'Propose the Draft angle with the current expectedRevision and approve it in Studio to retain the original Fillet.', { code: 'EDIT_INPUT' });
      return accept(state, proved, evaluate, options, `edited ${index}: ${featureLabel(proved.nodes[index], index, proved.nodes)} with its original Fillet`);
    }
  }
  // (Names later features store, renumbered by this edit, matched again by their geometry: engine/rematch.ts.)
  const rm = await rematchNames(state.doc, candidate, evaluate);
  if ('error' in rm) return fail(state, rm.error, { kept: 'the part is unchanged' });
  const evaluateEdit: Evaluate = screwField === smoothScrewAngleKey ? async candidate => {
    const result = await evaluate(candidate, index);
    if (!result?.ok || result.checkedScrewWinding === index) return result;
    return { ok: false, revision: result.revision, wallTime: result.wallTime,
      error: { code: 'GEOMETRY', title: 'Screw winding was not verified', hint: 'Review the edit in a Studio session with native winding validation.', detail: '' } };
  } : evaluate;
  const summary = detach ? `detached Extrude to face at ${index} to its current Distance` : `edited ${index}: ${featureLabel(rm.doc.nodes[index], index, rm.doc.nodes)}`;
  return accept(state, rm.doc, evaluateEdit, options, summary,
    rm.changes.length ? { rematched: rm.changes.map(c => ({ feature: c.node, was: c.from, now: c.to })), note_rematched: 'these stored names were renumbered by the edit and matched again by their geometry; check them' } : {}, true);
}
async function deleteFeatureTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  const refusal = checkFeatureRevision(state, args.expectedRevision, 'DELETE');
  if (refusal) return refusal;
  const r = deleteFeature(state.doc, Number(args.index));
  if ('error' in r) return fail(state, r.error);
  return accept(state, r.doc, evaluate, options, `deleted feature${r.removed.length > 1 ? 's' : ''} ${r.removed.join(', ')}`, { note_indices: 'later features moved down; face and edge names (by feature id) stayed as they were' });
}
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function normalizeHexColor(raw: string): string | null {
  const t = raw.trim();
  if (!HEX_COLOR_RE.test(t)) return null;
  if (t.length === 4) {
    return `#${t[1]}${t[1]}${t[2]}${t[2]}${t[3]}${t[3]}`.toLowerCase();
  }
  return t.toLowerCase();
}

const DEFAULT_FINISH_SPEC: Readonly<Record<FinishKind, AppearanceFinish>> = {
  cast: { kind: 'cast', scale: 0.6, strength: 0.7 },
  'sand-cast': { kind: 'sand-cast', scale: 1.2, strength: 0.8 },
  machined: { kind: 'machined', scale: 0.4, strength: 0.6, axis: [1, 0, 0] },
  turned: { kind: 'turned', scale: 0.3, strength: 0.6, axis: [0, 0, 1] },
  brushed: { kind: 'brushed', scale: 0.15, strength: 0.7, axis: [1, 0, 0] },
  knurled: { kind: 'knurled', scale: 1.2, strength: 0.8, axis: [0, 0, 1] },
  blasted: { kind: 'blasted', scale: 0.2, strength: 0.7 },
};

function resolveAppearancePreset(raw: string): (typeof APPEARANCES)[number] | undefined {
  const key = raw.trim().toLowerCase();
  return APPEARANCES.find(a => a.id === key || a.id === `look-${key}` || a.label.toLowerCase() === key);
}

function parseFinishArg(raw: unknown): AppearanceFinish | null | { error: string } {
  if (raw === null || raw === '' || raw === 'none') return null;
  if (typeof raw === 'string') {
    const k = raw.trim().toLowerCase() as FinishKind;
    if ((FINISH_KINDS as readonly string[]).includes(k)) return { ...DEFAULT_FINISH_SPEC[k] };
    return { error: `[BAD_FINISH] "${raw}" is not a finish kind; use none or one of: ${FINISH_KINDS.join(', ')}.` };
  }
  if (isObj(raw) && typeof raw.kind === 'string') {
    const k = raw.kind.trim().toLowerCase() as FinishKind;
    if (!(FINISH_KINDS as readonly string[]).includes(k)) {
      return { error: `[BAD_FINISH] "${raw.kind}" is not a finish kind; use one of: ${FINISH_KINDS.join(', ')}.` };
    }
    const base = DEFAULT_FINISH_SPEC[k];
    const scale = raw.scale === undefined ? base.scale : Number(raw.scale);
    const strength = raw.strength === undefined ? base.strength : Number(raw.strength);
    if (!Number.isFinite(scale) || scale <= 0 || scale > 10) return { error: '[BAD_FINISH] finish.scale must be a number in (0, 10].' };
    if (!Number.isFinite(strength) || strength < 0 || strength > 1) return { error: '[BAD_FINISH] finish.strength must be a number in [0, 1].' };
    const axis = raw.axis !== undefined && isVec3(raw.axis) ? raw.axis as [number, number, number] : base.axis;
    return { kind: k, scale, strength, ...(axis ? { axis } : {}) };
  }
  return { error: `[BAD_FINISH] "finish" must be none, a finish kind (${FINISH_KINDS.join(', ')}), or {kind, scale?, strength?, axis?}.` };
}

async function setMaterialTool(state: ChatState, args: Record<string, unknown>): Promise<ToolOutcome> {
  // (O73 + #1863 + #1879: a body's engineering material, display look on StudioDoc.bodies,
  // and Render PBR appearance on StudioDoc.render.appearances — works on base-part and placed-part bodies.)
  const hasMaterial = args.material !== undefined;
  const hasColor = args.color !== undefined;
  const hasOpacity = args.opacity !== undefined;
  const hasName = args.name !== undefined;
  const hasGroup = args.group !== undefined;
  const hasAppearance = args.appearance !== undefined;
  const hasMetallic = args.metallic !== undefined;
  const hasRoughness = args.roughness !== undefined;
  const hasClearcoat = args.clearcoat !== undefined;
  const hasFilm = args.film !== undefined;
  const hasFinish = args.finish !== undefined;
  const hasPbr = hasAppearance || hasMetallic || hasRoughness || hasClearcoat || hasFilm || hasFinish;

  if (!hasMaterial && !hasColor && !hasOpacity && !hasName && !hasGroup && !hasPbr) {
    return fail(state, '[MATERIAL_UNKNOWN] Pass "material", "color", "opacity", "name", "group", or Render PBR ("appearance", "metallic", "roughness", "clearcoat", "film", "finish").');
  }

  const patch: Record<string, unknown> = {};
  let materialId: string | undefined;
  if (hasMaterial) {
    const id = typeof args.material === 'string' ? args.material : '';
    if (!MATERIALS.some(m => m.id === id)) {
      return fail(state, `[MATERIAL_UNKNOWN] "${id}" is not a material here; materials: ${MATERIALS.map(m => m.id).join(', ')}.`);
    }
    materialId = id;
    patch.material = id;
  }

  let normalizedColor: string | null | undefined;
  if (hasColor) {
    if (args.color === null || args.color === '') {
      normalizedColor = null;
      patch.color = undefined;
    } else if (typeof args.color === 'string') {
      const hex = normalizeHexColor(args.color);
      if (!hex) return fail(state, `[BAD_COLOR] "${args.color}" is not a valid hex colour (use "#RRGGBB" such as "#d9534f", or null to reset).`);
      normalizedColor = hex;
      patch.color = hex;
    } else {
      return fail(state, '[BAD_COLOR] "color" must be a hex string such as "#d9534f" or null to reset.');
    }
  }

  const coerceFinite = (raw: unknown): number | undefined => {
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (typeof raw === 'string' && raw.trim() !== '') {
      const n = Number(raw);
      if (Number.isFinite(n)) return n;
    }
    return undefined;
  };

  let normalizedOpacity: number | undefined;
  if (hasOpacity) {
    const numOpacity = coerceFinite(args.opacity);
    if (args.opacity === null) {
      normalizedOpacity = 1;
      patch.opacity = 1;
    } else if (numOpacity !== undefined && numOpacity >= 0.1 && numOpacity <= 1) {
      normalizedOpacity = numOpacity;
      patch.opacity = numOpacity;
    } else {
      return fail(state, '[BAD_OPACITY] "opacity" must be a number between 0.1 and 1.');
    }
  }

  let normalizedName: string | null | undefined;
  if (hasName) {
    if (args.name === null || args.name === '') {
      normalizedName = null;
      patch.name = undefined;
    } else if (typeof args.name === 'string') {
      normalizedName = args.name.trim().slice(0, 80);
      patch.name = normalizedName || undefined;
    } else {
      return fail(state, '[BAD_NAME] "name" must be a string or null to clear.');
    }
  }

  let normalizedGroup: string | null | undefined;
  if (hasGroup) {
    if (args.group === null || args.group === '') {
      normalizedGroup = null;
      patch.group = undefined;
    } else if (typeof args.group === 'string') {
      normalizedGroup = args.group.trim().slice(0, 60);
      patch.group = normalizedGroup || undefined;
    } else {
      return fail(state, '[BAD_GROUP] "group" must be a string or null to ungroup.');
    }
  }

  let appearancePreset: (typeof APPEARANCES)[number] | null | undefined;
  if (hasAppearance) {
    if (args.appearance === null || args.appearance === '') {
      appearancePreset = null;
    } else if (typeof args.appearance === 'string') {
      const preset = resolveAppearancePreset(args.appearance);
      if (!preset) {
        return fail(state, `[BAD_APPEARANCE] "${args.appearance}" is not a render appearance preset; presets: ${APPEARANCES.map(a => a.id).join(', ')}.`);
      }
      appearancePreset = preset;
      if (!hasColor) patch.color = preset.appearance.color;
    } else {
      return fail(state, `[BAD_APPEARANCE] "appearance" must be a preset id (${APPEARANCES.map(a => a.id).join(', ')}) or null to reset.`);
    }
  }

  const parseUnit = (raw: unknown, field: string): number | null | undefined | { error: string } => {
    if (raw === undefined) return undefined;
    if (raw === null) return null;
    const n = coerceFinite(raw);
    if (n !== undefined && n >= 0 && n <= 1) return n;
    return { error: `[BAD_PBR] "${field}" must be a number between 0 and 1.` };
  };
  const metallicVal = parseUnit(args.metallic, 'metallic');
  if (isObj(metallicVal) && 'error' in metallicVal) return fail(state, metallicVal.error);
  const roughnessVal = parseUnit(args.roughness, 'roughness');
  if (isObj(roughnessVal) && 'error' in roughnessVal) return fail(state, roughnessVal.error);
  const clearcoatVal = parseUnit(args.clearcoat, 'clearcoat');
  if (isObj(clearcoatVal) && 'error' in clearcoatVal) return fail(state, clearcoatVal.error);
  const filmVal = parseUnit(args.film, 'film');
  if (isObj(filmVal) && 'error' in filmVal) return fail(state, filmVal.error);

  let finishVal: AppearanceFinish | null | undefined;
  if (hasFinish) {
    const parsed = parseFinishArg(args.finish);
    if (parsed && 'error' in parsed) return fail(state, parsed.error);
    finishVal = parsed;
  }

  const keys = strings(args.bodies);
  const matchesBody = (b: ChatState['bodies'][number], k: string) =>
    b.key === k || (b.ref !== undefined && `n${b.ref.node}` === k);
  const picked = keys.length
    ? state.bodies.filter(b => keys.some(k => matchesBody(b, k)))
    : state.bodies;
  const unmatched = keys.filter(k => !state.bodies.some(b => matchesBody(b, k)));
  if (!picked.length || unmatched.length) {
    return fail(state, `No body ${unmatched.join(', ') || 'to set'} (bodies: ${state.bodies.map(b => b.key).join(', ') || 'none'}).`);
  }

  let doc = state.doc;
  if (Object.keys(patch).length > 0) {
    for (const b of picked) doc = withLook(doc, b, patch);
  }

  // Update Render PBR appearances (doc.render.appearances) when PBR fields are given,
  // or keep existing explicit Render appearances in sync when color/opacity changes.
  const clearOnly = appearancePreset === null && !hasMetallic && !hasRoughness && !hasClearcoat && !hasFilm && !hasFinish;
  const needsRenderUpdate = hasPbr || ((hasColor || hasOpacity) && picked.some(b => {
    const chain = lookKeyChain(doc.nodes, b);
    return !!(doc.render?.appearances?.[b.key] || chain.some(k => !!doc.render?.appearances?.[k]));
  }));
  if (needsRenderUpdate) {
    const baseRender = doc.render ?? defaultRender();
    const nextAppearances: Record<string, Appearance> = { ...baseRender.appearances };
    for (const b of picked) {
      const chain = lookKeyChain(doc.nodes, b);
      const targetKey = chain[0];
      if (clearOnly) {
        delete nextAppearances[b.key];
        delete nextAppearances[targetKey];
        // If a forked sibling still inherits an ancestor Render appearance, pin this branch back
        // to the default appearance without wiping the shared ancestor key for its siblings.
        const hasAncestorAppearance = chain.length > 1 && chain.slice(1).some(k => !!nextAppearances[k]);
        if (hasAncestorAppearance) nextAppearances[targetKey] = { ...baseRender.defaultAppearance };
        continue;
      }
      const existingRender = nextAppearances[b.key] ?? chain.map(k => nextAppearances[k]).find((a): a is Appearance => !!a);
      const existingDesignColor = lookOf(doc, b).color;
      const start: Appearance = appearancePreset
        ? { ...appearancePreset.appearance }
        : existingRender
          ? { ...existingRender }
          : {
              ...baseRender.defaultAppearance,
              ...(existingDesignColor ? { color: existingDesignColor as Hex } : {}),
            };
      if (typeof normalizedColor === 'string') start.color = normalizedColor as Hex;
      else if (normalizedColor === null && !appearancePreset) start.color = baseRender.defaultAppearance.color;
      if (normalizedOpacity !== undefined) start.opacity = normalizedOpacity;
      if (metallicVal !== undefined) start.metallic = metallicVal === null ? baseRender.defaultAppearance.metallic : metallicVal;
      if (roughnessVal !== undefined) start.roughness = roughnessVal === null ? baseRender.defaultAppearance.roughness : roughnessVal;
      if (clearcoatVal !== undefined) {
        if (clearcoatVal !== null && clearcoatVal > 0) start.clearcoat = clearcoatVal;
        else delete start.clearcoat;
      }
      if (filmVal !== undefined) {
        if (filmVal !== null && filmVal > 0) start.film = filmVal;
        else delete start.film;
      }
      if (finishVal !== undefined) {
        if (finishVal === null) delete start.finish;
        else start.finish = finishVal;
      }
      // Store under the fork-safe lineage key (ownLookKey) so downstream linear Booleans preserve
      // Render PBR while forked siblings (e.g. Subtract + Intersect from the same solid) stay independent.
      nextAppearances[targetKey] = start;
      if (b.key !== targetKey) delete nextAppearances[b.key];
    }
    doc = { ...doc, render: { ...baseRender, appearances: nextAppearances } };
  }

  const bodyKeys = picked.map(b => b.key);
  const parts: string[] = [];
  if (materialId !== undefined) parts.push(materialId);
  if (appearancePreset) parts.push(appearancePreset.id);
  else if (appearancePreset === null) parts.push('reset appearance');
  if (normalizedColor !== undefined) parts.push(normalizedColor ?? 'default color');
  if (normalizedOpacity !== undefined) parts.push(`opacity ${normalizedOpacity}`);
  if (metallicVal !== undefined) parts.push(`metallic ${metallicVal}`);
  if (roughnessVal !== undefined) parts.push(`roughness ${roughnessVal}`);
  if (clearcoatVal !== undefined) parts.push(`clearcoat ${clearcoatVal}`);
  if (filmVal !== undefined) parts.push(`film ${filmVal}`);
  if (finishVal !== undefined) parts.push(finishVal ? `finish ${finishVal.kind}` : 'no finish');
  if (normalizedName !== undefined) parts.push(normalizedName ? `"${normalizedName}"` : 'cleared name');
  if (normalizedGroup !== undefined) parts.push(normalizedGroup ? `group "${normalizedGroup}"` : 'ungrouped');
  return {
    state: { ...state, doc },
    content: json({
      ok: true,
      bodies: bodyKeys,
      ...(materialId !== undefined ? { material: materialId } : {}),
      ...(appearancePreset !== undefined ? { appearance: appearancePreset ? appearancePreset.id : null } : {}),
      ...(normalizedColor !== undefined ? { color: normalizedColor } : {}),
      ...(normalizedOpacity !== undefined ? { opacity: normalizedOpacity } : {}),
      ...(metallicVal !== undefined ? { metallic: metallicVal } : {}),
      ...(roughnessVal !== undefined ? { roughness: roughnessVal } : {}),
      ...(clearcoatVal !== undefined ? { clearcoat: clearcoatVal } : {}),
      ...(filmVal !== undefined ? { film: filmVal } : {}),
      ...(finishVal !== undefined ? { finish: finishVal ? finishVal.kind : null } : {}),
      ...(normalizedName !== undefined ? { name: normalizedName } : {}),
      ...(normalizedGroup !== undefined ? { group: normalizedGroup } : {}),
    }),
    isError: false,
    changed: true,
    summary: `${bodyKeys.join(', ')}: ${parts.join(', ')}`,
  };
}
async function loadRowsTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  const loaded = loadPersonRows(state.doc, args.kind, args.file, args.feature, state.rowFiles);
  return 'error' in loaded ? fail(state, loaded.error) : accept(state, loaded.doc, evaluate, options, `Loaded ${loaded.rows} ${String(args.kind)} rows`, { source: loaded.source });
}
async function setStockTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  const asked = rowsAsked(args, 'allowance');
  if ('error' in asked) return fail(state, asked.error);
  const { remove } = asked;
  if (args.allowance !== undefined && !inRange(args.allowance, 0, 100)) return fail(state, '[STOCK_ALLOWANCE] allowance is mm a face, 0 to 100.');
  const loaded = fileRows(state, args, 'stock');
  if ('error' in loaded) return fail(state, loaded.error);
  // (O155: rows merge by id (O150), so a row leaves only by name; an id not on the list is refused, listing the list.)
  const kept = removeRows(loaded.doc.machining?.stock, remove, 'STOCK_ROW_UNKNOWN');
  if ('error' in kept) return fail(state, kept.error);
  const machining = { ...loaded.doc.machining, version: 1 as const, ...(remove.length ? { stock: kept.rows } : {}), ...(args.allowance !== undefined ? { allowance: args.allowance as number } : {}) };
  const doc = args.allowance === undefined && !remove.length ? loaded.doc : { ...loaded.doc, machining };
  return accept(state, doc, evaluate, options, 'Stock and machining allowance');
}
async function setCastingTool(state: ChatState, args: Record<string, unknown>): Promise<ToolOutcome> {
  // (IM8b, O108: the casting pattern's — the faces machined after casting, by name, and the user's own allowance and shrinkage.)
  const machined = args.machined, allowance = args.allowance, shrink = args.shrink, gate = args.gate;
  if (machined === undefined && allowance === undefined && shrink === undefined && gate === undefined) return fail(state, 'Give machined, allowance, shrink, gate or any of them.');
  if (gate !== undefined && !isVec3(gate)) return fail(state, '[CASTING_GATE] gate is a point [x, y, z] (mm) on the part, where the metal comes in.');
  if (machined !== undefined && !(Array.isArray(machined) && machined.every(x => typeof x === 'string' && x))) return fail(state, '[CASTING_FACE] machined is a list of face names ("n1.top").');
  const faces = new Set(state.bodies.flatMap(b => b.mesh.faces.map(f => f.name))), missing = ((machined ?? []) as string[]).filter(n => !faces.has(n));
  if (missing.length) return fail(state, `[CASTING_FACE] not a face of the part: ${missing.join(', ')}. Use the names from the last result or query.summary.`);
  if (allowance !== undefined && !inRange(allowance, 0, 100)) return fail(state, `[CASTING_ALLOWANCE] allowance is mm a machined face, 0 to 100: ${JSON.stringify(allowance)}.`);
  if (shrink !== undefined && !inRange(shrink, 0, 0.1)) return fail(state, `[CASTING_SHRINK] shrink is a ratio (mm/mm), 0 to 0.1 (0.013 is 1.3 %): ${JSON.stringify(shrink)}.`);
  const was = state.doc.casting ?? { version: 1 as const }, casting = { ...was, version: 1 as const, ...(machined !== undefined ? { machined: [...new Set(machined as string[])] } : {}), ...(allowance !== undefined ? { machiningAllowance: allowance as number } : {}), ...(shrink !== undefined ? { shrink: shrink as number } : {}), ...(gate !== undefined ? { gate: [...(gate as number[])] as [number, number, number] } : {}) };
  const doc = { ...state.doc, casting };
  return { state: { ...state, doc }, content: json({ ok: true, machined: casting.machined ?? [], allowance: casting.machiningAllowance ?? null, shrink: casting.shrink ?? null, gate: casting.gate ?? null }), isError: false, changed: true, summary: `casting: ${casting.machined?.length ?? 0} machined face${casting.machined?.length === 1 ? '' : 's'}` };
}
/**
 * O21: the part's named parameters, all or nothing — added, given values, renamed, bound to a feature's value, removed
 * (engine/parameters.ts, in that order) — then evaluated: a value that does not build is refused, the part unchanged.
 */
async function setParametersTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  const { add, set, rename, bind, remove } = args;
  if (add === undefined && set === undefined && rename === undefined && bind === undefined && remove === undefined) return fail(state, 'Give add, set, rename, bind, remove or any of them.');
  const numbers = (v: unknown): v is Record<string, number> => isObj(v) && Object.values(v).every(x => typeof x === 'number');
  if ((add !== undefined && !numbers(add)) || (set !== undefined && !numbers(set))) return fail(state, '[VALUE] add and set are {name: value} with numbers.');
  if (rename !== undefined && !(isObj(rename) && Object.values(rename).every(x => typeof x === 'string'))) return fail(state, '[VALUE] rename is {from: to}.');
  if (remove !== undefined && !(Array.isArray(remove) && remove.every(x => typeof x === 'string'))) return fail(state, '[VALUE] remove is a list of names.');
  if (bind !== undefined && !(Array.isArray(bind) && bind.every(b => isObj(b) && (typeof b.feature === 'number' || typeof b.feature === 'string') && typeof b.value === 'string' && typeof b.parameter === 'string'))) return fail(state, '[VALUE] bind is [{feature: index or id, value: the value\'s key as edit_feature names it, parameter}].');
  let doc = state.doc;
  try {
    if (add) doc = addParameters(doc, add as Record<string, number>);
    if (set) doc = withParameters(doc, set as Record<string, number>);
    for (const [from, to] of Object.entries((rename ?? {}) as Record<string, string>)) doc = renameParameter(doc, from, to);
    for (const b of (bind ?? []) as Binding[]) doc = bindParameter(doc, b);
    for (const name of (remove ?? []) as string[]) doc = removeParameter(doc, name);
  } catch (e) { if (isRefusal(e, ...PARAMETER_CODES)) return fail(state, e.message, { kept: 'the part is unchanged' }); throw e; }
  const parameters = Object.entries(doc.parameters).map(([name, value]) => ({ name, value, uses: parameterUses(doc.nodes, name) }));
  let candidate = doc;
  let extra: Record<string, unknown> = { parameters };
  let refresh = false;
  if (set || bind) {
    const rm = await rematchNames(state.doc, doc, evaluate);
    if ('error' in rm) return fail(state, rm.error, { kept: 'the part is unchanged' });
    candidate = rm.doc;
    refresh = true;
    if (rm.changes.length) {
      extra = {
        ...extra,
        rematched: rm.changes.map(c => ({ feature: c.node, was: c.from, now: c.to })),
        note_rematched: 'these stored names were updated from topology lineage or geometry after the parameter change; check them',
      };
    }
  }
  return accept(state, candidate, evaluate, options, `parameters: ${[add && `${Object.keys(add).length} added`, set && `${Object.keys(set).length} set`, rename && `${Object.keys(rename).length} renamed`, bind && `${(bind as unknown[]).length} bound`, remove && `${(remove as unknown[]).length} removed`].filter(Boolean).join(', ')}`, extra, refresh);
}
async function setFrameStockTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  const asked = rowsAsked(args, 'kerf');
  if ('error' in asked) return fail(state, asked.error);
  const { remove } = asked;
  if (args.kerf !== undefined && !inRange(args.kerf, 0, 20)) return fail(state, '[FRAME_KERF] kerf is mm, 0 to 20.');
  const loaded = fileRows(state, args, 'frame-stock');
  if ('error' in loaded) return fail(state, loaded.error);
  const kept = removeRows(loaded.doc.frames?.stock, remove, 'FRAME_STOCK_UNKNOWN');
  if ('error' in kept) return fail(state, kept.error);
  const frames = { ...loaded.doc.frames, version: 1 as const, ...(remove.length ? { stock: kept.rows } : {}), ...(args.kerf !== undefined ? { kerf: args.kerf as number } : {}) };
  const doc = args.kerf === undefined && !remove.length ? loaded.doc : { ...loaded.doc, frames };
  return accept(state, doc, evaluate, options, 'Frame stock and saw kerf');
}
async function setFrameSectionsTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  const asked = rowsAsked(args, null);
  if ('error' in asked) return fail(state, asked.error);
  const { remove } = asked;
  const loaded = fileRows(state, args, 'sections');
  if ('error' in loaded) return fail(state, loaded.error);
  const result = editSections(loaded.doc, [], remove);
  if ('error' in result) return fail(state, result.error);
  // (FRc, O117: the report names the rows the file added or replaced, and the ids removed.)
  const was = new Map((state.doc.frames?.sections ?? []).map(r => [r.id, r])), now = result.doc.frames?.sections ?? [];
  const added = now.filter(r => !was.has(r.id)).map(r => r.id), replaced = now.filter(r => was.has(r.id) && was.get(r.id) !== r).map(r => r.id);
  return accept(state, result.doc, evaluate, options, `section library: ${[added.length ? `added ${added.join(', ')}` : '', replaced.length ? `changed ${replaced.join(', ')}` : '', result.removed.length ? `removed ${result.removed.join(', ')}` : ''].filter(Boolean).join('; ')}`,
    { added, replaced, removed: result.removed, rows: now.map(x => ({ id: x.id, ...(x.name ? { name: x.name } : {}), section: x.section, ...(x.source ? { source: x.source } : { estimate: true }) })) });
}
async function setWeldsTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  // (FRd1, O118: the person's welds by joint — kind, size, all round, notes — over the rule's; a joint the part does not have refused, listing them.)
  const given = Array.isArray(args.welds) ? args.welds : [], remove = strings(args.remove);
  const policyEdit = Object.hasOwn(args, 'beadOwnership');
  if (!given.length && !remove.length && !policyEdit) return fail(state, 'Give welds, remove or beadOwnership.');
  if (policyEdit && args.beadOwnership === undefined) return fail(state, '[BEAD_SHARED_CONTEXT] frames.beadOwnership: expected {version:1, policy:"equal-length"} or null to remove it');
  const ownershipError = args.beadOwnership === null ? null : beadOwnershipError(args.beadOwnership);
  if (ownershipError) return fail(state, ownershipError);
  const joints = weldList(state.doc, state.bodies).joints, ids = new Set(joints.map(j => j.id)), was = state.doc.frames?.welds ?? [];
  if (!joints.length && (given.length || remove.length)) return fail(state, '[WELD_NO_JOINTS] the part has no weld joints: frame members meeting at a corner, a butt or a face.');
  const good: WeldRecord[] = [];
  for (const [k, w] of given.entries()) {
    const o = (isObj(w) ? w : {}) as Record<string, unknown>, joint = typeof o.joint === 'string' ? o.joint : '';
    if (!ids.has(joint)) return fail(state, `[WELD_JOINT_UNKNOWN] weld ${k}: no joint "${joint}" (joints: ${[...ids].join(', ')}). Use weld_list's ids.`);
    const extra = Object.keys(o).find(x => !['joint', 'kind', 'size', 'allRound', 'inner', 'notes'].includes(x));
    if (extra) return fail(state, `[WELD_FIELD] weld ${k} (${joint}): no field "${extra}" (joint, kind, size, allRound, inner, notes).`);
    if (o.inner !== undefined && typeof o.inner !== 'boolean') return fail(state, `[WELD_FIELD] weld ${k} (${joint}): inner (whether the end's inner loop, a tube's bore, is welded) is true or false.`);
    if (o.kind !== undefined && o.kind !== 'fillet' && o.kind !== 'butt') return fail(state, `[WELD_FIELD] weld ${k} (${joint}): kind is fillet or butt.`);
    if (o.size !== undefined && !inRange(o.size, 0, 50, true)) return fail(state, `[WELD_FIELD] weld ${k} (${joint}): size is mm, above 0 and below 50.`);
    if (o.allRound !== undefined && typeof o.allRound !== 'boolean') return fail(state, `[WELD_FIELD] weld ${k} (${joint}): allRound is true or false.`);
    if (o.notes !== undefined && typeof o.notes !== 'string') return fail(state, `[WELD_FIELD] weld ${k} (${joint}): notes is text.`);
    good.push({ joint, ...(o.kind ? { kind: o.kind as WeldRecord['kind'] } : {}), ...(o.size !== undefined ? { size: o.size as number } : {}), ...(o.allRound !== undefined ? { allRound: o.allRound as boolean } : {}), ...(o.inner !== undefined ? { inner: o.inner as boolean } : {}), ...(typeof o.notes === 'string' && o.notes.trim() ? { notes: o.notes.trim() } : {}) });
  }
  if (new Set(good.map(r => r.joint)).size !== good.length) return fail(state, '[WELD_FIELD] two welds for one joint.');
  const welds = [...was.filter(r => !remove.includes(r.joint) && !good.some(g => g.joint === r.joint)), ...good];
  const frames = { version: 1 as const, ...state.doc.frames, ...(given.length || remove.length ? { welds } : {}) };
  if (policyEdit) {
    if (args.beadOwnership === null) delete frames.beadOwnership;
    else if (args.beadOwnership !== undefined) frames.beadOwnership = args.beadOwnership as BeadOwnership;
  }
  const doc = { ...state.doc, frames };
  // (FRk2: a record is a bead — the part built again, so the bodies and the weld list show the beads, or why not.)
  return accept(state, doc, evaluate, options, `welds: ${good.length} set${remove.length ? `, ${remove.length} removed` : ''}${policyEdit ? ', ownership policy edited' : ''}`, { set: good.map(r => r.joint), removed: remove.filter(id => was.some(r => r.joint === id)), welds: welds.length, beadOwnership: frames.beadOwnership ?? null });
}

/** The feature group's handlers, by v1 tool name (R3). */
export const FEATURE_HANDLERS: Readonly<Record<string, PartHandler>> = { list_feature_edit_fields: listFeatureEditFields, run_command: runCommandTool, add_features: addFeaturesTool, edit_feature: editFeatureTool, delete_feature: deleteFeatureTool, set_material: setMaterialTool, load_rows: loadRowsTool, set_stock: setStockTool, set_casting: setCastingTool, set_frame_stock: setFrameStockTool, set_parameters: setParametersTool, set_frame_sections: setFrameSectionsTool, set_welds: setWeldsTool };
