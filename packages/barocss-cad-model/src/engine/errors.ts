import { CadPartLimits, kernelDiagnosticOf, type KernelDiagnostic } from '@barocss/cad';

export type { KernelDiagnostic };

// Kernel refusals are precise but written for kernel authors. Map them to what a designer can act on.
export interface FriendlyError {
  title: string; hint: string; detail: string;
  /**
   * The kernel's code (R7 finding): its bracketed refusal (`RADIUS_EXCEEDS_FACE`), which `detail` then starts with, or
   * else the thrown error's own kind (`PARAMETER`, `GEOMETRY` …); absent when it gave neither. Callers tell refusals apart by it.
   */
  code?: string;
  /** The kernel feature that refused the operation, when reported. */
  feature?: string;
  /** The linked sketch whose native offset failed. */
  linkedInsetFeature?: string;
  /** Machine-actionable structured kernel diagnostic payload, when supplied by the kernel refusal. */
  diagnostic?: KernelDiagnostic;
}

// A refusal maps here by its code: the kernel or model message carries a bracketed one (`[MY_CODE] …`, via the kernel's
// refusal helpers or cad-model's `refusal()`) and the row is `{ code: 'MY_CODE', title, hint }`. `text` rows are for older
// messages without a code, and rows naming a code unbracketed (messages carry it bare), so they stay regexes. Order
// matters: the first row that matches wins.
const DRAFT_ANGLE_HELP = { title: 'Draft needs a nonzero angle below 45°',
  hint: 'Enter a nonzero angle between −45° and 45°; sign sets taper direction.' };

