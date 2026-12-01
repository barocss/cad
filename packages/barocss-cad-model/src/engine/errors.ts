import { kernelDiagnosticOf, type KernelDiagnostic } from '@barocss/cad';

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
  hint: 'Enter a finite angle greater than −45° and less than 45°, excluding 0°. Use a positive or negative angle to choose the taper direction.' };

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
    title: 'Thread nominal diameter does not fit this face', hint: 'For a hole, Nominal Ø must exceed the bore diameter. An external thread must match its shaft diameter. Change the nominal size or reset this edit.' },
  { text: /\[FACE_THREAD_SIZE\].*(?:at least a pitch|too coarse)/,
    title: 'Thread pitch does not fit the available material', hint: 'Reduce Pitch or increase the thread length. The usable length must contain at least one pitch after relief.' },
  { text: /\[FACE_THREAD_RELIEF\]/,
    title: 'Thread needs a relief groove', hint: 'Use a positive Relief groove where an external thread stops inside the face or at a shoulder.' },
  { code: 'DRAFT_ANGLE', ...DRAFT_ANGLE_HELP },
  { code: 'SHELL_DISCONNECTED', title: 'Shell would leave two disconnected walls',
    hint: 'Choose the openings so the two retained walls meet.' },
  { text: /(?:^|: )Scale cannot preserve valid geometry for this body\./,
    title: 'Scale would lose usable geometry',
    hint: 'Increase Factor and try again. The usable factor depends on this body and pivot; there is no single minimum for every part.' },
  { text: /the surface has no normal at a point \(it is degenerate there\)/,
    title: 'The surface normal is undefined',
    hint: 'This surface is degenerate at a point, so it cannot be thickened there. For a folded Ruled surface, align the source curves with Reverse and create a new surface. Reducing thickness does not repair the fold.' },
  { text: /loft: guide collapses the span between sections \d+ and \d+ to one point/,
    title: 'The Loft guide collapses a span',
    hint: 'Choose a guide that connects different corners, or add an intermediate section.' },
  { text: /loft: two guides require guide [12] endpoints to exactly match/,
    title: 'A guide misses a section corner',
    hint: 'Use the minimum X corner for the first guide and the maximum X corner for the second guide, both at minimum Y. Each guide must start on the lower section and end on the upper section.' },
  { text: /loft: two guides need both guides to match the middle rectangle front corners exactly/,
    title: 'A guide misses the middle rectangle',
    hint: 'At parameter 1/2, both guides must meet the minimum-Y corners of the middle rectangle. Use minimum X for Guide 1 and maximum X for Guide 2.' },
  { text: /loft: two guides need a lower section at 0 mm and a middle section exactly halfway/,
    title: 'The Loft needs a halfway middle section',
    hint: 'Set the first section at 0 mm and the middle section halfway to the upper section.' },
  { text: /loft: two guides (?:require guide 2 to stay|guide 2 must stay) to the right/,
    title: 'The Loft guides are too close',
    hint: 'Increase the gap between Guide 1 middle X and Guide 2 middle X. Guide 2 must stay to the right of Guide 1.' },
  { text: /^\[VALUE\] Align: the resulting placement is outside the native coordinate range or cannot preserve the gap\.$/,
    title: 'Align exceeds the placement limit',
    hint: 'This placement exceeds the coordinate range or cannot keep the requested gap. Reduce Gap or reset this edit.' },
  { text: /\[BAD_REFERENCE\] Rounded rectangle inset: only one direct Extrude may consume the recipe\.$/,
    title: 'The linked inset only supports its Extrude',
    hint: 'Keep the link by canceling this operation. To use the inset as a regular sketch, open Extrude in History and choose Detach inset. This removes the link to the source sketch.' },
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
    hint: 'Select the original cylinder wall. Use one rectangle in its +Y half and first native quarter. Keep the rectangle clear of its edges and use the radius as its height.' },
  { code: 'BEAD_SHARED_CONTEXT',
    title: 'The shared bead context is incomplete or unsupported',
    hint: 'Use ownership version 1 and policy equal-length. Keep the complete joint component; do not remove a failed peer to build a full bead.' },
  { code: 'BEAD_SHARED_UNSUPPORTED',
    title: 'This shared bead geometry is not supported',
    hint: 'Version 1 supports two equal-leg outer endpoint beads sharing one straight prism in the same frame. The refused component has no modelled bead material.' },
  { text: /FRAME_SECTION_UNKNOWN/,
    title: 'A frame names a section that is not in the library',
    hint: 'Add the row back to the section library (Library panel, SECTIONS), or give the frame another section.' },
  { code: 'BEAD_KIND',
    title: 'That joint takes no fillet bead',
    hint: 'A fillet bead sits where a member\'s square end lands on another member\'s flat face, or along a gusset; a mitre takes a groove weld and a flush cap a corner weld (their seams only).' },
  { code: 'BEAD_SEAM_NOT_PLANAR',
    title: 'The bead\'s seam is not flat',
    hint: 'A coped or envelope-trimmed end meets its member along a curve: a fillet bead there is not modelled.' },
  { code: 'BEAD_ANGLE',
    title: 'The end meets its face at an angle',
    hint: 'Fillet beads on oblique ends are not modelled yet: the seam is listed, the bead is not.' },
  { code: 'BEAD_SIZE',
    title: 'The bead does not fit',
    hint: 'Make the leg smaller than the concave rounds and the bore\'s rounds, the gusset\'s clip at least the leg, and keep the fillets on the members\' flat faces.' },
  { code: 'GUSSET_FIT',
    title: 'The gusset does not fit that corner',
    hint: 'A gusset sits in the corner of two members on their flat inner faces: name the two members where more meet, keep its legs on the members and its clip under them, and keep it off round tubes and round corners.' },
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
    hint: 'The body overlaps the panel: its section must lie inside the opening\'s (a square-cornered body sticks out of a stadium\'s round ends).' },
  { code: 'SECTION_TABLE_MISS',
    title: 'A section table has no such size',
    hint: 'Pick a size the table lists, or add the size to your table.' },
  { code: 'SECTION_TABLE',
    title: 'The section table is refused',
    hint: 'Each size needs every dimension of its kind, a source or the estimate flag (its own or the table\'s), and a section that builds.' },
  { code: 'DRIVE_ROW_UNKNOWN',
    title: 'A drive element names a row that is not in your drive rows',
    hint: 'Load the row back (Library panel, DRIVES), or give the feature another row. None is built in.' },
  { code: 'DRIVE_WHEELS',
    title: 'The belt or chain cannot run on those wheels',
    hint: 'Pick two sprockets (or two pulleys) made for the same chain or belt row, standing in one plane.' },
  { code: 'TOOTH_FORM',
    title: 'The teeth or grooves do not fit',
    hint: 'A sprocket\'s tip must lie between where its flanks leave the seats and where they meet; a pulley\'s grooves must leave lands between them and stay above the bore.' },
  { code: 'UNSUPPORTED_TOOTH_FORM',
    title: 'That tooth form is not supported',
    hint: 'Only the pivot-clearance form, derived here, is built: other standards\' forms were not read.' },
  { code: 'BELT_GEOMETRY',
    title: 'The wheels are too close for a belt',
    hint: 'Move the wheels apart: their pitch circles overlap, or the band is thicker than a wheel is round.' },
  { code: 'CAM_UNDERCUT',
    title: 'The cam cannot make its follower follow the motion',
    hint: 'A larger base circle, a smaller roller or a longer rise or return angle; uniform motion steps the velocity at its ends (a corner no follower traces): use cycloidal, 3-4-5 or modified trapezoid.' },
  { code: 'COILS_OVERLAP',
    title: 'The spring\'s coils would overlap',
    hint: 'Raise the pitch (or the free length): neighbouring turns are a wire diameter apart only at the solid pitch, a hair above the wire diameter.' },
  { code: 'ORING_ROW_UNKNOWN',
    title: 'A gland names an O-ring row that is not in your O-ring rows',
    hint: 'Load the row back (Library panel, O-RINGS), or give the gland another ring. None is built in.' },
  { code: 'GLAND_DIMENSIONS',
    title: 'The O-ring gland does not work',
    hint: 'The ring must be squeezed (the gland shallower than its section), fit its groove (fill under 100 %), and the groove stay on its face without cutting through the wall.' },
  { code: 'BEARING_ROW_UNKNOWN',
    title: 'A bearing names a row that is not in your bearing rows',
    hint: 'Load the row back (Library panel, BEARINGS), or give the bearing another row. None is built in.' },
  { code: 'SEAT_ABUTMENT',
    title: 'The bearing does not sit right on its shoulder',
    hint: 'Its shoulder must lie within the row\'s da min … da max, its fillet within ra max, and its seat at least the bearing\'s width.' },
  { code: 'SEAT_FIT',
    title: 'The bearing\'s seat does not match it',
    hint: 'Model the seat at the bearing\'s bore (the housing at its outside), on its axis; a class needs a row in your fit tables.' },
  { code: 'FIT_TABLE_MISS',
    title: 'A fit class has no row in your fit tables',
    hint: 'Load a fit table (Library panel, FITS) with a row for that class whose range holds the face\'s size. None is built in, and limits are never computed.' },
  { code: 'FIT_PAIR',
    title: 'The fit does not hold',
    hint: 'The pair\'s faces are not coaxial enough, not one nominal size, or do not overlap: at its maximum material the shaft runs into the hole. Line them up, or declare another fit.' },
  { code: ['FIT_FACE', 'FIT_TABLE'],
    title: 'A fit class does not suit its face',
    hint: 'A hole\'s face takes a capital-letter class (H7), a shaft\'s a small one (g6), and the face must be a cylinder.' },
  { code: 'LEG_OVERLAP',
    title: 'The spring\'s hooks or legs run into its wire',
    hint: 'Shorten the loop, open its radius or the bend, or change the hook type: each part of the wire must stay a wire diameter from the rest.' },
  { code: 'UNSUPPORTED_SPRING_KIND',
    title: 'This kind of spring is not supported yet',
    hint: 'Compression, extension and torsion springs of round wire on a cylindrical coil are supported (at most one dead coil each end).' },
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
    hint: 'Use an open, nonplanar cubic rail with continuous, nonzero velocity. With positive nonuniform weights, use a clamped rail with one interior knot, or at most five entries counting repeats across two interior knots, or at most six across three. Each knot admits up to three entries.' },
  { text: /\[OPEN_SWEEP_PROFILE\] Fitted closed sweep/i,
    title: 'This section cannot form a fitted closed Sweep',
    hint: 'Use one square with straight sides and no holes.' },
  { text: /OPEN_SWEEP_PROFILE/i,
    title: 'This section cannot form a fitted Sweep',
    hint: 'Use a square or a convex outline with straight lines and arcs that split into quarter turns and an optional short span with an exact tangent intersection. Use one closed loop without holes.' },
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
    hint: 'Use two coplanar tangent arcs, or two tangent quarter arcs in perpendicular planes with a circular disk or a concentric annulus.' },
  { text: /Exact two-arc sweep needs one circular outer section or one bend-aligned rectangular section/,
    title: 'The two-arc Sweep needs a circle or an aligned rectangle',
    hint: 'Use a circle with an optional concentric bore, or align one rectangle axis with the bend radius and center any rectangular opening.' },
  { text: /Exact (?:two-arc|line-arc-line|line-and-arc|arc-and-line|closed-circle|closed racetrack|perpendicular line-arc-arc(?:-line)?) sweep needs the bore concentric with the outer circle/,
    title: 'The bore must share the outer circle’s centre',
    hint: 'Move the circular hole to the centre of the outer section.' },
  { text: /Exact (?:two-arc|line-arc-line|line-and-arc|arc-and-line|closed-circle|closed racetrack|perpendicular arc-arc-line|perpendicular line-arc-arc(?:-line)?) sweep needs strictly positive wall clearance around the bore/,
    title: 'The bore reaches the outer circle',
    hint: 'Reduce the bore radius to leave wall material around it.' },
  { text: /Exact (?:line-and-arc|line-arc-line|arc-and-line) sweep needs one circular disk or one bend-aligned rectangular section/,
    title: 'This Sweep needs a circle or an aligned rectangle',
    hint: 'Use a circle with an optional concentric bore, or align the rectangle axes with the bend and center any rectangular opening.' },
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
    hint: 'Choose a filled circle, a circle with one concentric bore, or a bend-aligned rectangle with an optional centered rectangular opening.' },
  { text: /Exact closed racetrack sweep needs strictly positive radial clearance/,
    title: 'The circular section reaches the bend axis',
    hint: 'Make the section radius smaller than the bend radius.' },
  { text: /Exact closed-circle sweep needs a disk, an aligned rectangle, a straight triangle, a radial trapezoid, or an aligned chamfered rectangle/,
    title: 'The closed-circle Sweep needs a supported section',
    hint: 'Choose a disk, aligned rectangle, straight triangle, radial trapezoid, or a rectangle with four equal chamfers. Align the sketch axes to the bend. A triangle, radial trapezoid, or chamfered rectangle can have a rectangular cavity.' },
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
    hint: 'Use a circle with an optional concentric bore, or align the rectangle axes with the bend and center any rectangular opening.' },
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
    hint: 'Increase the bend radius so the section does not cross the axis. Contact at profile vertices may be supported; contact between vertices is not.' },
  { text: /shell works on bodies extruded|extruded from one section|a full turn yet/i,
    title: 'Shell can’t hollow this body yet',
    hint: 'Shell a body made by extrudes, a full revolve or a pipe (rounded or chamfered, moved, turned, mirrored or scaled) before joining curved bodies to it; then add the rest.' },
  { text: /is not a plane|trimmed by a curve other than|not a line or an arc/i,
    title: 'Shell can’t hollow this body yet',
    hint: 'Shell works on bodies of flat and cylindrical faces (and on extrudes, full revolves and pipes). This one has a freeform face (from a loft or a corner blend) joined to others: shell before adding it.' },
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
    hint: 'Chamfers can’t turn an inside corner yet (fillets can). Chamfer them one at a time, or pick edges that meet at outside corners of the face.' },
  { text: /full round|does not fit inside a circle/i,
    title: 'The fillet is as large as the circle',
    hint: 'Use a radius a little smaller than the circle’s radius.' },
  { text: /VERTEX_BLEND_UNSUPPORTED|meets another finished edge at its end/i,
    title: 'These fillets meet at a corner',
    hint: 'Up to three rounded edges can meet at a corner. Where more meet, or one edge would have to be rounded first at one corner and last at another, leave one of them out and round it in a second fillet.' },
  { text: /end square on a face|its end meets a curved face|its end meets more than one face/i,
    title: 'The fillet can’t end here yet',
    hint: 'This round would stop square on a face, or where more than one face meets. Extend the body past the edge’s end, or pick an edge that ends on one flat face at an angle.' },
  { text: /its chain branches/i,
    title: 'The edge branches',
    hint: 'The edges joined to this one split into more than one path. Fillet the edges one path at a time.' },
  { text: /NOT_ANALYTIC_PAIR|between two planes only|where a plane meets a cylinder only|between planes and cylinders|stand square on the plane|corners between two straight walls|chamfers along/i,
    title: 'This edge can’t be finished yet',
    hint: 'Fillets work on straight edges between flat faces and round walls running along them (a rod on a plate, a groove’s rim), on circles between turned faces about one axis (hole rims, boss tops and feet, cone and dome rims), and on any loop or open run of edges where two faces meet (a pipe tee, rods crossing, an oblique groove’s rim, a boss’s whole foot, a lug standing on a tube). Chamfers: flat faces, and circles where a flat face meets a round wall.' },
  { text: /branch points|touch tangentially/i,
    title: 'These round features only graze each other',
    hint: 'Two crossing cylinders that touch tangentially meet in curves the kernel can’t represent yet. Move one so it passes clearly through the other, or keep them apart.' },
  { text: /need(s)? an upright/i,
    title: 'This needs an upright body',
    hint: 'Fillets work on bodies built along Z. Turn the body back, or fillet before rotating it about X or Y.' },
  { text: /multiples of 90/i,
    title: 'Patterns about X and Y step by quarter turns',
    hint: 'Step a circular pattern about X or Y by 90°, 180° or 270°. About Z any angle works (a single rotation works about any axis).' },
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
    hint: 'A fillet or chamfer takes up to 64 edges at once. Split the edges between two fillets (or two chamfers).' },
  { text: /edges must list/i,
    title: 'This chamfer has no edges',
    hint: 'Select the edges again and re-apply it (files saved before edges had names keep the chamfer without its selection).' },
  { text: /touches the axis|crosses the axis|meets the axis|lies on the axis/i,
    title: 'The profile can’t turn about this axis',
    hint: 'Keep the profile on one side of the axis (the sketch’s X or Y axis). It may run along the axis or end on it, but not cross it, touch it mid-curve, or meet it at a single corner.' },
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
  // The curved-face Boolean only suspects a touch: two crossing rings fail the same way.
  { text: /analytic Boolean: the result is not a manifold solid/i,
    title: 'These bodies could not be joined into one solid',
    hint: 'They may only touch along an edge or a point: overlap them or keep them apart. If they clearly overlap (two crossing rings, say), the kernel can’t join these curved faces yet.' },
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
        hint: `${location}The end does not fully meet material on the through member. For a T-joint, try T-joints → Cope; otherwise change this joint or section. Check the resulting preview before applying.`,
      };
    }
    case 'PROFILE_RELIEF_OUTSIDE_CAP':
      return {
        title: 'Text relief extends outside the selected face',
        hint: "Adjust Baseline X and Baseline Y, or reduce Em size, so every text stroke stays inside the selected face's remaining material.",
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
        hint: `Shell cannot offset face ${face} in this configuration. This is not a Wall thickness error. Cancel Shell, then try another source or Shell before the finishing feature; check the new preview.`,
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
    case 'SEW_UNMATCHED_EDGES': {
      const ctx = diagnostic.context;
      const count = typeof ctx?.unmatchedEdgeCount === 'number' ? ctx.unmatchedEdgeCount : diagnostic.measured;
      const indices = Array.isArray(ctx?.surfaceIndices) ? ctx.surfaceIndices : undefined;
      if (!isSafePositiveInt(count) || !indices?.length || !indices.every(isSafePositiveInt)) return null;
      return {
        title: 'Sew leaves unmatched edges',
        hint: `${count} ${count === 1 ? 'edge' : 'edges'} could not be matched on ${indices.length === 1 ? 'surface' : 'surfaces'} ${indices.join(', ')} in the listed source order. Check the gap and the tolerance.`,
      };
    }
    case 'FINISH_EDGES_LIMIT':
      return {
        title: 'Too many edges in one finish',
        hint: 'A fillet or chamfer takes up to 64 edges at once. Split the edges between two fillets (or two chamfers).',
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
    case 'VERTEX_BLEND_UNSUPPORTED':
      return {
        title: 'These fillets meet at a corner',
        hint: 'Up to three rounded edges can meet at a corner. Where more meet, or one edge would have to be rounded first at one corner and last at another, leave one of them out and round it in a second fillet.',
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
      hint: `${location}The end does not fully meet material on the through member. For a T-joint, try T-joints → Cope; otherwise change this joint or section. Check the resulting preview before applying.`,
    };
  }
  const bossPattern = /^(?:\[VALUE\] )?Joined boss pattern: (.+)$/.exec(detail);
  if (bossPattern) return { title: 'Joined boss pattern not changed', hint: bossPattern[1] };
  if (code === 'GEOMETRY' && /^path feature pattern source cells must stay disjoint from the newer cuts? and every other cell$/.test(detail))
    return { title: 'Path cut pattern copies touch or overlap',
      hint: 'Choose a path or spacing that keeps each copy clear of the newer cuts and the other copies.' };
  if (code === 'GEOMETRY' && (detail === 'profile relief component leaves the selected cap or target material'
    || detail === 'profile relief exact containment leaves the selected cap or target material'))
    return { title: 'Text relief extends outside the selected face',
      hint: "Adjust Baseline X and Baseline Y, or reduce Em size, so every text stroke stays inside the selected face's remaining material." };
  if (code === 'INPUT' && detail === 'angle must be a number of degrees, not 0, below 45 in size')
    return DRAFT_ANGLE_HELP;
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
      hint: `Shell cannot offset face ${shellFace[1]} in this configuration. This is not a Wall thickness error. Cancel Shell, then try another source or Shell before the finishing feature; check the new preview.`,
    };
  const unmatched = /^the surfaces do not close: (\d+ edges?) meet no other surface \((surfaces? [\d, ]+)\)$/.exec(detail);
  if (unmatched)
    return { title: 'Sew leaves unmatched edges', hint: `${unmatched[1]} could not be matched on ${unmatched[2]} in the listed source order. Check the gap and the tolerance.` };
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
  let detail = message.replace(/^n\d+:\s*/, '').trim();
  const codes = new Set<string>();
  for (const m of message.matchAll(CODE)) codes.add(m[1]);
  const bracketed = FIRST_CODE.exec(detail)?.[1], code = bracketed ?? kind;
  if (bracketed && !detail.startsWith(`[${bracketed}]`)) detail = `[${bracketed}] ${detail.replace(`[${bracketed}] `, '').replace(`[${bracketed}]`, '').trim()}`;
  const diagnostic = kernelDiagnosticOf(details);
  const extra = { ...(code ? { code } : {}), ...(diagnostic ? { diagnostic } : {}) };
  if (diagnostic) {
    const structured = friendlyFromDiagnostic(diagnostic);
    if (structured) return { ...structured, detail, ...extra };
  }
  const legacy = friendlyLegacyProseFallback(detail, code, codes);
  if (legacy) return { ...legacy, detail, ...extra };
  for (const rule of rules) if (matches(rule, codes, message)) return { title: rule.title, hint: rule.hint, detail, ...extra };
  return { title: 'The kernel could not build this', hint: 'Undo the last change, or adjust the values and try again.', detail, ...extra };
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
