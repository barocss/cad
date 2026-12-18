// Chat command catalog and selection/value documentation metadata.
import { commands } from '../../app/commands';

import { MECHANICAL_COMMAND_DOCS } from './featureCommandDocsMechanical';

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
  ...MECHANICAL_COMMAND_DOCS,
};