const rules: { code?: string | readonly string[]; text?: RegExp; title: string; hint: string }[] = [
  { text: /(?:^|: )Replace face: the reference plane is too close to perpendicular to the selected (?:wall|cap)\./,
    title: 'Reference plane is too close to perpendicular', hint: 'Pick a tilted plane with a smaller angle to the selected face.' },
  { text: /(?:^|: )Replace face: the reference plane tilt is too small for this (?:wall|cap)\./,
    title: 'Reference plane is nearly parallel', hint: 'Pick a plane with more tilt or use Offset face for a parallel plane.' },
  { text: /(?:^|: )Replace face: the replacement would reach or cross the opposite (?:wall|cap) at one (?:end|corner)\./,
    title: 'Replacement would collapse the solid', hint: 'Pick a plane that leaves space to the opposite face at every corner.' },
  { text: /(?:^|: )Replace face: the replacement would reach or cross the opposite cap on the (?:outer )?circular rim\./,
    title: 'Replacement would collapse the cylinder', hint: 'Pick a plane that leaves space to the opposite cap around the full rim.' },
  { text: /(?:^|: )Replace face: the replacement would collapse or cross a wall of the polygon section\./,
    title: 'Replacement would collapse a wall at one cap', hint: 'Pick a plane that leaves every side open at both ends of the prism.' },
  { text: /(?:^|: )Replace face: the reference plane is parallel to an adjacent wall\./,
    title: 'Reference plane is parallel to a neighboring wall', hint: 'Pick a plane that intersects both neighboring wall planes.' },
  { text: /(?:^|: )Replace face: the reference plane is parallel to a corner rail or would turn it over\./,
    title: 'Reference plane does not meet every corner', hint: 'Pick a plane with less tilt to meet all four side-wall intersections.' },
  { text: /(?:^|: )Replace face: the replacement would close or cross a side wall at one corner\./,
    title: 'Replacement would close a side wall', hint: 'Pick a plane that leaves all four side walls open at their corners.' },
  { code: 'CONNECTOR_EDIT_KEEPOUT', title: 'Connector keep-out cannot be moved',
    hint: 'The saved keep-out is missing, modified or ambiguous. Recreate the connector instead of overwriting that space.' },
  { text: /\[FACE_THREAD_SIZE\].*length .*longer than the face/,
    title: 'Thread length exceeds the selected face', hint: 'Shorten Length to fit the cylindrical face, or use 0 for the whole face. Reset restores the accepted thread.' },
  { text: /\[FACE_THREAD_SIZE\].*(?:no wider than|shaft is M)/,
    title: 'Thread nominal diameter does not fit this face', hint: 'Nominal Ø must exceed hole bore Ø or match shaft Ø.' },
  { text: /\[FACE_THREAD_SIZE\].*(?:at least a pitch|too coarse)/,
    title: 'Thread pitch does not fit the available material', hint: 'Reduce Pitch or increase the thread length. The usable length must contain at least one pitch after relief.' },
  { text: /\[FACE_THREAD_RELIEF\]/,
    title: 'Thread needs a relief groove', hint: 'Use a positive Relief groove where an external thread stops inside the face or at a shoulder.' },
  { text: /\[FACE_THREAD_NOT_CLEAR\].*wall round .* is thinner/,
    title: 'Wall around hole is too thin for this thread',
    hint: 'Use a finer Pitch or smaller Nominal Ø, or thicken the surrounding wall before threading.' },
  { text: /\[FACE_THREAD_NOT_CLEAR\].*something stands past the hole/,
    title: 'Geometry blocks the thread past the hole ends',
    hint: 'Shorten Length to stay inside the clear bore span, or clear material blocking the hole ends.' },
  { text: /\[FACE_THREAD_NOT_CLEAR\].*material stands round/,
    title: 'Not enough clearance around this shaft',
    hint: 'Reduce Pitch, shorten Length with a positive Relief groove, or clear surrounding material.' },
  { text: /\[FACE_THREAD_NOT_CLEAR\].*did not join the shaft/,
    title: 'Shaft wall is too thin for this thread',
    hint: 'Use a finer Pitch or thread a solid or thicker-walled shaft so the thread core stays attached.' },
  { code: 'DRAFT_ANGLE', ...DRAFT_ANGLE_HELP },
  { code: 'SHELL_DISCONNECTED', title: 'Shell would leave two disconnected walls',
    hint: 'Choose the openings so the two retained walls meet.' },
  { code: 'PRINT_FACE_OBSTRUCTED', title: 'Print Face cannot contact the bed',
    hint: 'Part of the group extends below that face. Pick an outer face, hide the blocker, or export independent bodies.' },
  { code: 'PRINT_FACE_CONFLICT', title: 'Print Faces conflict across grouped bodies',
    hint: 'Bodies in a grouped 3MF cannot orient different bed directions. Align Print Faces or export separate bodies.' },
  { code: 'PRINT_FACE_INVALID', title: 'Print Face could not be resolved on this body',
    hint: 'Pick a flat planar face again or reset Print Face before exporting.' },
  { text: /(?:^|: )Scale cannot preserve valid geometry for this body\./,
    title: 'Scale would lose usable geometry',
    hint: 'Increase Factor and retry (minimum depends on this body and pivot).' },
  { text: /the surface has no normal at a point \(it is degenerate there\)/,
    title: 'The surface normal is undefined',
    hint: 'Surface folds to a point. Reverse one curve and recreate; Reducing thickness does not repair the fold.' },
  { text: /loft: guide collapses the span between sections \d+ and \d+ to one point/,
    title: 'The Loft guide collapses a span',
    hint: 'Choose a guide that connects different corners, or add an intermediate section.' },
  { text: /loft: two guides require guide [12] endpoints to exactly match/,
    title: 'A guide misses a section anchor',
    hint: 'Attach Guide 1 to min-X and Guide 2 to max-X anchors (base corners or −X/+X antipodes), lower to upper.' },
  { text: /loft: two guides need both guides to match the middle (?:rectangle front corners|conic antipodes|section base corners) exactly/,
    title: 'A guide misses the middle section',
    hint: 'Midpoints (t = 0.5) must meet the middle section anchors (Guide 1 min-X, Guide 2 max-X).' },
  { text: /loft: two guides need a lower section at 0 mm and a middle section exactly halfway/,
    title: 'The Loft needs a halfway middle section',
    hint: 'Set the first section at 0 mm and the middle section halfway to the upper section.' },
  { text: /loft: two guides (?:require guide 2 to stay|guide 2 must stay) to the right/,
    title: 'The Loft guides are too close',
    hint: 'Increase the gap between Guide 1 middle X and Guide 2 middle X. Guide 2 must stay to the right of Guide 1.' },
  { text: /^\[VALUE\] Align: the resulting placement is outside the native coordinate range or cannot preserve the gap\.$/,
    title: 'Align exceeds the placement limit',
    hint: 'This placement exceeds the coordinate range or cannot keep the requested gap. Reduce Gap or reset this edit.' },
  { text: /louver footprint extends outside the selected sheet face/i,
    title: 'Louver footprint exceeds sheet face',
    hint: 'Reduce louver length, width, or count, or move Center U/V away from edges, bends, and cutouts.' },
  { text: /Place on face: .*does not fit inside the target face\./i,
    title: 'Footprint does not fit inside target face',
    hint: 'Use a smaller part, rotate Spin to match the available face area, pick a larger face, or switch Clamp to face to Off.' },
  { text: /Place on face: target face geometry is unavailable for Inside face clamping\./i,
    title: 'Target face unavailable for clamping',
    hint: 'Pick a target face again or switch Clamp to face to Off.' },
  { text: /\[BAD_REFERENCE\] Rounded rectangle inset: only one direct Extrude may consume the recipe\.$/,
    title: 'The linked inset only supports its Extrude',
    hint: 'Cancel to keep the link, or open Extrude in History → Detach inset.' },
  { text: /Extrude to face: the target must be ahead of the source in the positive extrusion direction/i,
    title: 'End face is behind the sketch', hint: 'Pick a parallel face ahead of the sketch along its extrusion direction.' },
  { text: /Offset face: the reference plane must be parallel to the selected face/i,
    title: 'Reference plane is not parallel', hint: 'Pick a parallel face on another solid.' },
  { text: /Exact paired elbow outlet offset: the offset would reach or cross the retained bend-to-outlet join/,
    title: 'Offset would remove the straight outlet', hint: 'Leave at least 0.0001 mm of straight outlet between the cap and the bend.' },
  { text: /Exact paired elbow inlet offset: the offset would reach or cross the retained inlet-to-bend join/,
    title: 'Offset would remove the straight inlet', hint: 'Leave at least 0.0001 mm of straight inlet between the cap and the bend.' },
  { text: /cylindrical wrap.*(?:height|radius)|height.*source radius/i,
    title: 'Wrap height must equal the cylinder radius',
    hint: 'Use the cylinder radius as the outward height.' },
  { text: /cylindrical wrap reference cannot be consumed|cylindrical wrap.*live evaluated provider/i,
    title: 'This wrap cannot use that operation yet',
    hint: 'Edit the wrap in its history, or open its saved model file.' },
  { text: /cylindrical wrap/i,
    title: 'This cylindrical wrap is not supported',
    hint: 'Pick the original cylinder wall and place one rectangle inside its +Y first quarter (height = radius).' },
  { code: 'PROJECT_CURVE_MISS',
    title: 'Curve projection misses the selected faces',
    hint: 'Position the sketch over the target faces, adjust the projection direction, or switch to Closest point.' },
  { code: 'PROJECT_CURVE_OFF_FACE',
    title: 'Projected curve exits the face boundary',
    hint: 'Enable Trim to face boundaries, add the adjacent face, or shrink the sketch so it stays inside the face.' },
  { code: 'PROJECT_CURVE_DIRECTION',
    title: 'Projection direction must be nonzero',
    hint: 'Enter a nonzero direction vector (for example 0, 1, 0) or leave it blank to use the sketch normal.' },
  { code: 'PROJECT_CURVE_UNSUPPORTED_FACE',
    title: 'Target face cannot be projected onto',
    hint: 'Pick a planar, cylindrical, conical, spherical, or NURBS face on a solid body.' },
  { code: ['PROJECT_CURVE_CURVE', 'PROJECT_CURVE_FACES'],
    title: 'Project curve needs curves and target faces',
    hint: 'Select a sketch (or 3D curve) and at least one face on the target body.' },
  { code: 'SURFACE_EMBOSS_MISS',
    title: 'Surface emboss profile misses the selected faces',
    hint: 'Position the sketch/text directly over the target face(s) or switch projection mode to Closest point.' },
  { code: 'SURFACE_EMBOSS_OFF_SURFACE',
    title: 'Surface emboss profile extends past the target face boundary',
    hint: 'Shrink the sketch/text or include adjacent tangent faces in the target face selection.' },
  { code: 'SURFACE_EMBOSS_SILHOUETTE',
    title: 'Projection reaches the horizon silhouette of the curved face',
    hint: 'Keep the profile well inside the visible front side of the curved face, or use Closest point projection.' },
  { code: 'SURFACE_EMBOSS_SELF_INTERSECT',
    title: 'Surface emboss geometry folds or self-intersects at high curvature',
    hint: 'Reduce the emboss/deboss depth so it stays within the surface minimum curvature radius and wall thickness.' },
  { code: 'SURFACE_EMBOSS_CREASE',
    title: 'Surface emboss cannot bridge across a sharp G0 crease',
    hint: 'Split the profile onto smooth tangent faces or use Split face mode instead of a continuous raised emboss.' },
  { code: 'SURFACE_EMBOSS_DIRECTION',
    title: 'Surface emboss projection direction is invalid',
    hint: 'Enter a nonzero 3D direction vector [dx, dy, dz].' },
  { code: 'SURFACE_EMBOSS_UNSUPPORTED_FACE',
    title: 'Surface emboss does not support facet/mesh faces',
    hint: 'Select analytic (plane, cylinder, cone, sphere, torus) or parametric (NURBS, loft, SubD) faces.' },
  { code: ['SURFACE_EMBOSS_INPUT', 'SURFACE_EMBOSS_FACES'],
    title: 'Surface emboss needs a closed sketch or text and target faces',
    hint: 'Select target face(s) and provide a valid closed profile or TTF text specification.' },
  { text: /the path bends too tightly for this profile/i,
    title: 'The path bends too tightly for this profile',
    hint: 'Reduce the profile size or increase the path bend radius so the swept walls do not fold through themselves.' },
  { code: 'CHAMFER_ANGLE_EXCEEDS_CORNER',
    title: 'The chamfer angle cannot meet the adjacent face',
    hint: 'Choose a smaller bevel angle so the chamfer intersects both faces of the corner.' },
  { text: /chamfer angle must be strictly between 0 and 90/i,
    title: 'Chamfer angle is out of range',
    hint: 'Enter an angle strictly greater than 0° and less than 90°.' },
  { code: 'SKETCH3D_INPUT',
    title: 'Invalid 3D skeleton constraint input',
    hint: 'Check each skeleton constraint’s point/segment indices, finite positive dimensions, and nonzero plane/axis vectors.' },
  { code: 'BEAD_SHARED_CONTEXT',
    title: 'The shared bead context is incomplete or unsupported',
    hint: 'Use ownership v1 with equal-length policy and keep the full joint component.' },
  { code: 'BEAD_SHARED_UNSUPPORTED',
    title: 'This shared bead geometry is not supported',
    hint: 'Only two equal-leg outer endpoint beads on one straight frame prism are supported.' },
  { text: /FRAME_SECTION_UNKNOWN/,
    title: 'A frame names a section that is not in the library',
    hint: 'Add the row back to the section library (Library panel, SECTIONS), or give the frame another section.' },
  { code: 'BEAD_KIND',
    title: 'That joint takes no fillet bead',
    hint: 'Use fillet on square-end/gusset joints, groove on mitres, and corner on flush caps.' },
  { code: 'BEAD_SEAM_NOT_PLANAR',
    title: 'The bead\'s seam is not flat',
    hint: 'A coped or envelope-trimmed end meets its member along a curve: a fillet bead there is not modelled.' },
  { code: 'BEAD_ANGLE',
    title: 'The end meets its face at an angle',
    hint: 'Fillet beads on oblique ends are not modelled yet: the seam is listed, the bead is not.' },
  { code: 'BEAD_SIZE',
    title: 'The bead does not fit',
    hint: 'Keep weld leg smaller than nearby rounds, clip ≥ leg, and fillets on flat faces.' },
  { code: 'GUSSET_PICK',
    title: 'Pick two meeting frame members for the gusset',
    hint: 'Select two straight members of the same frame that meet at a corner or T-joint.' },
  { code: 'GUSSET_FIT',
    title: 'The gusset does not fit that corner',
    hint: 'Place gusset on flat inner faces of two members (legs within members, clip smaller, off rounds).' },
  { code: 'CAP_PICK',
    title: 'Pick one frame member for the end cap',
    hint: 'Select a single frame member with a square open end.' },
  { code: 'CAP_END',
    title: 'The end cap does not fit that end',
    hint: 'A cap sits on a square end (not a mitre, butt, cope or trim); a plug (inset) needs a section with one bore.' },
  { code: 'CONNECTOR_ROW_UNKNOWN',
    title: 'An opening names a connector row that is not in your connector rows',
    hint: 'Load the row back (Library panel, CONNECTORS), or give the opening another row. None is built in.' },
  { code: 'CONNECTOR_PLACEMENT',
    title: 'The connector opening does not fit on that face',
    hint: 'Cut it into a flat face, with all of its section on the face and its depth inside the panel.' },
  { code: 'CONNECTOR_FIT',
    title: 'The connector\'s body does not fit its opening',
    hint: 'Body section must fit completely inside the panel opening.' },
  { code: 'SECTION_TABLE_MISS',
    title: 'A section table has no such size',
    hint: 'Pick a size the table lists, or add the size to your table.' },
  { code: 'SECTION_TABLE',
    title: 'The section table is refused',
    hint: 'Provide all required dimensions, a source or estimate flag, and a valid section.' },
  { code: 'DRIVE_ROW_UNKNOWN',
    title: 'A drive element names a row that is not in your drive rows',
    hint: 'Load the row back (Library panel, DRIVES), or give the feature another row. None is built in.' },
  { code: 'DRIVE_WHEELS',
    title: 'The belt or chain cannot run on those wheels',
    hint: 'Pick two sprockets (or two pulleys) made for the same chain or belt row, standing in one plane.' },
  { code: 'TOOTH_FORM',
    title: 'The teeth or grooves do not fit',
    hint: 'Keep sprocket tips between flank bounds and pulley grooves spaced above the bore.' },
  { code: 'UNSUPPORTED_TOOTH_FORM',
    title: 'That tooth form is not supported',
    hint: 'Only the pivot-clearance form, derived here, is built: other standards\' forms were not read.' },
  { code: 'BELT_GEOMETRY',
    title: 'The wheels are too close for a belt',
    hint: 'Move the wheels apart: their pitch circles overlap, or the band is thicker than a wheel is round.' },
  { code: 'CAM_UNDERCUT',
    title: 'The cam cannot make its follower follow the motion',
    hint: 'Use a larger base circle, smaller roller, longer angle, or cycloidal/3-4-5/trapezoid motion.' },
  { code: 'COILS_OVERLAP',
    title: 'The spring\'s coils would overlap',
    hint: 'Increase pitch or free length so adjacent coils clear the wire diameter.' },
  { code: 'ORING_ROW_UNKNOWN',
    title: 'A gland names an O-ring row that is not in your O-ring rows',
    hint: 'Load the row back (Library panel, O-RINGS), or give the gland another ring. None is built in.' },
  { code: 'GLAND_DIMENSIONS',
    title: 'The O-ring gland does not work',
    hint: 'Keep gland shallower than ring section, groove fill < 100%, and clear of walls.' },
  { code: 'BEARING_ROW_UNKNOWN',
    title: 'A bearing names a row that is not in your bearing rows',
    hint: 'Load the row back (Library panel, BEARINGS), or give the bearing another row. None is built in.' },
  { code: 'SEAT_ABUTMENT',
    title: 'The bearing does not sit right on its shoulder',
    hint: 'Keep shoulder within da min–max, fillet ≤ ra max, and seat ≥ bearing width.' },
  { code: 'SEAT_FIT',
    title: 'The bearing\'s seat does not match it',
    hint: 'Model the seat at the bearing\'s bore (the housing at its outside), on its axis; a class needs a row in your fit tables.' },
  { code: 'FIT_TABLE_MISS',
    title: 'A fit class has no row in your fit tables',
    hint: 'Load a fit table (Library → FITS) covering this class and face size.' },
  { code: 'FIT_PAIR',
    title: 'The fit does not hold',
    hint: 'Align faces coaxially with matching nominal size, or choose another fit.' },
  { code: ['FIT_FACE', 'FIT_TABLE'],
    title: 'A fit class does not suit its face',
    hint: 'A hole\'s face takes a capital-letter class (H7), a shaft\'s a small one (g6), and the face must be a cylinder.' },
  { code: 'LEG_OVERLAP',
    title: 'The spring\'s hooks or legs run into its wire',
    hint: 'Adjust loop length, radius, or hook type so wire turns clear each other.' },
  { code: 'PLATES_DO_NOT_MATE',
    title: 'Plate A edge does not face Plate B mating face',
    hint: 'Pick the straight edge of Plate A facing Plate B’s selected planar face within the tab height.' },
  { code: ['TABS_DO_NOT_FIT', 'TABS_OVERLAP'],
    title: 'Tabs do not fit along the selected edge',
    hint: 'Reduce tab length, count, pitch, or edge offset so all tabs fit cleanly with gaps between them.' },
  { code: 'SLOTS_OVERLAP',
    title: 'Clearance-expanded slots touch or overlap along the joint',
    hint: 'Reduce tab length, reduce clearance, or increase pitch to leave a positive web between adjacent slots.' },
  { code: ['SLOT_OUTSIDE_FACE', 'SLOT_TOO_DEEP', 'TAB_EXCEEDS_SLOT'],
    title: 'Mating slot does not fit inside Plate B',
    hint: 'Keep every expanded slot strictly inside Plate B’s face, with blind slotDepth between tab height and plate thickness.' },
  { code: ['PLATES_DO_NOT_INTERSECT', 'PLATES_PARALLEL', 'AMBIGUOUS_INTERSECTION', 'CLEARANCE_TOO_LARGE'],
    title: 'Finger joint requires two cleanly crossing plates',
    hint: 'Place two non-parallel plates intersecting along a single seam wider than the kerf clearance.' },
  { code: ['CORNER_NOT_CONCAVE', 'DOGBONE_DOES_NOT_FIT'],
    title: 'Dogbone relief requires concave pocket corners and a valid bit size',
    hint: 'Select internal concave pocket edges or faces and use a positive router bit diameter smaller than the wall span.' },
  { code: ['JOINERY_IN_PIECES', 'JOINERY_NON_PLANAR'],
    title: 'Joinery operation could not produce a single valid planar plate',
    hint: 'Ensure joinery faces/edges are planar and cuts do not split a plate into separate bodies.' },
  { code: 'UNSUPPORTED_SPRING_KIND',
    title: 'This kind of spring is not supported yet',
    hint: 'Only round-wire cylindrical compression, extension, and torsion springs (≤ 1 dead coil/end) are supported.' },
  { code: 'CELL_GRID_INPUT',
    title: 'Invalid Cell Grid input',
    hint: 'Check target body, face name, mode (raised or cut), and cellShape (diamond, hex, square, circle).' },
  { code: 'CELL_GRID_FACES',
    title: 'Target face for Cell Grid was not found',
    hint: 'Pick one existing planar, cylindrical, or smooth curved face on a solid body.' },
  { code: 'CELL_GRID_UNSUPPORTED_FACE',
    title: 'This face does not support that Cell Grid configuration',
    hint: 'Pick a smooth planar, cylindrical, or non-polar NURBS face (through cuts on hollow sleeves).' },
  { code: 'CELL_GRID_PARAMETER',
    title: 'Cell Grid parameters are invalid or collapse the cell profile',
    hint: 'Use positive pitch/cellSize/wallWidth, positive depth (or through), margin >= 0, and draft in [0, 45)°.' },
  { code: 'CELL_GRID_BOUNDS',
    title: 'No complete cell fits inside the target face or margin',
    hint: 'Reduce pitch, cellSize, or margin, or widen bounds so at least one complete closed cell fits.' },
  { code: 'CELL_GRID_CELL_LIMIT',
    title: 'Cell Grid exceeds the maximum cell count (1,000)',
    hint: 'Increase pitch, increase cellSize/wallWidth, or narrow the region bounds so at most 1,000 cells are generated.' },
  { code: 'CELL_GRID_GEOMETRY',
    title: 'Cell Grid geometry could not form a valid watertight solid',
    hint: 'Check opposing through-cut exit clearance, surface curvature vs offset depth, or reduce draft/depth.' },
  { text: /misses the target/i,
    title: 'The hole misses the body',
    hint: 'Move the centre onto the body (a hole may run off an edge as a notch, but it must cut something).' },
  { text: /^(?:n\d+: )?Chamfer intermediate edge .+ is unavailable at this distance\.$/,
    title: 'The Chamfer distance could not finish these edges',
    hint: 'Reduce Distance or return to the last distance that gave a preview.' },
  { text: /no edge named/i,
    title: 'The selected edge no longer exists',
    hint: 'An earlier edit changed the shape around it. Select the edge again and re-apply the feature.' },
  { text: /too large for walls|RADIUS_EXCEEDS_FACE/i,
    title: 'The chamfer or fillet is too large',
    hint: 'It must fit on both faces meeting at the edge, all along it (where a face narrows, there). Use a smaller size.' },
  { text: /CONTACT_LEAVES_FACE/i,
    title: 'The fillet runs off its faces',
    hint: 'At this radius the round would roll onto the next face. Use a smaller radius, or round that edge first.' },
  { text: /Path cut pattern: (?:use exactly one objectId reference|draw or select an open polyline)/i,
    title: 'Select a path curve first',
    hint: 'Draw an open polyline or planar quadratic curve, then choose it in Path.' },
  { code: 'EQUATION_CURVE_ACCURACY',
    title: 'Equation curve exceeds accuracy tolerance',
    hint: 'Increase Samples (up to 64) or narrow the domain range so the spline tracks the formula within tolerance.' },
  { text: /\[APPROX_TOLERANCE_NOT_MET\] (?:The sampled fit error|The rotation-minimizing frame|Fitted open sweep|The closed Sweep)/i,
    title: 'The Sweep fit exceeds its tolerance',
    hint: 'Try a shorter or smoother rail.' },
  { text: /OPEN_SWEEP_CLEARANCE/i,
    title: 'The Sweep section needs more clearance',
    hint: 'Use a smaller section, a gentler bend, or more separation between turns.' },
  { text: /SWEEP_SECTION_LAW/i,
    title: 'The Sweep section cannot use this twist or scale',
    hint: 'Use a fitted closed cubic rail, a midpoint twist between −180° and 180°, and a positive midpoint scale.' },
  { text: /SWEEP_FIXED_FRAME/i,
    title: 'The fixed direction cannot orient the section on this rail',
    hint: 'Enter a nonzero direction that stays away from the rail tangent, or choose Automatic.' },
  { text: /SWEEP_BINORMAL/i,
    title: 'Binormal cannot orient the section on this rail',
    hint: 'Use a fitted closed cubic rail with nonzero curvature throughout, or choose Automatic.' },
  { text: /SWEEP_FRENET/i,
    title: 'Frenet cannot orient the section on this rail',
    hint: 'Use a fitted closed cubic rail with nonzero curvature throughout, or choose Automatic.' },
  { text: /SWEEP_GUIDE/i,
    title: 'The Sweep guide cannot orient the section',
    hint: 'Use a closed cubic guide with matching knots and a direction away from the rail tangent throughout.' },
  { text: /SWEEP_SELF_INTERSECTS/i,
    title: 'The Sweep crosses its own section',
    hint: 'Use a smaller section or a gentler bend.' },
  { text: /\[OPEN_SWEEP_RAIL\] Fitted closed sweep/i,
    title: 'This rail cannot form a fitted closed Sweep',
    hint: 'Use a common-weight cubic loop with matching velocity and acceleration at every span join and at the seam.' },
  { text: /OPEN_SWEEP_RAIL/i,
    title: 'This rail cannot form a fitted Sweep',
    hint: 'Use an open, smooth nonplanar degree 3–5 NURBS rail (≤ 20 spans) with clamped knot multiplicity.' },
  { text: /\[OPEN_SWEEP_PROFILE\] Fitted closed sweep/i,
    title: 'This section cannot form a fitted closed Sweep',
    hint: 'Use one square with straight sides and no holes.' },
  { text: /OPEN_SWEEP_PROFILE/i,
    title: 'This section cannot form a fitted Sweep',
    hint: 'Use one simple closed loop (square or up to 8 lines and circular arcs) with no holes.' },
  { text: /OPEN_SWEEP_BREP/i,
    title: 'The fitted Sweep could not close the solid',
    hint: 'Try a shorter or smoother rail.' },
  { text: /APPROX_TOLERANCE_NOT_MET/i,
    title: 'This fillet can’t be made accurately enough',
    hint: 'Its surface could not be fitted to the faces within tolerance. Try a different radius, or simplify the faces it joins.' },
  { text: /RADIUS_EXCEEDS_CURVATURE/i,
    title: 'The fillet is larger than the curve it sits in',
    hint: 'A fillet inside a curved face must be smaller than that face’s radius. Use a smaller radius.' },
  { text: /must lie above/i,
    title: 'Loft sections must climb',
    hint: 'Place each section higher than the one before it.' },
  { text: /The exact line-and-arc sweep path must meet with a common forward tangent/,
    title: 'The line and arc are not tangent',
    hint: 'Join the line to an arc that starts in the same direction.' },
  { text: /The exact arc-and-line sweep path must meet with a common forward tangent/,
    title: 'The arc and line are not tangent',
    hint: 'Join the end of the arc to a straight segment in the same direction.' },
  { text: /The exact line-arc-line-arc-line sweep path must meet with a common forward tangent/,
    title: 'All four Sweep joins must be tangent',
    hint: 'Align the direction of travel between each bend and straight segment.' },
  { text: /Exact line-arc-line-arc-line sweep cannot certify separation/,
    title: 'The Sweep ends and bends are too close to verify',
    hint: 'Increase the straight spacing between the bends or reduce the section width.' },
  { text: /Exact line-arc-line-arc-line sweep needs a straight lead, two opposite-turn coplanar circular arcs/,
    title: 'The path is outside the five-span Sweep range',
    hint: 'Use two coplanar bends that turn in opposite directions, with straight spans at both ends and between the bends.' },
  { text: /Exact line-arc-line-arc-line sweep needs an outlet straight segment at least 0\.0001 mm long/,
    title: 'The straight outlet is too short',
    hint: 'Use an outlet straight span at least 0.0001 mm long.' },
  { text: /The exact line-arc-line-arc sweep path must meet with a common forward tangent/,
    title: 'All three Sweep joins must be tangent',
    hint: 'Align the direction of travel where each straight span meets a bend.' },
  { text: /Exact line-arc-line-arc sweep cannot certify separation of the inlet and second bend/,
    title: 'The inlet and second bend are too close to verify',
    hint: 'Increase the straight spacing between the bends or reduce the section width.' },
  { text: /Exact line-arc-line-arc(?:-line)? sweep needs two bend-aligned rectangular passages/,
    title: 'This Sweep needs two rectangular passages',
    hint: 'Use a bend-aligned outer rectangle and two rectangular openings centered across its radial width.' },
  { text: /Exact line-arc-line-arc sweep needs a straight lead followed by two coplanar circular arcs/,
    title: 'The path is outside the four-span Sweep range',
    hint: 'Join a straight lead to two coplanar bends, with a straight span between the bends.' },
  { text: /Exact line-arc-line-arc(?:-line)? sweep needs a leading straight segment at least 0\.0001 mm long/,
    title: 'The straight lead is too short',
    hint: 'Use a leading straight span at least 0.0001 mm long.' },
  { text: /The exact (?:line-arc-line|arc-line-arc) sweep path must meet with a common forward tangent/,
    title: 'Both Sweep joins must be tangent',
    hint: 'Align the straight and curved spans in the direction of travel at both joins.' },
  { text: /The exact two-arc sweep path must meet with a common forward tangent/,
    title: 'The two arcs are not tangent',
    hint: 'Align the arc tangents in the direction of travel at their shared point.' },
  { text: /Exact perpendicular line-arc-arc sweep needs one straight inlet with the common forward tangent/,
    title: 'The Sweep inlet is not tangent',
    hint: 'Align the straight inlet with the first arc at its start, in the direction of travel.' },
  { text: /Exact perpendicular line-arc-arc sweep needs an inlet at least 0\.0001 mm long/,
    title: 'The Sweep inlet is too short',
    hint: 'Use a straight inlet at least 0.0001 mm long.' },
  { text: /Exact perpendicular line-arc-arc(?:-line)? sweep cannot certify separation of the inlet and second bend/,
    title: 'The inlet and second bend are too close to verify',
    hint: 'Increase the bend radius or reduce the section diameter.' },
  { text: /Exact perpendicular line-arc-arc-line sweep cannot certify separation of its inlet and outlet/,
    title: 'The Sweep ends are too close to verify',
    hint: 'Increase the bend radius or reduce the section diameter.' },
  { text: /Exact perpendicular arc-arc-line sweep needs one straight outlet with the common forward tangent/,
    title: 'The Sweep outlet is not tangent',
    hint: 'Align the straight outlet with the second arc at its exit, in the direction of travel.' },
  { text: /Exact perpendicular arc-arc-line sweep needs an outlet at least 0\.0001 mm long/,
    title: 'The Sweep outlet is too short',
    hint: 'Use a straight outlet at least 0.0001 mm long.' },
  { text: /Exact two-arc sweep needs two coplanar circular arcs/,
    title: 'The arc planes are outside the exact Sweep range',
    hint: 'Use two coplanar tangent arcs, or perpendicular quarter-arcs with a disk/annulus.' },
  { text: /Exact two-arc sweep needs one circular outer section or one bend-aligned rectangular section/,
    title: 'The two-arc Sweep needs a circle or an aligned rectangle',
    hint: 'Use a circle/annulus, or align the rectangle and centered opening with the bend axis.' },
  { text: /Exact (?:two-arc|line-arc-line|line-and-arc|arc-and-line|closed-circle|closed racetrack|perpendicular line-arc-arc(?:-line)?) sweep needs the bore concentric with the outer circle/,
    title: 'The bore must share the outer circle’s centre',
    hint: 'Move the circular hole to the centre of the outer section.' },
  { text: /Exact (?:two-arc|line-arc-line|line-and-arc|arc-and-line|closed-circle|closed racetrack|perpendicular arc-arc-line|perpendicular line-arc-arc(?:-line)?) sweep needs strictly positive wall clearance around the bore/,
    title: 'The bore reaches the outer circle',
    hint: 'Reduce the bore radius to leave wall material around it.' },
  { text: /Exact (?:line-and-arc|line-arc-line|arc-and-line) sweep needs one circular disk or one bend-aligned rectangular section/,
    title: 'This Sweep needs a circle or an aligned rectangle',
    hint: 'Use a circle/annulus, or align rectangle axes and centered opening with the bend.' },
  { text: /Exact (?:line-arc-line|line-and-arc|arc-and-line|closed-circle|closed racetrack) sweep accepts at most one circular hole/,
    title: 'This circular Sweep accepts one bore',
    hint: 'Use at most one circular hole centered on the outer circle.' },
  { text: /Exact (?:closed-circle|closed racetrack|line-and-arc|line-arc-line|arc-line-arc|line-arc-line-arc(?:-line)?|two-arc|arc-and-line) rectangular sweep needs two axis-aligned rectangular cavities/,
    title: 'Both openings must be rectangular',
    hint: 'Align the sides of both openings with the outer rectangle.' },
  { text: /Exact (?:closed-circle|closed racetrack|line-and-arc|line-arc-line|arc-line-arc|line-arc-line-arc(?:-line)?|two-arc|arc-and-line) rectangular sweep needs both cavities centered on the radial axis/,
    title: 'Center both openings across the radial width',
    hint: 'Keep both openings centered across the section width along the bend radius.' },
  { text: /Exact (?:closed-circle|closed racetrack|line-and-arc|line-arc-line|arc-line-arc|line-arc-line-arc(?:-line)?|two-arc|arc-and-line) rectangular sweep needs strictly positive cover around each cavity/,
    title: 'An opening leaves insufficient outer wall clearance',
    hint: 'Leave material between each opening and all sides of the outer rectangle.' },
  { text: /Exact (?:closed-circle trapezoidal|(?:closed-circle|closed racetrack|line-and-arc|line-arc-line|arc-line-arc|line-arc-line-arc(?:-line)?|two-arc|arc-and-line) rectangular) sweep needs strictly positive axial web clearance between the cavities/,
    title: 'The openings leave insufficient axial web clearance',
    hint: 'Separate the two openings along the bend axis and leave material between them.' },
  { text: /Exact (?:line-and-arc|line-arc-line|arc-line-arc|line-arc-line-arc(?:-line)?|two-arc|arc-and-line) rectangular sweep needs strictly positive cover and axial web clearance between its apertures/,
    title: 'The openings leave insufficient wall clearance',
    hint: 'Leave material between the openings and around each opening.' },
  { text: /Exact rectangular duct sweep needs one centered rectangular opening/,
    title: 'This Sweep needs a centered rectangular opening',
    hint: 'Center one rectangular opening with its sides parallel to the outer rectangle.' },
  { text: /Exact rectangular duct sweep needs strictly positive wall clearance/,
    title: 'The opening leaves insufficient wall clearance',
    hint: 'Reduce the opening to leave material on all four sides.' },
  { text: /Exact rectangular (?:elbow|duct|two-arc|arc-line-arc|line-arc-line-arc(?:-line)?|arc-and-line|closed racetrack) sweep needs the rectangle's original axes aligned/,
    title: 'The rectangle axes must align with the bend',
    hint: 'Set one rectangle axis along the bend radius and the other perpendicular to the bend plane.' },
  { text: /Exact rectangular (?:elbow|duct|two-arc|arc-line-arc|line-arc-line-arc(?:-line)?|arc-and-line|closed racetrack) sweep needs radial half-width smaller than (?:the path radius|both path radii)/,
    title: 'The rectangle reaches the bend axis',
    hint: 'Reduce the rectangle in the radial direction or increase the path radius.' },
  { text: /The exact closed-circle sweep path must close with a common forward tangent/,
    title: 'The Sweep path does not close smoothly',
    hint: 'Choose one circle made from four connected quarter arcs.' },
  { text: /Exact closed racetrack sweep needs two equal parallel lines and two equal planar semicircles/,
    title: 'The racetrack path does not close smoothly',
    hint: 'Connect two equal parallel lines with two equal semicircles on the same plane.' },
  { text: /Exact closed racetrack sweep needs a circular disk(?: or annulus|, concentric annulus, or (?:filled )?bend-aligned rectangle)/,
    title: 'The racetrack Sweep needs a supported section',
    hint: 'Use a disk, concentric annulus, or bend-aligned rectangle (with optional centered hole).' },
  { text: /Exact closed racetrack sweep needs strictly positive radial clearance/,
    title: 'The circular section reaches the bend axis',
    hint: 'Make the section radius smaller than the bend radius.' },
  { text: /Exact closed-circle sweep needs a disk, an aligned rectangle, a straight triangle, a radial trapezoid, or an aligned chamfered rectangle/,
    title: 'The closed-circle Sweep needs a supported section',
    hint: 'Use a bend-aligned disk, rectangle, triangle, trapezoid, or chamfered rectangle.' },
  { text: /Exact closed-circle chamfered rectangular sweep needs strictly positive radial clearance/,
    title: 'The chamfered section reaches the bend axis',
    hint: 'Reduce the section in the radial direction or increase the path radius.' },
  { text: /Exact closed-circle chamfered rectangular sweep accepts one axis-aligned rectangular cavity/,
    title: 'The chamfered Sweep supports one rectangular cavity',
    hint: 'Use a filled section or one cavity aligned with the sketch axes.' },
  { text: /Exact closed-circle chamfered rectangular sweep needs strictly positive wall clearance around the opening/,
    title: 'The cavity reaches a chamfered section wall',
    hint: 'Reduce or move the cavity to leave material at every wall.' },
  { text: /Exact closed-circle triangular sweep accepts one axis-aligned rectangular cavity/,
    title: 'The triangular Sweep supports one rectangular cavity',
    hint: 'Use a filled section or one cavity aligned with the sketch axes.' },
  { text: /Exact closed-circle triangular sweep needs strictly positive wall clearance around the opening/,
    title: 'The cavity reaches a triangle wall',
    hint: 'Reduce or move the cavity to leave material at every wall.' },
  { text: /Exact closed-circle triangular sweep needs the sketch axes aligned/,
    title: 'The triangle axes must align with the bend',
    hint: 'Set one sketch axis along the bend radius and the other perpendicular to the bend plane.' },
  { text: /Exact closed-circle triangular sweep needs strictly positive radial clearance/,
    title: 'The triangle reaches the bend axis',
    hint: 'Reduce the triangle in the radial direction or increase the path radius.' },
  { text: /Exact closed-circle trapezoidal sweep accepts one or two axis-aligned rectangular cavities/,
    title: 'The trapezoidal Sweep supports up to two rectangular cavities',
    hint: 'Align the cavity sides with the sketch axes and separate the cavities along the bend axis.' },
  { text: /Exact closed-circle trapezoidal sweep needs strictly positive wall clearance around the opening/,
    title: 'The cavity reaches a trapezoid wall',
    hint: 'Reduce or move the cavity to leave material at every wall.' },
  { text: /Exact closed-circle trapezoidal sweep needs the sketch axes aligned/,
    title: 'The trapezoid axes must align with the bend',
    hint: 'Set the two parallel sides along the bend radius.' },
  { text: /Exact closed-circle trapezoidal sweep needs strictly positive radial clearance/,
    title: 'The trapezoid reaches the bend axis',
    hint: 'Reduce the trapezoid in the radial direction or increase the path radius.' },
  { text: /Exact closed-circle rectangular sweep needs the rectangle's original axes aligned/,
    title: 'The rectangle axes must align with the bend',
    hint: 'Set one rectangle axis along the bend radius and the other perpendicular to the bend plane.' },
  { text: /Exact closed-circle rectangular sweep needs radial half-width smaller than the path radius/,
    title: 'The rectangle reaches the bend axis',
    hint: 'Reduce the rectangle in the radial direction or increase the path radius.' },
  { text: /Exact closed-circle sweep needs one full circular path/,
    title: 'This closed Sweep needs a circle',
    hint: 'Draw a circle in a sketch and choose Make curves.' },
  { text: /Exact (?:line-and-arc|line-arc-line|arc-line-arc|two-arc) sweep needs one circular disk section without holes/,
    title: 'This Sweep needs a circular disk',
    hint: 'Choose one filled circle without holes.' },
  { text: /Exact line-and-arc sweep needs a straight segment followed by one circular arc/,
    title: 'Path is outside the exact line-and-arc range',
    hint: 'Join a straight line to one tangent circular arc from 30° to 120°.' },
  { text: /Exact arc-and-line sweep needs one circular arc from 30° to 120° followed by one straight segment/,
    title: 'Path is outside the exact arc-and-line range',
    hint: 'Join one circular arc from 30° to 120° to a tangent straight segment.' },
  { text: /Exact arc-and-line sweep needs a straight segment at least 0\.0001 mm long/,
    title: 'The straight exit is too short',
    hint: 'Use a straight segment at least 0.0001 mm long.' },
  { text: /Exact line-arc-line sweep needs a straight segment, one circular arc/,
    title: 'Path is outside the line–arc–line Sweep range',
    hint: 'Join a straight line, one circular arc from 30° to 120°, and a second straight line.' },
  { text: /Exact line-arc-line sweep needs both straight segments at least 0\.0001 mm long/,
    title: 'A straight segment is too short',
    hint: 'Use a line at least 0.0001 mm long at each end.' },
  { text: /Exact arc-line-arc sweep needs two coplanar circular arcs/,
    title: 'Path is outside the arc–line–arc Sweep range',
    hint: 'Separate two coplanar circular bends from 30° to 120° with one tangent straight span.' },
  { text: /Exact arc-line-arc sweep needs one circular outer section or one bend-aligned rectangular section/,
    title: 'The arc–line–arc Sweep needs a circle or an aligned rectangle',
    hint: 'Use a circle/annulus, or align rectangle axes and centered opening with the bend.' },
  { text: /Exact (?:arc-line-arc|line-arc-line|line-and-arc|arc-and-line|closed-circle) sweep needs a hole radius of at least 0\.01 mm/,
    title: 'The bore radius is too small',
    hint: 'Use a bore radius of at least 0.01 mm.' },
  { text: /Exact (?:arc-line-arc|line-arc-line-arc(?:-line)?) sweep needs a straight segment at least 0\.0001 mm long/,
    title: 'The straight span between bends is too short',
    hint: 'Use a straight span at least 0.0001 mm long.' },
  { text: /Exact sweep needs one open circular arc/,
    title: 'Path is outside the exact Sweep range',
    hint: 'Choose one circular arc from 30° to 120°.' },
  { text: /Exact straight sweep needs one open straight segment/,
    title: 'Path is outside the straight Sweep range',
    hint: 'Choose one straight line.' },
  { text: /Exact straight sweep needs a path at least 0\.0001 mm long/,
    title: 'The straight Sweep path is too short',
    hint: 'Choose a line at least 0.0001 mm long.' },
  { text: /The exact circular-arc sweep profile must stay clear of the bend axis/,
    title: 'The profile reaches the bend axis',
    hint: 'Use a larger path radius or reduce the profile toward the axis.' },
  { text: /Exact (straight|circular-arc) sweep needs one outer profile without separate regions/,
    title: 'The sketch has separate regions',
    hint: 'Choose a sketch with one outer outline.' },
  { text: /Exact (straight|circular-arc|two-arc|arc-line-arc) sweep accepts at most one circular hole/,
    title: 'The sketch has unsupported holes',
    hint: 'Use one circular hole or choose a sketch without holes.' },
  { text: /The exact (straight|circular-arc) sweep hole must lie strictly inside the outer profile/,
    title: 'The hole is too close to the outer outline',
    hint: 'Move the hole or reduce its diameter to leave clearance.' },
  { text: /Exact (?:(?:line-arc-line|closed-circle|arc-and-line) )?sweep needs a path radius larger than the profile radius|Exact (?:two-arc|arc-line-arc) sweep needs both path radii larger than the profile radius/,
    title: 'The arc bends too tightly for this profile',
    hint: 'Choose a larger arc radius or reduce the sketch diameter.' },
  { text: /(?:reaches|crosses or touches) the bend's axis/i,
    title: 'The bend is too tight for this section',
    hint: 'Increase bend radius so the profile does not cross or touch the bend axis.' },
  { text: /shell works on bodies extruded|extruded from one section|a full turn yet/i,
    title: 'Shell can’t hollow this body yet',
    hint: 'Shell extruded, revolved, or piped bodies before joining freeform/curved bodies.' },
  { text: /is not a plane|trimmed by a curve other than|not a line or an arc/i,
    title: 'Shell can’t hollow this body yet',
    hint: 'Shell supports flat/cylindrical bodies; shell before adding loft or blend faces.' },
  { text: /a step between sections/i,
    title: 'Open the top, the bottom or a side',
    hint: 'The face you picked is a step between two sections. Open the body’s top, bottom or a side wall instead.' },
  { text: /borders an open face/i,
    title: 'Round the opening after the shell',
    hint: 'An edge of the face you open is rounded or chamfered. Shell first, then finish the opening’s edges.' },
  { text: /an edge made by an earlier finish/i,
    title: 'Shell before this finish',
    hint: 'A finish here rounds an edge that an earlier fillet or chamfer made. Move the shell before it.' },
  { code: ['SHELL_NOT_CLOSED', 'SHELL_WALL_UNION'],
    title: 'Shell could not form a closed wall',
    hint: 'Try a smaller Wall. If Shell still fails, inspect the kernel detail for the affected boundary.' },
  { text: /leaves no hollow at .+; use a wall less than /i,
    title: 'The wall is too thick',
    hint: 'Reduce Wall to keep the selected face open.' },
  { text: /leaves no hollow/i,
    title: 'The wall is too thick',
    hint: 'Use a thinner wall: it must leave room inside the body.' },
  { text: /only straight walls can be left open/i,
    title: 'Only flat sides can be opened',
    hint: 'Pick the top, the bottom or flat sides as the faces to remove.' },
  { text: /meet tangentially/i,
    title: 'There is no corner here',
    hint: 'The two faces at this edge already meet smoothly. Pick an edge where two faces meet at an angle.' },
  { text: /inside corner of their face/i,
    title: 'These edges meet at an inside corner',
    hint: 'Chamfer inside-corner edges separately, or pick outside corners.' },
  { text: /a chamfer of .* does not fit inside a circle/i,
    title: 'The chamfer is as large as the circle',
    hint: 'Use a Distance smaller than the circle’s radius.' },
  { text: /full round|does not fit inside a circle/i,
    title: 'The fillet is as large as the circle',
    hint: 'Use a radius a little smaller than the circle’s radius.' },
  { text: /VERTEX_BLEND_UNSUPPORTED|meets another finished edge at its end/i,
    title: 'These fillets meet at a corner',
    hint: 'At most 3 filleted edges can meet at a corner; split extra edges into a second Fillet.' },
  { text: /end square on a face|its end meets a curved face|its end meets more than one face/i,
    title: 'The fillet can’t end here yet',
    hint: 'Extend the body past the edge end, or pick an edge ending cleanly on one face.' },
  { text: /its chain branches/i,
    title: 'The edge branches',
    hint: 'The edges joined to this one split into more than one path. Fillet the edges one path at a time.' },
  { text: /NOT_ANALYTIC_PAIR|between two planes only|where a plane meets a cylinder only|between planes and cylinders|stand square on the plane|corners between two straight walls|chamfers along/i,
    title: 'This edge can’t be finished yet',
    hint: 'Fillet straight, circular, or 2-face edges; Chamfer flat-face or circular-to-flat edges.' },
  { text: /branch points|touch tangentially/i,
    title: 'These round features only graze each other',
    hint: 'Offset one cylinder so they clearly intersect or stay separated (avoid tangent touch).' },
  { text: /need(s)? an upright/i,
    title: 'This needs an upright body',
    hint: 'Fillets work on bodies built along Z. Turn the body back, or fillet before rotating it about X or Y.' },
  { text: /multiples of 90/i,
    title: 'Patterns about X and Y step by quarter turns',
    hint: 'Use 90°/180°/270° steps about X or Y, or any angle about Z.' },
  { text: /does not cross the target/i,
    title: 'The split plane misses the body',
    hint: 'Choose a position between the body’s minimum and maximum along that axis.' },
  { text: /crosses itself/i,
    title: 'The outline crosses itself',
    hint: 'Move a point or bend an arc the other way so the outline does not overlap itself.' },
  { text: /not on one circle|full circle|radius .* is below|encloses no area|is degenerate/i,
    title: 'This outline isn’t a valid profile',
    hint: 'Each arc needs a radius of at least half its chord, points must not repeat, and the outline must enclose an area.' },
  { text: /must be positive|must not be zero|below max/i,
    title: 'Sizes must be greater than zero',
    hint: 'Every width, depth, height and radius needs a positive value.' },
  { text: /within ±10000|at most 10000/i,
    title: 'The value is out of range',
    hint: 'Lengths are limited to ±10000 mm.' },
  { code: 'FINISH_EDGES_LIMIT', title: 'Too many edges in one finish',
    hint: `A fillet or chamfer takes up to ${CadPartLimits.edges} edges at once. Split the edges between two fillets (or two chamfers).` },
  { text: /edges must list/i,
    title: 'This chamfer has no edges',
    hint: 'Select the edges again and re-apply it (files saved before edges had names keep the chamfer without its selection).' },
  { text: /touches the axis|crosses the axis|meets the axis|lies on the axis/i,
    title: 'The profile can’t turn about this axis',
    hint: 'Keep the profile on one side of the axis (it may run along the axis, not cross or poke it).' },
  { text: /draft closes/i,
    title: 'The draft is too steep for this height',
    hint: 'Use a smaller draft angle or a lower distance, so the walls do not meet before the top.' },
  { text: /the neutral plane [xyz] = .* must be (?:at or above|at or below) the face/i,
    title: 'The neutral plane is outside the allowed range',
    hint: 'Use Body end or move the fixed coordinate to the side opposite the pull.' },
  { text: /a draft takes side faces square to the pull/i,
    title: 'The pull must run along the selected face',
    hint: 'Choose a pull axis parallel to the selected face.' },
  { text: /angleDegrees must be in/i,
    title: 'The angle must be between 1° and 360°',
    hint: 'Enter an angle greater than 0°; 360° makes a full turn.' },
  { text: /do not overlap in 3D|have no 3D overlap/i,
    title: 'The two bodies do not overlap',
    hint: 'Intersect keeps only shared 3D volume. Move the bodies so they overlap before running Intersect.' },
  { text: /result's boundary touches itself/i,
    title: 'The cut leaves a zero-thickness tangent wall',
    hint: 'A curved face grazes another at zero thickness. Offset one body slightly (±1–2 mm) to clear or cut through.' },
  // The curved-face Boolean only suspects a touch: two crossing rings fail the same way.
  { text: /analytic Boolean: the result is not a manifold solid/i,
    title: 'These bodies could not be joined into one solid',
    hint: 'Overlap the bodies clearly or keep them apart; avoid edge/point-only contact.' },
  { text: /not a manifold solid|touch along an edge or at a vertex/i,
    title: 'The bodies only touch along an edge or a point',
    hint: 'Overlap the bodies (or keep them apart) so the result is a proper solid.' },
];

/** A bracketed refusal code in a kernel message: `[RADIUS_EXCEEDS_FACE]`. */
const CODE = /\[([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\]/g, FIRST_CODE = /\[([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\]/;
function matches(rule: (typeof rules)[number], codes: ReadonlySet<string>, message: string): boolean {
  const c = rule.code;
  if (c !== undefined && (typeof c === 'string' ? codes.has(c) : c.some(x => codes.has(x)))) return true;
  return rule.text !== undefined && rule.text.test(message);
}
const isSafeNonNegativeIndex = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;

const isSafePositiveInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/**
 * Primary structured dispatch over `KernelDiagnostic` payloads emitted by `@barocss/cad`.
 * Returns `{ title, hint }` without inspecting English error prose, or `null` when a code is not handled here.
 */
function friendlyFromDiagnostic(diagnostic: KernelDiagnostic): { title: string; hint: string } | null {
  switch (diagnostic.diagnosticCode) {
    case 'BUTT_ON_OPEN_SIDE': {
      const ctx = diagnostic.context;
      const point = ctx?.pointIndex, member = ctx?.memberIndex, through = ctx?.throughMemberIndex;
      const location = isSafeNonNegativeIndex(point) && isSafeNonNegativeIndex(member) && isSafeNonNegativeIndex(through)
        ? `At Point ${point + 1}, member ${member + 1} meets member ${through + 1}. ` : '';
      return {
        title: 'Butt joint would leave a gap',
        hint: `${location}Member end misses through-member material. Try T-joints → Cope or adjust section.`,
      };
    }
    case 'PROFILE_RELIEF_OUTSIDE_CAP':
      return {
        title: 'Text relief extends outside the selected face',
        hint: "Adjust Baseline X/Y or Em size so all text fits inside the face.",
      };
    case 'DRAFT_ANGLE_RANGE':
      return DRAFT_ANGLE_HELP;
    case 'DRAFT_ANNULAR_ANGLE_RANGE':
      return {
        title: 'Tube Draft angle is out of range',
        hint: 'Use an angle greater than −45° and less than 45°. Use 0° to keep straight walls.',
      };
    case 'DRAFT_CYLINDER_AXIS_CROSSING':
      return {
        title: 'Draft reaches the cylinder axis',
        hint: 'Reduce Angle or move the neutral plane so both caps keep a positive radius.',
      };
    case 'DRAFT_BORE_AXIS_CROSSING':
      return {
        title: 'Draft reaches the bore axis',
        hint: 'Reduce Angle or move the neutral plane to keep the bore open.',
      };
    case 'DRAFT_BORE_OUTER_CROSSING':
      return {
        title: 'Draft reaches the outer tube wall',
        hint: 'Reduce Angle or move the neutral plane to keep material around the bore.',
      };
    case 'DRAFT_OUTER_BORE_CROSSING':
      return {
        title: 'Draft reaches the retained bore',
        hint: 'Reduce Angle or move the neutral plane to keep material around the bore.',
      };
    case 'DRAFT_ANNULAR_WALLS_CROSSING':
      return {
        title: 'Drafted tube walls meet',
        hint: 'Reduce Angle or move the neutral plane to keep material between the walls.',
      };
    case 'DRAFT_INVALID_CHAIN_TRANSITION':
      return {
        title: 'Draft tangent chain is incomplete or non-tangent',
        hint: 'Select every G1-tangent face in the chain and keep smooth transitions between curved walls.',
      };
    case 'DRAFT_TOPOLOGY_CHANGE':
      return {
        title: 'Draft collapses or conflicts at a corner',
        hint: 'Reduce Angle or move the neutral plane so adjacent walls and vertices stay separated.',
      };
    case 'DRAFT_CAP_SELECTED':
      return {
        title: 'The pull must run along the selected face',
        hint: 'Select side faces square to the pull direction, leaving end caps unselected.',
      };
    case 'DRAFT_NON_SQUARE_PULL':
      return {
        title: 'The pull must run along the selected face',
        hint: 'Choose a pull axis parallel to the selected face.',
      };
    case 'DRAFT_NEUTRAL_RANGE':
      return {
        title: 'The neutral plane is outside the allowed range',
        hint: 'Use Body end or pick a neutral plane within the original caps along the Pull direction.',
      };
    case 'DRAFT_RANGE_OVERFLOW':
      return {
        title: 'The value is out of range',
        hint: 'Reduce Angle or lengths so all coordinates remain within ±10000 mm.',
      };
    case 'SHELL_BOX_NO_CAVITY':
      return {
        title: 'Wall thicknesses leave no cavity',
        hint: 'Reduce the thickness of one or more walls.',
      };
    case 'SHELL_FLOOR_NO_CAVITY':
      return {
        title: 'The Shell floor is too thick',
        hint: 'Reduce Floor thickness to leave room below the opening.',
      };
    case 'SHELL_CEILING_NO_CAVITY':
      return {
        title: 'The Shell ceiling is too thick',
        hint: 'Reduce Ceiling thickness to leave room above the opening.',
      };
    case 'SHELL_CAPS_NO_CAVITY':
      return {
        title: 'The Shell floor and ceiling leave no cavity',
        hint: 'Reduce Floor thickness or Ceiling thickness.',
      };
    case 'SHELL_CYLINDER_NO_CAVITY':
      return {
        title: 'The Shell wall leaves no cylindrical cavity',
        hint: 'Reduce Wall to leave a supported cavity radius.',
      };
    case 'SHELL_L_NO_CAVITY':
      return {
        title: 'The Shell walls leave no supported L cavity',
        hint: 'Choose a Wall thickness that leaves both arms open.',
      };
    case 'SHELL_JOIN_WALL_LIMIT':
      return {
        title: 'The wall is too thick',
        hint: diagnostic.limit !== undefined && Number.isFinite(diagnostic.limit) && diagnostic.limit > 0
          ? `Enter Wall less than ${diagnostic.limit} mm to keep the cavity open inside the L shape.`
          : 'Use a thinner wall: it must leave room inside the body.',
      };
    case 'SHELL_OPENING_WALL_LIMIT':
      return {
        title: 'The wall is too thick',
        hint: diagnostic.limit !== undefined && Number.isFinite(diagnostic.limit) && diagnostic.limit > 0
          && (diagnostic.measured === undefined || diagnostic.measured >= diagnostic.limit)
          ? `Enter Wall less than ${diagnostic.limit} mm to keep the selected face open.`
          : 'Reduce Wall to keep the selected face open.',
      };
    case 'SHELL_NO_HOLLOW':
      return {
        title: 'The wall is too thick',
        hint: 'Use a thinner wall: it must leave room inside the body.',
      };
    case 'SHELL_FACE_KIND': {
      const face = diagnostic.entityIds?.[0];
      if (!face || /\s/.test(face)) return null;
      return {
        title: 'Shell does not support this face',
        hint: `Shell cannot offset face ${face} here (not a Wall thickness error). Cancel and Shell before finishing features.`,
      };
    }
    case 'SHELL_REGIONS_SHARP': {
      const location = diagnostic.location ? diagnostic.location.join(', ') : undefined;
      return {
        title: 'Shell cannot cross this sharp edge',
        hint: location ? `Two smooth regions meet at a sharp edge near ${location} mm. Shell does not support this junction.`
          : 'Two smooth regions meet at a sharp edge. Shell does not support this junction.',
      };
    }
    case 'SHELL_DISCONNECTED':
      return {
        title: 'Shell would leave two disconnected walls',
        hint: 'Choose the openings so the two retained walls meet.',
      };
    case 'SHELL_NOT_CLOSED':
    case 'SHELL_WALL_UNION':
      return {
        title: 'Shell could not form a closed wall',
        hint: 'Try a smaller Wall. If Shell still fails, inspect the kernel detail for the affected boundary.',
      };
    case 'SEW_INDETERMINATE_CORNER':
      return {
        title: 'Sew cannot resolve a corner at this tolerance',
        hint: 'Corner gap is too close to the weld limit. Check source edges or pick a tolerance with clear margin.',
      };
    case 'SEW_UNMATCHED_EDGES': {
      const ctx = diagnostic.context;
      const count = typeof ctx?.unmatchedEdgeCount === 'number' ? ctx.unmatchedEdgeCount : diagnostic.measured;
      const indices = Array.isArray(ctx?.surfaceIndices) ? ctx.surfaceIndices : undefined;
      if (!isSafePositiveInt(count) || !indices?.length || !indices.every(isSafePositiveInt)) return null;
      return {
        title: 'Sew leaves unmatched edges',
        hint: `${count} ${count === 1 ? 'edge' : 'edges'} unmatched on ${indices.length === 1 ? 'surface' : 'surfaces'} ${indices.join(', ')}. Check gap and tolerance.`,
      };
    }
    case 'FILLET_BUDGET_EXCEEDED':
      return {
        title: 'Fillet exceeded the time limit',
        hint: 'Reduce the radius, select fewer edges, or finish interacting edge chains in separate features.',
      };
    case 'FINISH_EDGES_LIMIT':
      return {
        title: 'Too many edges in one finish',
        hint: `A fillet or chamfer takes up to ${CadPartLimits.edges} edges at once. Split the edges between two fillets (or two chamfers).`,
      };
    case 'RADIUS_EXCEEDS_FACE':
      return {
        title: 'The chamfer or fillet is too large',
        hint: 'It must fit on both faces meeting at the edge, all along it (where a face narrows, there). Use a smaller size.',
      };
    case 'RADIUS_EXCEEDS_CURVATURE':
      return {
        title: 'The fillet is larger than the curve it sits in',
        hint: 'A fillet inside a curved face must be smaller than that face’s radius. Use a smaller radius.',
      };
    case 'CONTACT_LEAVES_FACE':
      return {
        title: 'The fillet runs off its faces',
        hint: 'At this radius the round would roll onto the next face. Use a smaller radius, or round that edge first.',
      };
    case 'OFFSET_FOLDS': {
      const limit = diagnostic.limit;
      const limitText = limit !== undefined && Number.isFinite(limit) && limit > 0
        ? ` Keep thickness below ${+limit.toPrecision(3)} mm.`
        : '';
      return {
        title: 'The wall thickness folds across a tight curve',
        hint: `A curved face bends tighter than this offset thickness.${limitText || ' Reduce Wall thickness so the inner surface does not fold.'}`,
      };
    }
    case 'EQUATION_CURVE_ACCURACY': {
      const measured = diagnostic.measured;
      const limit = diagnostic.limit;
      const measureNote = measured !== undefined && limit !== undefined
        && Number.isFinite(measured) && Number.isFinite(limit)
        ? ` (measured ${measured.toPrecision(3)} mm > ${limit.toPrecision(3)} mm limit)`
        : '';
      return {
        title: 'Equation curve exceeds accuracy tolerance',
        hint: diagnostic.recoveryHint ?? `Increase Samples (up to 64) or narrow the domain range so the spline follows the formula within tolerance${measureNote}.`,
      };
    }
    case 'VERTEX_BLEND_UNSUPPORTED':
      return {
        title: 'These fillets meet at a corner',
        hint: diagnostic.recoveryHint ?? 'At most 3 filleted edges can meet at a corner; split extra edges into a second Fillet.',
      };
    default:
      return null;
  }
}

/**
 * Deprecated prose fallback for callers that supply only an unstructured message string without `details.diagnostic`.
 * Prefer emitting a typed `KernelDiagnostic` at the kernel refusal site instead of adding new regexes here.
 */
function friendlyLegacyProseFallback(detail: string, code: string | undefined, codes: ReadonlySet<string>): { title: string; hint: string } | null {
  if (code === 'BUTT_ON_OPEN_SIDE') {
    const match = /^\[BUTT_ON_OPEN_SIDE\] point (0|[1-9]\d*): member (0|[1-9]\d*) meets member (0|[1-9]\d*): its end spans /.exec(detail);
    const indices = match?.slice(1).map(Number);
    const location = indices?.every(index => Number.isSafeInteger(index) && index < Number.MAX_SAFE_INTEGER)
      ? `At Point ${indices[0] + 1}, member ${indices[1] + 1} meets member ${indices[2] + 1}. ` : '';
    return {
      title: 'Butt joint would leave a gap',
      hint: `${location}Member end misses through-member material. Try T-joints → Cope or adjust section.`,
    };
  }
  const bossPattern = /^(?:\[VALUE\] )?Joined boss pattern: (.+)$/.exec(detail);
  if (bossPattern) return { title: 'Joined boss pattern not changed', hint: bossPattern[1] };
  const faceEnd = /^(?:\[(?:VALUE|BAD_REFERENCE)\] )?Extrude to face: (.+)$/.exec(detail);
  if (faceEnd) {
    const reason = faceEnd[1];
    if (/normal must oppose/i.test(reason)) {
      return {
        title: 'Target face faces the wrong way',
        hint: 'Pick a parallel planar face whose outward normal faces back toward the sketch, or flip the sketch plane.',
      };
    }
    if (/ahead of the source/i.test(reason)) {
      return {
        title: 'Target face is behind the sketch',
        hint: 'Pick a planar face located ahead of the sketch along its positive extrusion normal.',
      };
    }
    if (/contain the entire projected|strictly contain/i.test(reason)) {
      return {
        title: 'Profile extends past the target face',
        hint: 'The target face must cover the entire projected sketch footprint (clear of holes). Resize or pick a larger face.',
      };
    }
    if (/native plane parallel/i.test(reason)) {
      return {
        title: 'Target face is not parallel to the sketch',
        hint: 'Pick a flat planar face parallel to the sketch plane.',
      };
    }
    return {
      title: 'Extrude to face cannot use this target',
      hint: reason.charAt(0).toUpperCase() + reason.slice(1),
    };
  }
  if (code === 'GEOMETRY' && /^path feature pattern source cells must stay disjoint from the newer cuts? and every other cell$/.test(detail))
    return { title: 'Path cut pattern copies touch or overlap',
      hint: 'Choose a path or spacing that keeps each copy clear of the newer cuts and the other copies.' };
  if (code === 'GEOMETRY' && (detail === 'profile relief component leaves the selected cap or target material'
    || detail === 'profile relief exact containment leaves the selected cap or target material'))
    return { title: 'Text relief extends outside the selected face',
      hint: "Adjust Baseline X/Y or Em size so all text fits inside the face." };
  if (code === 'INPUT' && detail === 'angle must be a number of degrees, not 0, below 45 in size')
    return DRAFT_ANGLE_HELP;
  if (code === 'INPUT' && detail === 'angle must be in (0, 360]')
    return { title: 'Revolve angle must be between 0° and 360°', hint: 'Enter an Angle greater than 0° and at most 360°.' };
  if (code === 'INPUT' && /^path\[\d+\]\.angle must be in \(0, 180\]$/.test(detail))
    return { title: 'Bend angle must be between 0° and 180°', hint: 'Enter a Bend angle greater than 0° and at most 180°.' };
  if (code === 'INPUT' && /^(revolve|sweep|extrude) requires a closed sketch loop/i.test(detail))
    return { title: 'Profile sketch must be closed', hint: 'Close the sketch loop to build a solid, or use Thin extrude for open chains and curves.' };
  if (code === 'INPUT' && detail === 'Annular Extrude Draft must be below 45 degrees in size.')
    return { title: 'Tube Draft angle is out of range',
      hint: 'Use an angle greater than −45° and less than 45°. Use 0° to keep straight walls.' };
  if (code === 'GEOMETRY' && detail.replace(/^B-rep: /, '') === 'circular wall draft: the draft reaches or crosses the cylinder axis')
    return { title: 'Draft reaches the cylinder axis',
      hint: 'Reduce Angle or move the neutral plane so both caps keep a positive radius.' };
  if (code === 'GEOMETRY' && /^(?:B-rep: )?annular (?:bore|walls) draft: the draft reaches or crosses the bore axis$/.test(detail))
    return { title: 'Draft reaches the bore axis', hint: 'Reduce Angle or move the neutral plane to keep the bore open.' };
  if (code === 'GEOMETRY' && detail.replace(/^B-rep: /, '') === 'annular bore draft: the draft reaches or crosses the outer tube wall')
    return { title: 'Draft reaches the outer tube wall', hint: 'Reduce Angle or move the neutral plane to keep material around the bore.' };
  if (code === 'GEOMETRY' && detail.replace(/^B-rep: /, '') === 'annular outer draft: the draft reaches or crosses the retained bore')
    return { title: 'Draft reaches the retained bore', hint: 'Reduce Angle or move the neutral plane to keep material around the bore.' };
  if (code === 'GEOMETRY' && detail.replace(/^B-rep: /, '') === 'annular walls draft: the drafted inner and outer walls reach or cross each other')
    return { title: 'Drafted tube walls meet', hint: 'Reduce Angle or move the neutral plane to keep material between the walls.' };
  if (code === 'PARAMETER' && detail === 'The wall thicknesses leave no cavity in this box.')
    return { title: 'Wall thicknesses leave no cavity', hint: 'Reduce the thickness of one or more walls.' };
  if (code === 'PARAMETER' && detail === 'The Shell floor thickness leaves no cavity height.')
    return { title: 'The Shell floor is too thick', hint: 'Reduce Floor thickness to leave room below the opening.' };
  if (code === 'PARAMETER' && detail === 'The Shell ceiling thickness leaves no cavity height.')
    return { title: 'The Shell ceiling is too thick', hint: 'Reduce Ceiling thickness to leave room above the opening.' };
  if (code === 'PARAMETER' && detail === 'The Shell floor and ceiling thicknesses leave no supported cavity height.')
    return { title: 'The Shell floor and ceiling leave no cavity', hint: 'Reduce Floor thickness or Ceiling thickness.' };
  if (code === 'PARAMETER' && detail === 'The Shell wall thickness leaves no supported cylindrical cavity.')
    return { title: 'The Shell wall leaves no cylindrical cavity', hint: 'Reduce Wall to leave a supported cavity radius.' };
  if (code === 'PARAMETER' && detail === 'The Shell side thickness leaves no supported L cavity.')
    return { title: 'The Shell walls leave no supported L cavity', hint: 'Choose a Wall thickness that leaves both arms open.' };
  const shellCornerLimit = code === 'PARAMETER' ? /^Shell join wall thickness must be less than (\d+(?:\.\d+)?(?:e[+-]?\d+)?) mm to keep both L arms and the closed height\.$/i.exec(detail) : null;
  if (shellCornerLimit && Number.isFinite(Number(shellCornerLimit[1])) && Number(shellCornerLimit[1]) > 0)
    return { title: 'The wall is too thick', hint: `Enter Wall less than ${shellCornerLimit[1]} mm to keep the cavity open inside the L shape.` };
  const shellLimit = code === 'PARAMETER' ? /^a wall of (\d+(?:\.\d+)?(?:e[+-]?\d+)?) mm leaves no hollow at ([^\r\n;]+); use a wall less than (\d+(?:\.\d+)?(?:e[+-]?\d+)?) mm$/i.exec(detail) : null;
  if (shellLimit && [shellLimit[1], shellLimit[3]].every(value => Number.isFinite(Number(value)) && Number(value) > 0)
    && Number(shellLimit[1]) >= Number(shellLimit[3]))
    return { title: 'The wall is too thick', hint: `Enter Wall less than ${shellLimit[3]} mm to keep the selected face open.` };
  const shellFace = code === 'SHELL_FACE_KIND' ? /^\[SHELL_FACE_KIND\] (?:shell: )?face (\S+) is not an untrimmed patch, a plane or a cylinder beside a sharp edge: shelling it is not supported yet$/.exec(detail) : null;
  if (shellFace?.[0] === detail)
    return {
      title: 'Shell does not support this face',
      hint: `Shell cannot offset face ${shellFace[1]} here (not a Wall thickness error). Cancel and Shell before finishing features.`,
    };
  const unmatched = /^the surfaces do not close: (\d+ edges?) meet no other surface \((surfaces? [\d, ]+)\)$/.exec(detail);
  if (unmatched)
    return { title: 'Sew leaves unmatched edges', hint: `${unmatched[1]} could not be matched on ${unmatched[2]} in the listed source order. Check the gap and the tolerance.` };
  if (codes.has('OFFSET_FOLDS') || code === 'OFFSET_FOLDS') {
    const radiusMatch = /\bradius\s+(\d+(?:\.\d+)?)\s*mm\b/i.exec(detail);
    const radiusNote = radiusMatch
      ? ` (minimum curve radius ${radiusMatch[1]} mm). Reduce Wall thickness below ${radiusMatch[1]} mm.`
      : '. Reduce Wall thickness so the offset surface does not fold.';
    return {
      title: 'The wall thickness folds across a tight curve',
      hint: `A curved face bends tighter than this wall thickness${radiusNote}`,
    };
  }
  if (codes.has('SHELL_REGIONS_SHARP')) {
    const location = /\(at ((?:-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)(?:, -?\d+(?:\.\d+)?(?:e[+-]?\d+)?){2})\): shelling there is not supported yet/i.exec(detail)?.[1];
    return {
      title: 'Shell cannot cross this sharp edge',
      hint: location ? `Two smooth regions meet at a sharp edge near ${location} mm. Shell does not support this junction.`
        : 'Two smooth regions meet at a sharp edge. Shell does not support this junction.',
    };
  }
  return null;
}

/**
 * A kernel refusal as a designer can act on it; `kind`, the thrown error's own code, kept when the message has no
 * bracketed one. Dispatches on structured `details` (`KernelDiagnostic`) first, falling back to legacy rules/regexes
 * only when no structured diagnostic matches. `detail` starts with the bracketed code when there is one.
 */
export function friendly(message: string, kind?: string, details?: Record<string, unknown>): FriendlyError {
  const raw = typeof message === 'string' ? message : '';
  let detail = raw.replace(/^n\d+:\s*/, '').trim();
  const codes = new Set<string>();
  for (const m of raw.matchAll(CODE)) codes.add(m[1]);
  const bracketed = FIRST_CODE.exec(detail)?.[1], code = bracketed ?? kind;
  if (bracketed && !detail.startsWith(`[${bracketed}]`)) detail = `[${bracketed}] ${detail.replace(`[${bracketed}] `, '').replace(`[${bracketed}]`, '').trim()}`;
  const diagnostic = kernelDiagnosticOf(details);
  const extra = { ...(code ? { code } : {}), ...(diagnostic ? { diagnostic } : {}) };
  const resolved = (title: string, hint: string): FriendlyError => {
    const safeDetail = detail && detail !== 'undefined'
      ? detail
      : code
        ? `[${code}] ${title}.`
        : `${title}.`;
    return { title, hint, detail: safeDetail, ...extra };
  };
  if (diagnostic) {
    const structured = friendlyFromDiagnostic(diagnostic);
    if (structured) return resolved(structured.title, structured.hint);
  }
  const legacy = friendlyLegacyProseFallback(detail, code, codes);
  if (legacy) return resolved(legacy.title, legacy.hint);
  for (const rule of rules) if (matches(rule, codes, raw)) return resolved(rule.title, rule.hint);
  return resolved('The kernel could not build this', 'Undo the last change, or adjust the values and try again.');
}
/** What was thrown, as friendly(): its message, its code, and any structured `details` diagnostic. */
export function friendlyCause(cause: unknown): FriendlyError {
  if (!(cause instanceof Error)) return friendly(String(cause));
  const { code, feature, details } = cause as Error & { code?: unknown; feature?: unknown; details?: Record<string, unknown> };
  const error = friendly(cause.message, typeof code === 'string' ? code : undefined, details);
  if (code === 'BAD_REFERENCE' && details?.field === 'insetMM' && typeof details.linkedInsetFeature === 'string')
    error.linkedInsetFeature = details.linkedInsetFeature;
  return typeof feature === 'string' && feature ? { ...error, feature } : error;
}
